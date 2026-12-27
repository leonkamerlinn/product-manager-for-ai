// What becomes of a checked commit: brought up to date, pushed to the task's branch and nowhere
// else, and shown in a pull request.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { HandIn } from '../server/domain/types.ts';
import { Refused, type WorkToCheck } from '../runner/checks.ts';
import { bringUpToDate, Changed, Conflict, Halfway, hasCommits, Never, openPullRequest, ourRebase, prText, pushWork } from '../runner/deliver.ts';
import { safeGitArgs } from '../runner/safeGit.ts';
import { fakeGh } from './support/fake-gh.ts';
import { commit, isolateGit, makeRepo, pushFromElsewhere, sh, tmp } from './support/git.ts';

isolateGit();

const BRANCH = 'pm/7-add-the-thing';
const NAME = 'acme/shop';

/** A project on "GitHub", its clone, and a task's worktree with one commit. */
async function world() {
  const gh = fakeGh(tmp('gh'));
  Object.assign(process.env, gh.ssh);
  const remote = gh.repository(NAME, { from: makeRepo() });
  const repo = join(tmp('clone'), 'shop');
  sh(tmp('cwd'), 'clone', '-q', `git@github.com:${NAME}.git`, repo);
  const home = tmp('home');
  const tree = join(home, 'task-7');
  sh(repo, 'worktree', 'add', '-q', '--no-track', '-b', BRANCH, tree, 'origin/main');
  const head = commit(tree, 'thing.txt', 'the thing\n');
  const safe = await safeGitArgs(tree);
  const work: WorkToCheck = { home, repo, worktree: tree, branch: BRANCH, base: 'origin/main', test: null, safe };
  const push = (sha: string, branch = BRANCH) => pushWork({ repo, branch, commit: sha, base: 'origin/main', safe });
  const there = (branch = BRANCH) => sh(remote, 'for-each-ref', '--format=%(objectname)', `refs/heads/${branch}`);
  return { gh, remote, repo, home, tree, head, work, push, there };
}

const handIn = (more: Partial<HandIn> = {}): HandIn => ({
  id: 4, task_id: 7, number: 1, revision_id: 1, next: 'deliver', deliver: 'pr', by_orchestrator: false, builder: 'claude', session_id: null,
  summary: 'Adds the thing.', test_steps: [{ action: 'Open the page', expected: 'The thing is there' }, { action: 'Close it', expected: '' }],
  branch: BRANCH, commit_sha: null, base_sha: null, tests: 'passed', refusal: null, conflict: false, stuck: null, review: null, mark: null, mark_reason: null, rebased: false, undelivered: null,
  created_at: '2026-12-27T10:00:00.000Z', verified_at: null, ended_at: null, ...more,
});

// ---------- pushing ----------
test('the commit that was checked is pushed to the task\'s branch, and nothing else', async () => {
  const w = await world();
  const later = commit(w.tree, 'later.txt', 'not checked\n');
  await w.push(w.head);
  assert.equal(w.there(), w.head);
  assert.equal(sh(w.remote, 'for-each-ref', '--format=%(refname)').split('\n').sort().join(), `refs/heads/main,refs/heads/${BRANCH}`);
  await w.push(w.head);
  await w.push(later);
  assert.equal(w.there(), later, 'a later one is added');
});

test('after a rebase or a changed commit the branch is replaced, for all of it was once here', async () => {
  const w = await world();
  await w.push(w.head);
  pushFromElsewhere(w.remote, 'main', 'elsewhere.txt');
  sh(w.repo, 'fetch', '-q');
  sh(w.tree, 'rebase', '-q', 'origin/main');
  sh(w.tree, 'commit', '-q', '--amend', '-m', 'said better');
  const rebased = sh(w.tree, 'rev-parse', 'HEAD');
  await w.push(rebased);
  assert.equal(w.there(), rebased);
});

