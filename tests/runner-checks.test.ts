// The checks before a hand-in, as the runner itself does them: when no agent is there to be refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkWork, fetchBase, lastMarker, Refused, type WorkToCheck } from '../runner/checks.ts';
import { safeGitArgs } from '../runner/safeGit.ts';
import { ensureWorktree } from '../runner/worktree.ts';
import { commit, isolateGit, makeRepoWithRemote, pushFromElsewhere, sh, tmp } from './support/git.ts';
import { alive, until } from './support/runner.ts';

isolateGit();

const BRANCH = 'pm/7-add-the-thing';
function world() {
  const { repo, remote } = makeRepoWithRemote();
  const home = tmp('home');
  const worktree = join(home, 'worktrees', 'work', 'task-7');
  mkdirSync(join(home, 'worktrees', 'work'), { recursive: true });
  sh(repo, 'worktree', 'add', '-q', '--no-track', '-b', BRANCH, worktree, 'origin/main');
  const head = commit(worktree, 'thing.txt', 'the thing\n');
  const work: WorkToCheck = { home, repo, worktree, branch: BRANCH, base: 'origin/main', test: null };
  return { repo, remote, home, worktree, head, work };
}

test('what was checked is said: the commit, the base, and whether there were tests', async () => {
  const w = world();
  assert.deepEqual(await checkWork(w.work), { head: w.head, baseHead: sh(w.repo, 'rev-parse', 'origin/main'), tests: 'none' });
  assert.equal((await checkWork({ ...w.work, test: 'test -f thing.txt' })).tests, 'passed');
  await assert.rejects(checkWork({ ...w.work, test: 'echo "2 failed"; exit 1' }), (e: Error) => e instanceof Refused && /2 failed/.test(e.message));
});

test('the tests get what they are given for their environment', async () => {
  const w = world();
  await checkWork({ ...w.work, test: 'test "$PLANDESK_HOOKS" = /h', env: { PLANDESK_HOOKS: '/h' } });
});

test('a stop ends the tests and what they started', async () => {
  const w = world();
  const pid = join(w.home, 'pid');
  const stop = new AbortController();
  const going = checkWork({ ...w.work, test: `sh -c 'echo $$ > "${pid}"; sleep 30'; true`, signal: stop.signal });
  const child = await until(() => (existsSync(pid) && Number(readFileSync(pid, 'utf8'))) || null, 'the tests to start');
  stop.abort();
  await assert.rejects(going, (e: Error) => !(e instanceof Refused) && /stopped/.test(e.message));
  await until(() => !alive(child), 'what the tests started to be stopped', 5000);
});

test("with the runner's own arguments, no program that the repository names is run", async () => {
  const w = world();
  const mark = join(w.home, 'ran');
  sh(w.repo, 'config', 'filter.spy.clean', `sh -c 'touch "${mark}"; cat'`);
  writeFileSync(join(w.repo, '.git', 'info', 'attributes'), '*.txt filter=spy\n');
  sh(w.repo, 'config', 'core.fsmonitor', `touch "${mark}"; false`);
  writeFileSync(join(w.worktree, 'thing.txt'), 'the thing\n');
  await checkWork({ ...w.work, safe: await safeGitArgs(w.worktree) });
  assert.equal(existsSync(mark), false);
});

test('the default branch is what the remote says, whatever the settings here make of it', async () => {
  const { repo, remote } = makeRepoWithRemote();
  const newest = pushFromElsewhere(remote, 'main', 'newer.txt');
  sh(repo, 'config', 'remote.origin.fetch', '+refs/heads/other:refs/remotes/origin/other');
  sh(repo, 'update-ref', 'refs/remotes/origin/main', commit(repo, 'mine.txt', 'mine\n'));
  // Names that git would take first.
  sh(repo, 'branch', 'origin/main', 'HEAD');
  sh(repo, 'tag', 'origin/main', 'HEAD');
  assert.equal(await fetchBase({ home: tmp('home'), repo, worktree: repo, base: 'origin/main' }), newest);
});

test('the marker of the newest run is found', () => {
  const home = tmp('home');
  assert.equal(lastMarker(home, 7), null);
  const logs = join(home, 'logs', 'task-7');
  mkdirSync(logs, { recursive: true });
  const put = (name: string, head: string) => writeFileSync(join(logs, `${name}.gate.json`), JSON.stringify({ head, branch: BRANCH, tests: 'passed', test_command: 'npm test' }));
  put('20261227-101500-123-start-4', 'a');
  put('20261227-111500-123-fix-2', 'b');
  put('20261227-091500-123-start-3', 'c');
  assert.equal(lastMarker(home, 7)!.head, 'b');
  writeFileSync(join(logs, '20261227-121500-123-fix-3.gate.json'), '{ half');
  assert.equal(lastMarker(home, 7)!.head, 'b', 'one that cannot be read says nothing');
});

test('a copy is made again only on the branch that has the work', async () => {
  const { repo } = makeRepoWithRemote();
  const home = tmp('home');
  const req = { home, project: 'work', repoPath: repo, taskId: 7, title: 'Add the thing', recordedBranch: BRANCH, hasWork: true, onlyWithWork: true };
  await assert.rejects(ensureWorktree(req), /pm\/7-add-the-thing, is not in the repository/);
  assert.equal(sh(repo, 'branch', '--list', 'pm/*'), '', 'no empty branch in its place');
  sh(repo, 'branch', BRANCH);
  assert.equal((await ensureWorktree(req)).branch, BRANCH);
});
