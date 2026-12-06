import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BOARD_COLUMNS, boardColumn, closedColumn, columnCounts } from '../web/src/board.ts';

test('each status lands in its stage column', () => {
  assert.equal(boardColumn({ status: 'draft', released: 0 }), 'draft');
  assert.equal(boardColumn({ status: 'draft', released: 1 }), 'planning', 'a draft sent to Claude is queued for planning');
  assert.equal(boardColumn({ status: 'planning', released: 1 }), 'planning');
  assert.equal(boardColumn({ status: 'waiting_for_me', released: 1 }), 'plan');
  assert.equal(boardColumn({ status: 'plan_accepted', released: 1 }), 'building');
  assert.equal(boardColumn({ status: 'in_progress', released: 1 }), 'building');
  assert.equal(boardColumn({ status: 'needs_review', released: 1 }), 'review');
  assert.equal(boardColumn({ status: 'done', released: 1 }), 'done');
  assert.equal(boardColumn({ status: 'closed', released: 0 }), 'closed');
});

test('the columns run in the order a task moves', () => {
  assert.deepEqual(
    BOARD_COLUMNS.map((c) => c.key),
    ['draft', 'planning', 'plan', 'building', 'review', 'done', 'closed'],
  );
  assert.deepEqual(
    BOARD_COLUMNS.map((c) => c.title),
    ['Draft', 'Planning', 'Plan for you', 'In progress', 'Review', 'Done', 'Closed'],
  );
  assert.deepEqual(BOARD_COLUMNS.filter((c) => c.you).map((c) => c.key), ['plan', 'review'], 'the columns that need you');
});

test('column counts tell the page when only closed tasks match', () => {
  const counts = columnCounts([
    { status: 'closed', released: 1 },
    { status: 'closed', released: 0 },
    { status: 'draft', released: 1 },
  ]);
  assert.equal(counts.closed, 2);
  assert.equal(counts.planning, 1);
  assert.equal(counts.review, 0);
});

test('a search shows the Closed column without sliding the board to it', () => {
  assert.deepEqual(closedColumn(false, true, 2), { shown: true, reveal: false, notedOnly: false }, 'a search that matches closed tasks');
  assert.deepEqual(closedColumn(true, false, 0), { shown: true, reveal: true, notedOnly: false }, 'Show closed, pressed by the user');
  assert.deepEqual(closedColumn(true, true, 2), { shown: true, reveal: true, notedOnly: false });
  assert.deepEqual(closedColumn(false, true, 0), { shown: false, reveal: false, notedOnly: false }, 'a search with no closed match');
  assert.deepEqual(closedColumn(false, false, 3), { shown: false, reveal: false, notedOnly: false }, 'closed tasks stay out of the way');
});

test('the Closed column shows while a closed task has a note the user has not seen, with only such tasks', () => {
  assert.deepEqual(closedColumn(false, false, 3, true), { shown: true, reveal: false, notedOnly: true });
  assert.equal(closedColumn(false, false, 3, false).shown, false);
  assert.equal(closedColumn(false, false, 3).notedOnly, false);
  // Asked for, or found by a search, the column shows every closed task.
  assert.deepEqual(closedColumn(true, false, 3, true), { shown: true, reveal: true, notedOnly: false });
  assert.deepEqual(closedColumn(false, true, 2, true), { shown: true, reveal: false, notedOnly: false });
});
