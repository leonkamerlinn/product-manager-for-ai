import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hiddenComments, leftAfterAdd, type Removed } from '../web/src/commentDraft.ts';

const comment = (id: number, created_at: string) => ({ id, created_at });

test('a deleted comment is hidden, and can be brought back while its undo time runs', () => {
  const removed: Removed = new Map([
    [1, { at: '2026-12-05T10:00:00.000Z', undo: true }],
    [2, { at: '2026-12-05T10:01:00.000Z', undo: false }],
  ]);
  const { hidden, undoable } = hiddenComments(
    [comment(1, '2026-12-05T10:00:00.000Z'), comment(2, '2026-12-05T10:01:00.000Z'), comment(3, '2026-12-05T10:02:00.000Z')],
    removed,
  );
  assert.deepEqual([...hidden], [1, 2]);
  assert.deepEqual([...undoable], [1], 'only the one whose delete has not gone to the server');
});

test('a new comment that gets a deleted comment\'s id is shown', () => {
  // The database gives the id of a deleted comment to the next one.
  const removed: Removed = new Map([[7, { at: '2026-12-05T10:00:00.000Z', undo: false }]]);
  const { hidden, undoable } = hiddenComments([comment(7, '2026-12-05T10:00:09.000Z')], removed);
  assert.deepEqual([...hidden], []);
  assert.deepEqual([...undoable], []);
});

test('what was typed while a comment was being added stays in the box', () => {
  assert.equal(leftAfterAdd('Fix the header', 'Fix the header'), '', 'nothing typed since: the box empties');
  assert.equal(leftAfterAdd('Fix the header and the footer', 'Fix the header'), 'and the footer', 'typed on: the rest stays');
  assert.equal(leftAfterAdd('Fix the header\n\nAlso the logo', 'Fix the header'), 'Also the logo');
  assert.equal(leftAfterAdd('Fix the footer', 'Fix the header'), 'Fix the footer', 'changed: nothing is thrown away');
  assert.equal(leftAfterAdd('', 'Fix the header'), '');
});
