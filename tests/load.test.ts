import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, failureMessage, fetchFailure, Lru, retryDelay, worthRetrying } from '../web/src/load.ts';

test('retry waits 3 s, 10 s, then 30 s', () => {
  assert.equal(retryDelay(0), 3000);
  assert.equal(retryDelay(1), 10_000);
  assert.equal(retryDelay(2), 30_000);
  assert.equal(retryDelay(7), 30_000, 'every later attempt waits 30 s');
});

test('the cache keeps the newest entries', () => {
  const cache = new Lru<string>(2);
  cache.set('a', 'A');
  cache.set('b', 'B');
  assert.equal(cache.get('a'), 'A', 'reading an entry makes it the newest');
  cache.set('c', 'C');
  assert.equal(cache.get('b'), undefined, 'the oldest entry is dropped');
  assert.equal(cache.get('a'), 'A');
  assert.equal(cache.get('c'), 'C');
});

test('setting an entry again replaces it and makes it the newest', () => {
  const cache = new Lru<string>(2);
  cache.set('a', 'A');
  cache.set('b', 'B');
  cache.set('a', 'A2');
  cache.set('c', 'C');
  assert.equal(cache.get('a'), 'A2');
  assert.equal(cache.get('b'), undefined);
});

test('delete removes an entry', () => {
  const cache = new Lru<string>(2);
  cache.set('a', 'A');
  cache.delete('a');
  assert.equal(cache.get('a'), undefined);
});

test('a request that never got an answer says so in plain words', () => {
  const e = fetchFailure(new TypeError('Failed to fetch'), true);
  assert.ok(e instanceof ApiError);
  assert.equal(e.message, "Can't reach Plan desk. Check your connection and try again.");
  assert.equal(e.code, 'unreachable');
  assert.equal(fetchFailure(new TypeError('Load failed'), false).message, "You're offline. Try again when you're back online.");
});

test('a cancelled request stays a cancellation', () => {
  const abort = new DOMException('The user aborted a request.', 'AbortError');
  assert.equal(fetchFailure(abort, true), abort);
});

test("a proxy's answer while the app restarts is not shown as it is", () => {
  assert.equal(failureMessage(502, null), "Plan desk isn't answering right now. Try again in a moment.");
  assert.equal(failureMessage(504, null), "Plan desk isn't answering right now. Try again in a moment.");
  assert.equal(failureMessage(502, 'The helper failed: no credit.'), 'The helper failed: no credit.', "the server's own message wins");
  assert.equal(failureMessage(500, null), 'Request failed (500).', 'an empty body is not an empty message');
  assert.equal(failureMessage(409, 'Task 3 is already done.'), 'Task 3 is already done.');
});

test('a load is tried again when the server was not reached or failed, not when it refused', () => {
  assert.equal(worthRetrying(fetchFailure(new TypeError('Failed to fetch'), true)), true);
  assert.equal(worthRetrying(new ApiError(502, 'unreachable', 'x')), true);
  assert.equal(worthRetrying(new ApiError(409, 'invalid_state', 'x')), false);
  assert.equal(worthRetrying(new Error('anything else')), true);
});
