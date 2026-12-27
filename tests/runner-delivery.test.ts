// How work is handed in and tidied up: the gate inside a real run, builds that wait for another
// task's pull request, and the worktrees of finished tasks. GitHub is a stand-in `gh`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { prState, removeIfFinished } from '../runner/worktree.ts';
import { fakeGh } from './support/fake-gh.ts';
import { isolateGit, sh, tmp } from './support/git.ts';
import { starts, until } from './support/runner.ts';
import { world } from './support/world.ts';

isolateGit();

const PR_A = 'https://github.com/someone/alpha/pull/41';

test('a build goes through the gate: its marker is written, and nothing is said about it', async (t) => {
  const w = await world(t, { repo: { test_command: 'test -f README.md' } });
  await w.make().start();
  const id = await w.newTask('Through the gate');
  await w.settled(id, 'waiting_for_me');
  await w.accept(id);
  await w.settled(id, 'needs_review');
  const logs = readdirSync(join(w.home, 'logs', `task-${id}`));
  const markers = logs.filter((f) => f.endsWith('.gate.json'));
  assert.equal(markers.length, 1, logs.join(', '));
  assert.match(markers[0], /-start-\d+\.gate\.json$/);
  // Every run has its settings file: the gate is attached to planning runs too.
  assert.equal(logs.filter((f) => f.endsWith('.settings.json')).length, starts(w.record).length);
  for (const run of starts(w.record)) assert.ok(run.args.includes('--settings'), run.args.join(' '));
  assert.deepEqual(w.problems(), []);
});

test('the gate keeps a build whose tests fail out of review', async (t) => {
  const w = await world(t, { repo: { test_command: 'echo "2 tests failed"; exit 1' }, deps: { maxAttempts: 2 } });
  await w.make().start();
  const id = await w.newTask('Fails its tests');
  await w.settled(id, 'waiting_for_me');
  await w.accept(id);
  const d = await w.settled(id, 'in_progress', 'gave_up');
  assert.equal(d.task.status, 'in_progress', 'the build began, and was never handed in');
  assert.equal(readdirSync(join(w.home, 'logs', `task-${id}`)).filter((f) => f.endsWith('.gate.json')).length, 0);
});

test("with an older Plan desk, a task that reaches review without the gate's marker files a Problem", async (t) => {
  // The CLI ignores a settings file it finds invalid, and says nothing: the hand-in goes through unchecked.
  const w = await world(t, { olderServer: true, spec: { ignoreSettings: true } });
  await w.make().start();
  const id = await w.newTask('Unchecked');
  await w.settled(id, 'waiting_for_me');
  assert.deepEqual(w.problems(), [], 'a plan needs no check');
  await w.accept(id);
  await w.settled(id, 'needs_review');
  const problems = await until(() => (w.problems().length ? w.problems() : null), 'the Problem');
  assert.equal(problems.length, 1);
  assert.equal(problems[0].level, 'warning');
  assert.equal(problems[0].source, 'runner');
  assert.match(problems[0].title, new RegExp(`Task #${id} "Unchecked" was handed in without the runner's check`));
  assert.equal(problems[0].where, `task #${id} (alpha)`);
});

test("a build waits while the awaited task's pull request is open, and starts once it is merged", async (t) => {
  const gh = fakeGh(tmp('gh'));
  const w = await world(t, { spec: { prUrl: PR_A }, deps: { gh: gh.command, prCheckMs: 0 } });
  const runner = w.make();
  await runner.start();
  const a = await w.newTask('First');
  const b = await w.newTask('Second, on top of the first');
  await w.settled(a, 'waiting_for_me');
  await w.settled(b, 'waiting_for_me');
  assert.equal((await w.api('PUT', `/api/tasks/${b}/hold`, { waits_for: [a] })).status, 200);

  // The first is built and handed in with a pull request; the second's plan is accepted, on hold.
  await w.accept(a);
  await w.settled(a, 'needs_review');
  await w.accept(b);
  gh.set(PR_A, 'OPEN');
  const before = starts(w.record).length;

  // The owner marks the first done before merging it: Plan desk's hold is over, GitHub's is not.
  await w.done(a);
  const held = await w.settled(b, 'plan_accepted', 'waiting');
  assert.equal(held.runtime!.detail, `Waits for the pull request of task #${a} to be merged: ${PR_A}`);
  await runner.sync();
  await runner.sync();
  assert.equal(starts(w.record).length, before, 'nothing was started');
  assert.equal(w.calls.runtime.filter((r) => r.task === b && r.state === 'waiting').length, 1, 'said once, not at every look');
  assert.deepEqual(runner.status().skipped, [{ task_id: b, reason: `Waits for the pull request of task #${a} to be merged: ${PR_A}` }]);
  assert.ok(gh.calls().some((c) => c[0] === 'pr' && c[1] === 'view' && c[2] === PR_A));

  // Closed without a merge is not merged.
  gh.set(PR_A, 'CLOSED');
  await runner.sync();
  await until(async () => /was closed without a merge/.test((await w.detail(b)).runtime!.detail), 'the reason to follow GitHub');
  assert.equal(starts(w.record).length, before);

  gh.set(PR_A, 'MERGED');
  await runner.sync();
  await w.settled(b, 'needs_review');
  assert.equal(starts(w.record).length, before + 1);
});