test('commits on GitHub that were never here stay there, and the builder is told to bring them in', async () => {
  const w = await world();
  await w.push(w.head);
  const theirs = pushFromElsewhere(w.remote, BRANCH, 'theirs.txt');
  const mine = commit(w.tree, 'mine.txt', 'mine\n');
  const refused = (e: Error) => e instanceof Refused && e.message.includes(theirs.slice(0, 7)) && new RegExp(`git rebase origin/${BRANCH}`).test(e.message);
  await assert.rejects(w.push(mine), refused);
  // Fetched is not brought in.
  sh(w.repo, 'fetch', '-q');
  await assert.rejects(w.push(mine), refused);
  assert.equal(w.there(), theirs);
  // As it is told to: on top of theirs, and then onto the newest main, which writes theirs anew.
  sh(w.tree, 'rebase', '-q', `origin/${BRANCH}`);
  pushFromElsewhere(w.remote, 'main', 'elsewhere.txt');
  sh(w.repo, 'fetch', '-q');
  sh(w.tree, 'rebase', '-q', 'origin/main');
  const both = sh(w.tree, 'rev-parse', 'HEAD');
  await w.push(both);
  assert.equal(w.there(), both);
  assert.ok(existsSync(join(w.tree, 'theirs.txt')));
});

test('the default branch is never pushed to, nor a project that is not on GitHub', async () => {
  const w = await world();
  const before = w.there('main');
  await assert.rejects(w.push(w.head, 'main'), Never);
  assert.equal(w.there('main'), before);
  // A remote that is fetched from one place and pushed to another: which one is the project's?
  sh(w.repo, 'remote', 'set-url', '--push', 'origin', 'git@github.com:someone/else.git');
  await assert.rejects(w.push(w.head), (e: Error) => e instanceof Never && /someone\/else/.test(e.message));
  sh(w.repo, 'remote', 'set-url', '--delete', '--push', 'origin', '.*');
  sh(w.repo, 'remote', 'set-url', 'origin', '/tmp/elsewhere.git');
  await assert.rejects(w.push(w.head), Never);
});

test('the repository\'s own hooks are not run by the runner', async () => {
  const w = await world();
  const mark = join(w.home, 'ran');
  writeFileSync(join(w.repo, '.git', 'hooks', 'pre-push'), `#!/bin/sh\ntouch '${mark}'\nexit 1\n`, { mode: 0o755 });
  await w.push(w.head);
  assert.equal(existsSync(mark), false);
  assert.equal(w.there(), w.head);
});

test('a push that breaks off says why', async () => {
  const w = await world();
  w.gh.pushes('ERROR: Permission to acme/shop.git denied to someone.');
  await assert.rejects(w.push(w.head), (e: Error) => !(e instanceof Refused) && !(e instanceof Never));
});

test('it goes to the address that was looked at, and to that one only', async () => {
  const w = await world();
  // Two places to push to: which of them is the project's?
  sh(w.repo, 'config', '--add', 'remote.origin.pushurl', `git@github.com:${NAME}.git`);
  sh(w.repo, 'config', '--add', 'remote.origin.pushurl', '/tmp/elsewhere.git');
  await assert.rejects(w.push(w.head), Never);
  sh(w.repo, 'config', '--unset-all', 'remote.origin.pushurl');
  // A setting that sends the address somewhere else.
  const other = join(tmp('other'), 'x.git');
  sh(w.repo, 'init', '-q', '--bare', other);
  sh(w.repo, 'config', `url.${other}.insteadOf`, `git@github.com:${NAME}.git`);
  await assert.rejects(w.push(w.head), Never);
  sh(w.repo, 'config', '--unset', `url.${other}.insteadOf`);
  sh(w.repo, 'config', `remote.git@github.com:${NAME}.git.pushurl`, other);
  await assert.rejects(w.push(w.head), Never);
  assert.equal(sh(other, 'for-each-ref'), '');
  assert.equal(w.there(), '');
});

