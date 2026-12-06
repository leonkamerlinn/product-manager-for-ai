// A hold on a task: "not before" a day and "waits for" other tasks. It stops only the start of building.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { createDomain, DomainError } from '../server/domain/tasks.ts';
import { blockingOf, closedBlockers, dayLabel, holdLabel, parseTaskNumbers, startsWhen } from '../web/src/hold.ts';
import { waitsForClaude } from '../web/src/turn.ts';

/** A domain whose "today" the test sets. */
function setup(day = '2026-12-06') {
  let today = day;
  const d = createDomain(openDb(':memory:'), { uploadsDir: mkdtempSync(join(tmpdir(), 'pm-hold-')), today: () => today });
  d.registerProject('demo');
  return { d, setDay: (next: string) => void (today = next) };
}

type D = ReturnType<typeof setup>['d'];

function failure(fn: () => unknown): { code?: string; message?: string } {
  try {
    fn();
  } catch (e) {
    if (e instanceof DomainError) return { code: e.code, message: e.message };
    throw e;
  }
  return {};
}

const queued = (d: D, title: string, project = 'demo') => d.createTask({ project, kind: 'feature', title, body: '', released: true });

function accepted(d: D, title: string) {
  const t = queued(d, title);
  d.claimTask(t.id);
  d.submitPlan(t.id, { plan: 'p' });
  d.sendMessage(t.id, 'accept', d.previewMessage(t.id, 'accept').hash);
  return t;
}

function finished(d: D, title: string) {
  const t = accepted(d, title);
  d.startImplementation(t.id);
  d.submitForReview(t.id, 'ok');
  d.markDone(t.id);
  return t;
}

const row = (d: D, id: number) => d.listTasks('demo').find((r) => r.id === id)!;
const item = (d: D, id: number) => d.claudeListTasks('demo').find((i) => i.task_id === id)!;

test('a hold has a day and tasks it waits for; each call states the whole hold, an empty one clears it', () => {
  const { d } = setup();
  const a = queued(d, 'A');
  const b = queued(d, 'B');
  assert.equal(d.getTaskDetail(a.id).hold, null);
  assert.deepEqual(d.getTaskDetail(b.id).blocks, []);

  const hold = d.setHold(a.id, { not_before: '2026-12-09', waits_for: [b.id, b.id] });
  assert.deepEqual(hold, {
    not_before: '2026-12-09',
    too_early: true,
    waits_for: [{ id: b.id, title: 'B', status: 'draft', blocking: true }],
    active: true,
  });
  assert.deepEqual(d.getTaskDetail(a.id).hold, hold);
  assert.deepEqual(d.getTaskDetail(b.id).blocks, [{ id: a.id, title: 'A', status: 'draft' }]);

  assert.deepEqual(d.setHold(a.id, { not_before: '2026-12-10' }), { not_before: '2026-12-10', too_early: true, waits_for: [], active: true });
  assert.deepEqual(d.getTaskDetail(b.id).blocks, []);
  assert.equal(d.setHold(a.id, {}), null);
  assert.equal(d.getTaskDetail(a.id).hold, null);
  d.setHold(a.id, { waits_for: [b.id] });
  assert.equal(d.setHold(a.id, { not_before: '', waits_for: [] }), null);
  assert.equal(d.setHold(a.id, { not_before: null, waits_for: null }), null);
});

