// The review of a finished build, on the Mac: what keeps it waiting, and what cuts it short.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ServerError } from '../runner/client.ts';
import { commit, isolateGit } from './support/git.ts';
import { back, inReview, isReview, kinds, passed, toBuild, type World } from './support/review.ts';
import { alive, starts, until } from './support/runner.ts';
import { world } from './support/world.ts';

isolateGit();

const waits = (w: World, id: number, what: RegExp) => until(async () => ((d) => (d.runtime?.state === 'waiting' && what.test(d.runtime.detail) ? d : null))(await w.detail(id)), `the task to say ${what}`);

test('no account can review: the task says why, a commit made meanwhile is checked too, and it goes on after', async (t) => {
  const w = await world(t, { github: true, reviews: [passed] });
  const first = w.make();
  await first.start();
  const id = await w.newTask('Wait for it');
  await w.settled(id, 'waiting_for_me');
  // From the review on, both are at their limit.
  const until2 = Math.floor(Date.now() / 1000) + 7200;
  await w.accept(id);
  await until(async () => (await w.detail(id)).hand_ins.length === 1, 'the hand-in');
  for (const name of ['claude', 'claude2']) first.limits.note(name, until2 * 1000);
  const d = await waits(w, id, /usage limit/);
  assert.equal(d.hand_ins[0].next, 'review');
  await first.stop();
  const mine = commit(w.worktree(id), 'mine.txt', 'by hand\n');
  await w.make().start();
  const done = await inReview(w, id);
  assert.equal(done.hand_ins[0].commit_sha, mine);
  assert.equal(done.hand_ins[0].mark, 'reviewed');
  assert.deepEqual(kinds(w), ['work', 'work', 'review']);
});

test('a message, or "Show it to me now", ends the review that runs', async (t) => {
  const w = await world(t, { github: true, reviews: [{ wait: true }, { wait: true }, passed] });
  await w.make().start();
  const id = await toBuild(w, 'Changed my mind');
  const running = (n: number) => until(() => starts(w.record).filter(isReview)[n - 1]?.pid, `review ${n} to run`);
  let pid = await running(1);
  await w.api('POST', `/api/tasks/${id}/comments`, { body: 'One more thing' });
  const preview = (await w.api('GET', `/api/tasks/${id}/preview?kind=note`)).data;
  await w.api('POST', `/api/tasks/${id}/send`, { kind: 'note', hash: preview.hash });
  await until(() => !alive(pid), 'the review to end', 5000);
  pid = await running(2);
  assert.deepEqual(kinds(w), ['work', 'work', 'review', 'work', 'review'], 'the builder read it first');
  assert.equal((await w.api('POST', `/api/tasks/${id}/show-now`, {})).status, 200);
  await until(() => !alive(pid), 'the review to end', 5000);
  const d = await until(async () => ((x) => (x.git?.pr_url ? x : null))(await w.detail(id)), 'the delivery');
  assert.deepEqual([d.task.status, d.hand_ins.at(-1)!.mark], ['needs_review', 'not_reviewed']);
  assert.equal(starts(w.record).filter(isReview).length, 2);
});

test('a runner that is stopped in the middle of a review starts it again, and that costs no try', async (t) => {
  const w = await world(t, { github: true, reviews: [{ wait: true, do: 'echo half > half.txt' }, passed] });
  const first = w.make();
  await first.start();
  const id = await toBuild(w, 'Cut');
  await until(() => starts(w.record).some(isReview) && existsSync(join(w.worktree(id), 'half.txt')), 'the review to run');
  await first.stop();
  assert.equal(existsSync(join(w.worktree(id), 'half.txt')), false);
  await w.make().start();
  const d = await inReview(w, id);
  assert.equal(d.hand_ins[0].mark, 'reviewed');
  assert.deepEqual(kinds(w), ['work', 'work', 'review', 'review']);
});

test('Plan desk away when the verdict is there: it is told later, and nobody reviews twice', async (t) => {
  const w = await world(t, { github: true, reviews: [passed] });
  let refusals = 2;
  const { handInResult } = w.client;
  w.client.handInResult = (taskId, handInId, body) => (body.result === 'reviewed' && refusals-- > 0 ? Promise.reject(new ServerError(502, 'bad_gateway', 'Bad gateway')) : handInResult(taskId, handInId, body));
  await w.make({ syncMs: 200 }).start();
  const id = await toBuild(w, 'Patience');
  const d = await inReview(w, id);
  assert.equal(d.hand_ins[0].mark, 'reviewed');
  assert.deepEqual(kinds(w), ['work', 'work', 'review']);
});

test('a task that is closed, or set to run by hand, while the reviewer finishes it: that run ends', async (t) => {
  const w = await world(t, { github: true, reviews: [back('One.'), back('Two.')] });
  const modeFile = w.modeFile;
  for (const [how, act] of [
    ['closed', (id: number) => w.api('POST', `/api/tasks/${id}/close`, {})],
    ['by hand', (id: number) => w.api('PUT', `/api/tasks/${id}/execution`, { agent_profile: 'manual', model: null, effort_level: null })],
  ] as const) {
    writeFileSync(modeFile, 'work');
    writeFileSync(join(w.bin, 'reviews.json.count'), '0');
    if (how === 'closed') await w.make().start();
    const id = await toBuild(w, `Given up ${how}`);
    await until(async () => (await w.detail(id)).hand_ins.length === 2, 'the second hand-in');
    writeFileSync(modeFile, 'hang');
    const pid = await until(() => starts(w.record).find((s) => /Finish this task/.test(s.args[1]) && s.cwd.endsWith(`task-${id}`))?.pid, 'the finishing to begin');
    assert.ok((await act(id)).status < 300);
    await until(() => !alive(pid), `the run to end (${how})`, 5000);
  }
});

test('one answer that Plan desk does not take holds up no other task', async (t) => {
  const w = await world(t, { github: true, reviews: [passed] });
  const { handInResult } = w.client;
  let refused = 0;
  w.client.handInResult = (taskId, handInId, body) => (body.result === 'reviewed' ? (refused++, Promise.reject(new ServerError(500, 'error', 'Something went wrong.'))) : handInResult(taskId, handInId, body));
  await w.make({ syncMs: 100 }).start();
  const id = await toBuild(w, 'Patience');
  await until(() => refused > 0, 'the verdict to be refused');
  const other = await w.newTask('Another one');
  await w.settled(other, 'waiting_for_me');
  assert.equal(kinds(w).filter((k) => k === 'review').length, 1, 'the verdict is kept, and said again');
  assert.equal((await w.detail(id)).task.status, 'in_progress');
  await until(() => w.problems().some((p) => p.title.includes(`#${id}`)), 'somebody to be told');
});

test('an answer that is too large for Plan desk counts as a try that failed', async (t) => {
  const w = await world(t, { github: true, reviews: [passed, passed, passed] });
  const { handInResult } = w.client;
  w.client.handInResult = (taskId, handInId, body) => (body.result === 'reviewed' ? Promise.reject(new ServerError(413, 'too_large', 'The request is too large.')) : handInResult(taskId, handInId, body));
  await w.make().start();
  const d = await inReview(w, await toBuild(w, 'Too long'));
  assert.equal(d.hand_ins[0].mark, 'not_reviewed');
  assert.match(d.hand_ins[0].mark_reason!, /too large/);
});
