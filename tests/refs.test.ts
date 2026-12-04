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

test('look-alikes that are not tasks: sections, steps, colours, GitHub issues, lists of pull requests', () => {
  for (const text of [
    'Section #10',
    'see section #4',
    'Step #2 fails',
    'steps #3',
    'color #333',
    'colour: #444',
    'GitHub issue #7',
    'GitHub issues #7',
    'PRs #24 and #25',
    'pull request #26, #27',
    'pull requests #28, #29 and #30',
  ]) {
    assert.deepEqual([...taskRefs(text)], [], text);
  }
  assert.deepEqual([...taskRefs('Step 2 is #19. Fixes issue #12.')], [19, 12], 'in this app an issue is a task');
});

test('stray backticks and unusual fences do not hide mentions', () => {
  assert.deepEqual([...taskRefs("don't use ` here, see #14\n\nAlso #15 and `x`")], [14, 15]);
  assert.deepEqual([...taskRefs('````\n```\n#8\n```\n````\n#10')], [10], 'a shorter fence inside does not close it');
  assert.deepEqual([...taskRefs('```\n#8\n```js\n#9\n```\n#10')], [10], 'a fence with an info string does not close it');
});

test('a long text with many pull requests stays fast', () => {
  const text = Array.from({ length: 20000 }, (_, i) => `PR #${i + 1} then task #${i + 1}.`).join(' ');
  const t0 = performance.now();
  assert.equal(taskRefs(text).size, 20000);
  assert.ok(performance.now() - t0 < 150, `took ${Math.round(performance.now() - t0)} ms`);
});
