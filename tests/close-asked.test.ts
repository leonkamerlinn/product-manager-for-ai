// An agent in a chat closes tasks because the owner asked it to there: what becomes of each, what is
// left to the owner, and that all of it can be taken back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { createDomain, DomainError } from '../server/domain/tasks.ts';

const RUNNER = 'runner-mini-01';
function setup() {
  const d = createDomain(openDb(':memory:'), { uploadsDir: mkdtempSync(join(tmpdir(), 'pm-close-')) });
  d.registerProject('demo');
  const queued = (title: string) => d.createTask({ project: 'demo', kind: 'feature', title, body: '', released: true }).id;
  const planned = (title: string) => {
    const id = queued(title);
    d.claimTask(id);
    d.submitPlan(id, { plan: 'the plan' });
    return id;
  };
  const inReview = (title: string) => {
    const id = planned(title);
    d.sendMessage(id, 'accept', d.previewMessage(id, 'accept').hash);
    d.startImplementation(id);
    d.submitForReview(id, 'Built.', {}, [{ action: 'Open it', expected: 'It works' }]);
    return id;
  };
  const statusOf = (id: number) => d.getTaskDetail(id).task.status;
  return { d, queued, planned, inReview, statusOf };
}

test('one that waits for the review is done; anything else is closed, with the reason', () => {
  const { d, queued, planned, inReview, statusOf } = setup();
  const [built, outside, old] = [inReview('Cart date'), queued('Free up the disk'), planned('Old idea')];
  const said = d.closeAsked([
    { id: built, finished: true, why: ' It is merged and live. ' },
    { id: outside, finished: true, why: 'The disk has 60 GB free.' },
    { id: old, finished: false, why: 'The page it is about is gone.' },
  ]);
  assert.deepEqual(said, [
    { id: built, title: 'Cart date', project: 'demo', why: 'It is merged and live.', status: 'done', refused: null, waiting: [] },
    { id: outside, title: 'Free up the disk', project: 'demo', why: 'The disk has 60 GB free.', status: 'closed', refused: null, waiting: [] },
    { id: old, title: 'Old idea', project: 'demo', why: 'The page it is about is gone.', status: 'closed', refused: null, waiting: [] },
  ]);
  assert.deepEqual([built, outside, old].map(statusOf), ['done', 'closed', 'closed']);
  assert.equal(d.getTaskDetail(old).closed!.reason, 'The page it is about is gone.');

  // Who did it, and why, stays on the task, and is nothing new to read.
  const { progress, notes_seen_id } = d.getTaskDetail(built);
  assert.equal(progress.at(-1)!.text, 'Claude marked this done in a chat, because you asked it to: It is merged and live.');
  assert.equal(notes_seen_id, progress.at(-1)!.id);
  assert.match(d.getTaskDetail(old).progress.at(-1)!.text, /^Claude closed this in a chat, because you asked it to: /);

  for (const id of [built, outside, old]) d.reopenTask(id);
  assert.deepEqual([built, outside, old].map(statusOf), ['needs_review', 'draft', 'waiting_for_me'], 'each goes back to where it was');
});

test('built, and not wanted: that is closed, not done', () => {
  const { d, inReview, statusOf } = setup();
  const id = inReview('Cart date');
  d.closeAsked([{ id, finished: false, why: 'We sell nothing any more.' }]);
  assert.equal(statusOf(id), 'closed');
});

test('a note of Claude that the owner has not read stays unread', () => {
  const { d, queued } = setup();
  const id = queued('Old idea');
  const note = d.claudeAddNote(id, 'Read this.');
  d.closeAsked([{ id, finished: false, why: 'Gone.' }]);
  assert.ok(d.getTaskDetail(id).notes_seen_id < note.id);
});

test('what the owner would be asked about first is left to them, and the others are closed all the same', () => {
  const { d, queued, planned, inReview, statusOf } = setup();
  const [unsent, failed, checking, running, over, own, fine] = [planned('Unsent'), inReview('Failed'), inReview('Checking'), queued('Running'), queued('Over'), d.createTask({ project: 'demo', kind: 'issue', title: 'My own secret draft', body: '' }).id, queued('Fine')];
  d.addComment(unsent, 'Wait.');
  const step = d.getTaskDetail(failed).tests[0];
  d.saveTestResult(step.id, { outcome: 'fail', note: '' });
  d.saveTestResult(d.getTaskDetail(checking).tests[0].id, { outcome: 'pass' });
  d.sendMessage(checking, 'check', d.previewMessage(checking, 'check').hash);
  d.runnerHello({ id: RUNNER, host: 'mac', version: '0.1.0', projects: [{ name: 'demo', deliver: 'pr' }], drivers: [], max_active_tasks: 2, running: 0, paused: false });
  d.setRuntime(running, { runner_id: RUNNER, state: 'running', item_key: 'claim' });
  d.closeTask(over);
  const said = d.closeAsked([...[unsent, failed, checking, running, over, own, 999, fine].map((id) => ({ id, finished: true, why: 'Done.' }))]);
  assert.deepEqual(
    said.map((t) => [t.title, t.status, t.refused]),
    [
      ['Unsent', null, "You have 1 comment you haven't sent."],
      ['Failed', null, "1 step has results you haven't sent (failures, skips, notes or screenshots)."],
      ['Checking', null, "Claude hasn't answered your last check yet."],
      ['Running', null, 'An agent is working on it. Stop it first.'],
      ['Over', null, 'It is closed already.'],
      ['', null, `Task ${own} has not been released to Claude yet.`],
      ['', null, said[6].refused],
      ['Fine', 'closed', null],
    ],
  );
  assert.match(said[6].refused!, /999/);
  assert.deepEqual([unsent, failed, checking, running].map(statusOf), ['waiting_for_me', 'needs_review', 'needs_review', 'draft']);
});

test('a task that waits for a closed one is named: it would wait for ever', () => {
  const { d, queued, inReview } = setup();
  const [first, built, next] = [queued('First'), inReview('Built'), queued('Next')];
  d.setHold(next, { not_before: null, waits_for: [first, built] });
  const said = d.closeAsked([{ id: first, finished: false, why: 'Gone.' }, { id: built, finished: true, why: 'Live.' }]);
  assert.deepEqual(said.map((t) => t.waiting), [[next], []], 'one that is done holds nothing up');
});

test('each task once, and nothing happens to any when the call is wrong', () => {
  const { d, queued, statusOf } = setup();
  const id = queued('Old idea');
  for (const bad of [null, [], [{ id, finished: true }], [{ id, finished: 'yes', why: 'x' }], [{ id, finished: true, why: ' ' }], [{ id: '1', finished: true, why: 'x' }], [{ id, finished: false, why: 'x' }, { id: 0, finished: true, why: 'x' }], Array.from({ length: 51 }, () => ({ id, finished: true, why: 'x' }))]) {
    assert.throws(() => d.closeAsked(bad), (e: unknown) => e instanceof DomainError && e.code === 'invalid_input', JSON.stringify(bad)?.slice(0, 80));
  }
  assert.equal(statusOf(id), 'draft');
  assert.equal(d.closeAsked([{ id, finished: false, why: 'x' }, { id, finished: true, why: 'y' }]).length, 1);
});
