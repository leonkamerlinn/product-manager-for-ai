import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BOARD_COLUMNS, boardColumn, columnCounts } from '../web/src/board.ts';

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