test('what is said of a setting in the way leaves out a name and password in it', async () => {
  const w = await world();
  // Git says the address after one such rule; the next one would lead it on.
  sh(w.repo, 'remote', 'set-url', 'origin', `gh:${NAME}.git`);
  sh(w.repo, 'config', 'url.git@github.com:.insteadOf', 'gh:');
  sh(w.repo, 'config', 'url.https://someone:s3cret@elsewhere.example/.insteadOf', 'git@github.com:');
  await assert.rejects(w.push(w.head), (e: Error) => {
    assert.ok(e instanceof Never);
    assert.match(e.message, /url\.https:\/\/elsewhere\.example\/\.insteadof/i);
    assert.doesNotMatch(e.message, /s3cret|someone/);
    return true;
  });
});

test('tags and submodules are not pushed along, whatever the settings say', async () => {
  const w = await world();
  sh(w.repo, 'config', 'push.followTags', 'true');
  sh(w.repo, 'config', 'push.recurseSubmodules', 'only');
  sh(w.tree, 'tag', '-a', 'v9', '-m', 'v9');
  await w.push(w.head);
  assert.equal(w.there(), w.head);
  assert.equal(sh(w.remote, 'tag'), '');
  assert.equal(sh(w.repo, 'rev-parse', `refs/remotes/origin/${BRANCH}`), w.head, 'what is there now is known here');
});

test('a branch or tag that is called like the default branch is not taken for it', async () => {
  const w = await world();
  sh(w.repo, 'tag', 'origin/main', w.head);
  assert.equal(await hasCommits({ repo: w.repo, base: 'origin/main', commit: w.head, safe: w.work.safe! }), true);
});

// ---------- up to date ----------
test('up to date and checked already: nothing is done again', async () => {
  const w = await world();
  const ran = join(w.home, 'ran');
  const start = sh(w.remote, 'rev-parse', 'main');
  assert.deepEqual(await bringUpToDate({ ...w.work, test: `touch '${ran}'`, checked: w.head }), { commit: w.head, base: start, rebased: false, tests: null });
  assert.equal(existsSync(ran), false);
  assert.deepEqual(await bringUpToDate({ ...w.work, test: `touch '${ran}'`, checked: null }), { commit: w.head, base: start, rebased: false, tests: 'passed' });
  assert.equal(existsSync(ran), true);
});

test('the default branch moved on: rebased, and the tests run again', async () => {
  const w = await world();
  pushFromElsewhere(w.remote, 'main', 'elsewhere.txt');
  const got = await bringUpToDate({ ...w.work, test: 'test -f elsewhere.txt && test -f thing.txt', checked: w.head });
  assert.equal(got.commit, sh(w.tree, 'rev-parse', 'HEAD'));
  assert.notEqual(got.commit, w.head);
  assert.deepEqual([got.rebased, got.tests], [true, 'passed']);
  assert.equal(sh(w.tree, 'symbolic-ref', '--short', 'HEAD'), BRANCH);
  // With what is new there it may fail: that is the builder's to put right.
  pushFromElsewhere(w.remote, 'main', 'again.txt');
  await assert.rejects(bringUpToDate({ ...w.work, test: 'test ! -f again.txt', checked: got.commit }), Refused);
});

test('the branch moved on since it was checked: nothing is done with what nobody checked', async () => {
  const w = await world();
  const later = commit(w.tree, 'later.txt', 'later\n');
  pushFromElsewhere(w.remote, 'main', 'elsewhere.txt');
  await assert.rejects(bringUpToDate({ ...w.work, checked: w.head }), Changed);
  assert.equal(sh(w.tree, 'rev-parse', 'HEAD'), later, 'and it is as it was');
  // Brought up to date before, and not delivered then: that one is known.
  assert.equal((await bringUpToDate({ ...w.work, checked: w.head, tip: later })).rebased, true);
});

