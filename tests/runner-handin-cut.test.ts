// What the runner does itself with a build that was handed in: what cuts it
// short, and what must wait for it. The whole runner against a real Plan desk; GitHub is a stand-in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { saveConfig } from '../runner/config.ts';
import { commit, isolateGit, pushFromElsewhere, sh, tmp } from './support/git.ts';
import { alive, starts, until } from './support/runner.ts';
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

test('a runner that ends between the hand-in and the delivery delivers when it is back, once', async (t) => {
  const w = await world(t, { github: true, deps: { choreRetryMs: [60_000, 60_000] } });
  w.gh.offline(true);
  const first = w.make();
  await first.start();
  const id = await toBuild(w, 'Cut');
  await until(async () => (await w.detail(id)).hand_ins[0]?.next === 'deliver' && w.gh.calls().some((c) => c[1] === 'list'), 'the push to be over');
  await first.stop();
  assert.equal((await w.detail(id)).task.status, 'in_progress');
  w.gh.offline(false);
  await w.make().start();
  const d = await inReview(w, id);
  assert.equal(d.hand_ins.length, 1);
  assert.equal(w.gh.opened().length, 1);
  assert.equal(starts(w.record).length, 2, 'no agent was started for it');
});

test("a message during the runner's own test run stops that run before the agent starts", async (t) => {
  const out = tmp('out');
  const w = await world(t, { github: true, spec: { ignoreSettings: true }, repo: { test_command: `if [ -f '${out}/go' ]; then exit 0; fi; echo $$ >> '${out}/pids'; sleep 30` } });
  await w.make().start();
  const id = await toBuild(w, 'Changed their mind');
  const pid = await until(() => existsSync(join(out, 'pids')) && Number(readFileSync(join(out, 'pids'), 'utf8').trim()), 'the tests to run');
  const before = starts(w.record).length;
  writeFileSync(join(out, 'go'), '');
  await w.api('POST', `/api/tasks/${id}/comments`, { body: 'One more thing' });
  const preview = (await w.api('GET', `/api/tasks/${id}/preview?kind=note`)).data;
  assert.equal((await w.api('POST', `/api/tasks/${id}/send`, { kind: 'note', hash: preview.hash })).status, 200);
  await until(() => !alive(Number(pid)), 'the tests to be stopped', 5000);
  await until(() => starts(w.record).length > before, 'the agent to read it');
  assert.equal(readFileSync(join(out, 'pids'), 'utf8').trim().split('\n').length, 1);
  assert.deepEqual(w.calls.results, [], 'nothing was said of the hand-in that is out of date');
});

test('what the runner does itself takes no place of an agent', async (t) => {
  const out = tmp('out');
  const w = await world(t, { github: true, spec: { ignoreSettings: true }, repo: { test_command: `while [ ! -f '${out}/go' ]; do sleep 0.1; done` } });
  w.config.max_active_tasks = 1;
  saveConfig(w.home, w.config);
  await w.make().start();
  const a = await toBuild(w, 'First');
  await until(async () => (await w.detail(a)).hand_ins.length === 1, 'the first to be handed in');
  const b = await w.newTask('Second');
  await w.settled(b, 'waiting_for_me');
  assert.equal((await w.detail(a)).task.status, 'in_progress');
  writeFileSync(join(out, 'go'), '');
  await inReview(w, a);
});

test('the default branch moved on after the check: brought up to date and tested, then pushed', async (t) => {
  const w = await world(t, { github: true, repo: { test_command: 'test -f README.md' } });
  w.gh.pushes('ERROR: not now');
  const runner = w.make({ choreRetryMs: [60_000, 60_000] });
  await runner.start();
  const id = await toBuild(w, 'Behind');
  await until(async () => (await w.detail(id)).runtime?.state === 'waiting', 'the first try to fail');
  await runner.stop();
  w.gh.pushes(null);
  pushFromElsewhere(w.remote, 'main', 'elsewhere.txt');
  await w.make().start();
  const d = await inReview(w, id);
  assert.equal(d.hand_ins[0].rebased, true);
  assert.equal(there(w, `pm/${id}-behind`), d.hand_ins[0].commit_sha);
  assert.ok(existsSync(join(w.worktree(id), 'elsewhere.txt')));
  assert.notEqual(d.runtime?.state, 'waiting', 'it does not say any more that it waits');
});

test('a commit added between the check and the delivery is checked before it is delivered', async (t) => {
  const w = await world(t, { github: true, repo: { test_command: 'test ! -f broken.txt' } });
  w.gh.pushes('ERROR: not now');
  const runner = w.make({ choreRetryMs: [60_000, 60_000] });
  await runner.start();
  const id = await toBuild(w, 'Added to');
  await until(async () => (await w.detail(id)).runtime?.state === 'waiting', 'the first try to fail');
  await runner.stop();
  w.gh.pushes(null);
  const added = commit(w.worktree(id), 'more.txt', 'more\n');
  await w.make().start();
  const d = await inReview(w, id);
  assert.equal(d.hand_ins[0].commit_sha, added);
  assert.equal(there(w, `pm/${id}-added-to`), added);
  assert.deepEqual(w.calls.results, ['verified', 'changed', 'verified', 'delivered']);
});

test('a build on top of work that is not on GitHub yet waits for it', async (t) => {
  const w = await world(t, { github: true });
  w.gh.pushes('ERROR: not now');
  const runner = w.make();
  await runner.start();
  const a = await toBuild(w, 'First');
  await inReview(w, a);
  const b = await w.newTask('Second');
  await w.settled(b, 'waiting_for_me');
  await w.api('PUT', `/api/tasks/${b}/hold`, { waits_for: [a] });
  await w.accept(b);
  await w.done(a);
  const held = await w.settled(b, 'plan_accepted', 'waiting');
  assert.match(held.runtime!.detail, new RegExp(`Task #${a}.*not on GitHub`));
});
