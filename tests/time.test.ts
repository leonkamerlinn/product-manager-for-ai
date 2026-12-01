import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ago, when } from '../web/src/time.ts';

test('ago reads like a person would say it', () => {
  const now = Date.parse('2026-12-01T12:00:00Z');
  const at = (ms: number) => new Date(now - ms).toISOString();
  assert.equal(ago(at(10_000), now), 'just now');
  assert.equal(ago(at(4 * 60_000), now), '4 min ago');
  assert.equal(ago(at(3 * 3600_000), now), '3 h ago');
  assert.equal(ago(at(26 * 3600_000), now), '1 day ago');
  assert.equal(ago(at(3 * 86400_000), now), '3 days ago');
  assert.equal(ago(new Date(now + 60_000).toISOString(), now), 'just now', 'a clock a little ahead is not "in the future"');
  assert.equal(ago(at(10 * 86400_000), now), when(at(10 * 86400_000)), 'older than a week shows the date');
});