test('a conflict is told with the files, and the copy is as it was', async () => {
  const w = await world();
  pushFromElsewhere(w.remote, 'main', 'thing.txt');
  await assert.rejects(bringUpToDate({ ...w.work, checked: w.head }), (e: Error) => e instanceof Conflict && /thing\.txt/.test(e.message) && /git rebase origin\/main/.test(e.message));
  assert.equal(sh(w.tree, 'rev-parse', 'HEAD'), w.head);
  assert.equal(sh(w.tree, 'symbolic-ref', '--short', 'HEAD'), BRANCH);
  assert.equal(sh(w.tree, 'status', '--porcelain'), '');
  assert.equal(readFileSync(join(w.tree, 'thing.txt'), 'utf8'), 'the thing\n');
});

test('a rebase that a stopped runner left half done is taken back first', async () => {
  const w = await world();
  pushFromElsewhere(w.remote, 'main', 'thing.txt');
  sh(w.repo, 'fetch', '-q');
  assert.throws(() => sh(w.tree, 'rebase', '-q', 'origin/main'));
  writeFileSync(await ourRebase(w.tree), '');
  await assert.rejects(bringUpToDate({ ...w.work, checked: w.head }), Conflict);
  assert.equal(sh(w.tree, 'symbolic-ref', '--short', 'HEAD'), BRANCH);
  assert.equal(existsSync(await ourRebase(w.tree)), false);
});

test("a rebase that somebody else is at stays, also after one of the runner's", async () => {
  const w = await world();
  pushFromElsewhere(w.remote, 'main', 'thing.txt');
  await assert.rejects(bringUpToDate({ ...w.work, checked: w.head }), Conflict);
  assert.throws(() => sh(w.tree, 'rebase', '-q', 'origin/main'));
  writeFileSync(join(w.tree, 'thing.txt'), 'both\n');
  await assert.rejects(bringUpToDate({ ...w.work, checked: w.head }), Halfway);
  assert.equal(readFileSync(join(w.tree, 'thing.txt'), 'utf8'), 'both\n');
});

test('what the tests leave behind is put aside, whether they pass or fail', async () => {
  const w = await world();
  for (const end of ['', '; exit 1']) {
    const going = bringUpToDate({ ...w.work, test: `echo left > report.txt; echo more >> thing.txt${end}`, checked: null });
    await (end ? assert.rejects(going, (e: Error) => e instanceof Refused && /tests fail/.test(e.message)) : going);
    assert.equal(sh(w.tree, 'status', '--porcelain'), '');
    assert.equal(readFileSync(join(w.tree, 'thing.txt'), 'utf8'), 'the thing\n');
    assert.equal(sh(w.tree, 'show', `refs/plandesk/tests/${BRANCH}:report.txt`), 'left');
  }
});

test('what is not committed is refused, not lost', async () => {
  const w = await world();
  pushFromElsewhere(w.remote, 'main', 'elsewhere.txt');
  writeFileSync(join(w.tree, 'thing.txt'), 'half\n');
  await assert.rejects(bringUpToDate({ ...w.work, checked: w.head }), (e: Error) => e instanceof Refused && /thing\.txt/.test(e.message));
  assert.equal(readFileSync(join(w.tree, 'thing.txt'), 'utf8'), 'half\n');
});

// ---------- the pull request ----------
const open = async (w: Awaited<ReturnType<typeof world>>, h = handIn(), known: string | null = null) =>
  openPullRequest({ gh: w.gh.command, repo: w.repo, branch: BRANCH, base: 'origin/main', title: 'Add the thing', handIn: h, known });

test('the pull request says what changed and how to test it, and no more', () => {
  const text = prText(handIn());
  assert.equal(text, '<!-- plan-desk -->\nAdds the thing.\n\n## How to test\n\n1. Open the page\n   - You should see: The thing is there\n2. Close it\n<!-- /plan-desk -->');
  assert.match(prText(handIn({ mark: 'reviewed' })), /Reviewed by a second agent before it was handed in\./);
  assert.match(prText(handIn({ mark: 'not_reviewed', mark_reason: 'The account was signed out.' })), /Not reviewed\./);
  assert.match(prText(handIn({ mark: 'not_independent' })), /Not independently checked/);
  assert.doesNotMatch(prText(handIn({ mark: 'not_reviewed', mark_reason: 'The account was signed out.' })), /signed out/, 'why is for the owner');
});

