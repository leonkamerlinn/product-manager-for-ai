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
    'color #333',
    'colour: #444',
    'GitHub issue #7',
    'GitHub issues #7',
    'PRs #24 and #25',
    'pull request #26, #27',
    'pull requests #28, #29 and #30',
    'PRs #24, #25, and #26',
    'PRs #24-#26',
    'PRs #24 – #26',
    'PR #24 / #25',
  ]) {
    assert.deepEqual([...taskRefs(text)], [], text);
  }
  assert.deepEqual([...taskRefs('Step 2 is #19. Fixes issue #12.')], [19, 12], 'in this app an issue is a task');
});

test('real mentions near those words still count', () => {
  for (const [text, want] of [
    ['Next step: #19', [19]],
    ['Next steps: #19, #20 and #21', [19, 20, 21]],
    ['Follow the steps #19 describes', [19]],
    ['Fix the colors #19 reported', [19]],
    ['step-by-step: #19', [19]],
    ['## Steps\n\n#19 must land first', [19]],
    ['Steps:\n\n#19 then #20', [19, 20]],
    ['Step `x` #19', [19]],
  ] as const) {
    assert.deepEqual([...taskRefs(text)], want, text);
  }
});

test('code blocks inside list items, and fences closed by the other character, hide their mentions', () => {
  assert.deepEqual([...taskRefs('1. Change X:\n   ```ts\n   a();\n\n   background: #333;\n   ```\n')], []);
  assert.deepEqual([...taskRefs(' ```\n x #8\n\n y #9\n ```\n#10')], [10]);
  assert.deepEqual([...taskRefs('```\n#8\n```~~\n#9\n```\n#10')], [10]);
});

test('crafted texts with many backticks or brackets stay fast', () => {
  const ticks = Array.from({ length: 1400 }, (_, k) => '`'.repeat(k + 1) + ' x').join(' ') + ' #5';
  let t0 = performance.now();
  assert.deepEqual([...taskRefs(ticks)], [5]);
  assert.ok(performance.now() - t0 < 500, `backticks took ${Math.round(performance.now() - t0)} ms`);
  const brackets = '['.repeat(20000) + ' #6';
  t0 = performance.now();
  assert.deepEqual([...taskRefs(brackets)], [6]);
  assert.ok(performance.now() - t0 < 500, `brackets took ${Math.round(performance.now() - t0)} ms`);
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
  assert.ok(performance.now() - t0 < 500, `took ${Math.round(performance.now() - t0)} ms`);
});

test('a long list of pull requests stays pull requests to its end', () => {
  const list = Array.from({ length: 16 }, (_, i) => `#${101 + i}`).join(', ');
  assert.deepEqual([...taskRefs(`Merged PRs ${list}. Next: #19`)], [19]);
  assert.deepEqual([...taskRefs(`PRs ${list} and ${'#117'}`)], []);
});

test('"the section #19 added" is a mention; "Section #19" is a section', () => {
  assert.deepEqual([...taskRefs('the section #19 added')], [19]);
  assert.deepEqual([...taskRefs('this step #19 adds')], [19]);
  assert.deepEqual([...taskRefs('Section #19')], []);
  assert.deepEqual([...taskRefs('see step #2')], []);
});

test('a list never continues onto the next line, so bullets after a PR are still mentions', () => {
  assert.deepEqual([...taskRefs('Depends on PR #12\n- #19 for the API\n- #20 for the UI')], [19, 20]);
  assert.deepEqual([...taskRefs('Opened PR #42\n\n- #7 still blocked\n- #8 done')], [7, 8]);
  assert.deepEqual([...taskRefs('PRs #1, #2 and\n\n#19 is next')], [19]);
});

test('a list takes the meaning of its first item, however long', () => {
  const nums = Array.from({ length: 31 }, (_, i) => 10 + i);
  assert.deepEqual([...taskRefs(`This section ${nums.map((n) => `#${n}`).join(', ')}`)], nums);
});
