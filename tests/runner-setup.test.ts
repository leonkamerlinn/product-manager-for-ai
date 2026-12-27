// A project's setup command: what it said, and an end to one that does not end.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setUp } from '../runner/setup.ts';
import { isolateGit, tmp } from './support/git.ts';

isolateGit();

test('what it said last, when it fails', async () => {
  assert.equal(await setUp('true', tmp('setup'), { limitMs: 5000 }), null);
  assert.equal(await setUp('echo no such package; exit 3', tmp('setup'), { limitMs: 5000 }), 'no such package');
});

test('one that does not listen ends all the same', async () => {
  const from = Date.now();
  assert.notEqual(await setUp("trap '' TERM; echo at it; for i in 1 2 3 4 5 6 7 8 9 10 11 12; do sleep 1; done", tmp('setup'), { limitMs: 300, graceMs: 300 }), null);
  assert.ok(Date.now() - from < 5000, `it took ${Date.now() - from} ms`);
});
