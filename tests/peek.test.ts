// peek_tasks: a short view of tasks for Claude that changes nothing and marks nothing read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { createDomain, DomainError } from '../server/domain/tasks.ts';
import { cutText, waited } from '../server/domain/render.ts';

function setup() {
  const d = createDomain(openDb(':memory:'), { uploadsDir: mkdtempSync(join(tmpdir(), 'pm-peek-')), today: () => '2026-12-06' });
  d.registerProject('demo');
  return d;
}
type D = ReturnType<typeof setup>;

const queued = (d: D, title: string, body = '', project = 'demo') => d.createTask({ project, kind: 'feature', title, body, released: true });
const accept = (d: D, id: number) => d.sendMessage(id, 'accept', d.previewMessage(id, 'accept').hash);

function building(d: D, title: string) {
  const t = queued(d, title);
  d.claimTask(t.id);
  d.submitPlan(t.id, { plan: 'p' });
  accept(d, t.id);
  d.startImplementation(t.id);
  return t;
}

test('long text is cut, and says how long it was', () => {
  assert.equal(cutText('  short  ', 10), 'short');
  assert.equal(cutText('x'.repeat(10), 10), 'x'.repeat(10));
  assert.equal(cutText('x'.repeat(12), 10), `${'x'.repeat(10)}… (cut; 12 characters in all)`);
  assert.equal(cutText('', 10), '');
});

test('how long a task has had its status', () => {
  const from = '2026-12-06T10:00:00.000Z';
  const t0 = Date.parse(from);
  assert.equal(waited(from, t0 + 30_000), 'under a minute');
  assert.equal(waited(from, t0 + 5 * 60_000), '5 min');
  assert.equal(waited(from, t0 + 3 * 3_600_000), '3 h');
  assert.equal(waited(from, t0 + 47 * 3_600_000), '47 h');
  assert.equal(waited(from, t0 + 72 * 3_600_000), '3 days');
  assert.equal(waited(from, t0 - 5_000), 'under a minute', 'a clock a little behind');
});

test('the short view shows where a task stands, and changes nothing', () => {
  const d = setup();
  const e2 = building(d, 'E2');
  const t = queued(d, 'Send the receipt email', 'B'.repeat(450));
  d.setTags(t.id, ['qa']);
  d.setPriority(t.id, 'high');
  d.claimTask(t.id);
  d.submitPlan(t.id, { plan: 'P'.repeat(700), questions: [{ text: 'Plain text too?' }, { text: 'Which sender?' }] });
  d.claudeAddNote(t.id, 'E2 is being built.');
  d.setHold(t.id, { not_before: '2026-12-09', waits_for: [e2.id] });

  const before = d.getTaskDetail(t.id);
  let changes = 0;
  d.events.on('change', () => changes++);
  const text = d.claudePeekTasks('demo', { taskIds: [t.id] }, Date.parse(before.task.updated_at) + 3 * 86_400_000);
  assert.equal(changes, 0, 'no change event');
  assert.deepEqual(d.getTaskDetail(t.id), before);

  assert.match(text, /^1 task in project "demo":\n/);
  for (const part of [
    `## #${t.id} [feature] [qa] Send the receipt email`,
    'Status: waiting_for_me for 3 days',
    'Priority: high',
    `On hold: not before 2026-12-09; waits for #${e2.id} (in_progress)`,
    `Description: ${'B'.repeat(400)}… (cut; 450 characters in all)`,
    'Plan: revision 1, waiting for the user',
    `${'P'.repeat(600)}… (cut; 700 characters in all)`,
    'Questions waiting for the user:',
    'Q1. Plain text too?',
    'Q2. Which sender?',
    'Your latest note on the task',
    'E2 is being built.',
    'Next: Plan revision 1 is waiting for the user.',
  ]) {
    assert.ok(text.includes(part), `${part}\n--- in ---\n${text}`);
  }
  assert.doesNotMatch(text, /Messages from the user/);
  assert.ok(d.claudePeekTasks('demo', { taskIds: [e2.id] }).includes(`Tasks that wait for this one: #${t.id}`));
});

test("the short view counts the user's unread messages and leaves them unread", () => {
  const d = setup();
  const t = building(d, 'Build it');
  d.addComment(t.id, 'Use the new API');
  d.sendMessage(t.id, 'note', d.previewMessage(t.id, 'note').hash);
  const text = d.claudePeekTasks('demo', { taskIds: [t.id] });
  assert.ok(text.includes("Messages from the user you haven't read: 1 (get_task shows them)"), text);
  assert.doesNotMatch(text, /Use the new API/);
  assert.equal(d.getTaskDetail(t.id).messages.at(-1)!.delivered_at, null);
  assert.equal(d.listTasks('demo').find((r) => r.id === t.id)!.unread_by_claude, 1);
  // An accepted plan's answers are sent: no question waits.
  assert.doesNotMatch(text, /Questions waiting/);
  assert.ok(text.includes('Plan: revision 1, ACCEPTED'), text);
});