test('a hold is refused with a day that is no date, or tasks it cannot wait for', () => {
  const { d } = setup();
  d.registerProject('other');
  const a = queued(d, 'A');
  const b = queued(d, 'B');
  const elsewhere = queued(d, 'Elsewhere', 'other');
  for (const day of ['2026-02-30', '9 Dec', '2026-12-9', 20261209]) {
    assert.equal(failure(() => d.setHold(a.id, { not_before: day })).code, 'invalid_input', String(day));
  }
  for (const list of ['6', [0], ['6'], [1.5], [-1]]) {
    assert.equal(failure(() => d.setHold(a.id, { waits_for: list })).code, 'invalid_input', JSON.stringify(list));
  }
  assert.match(failure(() => d.setHold(a.id, { waits_for: [a.id] })).message!, /can't wait for itself/);
  assert.equal(failure(() => d.setHold(a.id, { waits_for: [9999] })).code, 'not_found');
  assert.match(failure(() => d.setHold(a.id, { waits_for: [elsewhere.id] })).message!, /another project/);
  const many = Array.from({ length: 21 }, (_, i) => queued(d, `T${i}`).id);
  assert.match(failure(() => d.setHold(a.id, { waits_for: many })).message!, /at most 20/);
  assert.equal(failure(() => d.setHold(9999, { not_before: '2026-12-09' })).code, 'not_found');
  // A refused call changes nothing.
  d.setHold(a.id, { waits_for: [b.id] });
  assert.equal(failure(() => d.setHold(a.id, { not_before: 'soon', waits_for: [] })).code, 'invalid_input');
  assert.deepEqual(d.getTaskDetail(a.id).hold!.waits_for.map((w) => w.id), [b.id]);
});

test('tasks cannot wait for each other in a circle', () => {
  const { d } = setup();
  const a = queued(d, 'A');
  const b = queued(d, 'B');
  const c = queued(d, 'C');
  d.setHold(a.id, { waits_for: [b.id] });
  assert.match(failure(() => d.setHold(b.id, { waits_for: [a.id] })).message!, /circle/);
  d.setHold(b.id, { waits_for: [c.id] });
  const refused = failure(() => d.setHold(c.id, { waits_for: [a.id] }));
  assert.equal(refused.code, 'invalid_input');
  assert.match(refused.message!, /circle/);
  assert.equal(d.getTaskDetail(c.id).hold, null);
  // Restating a task's own hold is no circle.
  assert.equal(d.setHold(a.id, { waits_for: [b.id, c.id] })!.waits_for.length, 2);
});

test('an active hold stops the start of building, not the planning; it ends when the day has come and the other task is done', () => {
  const { d, setDay } = setup('2026-12-06');
  const other = accepted(d, 'Other');
  const t = queued(d, 'Held');
  d.setHold(t.id, { not_before: '2026-12-09', waits_for: [other.id] });

  // Planning and the user's review go on as usual.
  assert.deepEqual(d.actionable('demo').map((i) => i.task_id), [other.id, t.id]);
  d.claimTask(t.id);
  d.submitPlan(t.id, { plan: 'p' });
  d.sendMessage(t.id, 'accept', d.previewMessage(t.id, 'accept').hash);
  assert.equal(d.getTaskDetail(t.id).task.status, 'plan_accepted');

  const refused = failure(() => d.startImplementation(t.id));
  assert.equal(refused.code, 'invalid_state');
  assert.equal(
    refused.message,
    `Task ${t.id} is on hold: not before 2026-12-09; waits for #${other.id} (plan_accepted). Don't start it yet; work on another task. wait_for_activity hands it to you when the hold is over.`,
  );
  assert.equal(d.getTaskDetail(t.id).task.status, 'plan_accepted');
  assert.deepEqual(d.actionable('demo').map((i) => i.task_id), [other.id], 'not handed out');
  assert.deepEqual(d.onHold('demo').map((i) => [i.task_id, i.hold]), [[t.id, `not before 2026-12-09; waits for #${other.id} (plan_accepted)`]]);
  assert.match(item(d, t.id).next_step, /on hold/);
  assert.doesNotMatch(item(d, t.id).next_step, /Call start_implementation/);
  assert.equal(item(d, other.id).hold, null);

  // The day comes: only the other task still blocks.
  setDay('2026-12-09');
  assert.equal(d.getTaskDetail(t.id).hold!.too_early, false);
  assert.equal(d.getTaskDetail(t.id).hold!.active, true);
  assert.equal(item(d, t.id).hold, `waits for #${other.id} (plan_accepted)`);
  assert.equal(failure(() => d.startImplementation(t.id)).code, 'invalid_state');

  // The other task is done: the hold is over.
  d.startImplementation(other.id);
  d.submitForReview(other.id, 'ok');
  assert.equal(d.getTaskDetail(t.id).hold!.active, true, 'in review is not done');
  d.markDone(other.id);
  assert.deepEqual(d.getTaskDetail(t.id).hold, {
    not_before: '2026-12-09',
    too_early: false,
    waits_for: [{ id: other.id, title: 'Other', status: 'done', blocking: false }],
    active: false,
  });
  assert.deepEqual(d.actionable('demo').map((i) => i.task_id), [t.id]);
  assert.deepEqual(d.onHold('demo'), []);
  assert.equal(item(d, t.id).hold, null);
  assert.match(item(d, t.id).next_step, /Call start_implementation/);
  assert.match(d.startImplementation(t.id), /p/);
  assert.equal(d.getTaskDetail(t.id).task.status, 'in_progress');
  // Building has started: the hold has done its work and is gone.
  assert.equal(d.getTaskDetail(t.id).hold, null);
  assert.deepEqual(d.getTaskDetail(other.id).blocks, []);
});

test('a waited-for task the user closed keeps blocking, and a reopened one blocks again', () => {
  const { d } = setup();
  const closed = queued(d, 'Closed');
  const done = finished(d, 'Done');
  const t = accepted(d, 'Held');
  d.setHold(t.id, { waits_for: [closed.id, done.id] });
  assert.equal(d.getTaskDetail(t.id).hold!.active, true);
  d.closeTask(closed.id, 'no');
  assert.deepEqual(
    d.getTaskDetail(t.id).hold!.waits_for.map((w) => [w.id, w.status, w.blocking]),
    [[closed.id, 'closed', true], [done.id, 'done', false]],
  );
  d.setHold(t.id, { waits_for: [done.id] });
  assert.equal(d.getTaskDetail(t.id).hold!.active, false);
  d.reopenTask(done.id);
  assert.equal(d.getTaskDetail(t.id).hold!.active, true);
  assert.equal(failure(() => d.startImplementation(t.id)).code, 'invalid_state');
});

test('a hold can be set until building starts and cleared at any time', () => {
  const { d } = setup();
  const other = queued(d, 'Other');
  const building = accepted(d, 'Building');
  d.startImplementation(building.id);
  const refused = failure(() => d.setHold(building.id, { not_before: '2026-12-09' }));
  assert.equal(refused.code, 'invalid_state');
  assert.match(refused.message!, /already "in_progress"/);
  assert.equal(d.setHold(building.id, {}), null);
  d.submitForReview(building.id, 'ok');
  assert.equal(failure(() => d.setHold(building.id, { waits_for: [other.id] })).code, 'invalid_state');
  d.markDone(building.id);
  assert.equal(failure(() => d.setHold(building.id, { waits_for: [other.id] })).code, 'invalid_state');
  // Re-reading the brief of a task in progress is not a start: no hold applies to it.
  const again = accepted(d, 'Again');
  d.startImplementation(again.id);
  assert.match(d.startImplementation(again.id), /p/);
  // A waiting plan and a draft take a hold.
  const waiting = queued(d, 'Waiting');
  d.claimTask(waiting.id);
  assert.equal(d.setHold(waiting.id, { not_before: '2026-12-09' })!.active, true);
  d.submitPlan(waiting.id, { plan: 'p' });
  assert.equal(d.setHold(waiting.id, { not_before: '2026-12-10' })!.active, true);
});

test("claude sets a hold on tasks it can see, never with the user's unsent draft", () => {
  const { d } = setup();
  const mine = d.createTask({ project: 'demo', kind: 'issue', title: 'Mine', body: '' });
  const a = queued(d, 'A');
  const b = queued(d, 'B');
  const filed = d.claudeCreateTask({ project: 'demo', kind: 'issue', title: 'Follow-up' });
  assert.equal(failure(() => d.claudeSetHold(mine.id, { not_before: '2026-12-09' })).code, 'invalid_state');
  assert.equal(d.getTaskDetail(mine.id).hold, null);
  assert.equal(failure(() => d.claudeSetHold(a.id, { waits_for: [mine.id] })).code, 'invalid_state');
  assert.equal(d.getTaskDetail(a.id).hold, null);
  assert.equal(failure(() => d.claudeSetHold(9999, {})).code, 'not_found');
  assert.deepEqual(d.claudeSetHold(a.id, { not_before: '2026-12-09', waits_for: [b.id, filed.id] }).hold!.waits_for.map((w) => w.id), [b.id, filed.id]);
  assert.equal(d.claudeSetHold(filed.id, { waits_for: [b.id] }).hold!.active, true);
  assert.deepEqual(d.claudeSetHold(a.id, {}), { hold: null, removed: `not before 2026-12-09; waits for #${b.id}, #${filed.id}` });
  // The user may make a task wait for their own draft.
  assert.equal(d.setHold(a.id, { waits_for: [mine.id] })!.active, true);
});

test('the lists carry what still blocks a task that has not started', () => {
  const { d, setDay } = setup('2026-12-06');
  const other = accepted(d, 'Other');
  const t = queued(d, 'Held');
  assert.equal(row(d, t.id).hold, null);
  d.setHold(t.id, { not_before: '2026-12-09', waits_for: [other.id] });
  assert.deepEqual(row(d, t.id).hold, { not_before: '2026-12-09', waits_for: [other.id] });
  assert.equal(row(d, other.id).hold, null);
  d.claimTask(t.id);
  d.submitPlan(t.id, { plan: 'p' });
  assert.deepEqual(d.needsYou().find((r) => r.id === t.id)!.hold, { not_before: '2026-12-09', waits_for: [other.id] });
  setDay('2026-12-10');
  assert.deepEqual(row(d, t.id).hold, { not_before: null, waits_for: [other.id] });
  d.startImplementation(other.id);
  d.submitForReview(other.id, 'ok');
  d.markDone(other.id);
  assert.equal(row(d, t.id).hold, null);
  // A closed task shows no hold; reopened, it has it again.
  d.setHold(t.id, { not_before: '2027-01-03' });
  d.closeTask(t.id, 'no');
  assert.equal(row(d, t.id).hold, null);
  assert.equal(d.getTaskDetail(t.id).hold!.active, false);
  d.reopenTask(t.id);
  assert.deepEqual(row(d, t.id).hold, { not_before: '2027-01-03', waits_for: [] });
});

test('a message on an accepted task on hold still reaches Claude', () => {
  const { d } = setup();
  const t = accepted(d, 'Held');
  d.setHold(t.id, { not_before: '2026-12-09' });
  assert.deepEqual(d.actionable('demo'), []);
  d.addComment(t.id, 'Also do the footer');
  d.sendMessage(t.id, 'note', d.previewMessage(t.id, 'note').hash);
  const [first] = d.actionable('demo');
  assert.equal(first.task_id, t.id);
  assert.match(first.next_step, /on hold/);
  assert.match(first.next_step, /get_task/);
  assert.doesNotMatch(first.next_step, /start_implementation/);
  d.claudeGetTask(t.id);
  assert.deepEqual(d.actionable('demo'), []);
});

test("claude's view of a task names its hold and the tasks that wait for it", () => {
  const { d } = setup();
  const other = queued(d, 'Other');
  const t = accepted(d, 'Held');
  assert.doesNotMatch(d.claudeView(t.id).text, /On hold/);
  d.setHold(t.id, { not_before: '2026-12-09', waits_for: [other.id] });
  assert.match(d.claudeView(t.id).text, new RegExp(`\\nOn hold: not before 2026-12-09; waits for #${other.id} \\(draft\\)`));
  assert.match(d.claudeView(other.id).text, new RegExp(`\\nTasks that wait for this one: #${t.id}\\b`));
});

test('deleting a draft another task waits for takes it out of the hold', () => {
  const { d } = setup();
  const mine = d.createTask({ project: 'demo', kind: 'issue', title: 'Mine', body: '' });
  const t = accepted(d, 'Held');
  d.setHold(t.id, { waits_for: [mine.id] });
  d.deleteTask(mine.id);
  assert.equal(d.getTaskDetail(t.id).hold, null);
  assert.deepEqual(d.actionable('demo').map((i) => i.task_id), [t.id]);
});

test('without a clock of its own, the day is today in UTC', () => {
  const d = createDomain(openDb(':memory:'), { uploadsDir: mkdtempSync(join(tmpdir(), 'pm-hold-')) });
  d.registerProject('demo');
  const t = d.createTask({ project: 'demo', kind: 'issue', title: 'T', body: '', released: true });
  assert.equal(d.setHold(t.id, { not_before: '2000-01-01' })!.active, false);
  assert.equal(d.setHold(t.id, { not_before: '9999-12-31' })!.active, true);
  assert.equal(d.setHold(t.id, { not_before: new Date().toISOString().slice(0, 10) })!.active, false, 'the day itself is not too early');
});

// ---------- the web's helpers ----------

test('task numbers are read from what the user types', () => {
  assert.deepEqual(parseTaskNumbers('#6, 12'), [6, 12]);
  assert.deepEqual(parseTaskNumbers('  #6  #12,#6 '), [6, 12]);
  assert.deepEqual(parseTaskNumbers('6 and 12'), [6, 12]);
  assert.deepEqual(parseTaskNumbers(''), []);
  assert.deepEqual(parseTaskNumbers('   '), []);
  for (const bad of ['six', '#6, x', '0', '6.5', '-3', '#']) assert.equal(parseTaskNumbers(bad), null, bad);
});

test('a day reads as day and month, with the year when it is not this year', () => {
  const now = new Date('2026-12-06T10:00:00Z');
  assert.equal(dayLabel('2026-12-09', now, 'en-GB'), '9 Dec');
  assert.equal(dayLabel('2027-01-03', now, 'en-GB'), '3 Jan 2027');
  // The day is a calendar day, whatever the reader's time zone.
  assert.equal(dayLabel('2026-12-01', new Date('2026-12-01T00:30:00Z'), 'en-GB'), '1 Dec');
});

test('the hold on a row says what the task waits for', () => {
  const now = new Date('2026-12-06T10:00:00Z');
  assert.equal(holdLabel({ not_before: '2026-12-09', waits_for: [] }, now, 'en-GB'), 'until 9 Dec');
  assert.equal(holdLabel({ not_before: null, waits_for: [6] }, now, 'en-GB'), 'for #6');
  assert.equal(holdLabel({ not_before: '2026-12-09', waits_for: [6, 12] }, now, 'en-GB'), 'until 9 Dec, for #6 and #12');
  assert.equal(holdLabel({ not_before: null, waits_for: [6, 12, 14] }, now, 'en-GB'), 'for #6, #12 and #14');
});

test('what still blocks: the day while it is too early, and the tasks that are not done', () => {
  const waits = [
    { id: 6, title: 'A', status: 'in_progress' as const, blocking: true },
    { id: 9, title: 'B', status: 'done' as const, blocking: false },
    { id: 12, title: 'C', status: 'closed' as const, blocking: true },
  ];
  assert.deepEqual(blockingOf({ not_before: '2026-12-09', too_early: true, waits_for: waits, active: true }), { not_before: '2026-12-09', waits_for: [6, 12] });
  assert.deepEqual(blockingOf({ not_before: '2026-12-01', too_early: false, waits_for: waits, active: true }), { not_before: null, waits_for: [6, 12] });
  // A closed task will never be done: the page names it.
  assert.deepEqual(closedBlockers({ not_before: null, too_early: false, waits_for: waits, active: true }), [12]);
  assert.deepEqual(closedBlockers({ not_before: '2026-12-09', too_early: true, waits_for: [], active: true }), []);
});

test('when Claude starts a task on hold', () => {
  const now = new Date('2026-12-06T10:00:00Z');
  assert.equal(startsWhen({ not_before: '2026-12-09', waits_for: [] }, now, 'en-GB'), 'from 9 Dec');
  assert.equal(startsWhen({ not_before: null, waits_for: [6] }, now, 'en-GB'), 'once #6 is done');
  assert.equal(startsWhen({ not_before: '2026-12-09', waits_for: [6, 12] }, now, 'en-GB'), 'from 9 Dec, once #6 and #12 are done');
});

test('a hold takes only not_before and waits_for', () => {
  const { d } = setup();
  const a = queued(d, 'A');
  d.setHold(a.id, { not_before: '2026-12-09' });
  // A misspelled field would otherwise read as "no hold" and clear it.
  for (const bad of [{ notBefore: '2026-12-20' }, { not_before: '2026-12-20', waitsFor: [1] }, 'tomorrow', ['2026-12-20'], 7]) {
    assert.equal(failure(() => d.setHold(a.id, bad)).code, 'invalid_input', JSON.stringify(bad));
    assert.equal(failure(() => d.claudeSetHold(a.id, bad)).code, 'invalid_input', JSON.stringify(bad));
  }
  assert.match(failure(() => d.setHold(a.id, { notBefore: '2026-12-20' })).message!, /"notBefore"/);
  assert.equal(d.getTaskDetail(a.id).hold!.not_before, '2026-12-09', 'a refused call leaves the hold');
  assert.equal(d.setHold(a.id, {}), null, 'an empty hold clears it');
});

test("claude cannot take the user's own draft out of a hold, and hears what its call removed", () => {
  const { d } = setup();
  const a = queued(d, 'A');
  const b = queued(d, 'B');
  const c = queued(d, 'C');
  const mine = d.createTask({ project: 'demo', kind: 'issue', title: 'Mine', body: '' });
  d.setHold(a.id, { not_before: '2026-12-09', waits_for: [b.id, mine.id] });

  // Leaving the user's draft out, or clearing the hold, is refused and changes nothing.
  const refused = failure(() => d.claudeSetHold(a.id, { not_before: '2026-12-20', waits_for: [b.id] }));
  assert.equal(refused.code, 'invalid_state');
  assert.match(refused.message!, new RegExp(`#${mine.id}\\b`));
  assert.doesNotMatch(refused.message!, /Mine/);
  assert.equal(failure(() => d.claudeSetHold(a.id, {})).code, 'invalid_state');
  assert.deepEqual(d.getTaskDetail(a.id).hold!.waits_for.map((w) => w.id), [b.id, mine.id]);
  assert.equal(d.getTaskDetail(a.id).hold!.not_before, '2026-12-09');

  // Naming it again is allowed though Claude can't see it; what the call took out comes back in words.
  const kept = d.claudeSetHold(a.id, { not_before: '2026-12-20', waits_for: [c.id, mine.id] });
  assert.deepEqual(kept.hold!.waits_for.map((w) => w.id), [c.id, mine.id]);
  assert.equal(kept.removed, `not before 2026-12-09; waits for #${b.id}`);
  // It still can't make another task wait for that draft.
  assert.equal(failure(() => d.claudeSetHold(c.id, { waits_for: [mine.id] })).code, 'invalid_state');
  // A call that only adds removes nothing.
  assert.equal(d.claudeSetHold(a.id, { not_before: '2026-12-20', waits_for: [b.id, c.id, mine.id] }).removed, null);
  // The user takes out what they like.
  assert.equal(d.setHold(a.id, {}), null);
});

test("claude is not shown the user's unsent drafts that wait for a task", () => {
  const { d } = setup();
  const a = queued(d, 'A');
  const mine = d.createTask({ project: 'demo', kind: 'issue', title: 'Mine', body: '' });
  const open = queued(d, 'Open');
  d.setHold(mine.id, { waits_for: [a.id] });
  d.setHold(open.id, { waits_for: [a.id] });
  for (const text of [d.claudeView(a.id).text, d.claudePeekTasks('demo', { taskIds: [a.id] })]) {
    assert.ok(text.includes(`Tasks that wait for this one: #${open.id}`), text);
    assert.ok(!text.includes(`#${mine.id}`), text);
  }
  // The user's own page names both.
  assert.deepEqual(d.getTaskDetail(a.id).blocks.map((b) => b.id), [mine.id, open.id]);
  d.setHold(open.id, {});
  assert.doesNotMatch(d.claudeView(a.id).text, /Tasks that wait for this one/);
  assert.doesNotMatch(d.claudePeekTasks('demo', { taskIds: [a.id] }), /Tasks that wait for this one/);
});

test('an accepted plan on hold is not counted as unread, or as waiting for Claude', () => {
  const { d } = setup();
  const free = accepted(d, 'Free');
  const held = accepted(d, 'Held');
  d.setHold(held.id, { not_before: '2026-12-09' });
  const row = (id: number) => d.listTasks('demo').find((r) => r.id === id)!;
  // The acceptance is read with the brief. On hold nothing is late; off hold Claude has not picked it up.
  assert.equal(row(free.id).unread_by_claude, 1);
  assert.equal(row(held.id).unread_by_claude, 0);
  assert.equal(waitsForClaude(row(free.id)), true);
  assert.equal(waitsForClaude(row(held.id)), false);
  // What the user writes on it is Claude's to read.
  d.addComment(held.id, 'Also do the footer');
  d.sendMessage(held.id, 'note', d.previewMessage(held.id, 'note').hash);
  assert.equal(row(held.id).unread_by_claude, 1);
  assert.equal(waitsForClaude(row(held.id)), true);
  d.claudeGetTask(held.id);
  assert.equal(waitsForClaude(row(held.id)), false);
  // The hold over: it waits for Claude again.
  d.setHold(held.id, {});
  assert.equal(waitsForClaude(row(held.id)), true);
});
