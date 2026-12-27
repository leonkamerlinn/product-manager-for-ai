// One worktree per task, on the task's own branch, cut from the newest default branch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { baseRef, branchFor, copyInto, deliveryOf, ensureChatWorktree, ensureWorktree, removeChatWorktree, slug, worktreePath, worktreeTaskIds } from '../runner/worktree.ts';
import { commit, isolateGit, makeRepo, makeRepoWithRemote, pushFromElsewhere, sh, tmp } from './support/git.ts';

isolateGit();

const ask = (home: string, repoPath: string, more: Partial<Parameters<typeof ensureWorktree>[0]> = {}) =>
  ensureWorktree({ home, project: 'alpha', repoPath, taskId: 12, title: 'Add CSV export', recordedBranch: null, hasWork: false, ...more });

test('slug on emoji, slashes, 300 characters and an empty result', () => {
  assert.equal(slug('Add CSV export'), 'add-csv-export');
  assert.equal(slug('Fix 🚀 the login/logout flow!'), 'fix-the-login-logout-flow');
  assert.equal(slug('feature/auth\\..//weird name.lock'), 'feature-auth-weird-name-lock');
  assert.equal(slug('  --Leading and trailing--  '), 'leading-and-trailing');
  assert.equal(slug('Dodaj izvoz: šđčćž ÀÉÎ ß'), 'dodaj-izvoz-sdjccz-aei-ss');
  assert.equal(slug('a'.repeat(300)), 'a'.repeat(40));
  const long = slug('word '.repeat(60));
  assert.ok(long.length <= 40 && !long.endsWith('-') && long.startsWith('word-word'), long);
  for (const nothing of ['', '🚀🚀🚀', '///', '...', '日本語のタイトル', '@{}']) assert.equal(slug(nothing), '', nothing);
  assert.equal(slug('@{-1}'), '1');

  assert.equal(branchFor(12, 'Add CSV export'), 'pm/12-add-csv-export');
  assert.equal(branchFor(7, '🚀🚀'), 'pm/7');
  assert.equal(branchFor(7, 'x'.repeat(300)), `pm/7-${'x'.repeat(40)}`);
  // Whatever the title, git takes the name.
  const repo = makeRepo();
  for (const title of ['HEAD', '.lock', 'a..b', 'x~1^2:3', 'ends.', '-dash', 'spa ce', '@', 'feature/x.lock/y', '\u0000\u007f']) {
    sh(repo, 'check-ref-format', '--branch', branchFor(3, title));
  }
});

