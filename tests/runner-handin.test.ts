// What the runner does itself with a build that was handed in: it checks it, pushes it and opens
// the pull request. The whole runner against a real Plan desk; GitHub is a stand-in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { isolateGit, sh } from './support/git.ts';
import { starts, until } from './support/runner.ts';
import { world } from './support/world.ts';

isolateGit();

type World = Awaited<ReturnType<typeof world>>;
/** A task whose plan is accepted: its build begins. */
async function toBuild(w: World, title: string): Promise<number> {
  const id = await w.newTask(title);
  await w.settled(id, 'waiting_for_me');
  await w.accept(id);
  return id;
}
const inReview = (w: World, id: number) => until(async () => ((d) => (d.task.status === 'needs_review' ? d : null))(await w.detail(id)), `task #${id} to be in review`, 30_000);
const there = (w: World, branch: string) => sh(w.remote, 'for-each-ref', '--format=%(objectname)', `refs/heads/${branch}`);

test('a build ends with its commit on GitHub and a pull request, and the agent did neither', async (t) => {
  const w = await world(t, { github: true, repo: { test_command: 'test -f README.md' } });
  await w.make().start();
  const id = await toBuild(w, 'Add the file');
  const d = await inReview(w, id);
  const [h] = d.hand_ins;
  const branch = `pm/${id}-add-the-file`;
  assert.equal(there(w, branch), h.commit_sha);
  assert.equal(h.commit_sha, sh(w.worktree(id), 'rev-parse', 'HEAD'));
  assert.deepEqual([h.tests, h.undelivered, d.git!.pr_url], ['passed', null, 'https://github.com/someone/alpha/pull/1']);
  const [pr] = w.gh.opened();
  assert.deepEqual([pr.title, pr.headRefName, pr.base], ['Add the file', branch, 'main']);
  assert.match(pr.body, /Added the file\.[\s\S]*Open the file/);
  assert.equal(d.tests.length, 1, 'the owner has the steps to test');
  assert.deepEqual(w.calls.results, ['verified', 'delivered']);
  assert.deepEqual(w.problems(), []);
});

test("without the gate's marker the runner runs the tests, and what fails goes back to the builder's session", async (t) => {
  const w = await world(t, { github: true, spec: { ignoreSettings: true }, repo: { test_command: 'test -f fixed.txt || { echo "2 tests failed"; exit 1; }' } });
  await w.make().start();
  const id = await toBuild(w, 'Comes back once');
  const d = await inReview(w, id);
  assert.equal(d.hand_ins.length, 2);
  assert.match(d.hand_ins[0].refusal!, /2 tests failed/);
  assert.equal(d.hand_ins[1].tests, 'passed');
  const runs = starts(w.record);
  assert.equal(runs.length, 3, 'the plan, the build and the fix');
  assert.equal(runs[2].sessionId, runs[1].sessionId);
  assert.match(runs[2].args.join(' '), /Your work came back[\s\S]*2 tests failed/);
  assert.deepEqual(w.problems(), []);
});

test('tests that the runner starts itself cannot push the project anywhere either', async (t) => {
  const w = await world(t, { github: true, spec: { ignoreSettings: true }, repo: { test_command: 'if git push origin HEAD:main 2> said.txt; then exit 1; fi; grep -q "The runner pushes" said.txt; ok=$?; rm said.txt; exit $ok' } });
  await w.make().start();
  const id = await toBuild(w, 'Pushes in its tests');
  const d = await inReview(w, id);
  assert.deepEqual([d.hand_ins.length, d.hand_ins[0].tests], [1, 'passed']);
});

test('commits made after the hand-in are checked and delivered too', async (t) => {
  const w = await world(t, { github: true, spec: { commitsLate: true }, repo: { test_command: 'test -f README.md' } });
  await w.make().start();
  const id = await toBuild(w, 'Late');
  const d = await inReview(w, id);
  const head = sh(w.worktree(id), 'rev-parse', 'HEAD');
  assert.equal(sh(w.worktree(id), 'log', '-1', '--format=%s'), 'one more thing');
  assert.equal(d.hand_ins[0].commit_sha, head);
  assert.equal(there(w, `pm/${id}-late`), head);
});

test("what a build changed is held against the remote's default branch, whatever this copy takes that for", async (t) => {
  // The agent's own commit is the default branch here now: then there would be nothing to review.
  const w = await world(t, { github: true, spec: { then: 'git update-ref refs/remotes/origin/main HEAD' } });
  await w.make().start();
  const id = await toBuild(w, 'Moves the mark');
  const [h] = (await inReview(w, id)).hand_ins;
  assert.equal(h.base_sha, sh(w.remote, 'rev-parse', 'main'));
  assert.notEqual(h.base_sha, h.commit_sha);
});

test('a build that changed nothing in the repository goes to the owner without a pull request', async (t) => {
  const w = await world(t, { github: true, spec: { noCommit: true } });
  await w.make().start();
  const id = await toBuild(w, 'Only look');
  const d = await inReview(w, id);
  assert.deepEqual([d.hand_ins[0].undelivered, d.git?.pr_url ?? null, w.gh.opened().length], [null, null, 0]);
});

test('GitHub away: three tries, then the owner has it with the reason, and "Try again" delivers it', async (t) => {
  const w = await world(t, { github: true, deps: { tidyMs: 0 } });
  w.gh.pushes('ERROR: the disk of GitHub is full');
  const runner = w.make();
  await runner.start();
  const id = await toBuild(w, 'Not now');
  const d = await inReview(w, id);
  assert.match(d.hand_ins[0].undelivered!, /disk of GitHub is full|Could not read from remote/);
  assert.equal(w.calls.results.filter((r) => r === 'undelivered').length, 1);
  assert.equal(w.calls.runtime.filter((r) => r.task === id && r.state === 'waiting').length, 1, 'it said once that it tries again');
  // Done, and still only here: the copy stays.
  await w.done(id);
  await runner.sync();
  await runner.sync();
  assert.equal(existsSync(w.worktree(id)), true);
  w.gh.pushes(null);
  assert.equal((await w.api('POST', `/api/tasks/${id}/deliver-again`)).status, 200);
  await until(async () => (await w.detail(id)).hand_ins[0].undelivered === null && (await w.detail(id)).hand_ins[0].next === 'over', 'it to be delivered');
  assert.equal((await w.detail(id)).task.status, 'done');
  assert.equal(w.gh.opened().length, 1);
});
