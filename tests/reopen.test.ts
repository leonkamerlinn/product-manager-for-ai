// Reopening: a done task goes back to the user's review, a closed one to where it was.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { createDomain, DomainError } from '../server/domain/tasks.ts';

function setup() {
  const db = openDb(':memory:');
  const d = createDomain(db, { uploadsDir: mkdtempSync(join(tmpdir(), 'pm-reopen-')) });
  d.registerProject('demo');
  return { d, db };
}

type D = ReturnType<typeof setup>['d'];

function errorCode(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    if (e instanceof DomainError) return e.code;
    throw e;
  }
  return undefined;
}

const queued = (d: D) => d.createTask({ project: 'demo', kind: 'issue', title: 'Fix login', body: '', released: true });

function waiting(d: D) {
  const t = queued(d);
  d.claimTask(t.id);
  d.submitPlan(t.id, { plan: '1. Fix it' });
  return t;
}

function accepted(d: D, autoDone = false) {
  const t = waiting(d);
  d.sendMessage(t.id, 'accept', d.previewMessage(t.id, 'accept').hash, { autoDone });
  return t;
}

function inProgress(d: D, autoDone = false) {
  const t = accepted(d, autoDone);
  d.startImplementation(t.id);
  return t;
}

function inReview(d: D) {
  const t = inProgress(d);
  d.submitForReview(t.id, 'Fixed.');
  return t;
}

test('a done task reopens to your review, and can be marked done again', () => {
  const { d } = setup();
  const t = inReview(d);
  d.markDone(t.id);
  assert.equal(d.reopenTask(t.id).status, 'needs_review');
  assert.deepEqual(d.getTaskDetail(t.id).reopened?.from, 'done');
  assert.equal(d.listProjects().find((p) => p.name === 'demo')!.needs_you, 1, 'it needs you again');
  assert.equal(d.markDone(t.id).status, 'done');
});

test('after reopening a done task you can tell Claude what is wrong', () => {
  const { d } = setup();
  const t = inReview(d);
  d.markDone(t.id);
  d.reopenTask(t.id);
  d.addComment(t.id, 'It broke again on Safari.');
  d.sendMessage(t.id, 'review_changes', d.previewMessage(t.id, 'review_changes').hash);
  assert.equal(d.getTaskDetail(t.id).task.status, 'planning');
  assert.match(d.claudeGetTask(t.id).text, /It broke again on Safari\./);
});

test('reopening a task Claude marked done takes back the permission to do that', () => {
  const { d } = setup();
  const t = inProgress(d, true);
  assert.equal(d.submitForReview(t.id, 'Fixed.').status, 'done', 'Claude finished it, as allowed');
  d.reopenTask(t.id);
  assert.equal(d.getTaskDetail(t.id).auto_done, null);
});

test('a closed task reopens to the status it had', () => {
  const cases: [string, (d: D) => { id: number }][] = [
    ['draft', queued],
    ['planning', (d) => { const t = queued(d); d.claimTask(t.id); return t; }],
    ['waiting_for_me', waiting],
    ['plan_accepted', accepted],
    ['in_progress', inProgress],
    ['needs_review', inReview],
  ];
  for (const [status, make] of cases) {
    const { d } = setup();
    const t = make(d);
    assert.equal(d.getTaskDetail(t.id).task.status, status);
    d.closeTask(t.id, 'Not now');
    const back = d.reopenTask(t.id);
    assert.equal(back.status, status, `closed while ${status}`);
    const detail = d.getTaskDetail(t.id);
    assert.equal(detail.closed, null, 'the close and its reason are gone');
    assert.equal(detail.reopened?.from, 'closed');
  }
});

test('a plan that waited for you when the task was closed waits again', () => {
  const { d } = setup();
  const t = waiting(d);
  d.closeTask(t.id);
  assert.equal(d.getTaskDetail(t.id).revisions.at(-1)!.state, 'superseded');
  d.reopenTask(t.id);
  assert.equal(d.getTaskDetail(t.id).revisions.at(-1)!.state, 'open');
  d.sendMessage(t.id, 'accept', d.previewMessage(t.id, 'accept').hash);
  assert.equal(d.getTaskDetail(t.id).task.status, 'plan_accepted');
});

test('Claude is refused on a closed task and works on it again once it is reopened', () => {
  const { d } = setup();
  const t = queued(d);
  d.claimTask(t.id);
  d.closeTask(t.id);
  assert.equal(errorCode(() => d.submitPlan(t.id, { plan: 'p' })), 'invalid_state');
  d.reopenTask(t.id);
  assert.equal(d.submitPlan(t.id, { plan: 'p' }).number, 1);
});

test('Claude is told the task was reopened', () => {
  const { d } = setup();
  const t = queued(d);
  d.claimTask(t.id);
  d.closeTask(t.id, 'Not now');
  assert.match(d.claudeGetTask(t.id).text, /Closed by the user: Not now/);
  d.reopenTask(t.id);
  const text = d.claudeGetTask(t.id).text;
  assert.doesNotMatch(text, /Closed by the user/);
  assert.match(text, /The user reopened this task \(it was closed\).*You may work on it again\./);
});

test('Claude waits for your message after a done task is reopened, and not once it came', () => {
  const { d } = setup();
  const t = inReview(d);
  d.markDone(t.id);
  d.reopenTask(t.id);
  assert.match(d.claudeGetTask(t.id).text, /The user reopened this task \(it was done\).*wait for their message/);
  d.addComment(t.id, 'It broke again.');
  d.sendMessage(t.id, 'review_changes', d.previewMessage(t.id, 'review_changes').hash);
  const text = d.claudeGetTask(t.id).text;
  assert.match(text, /The user reopened this task \(it was done\)/);
  assert.doesNotMatch(text, /wait for their message/);
});

