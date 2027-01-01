// What the owner wrote on a task and never sent: Claude does not see it once the task is done.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unsentOf } from '../server/domain/unsent.ts';

type Detail = Parameters<typeof unsentOf>[0];
const step = (id: number, round: number, result: { outcome: string | null; note: string } | null, sent: number | null = null) => ({ id, round, sent_message_id: sent, result }) as unknown as Detail['tests'][number];
const detail = (o: Partial<Record<keyof Detail, unknown>>): Detail => ({ task: { status: 'needs_review' }, tests: [], comments: [], reply_images: [], ...o }) as Detail;

test('nothing unsent says nothing; a step that went well is nothing to send', () => {
  assert.equal(unsentOf(detail({})), null);
  assert.equal(unsentOf(detail({ tests: [step(1, 1, { outcome: 'pass', note: '' }), step(2, 1, null)] })), null);
  assert.equal(unsentOf(detail({ comments: [{ id: 1, sent_message_id: 4 }] })), null);
});

test('failures, skips, notes and pictures of the newest round, and comments', () => {
  const tests = [step(1, 1, { outcome: 'fail', note: '' }), step(2, 2, { outcome: 'fail', note: '' }), step(3, 2, { outcome: 'pass', note: 'Slow.' }), step(4, 2, { outcome: 'pass', note: '' }), step(5, 2, { outcome: 'skip', note: '' }, 9)];
  assert.deepEqual(unsentOf(detail({ tests })), { count: 2, words: "2 steps have results you haven't sent (failures, skips, notes or screenshots)" });
  assert.deepEqual(unsentOf(detail({ tests, reply_images: [{ step_id: 4 }] }))!.count, 3);
  assert.deepEqual(unsentOf(detail({ comments: [{ id: 1, sent_message_id: null }] })), { count: 1, words: "You have 1 comment you haven't sent" });
  assert.equal(unsentOf(detail({ tests: [tests[1]], comments: [{ id: 1, sent_message_id: null }, { id: 2, sent_message_id: null }] }))!.words, "1 step has results you haven't sent (failures, skips, notes or screenshots), and you have 2 comments you haven't sent");
});

test('results of a task that does not wait for a test are not counted', () => {
  assert.equal(unsentOf(detail({ task: { status: 'in_progress' }, tests: [step(1, 1, { outcome: 'fail', note: '' })] })), null);
});
