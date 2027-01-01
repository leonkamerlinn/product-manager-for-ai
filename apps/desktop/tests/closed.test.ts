// The card with what an agent closed: what it says of each task, and what can be taken back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rowsOf, type ClosedTask } from '../src/renderer/closed.ts';

type Known = Parameters<typeof rowsOf>[0]['known'];
const closed = (id: number, o: Partial<ClosedTask> = {}): ClosedTask => ({ id, title: `Task ${id}`, project: 'shop', why: `Why ${id}`, status: 'done', refused: null, waiting: [], ...o });
const known = (all: Record<number, string | null>) => Object.fromEntries(Object.entries(all).map(([id, status]) => [id, status && { task: { id: Number(id), status, released: 1 } }])) as unknown as Known;

test('what was closed can be taken back; what was not says why', () => {
  const tasks = [closed(1), closed(2, { status: 'closed' }), closed(3, { status: null, refused: 'An agent is working on it. Stop it first.' }), closed(4, { status: null, title: '', project: '', refused: 'There is no task 4.' })];
  const rows = rowsOf({ tasks, reopened: [], known: known({ 1: 'done', 2: 'closed' }), project: 'shop' });
  assert.deepEqual(rows.map((r) => [r.title, r.says, r.undo]), [
    ['Task 1', 'Done.', true],
    ['Task 2', 'Closed.', true],
    ['Task 3', 'Not closed. An agent is working on it. Stop it first.', false],
    ['', 'Not closed. There is no task 4.', false],
  ]);
  assert.deepEqual(rows.map((r) => r.why), ['Why 1', 'Why 2', 'Why 3', 'Why 4']);
});

test('what happened to a task since is what the card says', () => {
  const tasks = [1, 2, 3, 4].map((id) => closed(id));
  const rows = rowsOf({ tasks, reopened: [2], known: known({ 1: 'needs_review', 2: 'done', 3: null }), project: 'shop' });
  assert.deepEqual(rows.map((r) => [r.says, r.undo]), [
    ['Open again: Needs review', false],
    ['You reopened it.', false],
    ['It is deleted.', false],
    ['Done.', false],
  ], 'one that is not read yet cannot be reopened');
});

test('another project is named, and so is what waited for a closed task', () => {
  const [a, b, c] = rowsOf({ tasks: [closed(1, { project: 'blog' }), closed(2, { status: 'closed', waiting: [7] }), closed(3, { status: 'closed', waiting: [7, 8, 9] })], reopened: [], known: {}, project: 'shop' });
  assert.deepEqual([a.project, b.project], ['blog', null]);
  assert.deepEqual([b.says, c.says], ['Closed. #7 was waiting for it.', 'Closed. #7, #8 and #9 were waiting for it.']);
});