test('a task closed before the status was kept reopens to what its plan says', () => {
  const forget = (db: ReturnType<typeof setup>['db'], id: number) => db.prepare('DELETE FROM task_closed_from WHERE task_id = ?').run(id);
  {
    const { d, db } = setup();
    const t = queued(d);
    d.claimTask(t.id);
    d.closeTask(t.id);
    forget(db, t.id);
    assert.equal(d.reopenTask(t.id).status, 'draft', 'no plan yet: queued for Claude again');
  }
  {
    const { d, db } = setup();
    const t = waiting(d);
    d.closeTask(t.id);
    forget(db, t.id);
    assert.equal(d.reopenTask(t.id).status, 'waiting_for_me', 'its plan was waiting for you');
    assert.equal(d.getTaskDetail(t.id).revisions.at(-1)!.state, 'open');
  }
  {
    const { d, db } = setup();
    const t = inProgress(d);
    d.closeTask(t.id);
    forget(db, t.id);
    assert.equal(d.reopenTask(t.id).status, 'plan_accepted', 'an accepted plan: Claude starts it again');
  }
  {
    const { d, db } = setup();
    const t = waiting(d);
    d.addComment(t.id, 'Change step 1.');
    d.sendMessage(t.id, 'revise', d.previewMessage(t.id, 'revise').hash);
    d.closeTask(t.id);
    forget(db, t.id);
    assert.equal(d.reopenTask(t.id).status, 'planning', 'you had asked for changes');
  }
});

test('only a done or closed task can be reopened', () => {
  const { d } = setup();
  const t = waiting(d);
  assert.equal(errorCode(() => d.reopenTask(t.id)), 'invalid_state');
  assert.equal(errorCode(() => d.reopenTask(9999)), 'not_found');
});

test('a task can be closed and reopened more than once', () => {
  const { d } = setup();
  const t = inProgress(d);
  d.closeTask(t.id, 'Later');
  d.reopenTask(t.id);
  d.closeTask(t.id, 'Really later');
  assert.equal(d.getTaskDetail(t.id).closed?.reason, 'Really later');
  assert.equal(d.reopenTask(t.id).status, 'in_progress');
});

test('reopening a done task drops a check request Claude never answered', () => {
  const { d } = setup();
  const t = inReview(d);
  d.addComment(t.id, 'Looks fine to me, please check the logs.');
  const check = d.sendMessage(t.id, 'check_done', d.previewMessage(t.id, 'check_done').hash);
  // You didn't wait for Claude's answer.
  d.markDone(t.id);
  d.reopenTask(t.id);

  // Your turn: on your list, and nothing waits for Claude.
  assert.deepEqual(d.needsYou().map((x) => x.id), [t.id]);
  assert.equal(d.listProjects()[0].needs_you, 1);
  assert.deepEqual(d.actionable('demo'), []);
  assert.deepEqual(d.getTaskDetail(t.id).dropped_checks, [check.id]);

  // Claude can't answer it any more, so it can't mark the task done behind the reopening.
  d.claudeGetTask(t.id);
  assert.equal(errorCode(() => d.finishCheck(t.id, true, 'Looks right.')), 'invalid_state');
  assert.equal(d.getTaskDetail(t.id).task.status, 'needs_review');
});

test('a check asked after reopening waits for Claude as usual', () => {
  const { d } = setup();
  const t = inReview(d);
  d.markDone(t.id);
  d.reopenTask(t.id);
  d.addComment(t.id, 'The total is off again, see the receipt.');
  d.sendMessage(t.id, 'check', d.previewMessage(t.id, 'check').hash);

  assert.deepEqual(d.needsYou(), []);
  assert.deepEqual(d.getTaskDetail(t.id).dropped_checks, []);
  d.claudeGetTask(t.id);
  assert.equal(d.finishCheck(t.id, false, 'The rounding is wrong.').markedDone, false);
  assert.deepEqual(d.needsYou().map((x) => x.id), [t.id]);
});

test("a closed task that waited for Claude's check waits for it again", () => {
  const { d } = setup();
  const t = inReview(d);
  d.addComment(t.id, 'Please check the logs.');
  d.sendMessage(t.id, 'check', d.previewMessage(t.id, 'check').hash);
  d.closeTask(t.id);
  assert.equal(d.reopenTask(t.id).status, 'needs_review');
  // Back where it was: with Claude.
  assert.deepEqual(d.needsYou(), []);
  assert.deepEqual(d.getTaskDetail(t.id).dropped_checks, []);
});

test('a task closed before the status was kept, after you asked for changes at review, goes back to planning', () => {
  const { d, db } = setup();
  const t = inReview(d);
  d.addComment(t.id, 'It is still broken.');
  d.sendMessage(t.id, 'review_changes', d.previewMessage(t.id, 'review_changes').hash);
  d.closeTask(t.id);
  db.prepare('DELETE FROM task_closed_from WHERE task_id = ?').run(t.id);

  assert.equal(d.reopenTask(t.id).status, 'planning', 'Claude plans the fix, as you asked');
  // The plan you asked to change is not built.
  d.claudeGetTask(t.id);
  assert.equal(errorCode(() => d.startImplementation(t.id)), 'invalid_state');
});
