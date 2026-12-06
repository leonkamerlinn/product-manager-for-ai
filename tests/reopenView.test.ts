import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pendingCheck } from '../web/src/checks.ts';
import { canReopen, justReopened, reopenEffect } from '../web/src/reopen.ts';

test('only a done or closed task offers Reopen', () => {
  assert.equal(canReopen('done'), true);
  assert.equal(canReopen('closed'), true);
  for (const s of ['draft', 'planning', 'waiting_for_me', 'plan_accepted', 'in_progress', 'needs_review'] as const) {
    assert.equal(canReopen(s), false, s);
  }
});

test('the page says what reopening will do before it is done', () => {
  assert.equal(
    reopenEffect('done'),
    'It goes back to your review. Then write what is wrong as a comment and press Request changes, and Claude plans the fix.',
  );
  assert.equal(reopenEffect('closed'), 'It goes back to where it was when you closed it, and Claude may work on it again.');
});

test('a task counts as just reopened until something else happens to it', () => {
  const at = '2026-12-06T10:00:00.000Z';
  const task = { status: 'needs_review' as const, updated_at: at };
  assert.equal(justReopened({ task, reopened: { from: 'done', reopened_at: at } }), 'done');
  assert.equal(justReopened({ task, reopened: { from: 'closed', reopened_at: '2026-12-06T10:00:00.004Z' } }), 'closed', 'written a moment after the status');
  assert.equal(justReopened({ task, reopened: null }), null);
  assert.equal(
    justReopened({ task: { status: 'planning', updated_at: '2026-12-06T11:30:00.000Z' }, reopened: { from: 'done', reopened_at: at } }),
    null,
    'the task moved on since',
  );
  assert.equal(
    justReopened({ task: { status: 'done', updated_at: at }, reopened: { from: 'done', reopened_at: at } }),
    null,
    'done or closed again is not reopened',
  );
});

test('a check request waits for Claude until it is answered, or a reopening dropped it', () => {
  const check = { id: 7, kind: 'check_done' };
  const detail = (over: object = {}) => ({
    task: { status: 'needs_review' as const },
    messages: [{ id: 3, kind: 'accept' }, check],
    checks: [] as { message_id: number }[],
    dropped_checks: [] as number[],
    ...over,
  });
  assert.equal(pendingCheck(detail())?.id, 7);
  assert.equal(pendingCheck(detail({ checks: [{ message_id: 7 }] })), null, 'Claude answered it');
  assert.equal(pendingCheck(detail({ dropped_checks: [7] })), null, 'you marked the task done yourself, then reopened it');
  assert.equal(pendingCheck(detail({ messages: [check, { id: 9, kind: 'review_changes' }] })), null, 'you wrote something else since');
  assert.equal(pendingCheck(detail({ task: { status: 'done' as const } })), null);
});