test('without numbers the short view shows the open tasks Claude can see', () => {
  const d = setup();
  const mine = d.createTask({ project: 'demo', kind: 'issue', title: 'Mine', body: '' });
  const open = queued(d, 'Open');
  const filed = d.claudeCreateTask({ project: 'demo', kind: 'issue', title: 'Follow-up' });
  const done = building(d, 'Finished');
  d.submitForReview(done.id, 'ok');
  d.markDone(done.id);
  const closed = queued(d, 'Dropped');
  d.closeTask(closed.id, 'not needed');

  const text = d.claudePeekTasks('demo');
  assert.match(text, /^2 tasks in project "demo":\n/);
  assert.ok(text.includes(`## #${open.id} [feature] Open`));
  assert.ok(text.includes(`## #${filed.id} [issue] Follow-up`));
  for (const hidden of [mine, done, closed]) assert.ok(!text.includes(`## #${hidden.id} `), `#${hidden.id}`);
  assert.ok(text.includes('Description: (none)'));
  assert.ok(text.includes('Plan: none yet'));

  // A status asks for exactly those, done and closed included.
  const finished = d.claudePeekTasks('demo', { status: 'done' });
  assert.match(finished, /^1 task in project "demo":\n/);
  assert.ok(finished.includes(`## #${done.id} [feature] Finished`));
  assert.ok(d.claudePeekTasks('demo', { status: 'closed' }).includes('Closed by the user: not needed'));
  assert.equal(d.claudePeekTasks('demo', { status: 'needs_review' }), 'No tasks.');
  d.registerProject('empty');
  assert.equal(d.claudePeekTasks('empty'), 'No tasks.');
});

test('a number Claude cannot see is named on its own line, and the rest still shows', () => {
  const d = setup();
  d.registerProject('other');
  const mine = d.createTask({ project: 'demo', kind: 'issue', title: 'Mine', body: '' });
  const open = queued(d, 'Open');
  const elsewhere = queued(d, 'Elsewhere', '', 'other');
  const text = d.claudePeekTasks('demo', { taskIds: [open.id, mine.id, 9999, elsewhere.id, open.id] });
  assert.match(text, /^1 task in project "demo":\n/);
  assert.equal(text.split(`## #${open.id} `).length, 2, 'each task once');
  assert.ok(text.includes(`- #${mine.id}: not released to you.`), text);
  assert.ok(text.includes('- #9999: no such task.'));
  assert.ok(text.includes(`- #${elsewhere.id}: in another project.`));
  assert.ok(!text.includes('Mine'));
  // Only numbers it cannot show: still an answer, not a failure.
  assert.equal(d.claudePeekTasks('demo', { taskIds: [9999] }), 'No tasks.\n\nNot shown:\n- #9999: no such task.');
  assert.throws(() => d.claudePeekTasks('nope'), (e) => e instanceof DomainError && e.code === 'not_found');
});

test('at most 50 tasks are shown at once', () => {
  const d = setup();
  for (let i = 0; i < 52; i++) queued(d, `Task ${i}`);
  const text = d.claudePeekTasks('demo');
  assert.match(text, /^50 of 52 tasks in project "demo" \(the first 50 by number; pass task_ids or a status to see the others\):\n/);
  assert.equal(text.split('\n## #').length - 1, 50);
});

test('a number whose task has another status is named, and more than 50 numbers are refused', () => {
  const d = setup();
  const open = queued(d, 'Open');
  assert.equal(d.claudePeekTasks('demo', { taskIds: [open.id], status: 'done' }), `No tasks.\n\nNot shown:\n- #${open.id}: its status is draft, not done.`);
  assert.match(d.claudePeekTasks('demo', { taskIds: [open.id], status: 'draft' }), /^1 task in project "demo":\n/);
  const many = Array.from({ length: 51 }, (_, i) => i + 1);
  assert.throws(() => d.claudePeekTasks('demo', { taskIds: many }), (e) => e instanceof DomainError && e.code === 'invalid_input' && /At most 50/.test(e.message));
  // The same number given twice counts once.
  assert.match(d.claudePeekTasks('demo', { taskIds: [...many.slice(0, 50), open.id] }), /^1 task in project "demo":\n/);
});

test('an accepted plan that has not started shows no unread message: the brief delivers the acceptance', () => {
  const d = setup();
  const t = queued(d, 'Accepted');
  d.claimTask(t.id);
  d.submitPlan(t.id, { plan: 'p' });
  accept(d, t.id);
  const text = d.claudePeekTasks('demo', { taskIds: [t.id] });
  assert.doesNotMatch(text, /Messages from the user/);
  assert.ok(text.includes('Next: Plan revision 1 was accepted. Call start_implementation'), text);
  // What the user writes on it does show.
  d.addComment(t.id, 'One more thing');
  d.sendMessage(t.id, 'note', d.previewMessage(t.id, 'note').hash);
  assert.ok(d.claudePeekTasks('demo', { taskIds: [t.id] }).includes("Messages from the user you haven't read: 1 (get_task shows them)"));
});