test('GitHub that cannot be asked holds a build back, and says why', async (t) => {
  const gh = fakeGh(tmp('gh'));
  const w = await world(t, { spec: { prUrl: PR_A }, deps: { gh: gh.command, prCheckMs: 0 } });
  const runner = w.make();
  await runner.start();
  const a = await w.newTask('First');
  const b = await w.newTask('Second');
  await w.settled(a, 'waiting_for_me');
  await w.settled(b, 'waiting_for_me');
  await w.api('PUT', `/api/tasks/${b}/hold`, { waits_for: [a] });
  await w.accept(a);
  await w.settled(a, 'needs_review');
  await w.accept(b);
  // gh knows nothing of the pull request (signed out, no network, a wrong address).
  await w.done(a);
  const held = await w.settled(b, 'plan_accepted', 'waiting');
  assert.match(held.runtime!.detail, new RegExp(`GitHub could not be asked whether the pull request of task #${a} is merged`));
});

test('a waited-for task without a pull request is not checked', async (t) => {
  const gh = fakeGh(tmp('gh'));
  // No prUrl: the first task is handed in on a branch.
  const w = await world(t, { deps: { gh: gh.command, prCheckMs: 0 } });
  await w.make().start();
  const a = await w.newTask('First');
  const b = await w.newTask('Second');
  await w.settled(a, 'waiting_for_me');
  await w.settled(b, 'waiting_for_me');
  await w.api('PUT', `/api/tasks/${b}/hold`, { waits_for: [a] });
  await w.accept(a);
  await w.settled(a, 'needs_review');
  await w.accept(b);
  await w.done(a);
  await w.settled(b, 'needs_review');
  assert.deepEqual(gh.calls().filter((c) => c[0] === 'pr'), [], 'GitHub was not asked');
});

test('prState reads what gh says', async () => {
  const gh = fakeGh(tmp('gh'));
  gh.set('https://github.com/o/r/pull/1', 'MERGED');
  gh.set('https://github.com/o/r/pull/2', 'CLOSED');
  gh.set('https://github.com/o/r/pull/3', 'OPEN');
  assert.equal(await prState('https://github.com/o/r/pull/1', gh.command), 'merged');
  assert.equal(await prState('https://github.com/o/r/pull/2', gh.command), 'closed');
  assert.equal(await prState('https://github.com/o/r/pull/3', gh.command), 'open');
  assert.equal(await prState('https://github.com/o/r/pull/4', gh.command), 'unknown');
  assert.equal(await prState('https://github.com/o/r/pull/1', join(tmp('none'), 'gh')), 'unknown', 'no gh on this Mac');
  assert.deepEqual(gh.calls()[0], ['pr', 'view', 'https://github.com/o/r/pull/1', '--json', 'state']);
});

test("a finished task's clean worktree is removed once its pull request is merged; a dirty one stays; its branch always stays", async (t) => {
  const gh = fakeGh(tmp('gh'));
  const w = await world(t, { spec: { prUrl: PR_A }, deps: { gh: gh.command, prCheckMs: 0, tidyMs: 0 } });
  const runner = w.make();
  await runner.start();
  const clean = await w.newTask('Tidy');
  const dirty = await w.newTask('Left something');
  const open = await w.newTask('Still in review');
  for (const id of [clean, dirty, open]) await w.settled(id, 'waiting_for_me');
  for (const id of [clean, dirty, open]) await w.accept(id);
  for (const id of [clean, dirty, open]) await w.settled(id, 'needs_review');
  const branches = () => sh(w.repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/pm/').split('\n').sort();
  const all = branches();
  assert.equal(all.length, 3);

  // Done in Plan desk, the pull request still open: the worktree stays (the review may want a fix).
  gh.set(PR_A, 'OPEN');
  await w.done(clean);
  await w.done(dirty);
  await runner.sync();
  await runner.sync();
  assert.equal(existsSync(w.worktree(clean)), true);

  writeFileSync(join(w.worktree(dirty), 'notes.txt'), 'something nobody committed\n');
  gh.set(PR_A, 'MERGED');
  await runner.sync();
  await until(() => !existsSync(w.worktree(clean)), 'the clean worktree to be removed');
  await runner.sync();
  assert.equal(existsSync(w.worktree(dirty)), true, 'uncommitted work is never thrown away');
  assert.equal(existsSync(w.worktree(open)), true, 'a task in review keeps its worktree');
  assert.deepEqual(branches(), all, 'no branch is deleted');
  assert.doesNotMatch(sh(w.repo, 'worktree', 'list'), new RegExp(`task-${clean}\\b`));
});

test('removeIfFinished: only a done or closed task, only a clean worktree, never by force', async (t) => {
  const gh = fakeGh(tmp('gh'));
  const w = await world(t);
  await w.make().start();
  const id = await w.newTask('One');
  await w.settled(id, 'waiting_for_me');
  const req = { home: w.home, project: 'alpha', repoPath: w.repo, taskId: id, prUrl: null, gh: gh.command };
  assert.equal(existsSync(w.worktree(id)), true);
  assert.equal(await removeIfFinished({ ...req, status: 'waiting_for_me' }), false);
  assert.equal(await removeIfFinished({ ...req, status: 'needs_review' }), false);
  assert.equal(await removeIfFinished({ ...req, status: 'done', prUrl: PR_A }), false, 'GitHub knows nothing of the pull request');
  writeFileSync(join(w.worktree(id), 'left.txt'), 'x\n');
  assert.equal(await removeIfFinished({ ...req, status: 'closed' }), false);
  assert.equal(existsSync(w.worktree(id)), true);
  sh(w.worktree(id), 'clean', '-fdq');
  // Closed, with no pull request: the work (if any) is on the branch, which stays.
  assert.equal(await removeIfFinished({ ...req, status: 'closed' }), true);
  assert.equal(existsSync(w.worktree(id)), false);
  assert.equal(await removeIfFinished({ ...req, status: 'closed' }), false, 'nothing left to remove');
  assert.match(sh(w.repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/pm/'), new RegExp(`^pm/${id}-one$`));
});
