// The card with tasks that look done: what each is by Plan desk's own word, and which can be marked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changedOf, rowsOf } from '../src/renderer/suggested.ts';

type Known = Parameters<typeof rowsOf>[0]['known'];
const detail = (id: number, status: string, more: object = {}) => ({ task: { id, title: `Task ${id}`, status, released: 1 }, project: { name: 'shop' }, tests: [], comments: [], reply_images: [], messages: [], checks: [], dropped_checks: [], hand_ins: [], ...more });
const known = (...all: ReturnType<typeof detail>[]) => Object.fromEntries(all.map((d) => [d.task.id, d])) as unknown as Known;
const ask = (...ids: number[]) => ids.map((id) => ({ id, why: `Why ${id}` }));

test('a task that waits for the review can be marked; the others say why not', () => {
  const rows = rowsOf({ tasks: ask(1, 2, 3, 4, 5), marked: [5], known: { ...known(detail(1, 'needs_review'), detail(2, 'in_progress'), detail(3, 'done'), detail(5, 'needs_review')), 4: null }, project: 'shop' });
  assert.deepEqual(rows.map((r) => [r.id, r.title, r.can, r.says]), [
    [1, 'Task 1', true, ''],
    [2, 'Task 2', false, 'In progress: only a task that waits for your review can be marked done.'],
    [3, 'Task 3', false, 'Done'],
    [4, '', false, 'There is no such task in Plan desk.'],
    [5, 'Task 5', false, 'You marked it done here.'],
  ]);
  assert.deepEqual(rows.map((r) => r.why), ['Why 1', 'Why 2', 'Why 3', 'Why 4', 'Why 5']);
});

test('what was not sent is said, and such a task is not ticked from the start', () => {
  const [a, b] = rowsOf({ tasks: ask(1, 2), marked: [], known: known(detail(1, 'needs_review', { comments: [{ id: 7, sent_message_id: null }] }), detail(2, 'needs_review')), project: 'shop' });
  assert.deepEqual([a.can, a.ticked, a.says], [true, false, "You have 1 comment you haven't sent: Claude won't see it."]);
  assert.deepEqual([b.can, b.ticked], [true, true]);
});

test('a task of another project names it; one that is not read yet cannot be marked', () => {
  const [a, b] = rowsOf({ tasks: ask(1, 2), marked: [], known: known(detail(1, 'needs_review', { project: { name: 'blog' } })), project: 'shop' });
  assert.deepEqual([a.project, a.can], ['blog', true]);
  assert.deepEqual([b.title, b.can, b.says], ['', false, '']);
});

test('a task whose check Claude has not answered says so, and is not ticked from the start', () => {
  const asked = { messages: [{ id: 5, kind: 'check' }] };
  const [a, b] = rowsOf({ tasks: ask(1, 2), marked: [], known: known(detail(1, 'needs_review', asked), detail(2, 'needs_review', { ...asked, checks: [{ message_id: 5 }] })), project: 'shop' });
  assert.deepEqual([a.can, a.ticked, a.says], [true, false, "Claude hasn't answered your last check yet."]);
  assert.deepEqual([b.ticked, b.says], [true, '']);
});

test('a press marks nothing that is not as the owner saw it', () => {
  const comment = { comments: [{ id: 7, sent_message_id: null }] };
  const rows = (...all: ReturnType<typeof detail>[]) => rowsOf({ tasks: ask(1, 2), marked: [], known: known(...all), project: 'shop' });
  const seen = rows(detail(1, 'needs_review'), detail(2, 'needs_review'));
  assert.deepEqual(changedOf(seen, rows(detail(1, 'needs_review'), detail(2, 'needs_review'))), []);
  assert.deepEqual(changedOf(seen, rows(detail(1, 'needs_review', comment), detail(2, 'in_progress'))), [1, 2]);
  assert.deepEqual(changedOf([seen[0]], rows(detail(1, 'needs_review'), detail(2, 'in_progress'))), [], 'only what is ticked counts');
  const known7 = rows(detail(1, 'needs_review', comment));
  assert.deepEqual(changedOf([known7[0]], known7), [], 'the owner saw the comment, and ticked it all the same');
});
