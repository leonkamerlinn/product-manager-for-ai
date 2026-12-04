import { test } from 'node:test';
import assert from 'node:assert/strict';
import { taskRefs } from '../server/domain/refs.ts';

test('taskRefs finds #N in prose, lists and tables', () => {
  assert.deepEqual([...taskRefs('Blocked by #24; step 2 is #19.\n- see #8\n| #12 | waiting |')].sort((a, b) => a - b), [8, 12, 19, 24]);
});

test('taskRefs ignores pull requests, code, links to the app and look-alikes', () => {
  for (const text of [
    'Merged PR #13.',
    'Opened pull request #14.',
    '`#8`',
    '```\nsee #8\n```',
    'https://pm.example.com/#/t/22',
    'a#8',
    '&#8217;',
    '##8',
    '#0',
    'Opened PR [#13](https://github.com/o/r/pull/13)',
    '[#13](https://github.com/o/r/pull/13)',
    '[see #8](https://example.com/x)',
  ]) {
    assert.deepEqual([...taskRefs(text)], [], text);
  }
  assert.deepEqual([...taskRefs('`#8` but #9')], [9]);
});
