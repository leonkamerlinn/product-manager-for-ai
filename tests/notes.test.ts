import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keepNoted, taskNotes, unseenNote } from '../web/src/notes.ts';

const p = (id: number, kind: 'note' | 'review_summary' | 'task_note') => ({ id, task_id: 1, kind, text: `text ${id}`, created_at: '2026-12-06T10:00:00.000Z' });

test("Claude's notes on the task are kept apart from its progress", () => {
  const all = [p(1, 'note'), p(2, 'task_note'), p(3, 'review_summary'), p(4, 'task_note')];
  assert.deepEqual(taskNotes(all).map((n) => n.id), [2, 4]);
  assert.deepEqual(taskNotes([p(1, 'note')]), []);
});

test('the newest note, while the user has not seen it', () => {
  const all = [p(1, 'note'), p(2, 'task_note'), p(4, 'task_note'), p(5, 'note')];
  assert.equal(unseenNote(all, 0), 4);
  assert.equal(unseenNote(all, 2), 4);
  assert.equal(unseenNote(all, 4), null);
  // Progress notes are not notes on the task: nothing to see.
  assert.equal(unseenNote([p(1, 'note'), p(3, 'review_summary')], 0), null);
  assert.equal(unseenNote([], 0), null);
});

test('a folded or capped group still shows a task with a note the user has not seen', () => {
  const rows = [1, 2, 3, 4].map((id) => ({ id, new_note: id === 4 }));
  assert.deepEqual(keepNoted(rows, 2).map((r) => r.id), [1, 2, 4], 'the first two, and the one with a note');
  assert.deepEqual(keepNoted(rows, 0).map((r) => r.id), [4], 'folded');
  assert.deepEqual(keepNoted(rows, 10).map((r) => r.id), [1, 2, 3, 4]);
  assert.deepEqual(keepNoted([{ id: 1, new_note: false }], 0), []);
});
