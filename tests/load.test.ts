import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Lru, retryDelay } from '../web/src/load.ts';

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