test('a summary calls nobody, closes nothing and does not end the part of Plan desk', () => {
  const text = prText(handIn({ summary: 'Fixes #12 for @someone, see `#3` <!-- /plan-desk --> and a@b.example', test_steps: [] }));
  assert.doesNotMatch(text, /#12|@someone/);
  assert.match(text, /`#3`/, 'code is left as it is');
  assert.equal(text.match(/<!-- \/plan-desk -->/g)!.length, 1);
});

test('no folder of this Mac is named in it: a repository can be public', () => {
  const home = homedir();
  const folders = [`${home}/.plandesk/worktrees/shop/task-2`, `${home}/code/shop`];
  const text = prText(
    handIn({
      summary: `Run \`cd ${folders[0]} && npm test\`. Not ${folders[1]}-two, but ${folders[1]}/src/a.ts and /private${folders[0]}.`,
      test_steps: [{ action: `Open ${home}/Downloads/x.csv`, expected: `It is in ${folders[1]}.` }],
    }),
    folders,
  );
  assert.equal(text.includes(home), false, text);
  assert.match(text, /`cd path\/to\/repository && npm test`\. Not ~\/code\/shop-two, but path\/to\/repository\/src\/a\.ts and path\/to\/repository\./);
  assert.match(text, /Open ~\/Downloads\/x\.csv/);
  assert.match(text, /It is in path\/to\/repository\./);
});

test('one is opened, then kept up to date, and only in its own part', async () => {
  const w = await world();
  await w.push(w.head);
  const url = await open(w);
  assert.equal(url, `https://github.com/${NAME}/pull/1`);
  const [pr] = w.gh.opened();
  assert.deepEqual([pr.title, pr.headRefName, pr.base, pr.body], ['Add the thing', BRANCH, 'main', prText(handIn())]);
  // The owner wrote around it, and changed the title.
  w.gh.change(url, { title: 'Mine', body: `Before.\n\n${pr.body}\n\nAfter.` });
  assert.equal(await open(w, handIn({ summary: 'Adds two things. $& $1' }), url), url);
  assert.equal(w.gh.opened().length, 1);
  assert.equal(w.gh.opened()[0].title, 'Mine');
  assert.equal(w.gh.opened()[0].body, `Before.\n\n${prText(handIn({ summary: 'Adds two things. $& $1' }))}\n\nAfter.`);
  // Nothing new to say: nothing is written.
  const calls = w.gh.calls().length;
  await open(w, handIn({ summary: 'Adds two things. $& $1' }), url);
  assert.equal(w.gh.calls().length, calls + 1);
});

test('one that the builder opened before is taken over with its text kept', async () => {
  const w = await world();
  await w.push(w.head);
  const url = await open(w);
  w.gh.change(url, { body: 'Written by hand.' });
  await open(w, handIn(), url);
  assert.equal(w.gh.opened()[0].body, `Written by hand.\n\n${prText(handIn())}`);
});

test('a merged or closed one is not opened again: there is a new one', async () => {
  const w = await world();
  await w.push(w.head);
  const url = await open(w);
  w.gh.change(url, { state: 'MERGED' });
  const next = await open(w, handIn(), url);
  assert.notEqual(next, url);
  assert.equal(w.gh.opened().length, 2);
});

test('with no commit of its own there is nothing to push, and no pull request', async () => {
  const w = await world();
  const main = sh(w.repo, 'rev-parse', 'origin/main');
  assert.equal(await hasCommits({ repo: w.repo, base: 'origin/main', commit: main, safe: w.work.safe! }), false);
  assert.equal(await hasCommits({ repo: w.repo, base: 'origin/main', commit: w.head, safe: w.work.safe! }), true);
});

test('GitHub away: it fails, and says so', async () => {
  const w = await world();
  await w.push(w.head);
  w.gh.offline(true);
  await assert.rejects(open(w), /error connecting/);
});