test("a new worktree is on pm/<id>-<slug>, cut from the remote's default branch after a fetch, with no upstream", async () => {
  const { repo, remote } = makeRepoWithRemote();
  const home = tmp('home');
  const before = sh(repo, 'rev-parse', 'HEAD');
  // The remote moved on since this clone last fetched.
  const newest = pushFromElsewhere(remote, 'main', 'newer.txt');
  assert.notEqual(sh(repo, 'rev-parse', 'origin/main'), newest);

  const w = await ask(home, repo);
  assert.deepEqual(w, { path: join(home, 'worktrees', 'alpha', 'task-12'), branch: 'pm/12-add-csv-export', created: true, setAside: null });
  assert.equal(w.path, worktreePath(home, 'alpha', 12));
  assert.equal(sh(w.path, 'rev-parse', '--abbrev-ref', 'HEAD'), 'pm/12-add-csv-export');
  assert.equal(sh(w.path, 'rev-parse', 'HEAD'), newest, 'cut from what the remote has now');
  // No upstream: a plain `git push` must not aim at the default branch.
  assert.throws(() => sh(w.path, 'rev-parse', '--abbrev-ref', '@{upstream}'));
  // The user's own checkout was not touched.
  assert.equal(sh(repo, 'rev-parse', 'HEAD'), before);
  assert.equal(sh(repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  assert.equal(sh(repo, 'status', '--porcelain'), '');

  // A default branch by another name.
  const trunk = makeRepoWithRemote('trunk');
  assert.equal(await baseRef(trunk.repo), 'origin/trunk');
  const t = await ask(tmp('home'), trunk.repo, { taskId: 3, title: '🚀' });
  assert.equal(t.branch, 'pm/3');
  assert.equal(sh(t.path, 'rev-parse', 'HEAD'), sh(trunk.repo, 'rev-parse', 'origin/trunk'));
});

test('a second call returns the same worktree', async () => {
  const { repo } = makeRepoWithRemote();
  const home = tmp('home');
  const first = await ask(home, repo);
  const mine = commit(first.path, 'work.txt', 'work\n');
  // The title changed since: the worktree and its branch stay.
  const again = await ask(home, repo, { title: 'Export reports as CSV' });
  assert.deepEqual(again, { ...first, created: false });
  assert.equal(sh(first.path, 'rev-parse', 'HEAD'), mine, 'the work in it is as it was');
  // Two tasks of one repository, asked for together.
  const [a, b] = await Promise.all([ask(home, repo, { taskId: 20, title: 'One' }), ask(home, repo, { taskId: 21, title: 'Two' })]);
  assert.deepEqual([a.branch, b.branch], ['pm/20-one', 'pm/21-two']);
  assert.ok(existsSync(a.path) && existsSync(b.path));
});

test('a worktree folder removed by hand is made again, on the branch it had', async () => {
  const { repo } = makeRepoWithRemote();
  const home = tmp('home');
  const first = await ask(home, repo);
  const mine = commit(first.path, 'work.txt', 'work\n');
  rmSync(first.path, { recursive: true, force: true });
  const again = await ask(home, repo, { title: 'Another title by now' });
  assert.deepEqual(again, { ...first, created: true });
  assert.equal(sh(again.path, 'rev-parse', 'HEAD'), mine, 'the commits on the branch are still there');
});

test('a recorded branch that exists and is free is used; one checked out elsewhere is not', async () => {
  const { repo } = makeRepoWithRemote();
  const home = tmp('home');
  sh(repo, 'branch', 'feature/handmade');
  const used = await ask(home, repo, { taskId: 30, recordedBranch: 'feature/handmade' });
  assert.equal(used.branch, 'feature/handmade');
  assert.equal(sh(used.path, 'rev-parse', '--abbrev-ref', 'HEAD'), 'feature/handmade');

  // `main` is checked out in the user's own folder: git would refuse, and the user's branch is not the task's.
  const other = await ask(home, repo, { taskId: 31, title: 'Second', recordedBranch: 'main' });
  assert.equal(other.branch, 'pm/31-second');
  // A branch that another task's worktree has.
  const third = await ask(home, repo, { taskId: 32, title: 'Third', recordedBranch: 'feature/handmade' });
  assert.equal(third.branch, 'pm/32-third');
  // One that does not exist, and one that is no branch name at all.
  assert.equal((await ask(home, repo, { taskId: 33, title: 'Fourth', recordedBranch: 'never/made' })).branch, 'pm/33-fourth');
  assert.equal((await ask(home, repo, { taskId: 34, title: 'Fifth', recordedBranch: '--force' })).branch, 'pm/34-fifth');
  // The default branch is never a task's branch, even when no folder has it checked out.
  sh(repo, 'checkout', '-q', '-b', 'side');
  assert.equal((await ask(home, repo, { taskId: 35, title: 'Sixth', recordedBranch: 'main' })).branch, 'pm/35-sixth');
});

test('a repository without a remote uses its local default branch', async () => {
  const repo = makeRepo('main');
  const tip = sh(repo, 'rev-parse', 'main');
  // The user is on another branch right now, with a commit of their own.
  sh(repo, 'checkout', '-q', '-b', 'side');
  commit(repo, 'side.txt', 'side\n');
  assert.equal(await baseRef(repo), 'main');
  const w = await ask(tmp('home'), repo);
  assert.equal(w.branch, 'pm/12-add-csv-export');
  assert.equal(sh(w.path, 'rev-parse', 'HEAD'), tip);
  assert.equal(await deliveryOf(repo), 'branch');

  assert.equal(await baseRef(makeRepo('master')), 'master');
  assert.equal(await baseRef(makeRepo('develop')), 'develop', 'neither main nor master: the branch the repository is on');
});

test('delivery is by pull request only for a GitHub remote', async () => {
  const { repo } = makeRepoWithRemote();
  assert.equal(await deliveryOf(repo), 'branch', 'a remote that is a folder');
  sh(repo, 'remote', 'set-url', 'origin', 'git@github.com:someone/alpha.git');
  assert.equal(await deliveryOf(repo), 'pr');
  sh(repo, 'remote', 'set-url', 'origin', 'https://github.com/someone/alpha');
  assert.equal(await deliveryOf(repo), 'pr');
  sh(repo, 'remote', 'set-url', 'origin', 'https://gitlab.com/someone/github.com-mirror');
  assert.equal(await deliveryOf(repo), 'branch');
});

test("a worktree that left its branch: the task's branch is still the one the runner made it for", async () => {
  const { repo } = makeRepoWithRemote();
  const home = tmp('home');
  const made = await ask(home, repo);
  assert.equal(made.branch, 'pm/12-add-csv-export');
  // A run was cut in the middle of a rebase: the folder is on no branch.
  sh(made.path, 'checkout', '-q', '--detach');
  assert.deepEqual(await ask(home, repo), { path: made.path, branch: 'pm/12-add-csv-export', created: false, setAside: null });
  // An agent switched the folder to the default branch, which the user's own checkout had left.
  sh(repo, 'switch', '-q', '-c', 'my-own-work');
  sh(made.path, 'switch', '-q', 'main');
  assert.equal((await ask(home, repo)).branch, 'pm/12-add-csv-export', 'never the default branch');
  // Nor a branch the agent made up, whatever Plan desk has on record by now.
  sh(made.path, 'switch', '-q', '-c', 'a-better-name');
  assert.equal((await ask(home, repo, { recordedBranch: 'a-better-name' })).branch, 'pm/12-add-csv-export');
  assert.deepEqual(worktreeTaskIds(home, 'alpha'), [12], 'what the runner keeps beside the folder is not taken for a task');

  // A worktree made on the branch Plan desk had on record keeps that one.
  sh(repo, 'branch', 'feature/handmade');
  const used = await ask(home, repo, { taskId: 30, recordedBranch: 'feature/handmade' });
  sh(used.path, 'checkout', '-q', '--detach');
  assert.equal((await ask(home, repo, { taskId: 30, recordedBranch: null })).branch, 'feature/handmade');
});

test('a worktree with nothing on record (made by an earlier runner): its own branch, never the default one or none', async () => {
  const { repo } = makeRepoWithRemote();
  const home = tmp('home');
  const made = await ask(home, repo);
  const forget = () => {
    for (const name of readdirSync(join(home, 'worktrees', 'alpha'))) if (name !== 'task-12') rmSync(join(home, 'worktrees', 'alpha', name));
  };
  forget();
  assert.equal((await ask(home, repo)).branch, 'pm/12-add-csv-export', 'the branch it is on');
  forget();
  sh(made.path, 'checkout', '-q', '--detach');
  assert.equal((await ask(home, repo)).branch, 'pm/12-add-csv-export', "on no branch: the task's own branch in the repository");
  // Nothing to tell its branch by: refused, in words, rather than guessed.
  forget();
  sh(repo, 'switch', '-q', '-c', 'my-own-work');
  sh(made.path, 'switch', '-q', 'main');
  sh(repo, 'branch', '-q', '-D', 'pm/12-add-csv-export');
  await assert.rejects(ask(home, repo), /is on "main", and the runner has no record of the branch it made it for/);
});

const chat = (home: string, repoPath: string, more: Partial<Parameters<typeof ensureChatWorktree>[0]> = {}) =>
  ensureChatWorktree({ home, project: 'alpha', repoPath, chatId: 7, title: 'Login page loops', branch: null, ...more });

test("a chat has a copy of its own, cut from the remote's newest default branch, that no tidying up of tasks touches", async () => {
  const { repo, remote } = makeRepoWithRemote();
  const home = tmp('home');
  const newest = pushFromElsewhere(remote, 'main', 'newer.txt');
  const c = await chat(home, repo);
  assert.deepEqual(c, { path: join(home, 'worktrees', 'alpha', 'chat-7'), branch: 'pm/chat-7-login-page-loops', base: 'origin/main', created: true, setAside: null });
  assert.equal(sh(c.path, 'rev-parse', 'HEAD'), newest);
  assert.throws(() => sh(c.path, 'rev-parse', '--abbrev-ref', '@{upstream}'));
  assert.deepEqual(worktreeTaskIds(home, 'alpha'), []);

  // The same folder again, whatever the title is by now.
  assert.deepEqual(await chat(home, repo, { branch: c.branch, title: 'Another title' }), { ...c, created: false });
  // Its folder removed by hand: made again, on the branch with the work.
  const mine = commit(c.path, 'work.txt', 'work\n');
  rmSync(c.path, { recursive: true });
  const again = await chat(home, repo, { branch: c.branch });
  assert.equal(again.created, true);
  assert.equal(sh(again.path, 'rev-parse', 'HEAD'), mine);

  // A branch of that name from an earlier life of the runner's folder is not taken over.
  const other = await chat(tmp('home'), repo);
  assert.equal(other.branch, 'pm/chat-7-login-page-loops-2');
});

test("a chat's copy goes, with whatever is in it, and its branch stays", async () => {
  const { repo } = makeRepoWithRemote();
  const home = tmp('home');
  const c = await chat(home, repo);
  writeFileSync(join(c.path, 'not-committed.txt'), 'x');
  await removeChatWorktree({ home, project: 'alpha', repoPath: repo, chatId: 7 });
  assert.equal(existsSync(c.path), false);
  assert.equal(sh(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${c.branch}`).length, 40);
  // Nothing there: nothing to do.
  await removeChatWorktree({ home, project: 'alpha', repoPath: repo, chatId: 7 });
});

test('the files a copy gets: those that are there and in the repository, never over one that is there already', () => {
  const from = tmp('from');
  const to = tmp('to');
  const outside = join(tmp('outside'), 'secret');
  writeFileSync(outside, 'secret');
  writeFileSync(join(from, '.env'), 'A=1');
  mkdirSync(join(from, 'config'));
  writeFileSync(join(from, 'config', 'local.json'), '{}');
  writeFileSync(join(from, 'there.txt'), 'theirs');
  writeFileSync(join(to, 'there.txt'), 'mine');
  symlinkSync(outside, join(from, 'link'));
  symlinkSync(join(outside, '..'), join(from, 'dir'));
  assert.deepEqual(copyInto({ from, to, files: ['.env', 'config/local.json', 'missing', 'link', 'dir/secret', 'there.txt', 'config'] }), ['.env', 'config/local.json']);
  assert.equal(readFileSync(join(to, '.env'), 'utf8'), 'A=1');
  assert.equal(readFileSync(join(to, 'there.txt'), 'utf8'), 'mine');
  assert.equal(existsSync(join(to, 'link')), false);
});

test('a chat whose copy was half made when the runner ended gets a whole one', async () => {
  const { repo } = makeRepoWithRemote();
  const home = tmp('home');
  const first = await chat(home, repo);
  // The runner died before the chat had its branch on record.
  rmSync(join(first.path, 'README.md'));
  const again = await chat(home, repo);
  assert.equal(again.path, first.path);
  assert.equal(readFileSync(join(again.path, 'README.md'), 'utf8'), '# test\n');
  // Or before git had the copy on its list.
  await removeChatWorktree({ home, project: 'alpha', repoPath: repo, chatId: 7 });
  mkdirSync(first.path, { recursive: true });
  writeFileSync(join(first.path, 'half'), '');
  assert.equal(existsSync(join((await chat(home, repo)).path, 'half')), false);
});

test('a git that fails says what failed, not every setting it was given', async () => {
  const { repo, remote } = makeRepoWithRemote();
  rmSync(remote, { recursive: true });
  await assert.rejects(chat(tmp('home'), repo), (e: Error) => /^git fetch --quiet origin failed in /.test(e.message) && !e.message.includes('core.hooksPath'));
});

test('a copy made with no agent to follow runs no program that the repository names, also not one that only its own branch brings in', async () => {
  const [home, repo] = [tmp('home'), makeRepo()];
  const first = await ask(home, repo);
  commit(first.path, '.gitattributes', '*.txt filter=loud\n');
  commit(first.path, 'a.txt', 'a\n');
  sh(repo, 'worktree', 'remove', '--force', first.path);
  const ran = join(tmp('ran'), 'ran');
  const extra = join(tmp('extra'), 'config');
  writeFileSync(extra, `[filter "loud"]\n\tsmudge = "touch ${ran}; cat"\n`);
  sh(repo, 'config', 'includeIf.onbranch:pm/**.path', extra);
  const again = await ask(home, repo, { recordedBranch: first.branch, hasWork: true, onlyWithWork: true });
  assert.equal(readFileSync(join(again.path, 'a.txt'), 'utf8'), 'a\n');
  assert.equal(sh(again.path, 'status', '--porcelain'), '');
  assert.equal(existsSync(ran), false);
});
