// The names of steps, in words: every step the server knows has some.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stepPart, stepWords } from '../src/shared/steps.ts';

test('every step of a task has words, and a short one for the left side', () => {
  for (const step of ['claim', 'plan', 'start', 'build', 'msg', 'check', 'verify', 'review', 'fix', 'finish', 'deliver']) {
    assert.doesNotMatch(stepWords(`${step}:7`), /:/, step);
    assert.notEqual(stepPart(`${step}:7`), null, step);
  }
  assert.deepEqual(['build:1', 'review:1', 'fix:1', 'finish:1'].map(stepPart), ['Building', 'In review', 'Being fixed', 'Being finished']);
  assert.deepEqual([stepWords('something:7'), stepPart('something:7')], ['something:7', null]);
});
