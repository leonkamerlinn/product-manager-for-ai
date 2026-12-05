import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextNeedsYou, turn } from '../web/src/turn.ts';

test('each status is someone\'s turn', () => {
  assert.equal(turn({ status: 'draft', released: 0 }, false), 'none', 'a draft you hold back is nobody\'s turn');
  assert.equal(turn({ status: 'draft', released: 1 }, false), 'claude', 'a draft sent to Claude waits for Claude');
  assert.equal(turn({ status: 'planning', released: 1 }, false), 'claude');
  assert.equal(turn({ status: 'waiting_for_me', released: 1 }, false), 'you');
  assert.equal(turn({ status: 'plan_accepted', released: 1 }, false), 'claude');
  assert.equal(turn({ status: 'in_progress', released: 1 }, false), 'claude');
  assert.equal(turn({ status: 'needs_review', released: 1 }, false), 'you');
  assert.equal(turn({ status: 'needs_review', released: 1 }, true), 'claude', 'Claude is checking your results');
  assert.equal(turn({ status: 'done', released: 1 }, false), 'none');
  assert.equal(turn({ status: 'closed', released: 0 }, false), 'none');
});

const task = (id: number, status: 'waiting_for_me' | 'needs_review' | 'in_progress', priority: 'high' | 'normal' | 'low' = 'normal', checking = false) =>
  ({ id, status, released: 1, checking, priority });

test('the next task that needs you skips the current one and takes high priority first', () => {
  const tasks = [
    task(1, 'waiting_for_me'),
    task(2, 'in_progress', 'high'),
    task(3, 'needs_review'),
    task(4, 'waiting_for_me', 'high'),
    task(5, 'needs_review', 'high', true),
  ];
  assert.equal(nextNeedsYou(tasks, 3)?.id, 4, 'high priority first');
  assert.equal(nextNeedsYou(tasks, 4)?.id, 3, 'then the newest; the current task is skipped');
});

test('nothing else needs you', () => {
  assert.equal(nextNeedsYou([task(1, 'waiting_for_me'), task(2, 'in_progress')], 1), null);
  assert.equal(nextNeedsYou([], 1), null);
});
