// What the menu bar app reads: a feed file and a git file, as the runner writes them. The Swift
// tests decode the same two fixtures, so a change to either format fails here first: write the
// fixture again and change the app's model with it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { feedLine, type FeedEntry } from '../runner/feed.ts';
import { gitJson, type GitView } from '../runner/gitView.ts';

const FIXTURES = join(import.meta.dirname, '..', 'apps', 'macos', 'Tests', 'PlanDeskCoreTests', 'Fixtures');
const at = (s: number) => `2026-12-13T10:00:${String(s).padStart(2, '0')}.000Z`;

/** One entry of every kind, as a run of task #33 would write them. */
export const ENTRIES: FeedEntry[] = [
  {
    seq: 1,
    at: at(0),
    kind: 'run',
    data: {
      phase: 'start',
      step: 'build:2',
      profile: 'claude2',
      model: 'claude-opus-5-5',
      effort: 'high',
      resumed: true,
      task_id: 33,
      title: 'Tooling: one npm run check',
      project: 'private-transfer-dubrovnik',
      task_url: 'https://desk.example/#/t/33',
      worktree: '/Users/me/.plandesk/worktrees/private-transfer-dubrovnik/task-33',
      branch: 'pm/33-tooling-one-npm-run-check',
      base: 'origin/main',
    },
  },
  { seq: 2, at: at(1), kind: 'thinking', data: { text: 'The language build stamps the sitemap.' } },
  { seq: 3, at: at(2), kind: 'text', data: { text: 'Ändern: "check" script next line' } },
  { seq: 4, at: at(3), kind: 'tool', data: { id: 't1', name: 'Bash', summary: 'npm run check' } },
  { seq: 5, at: at(4), kind: 'result', data: { id: 't1', ok: true, image: false, text: '> check\nbuilt' } },
  { seq: 6, at: at(5), kind: 'edit', data: { id: 't2', name: 'Edit', file: '/w/package.json', added: 1, removed: 0, diff: '+    "check": "npm run build"' } },
  { seq: 7, at: at(6), kind: 'result', data: { id: 't2', ok: false, image: false, text: 'x'.repeat(10), cut: true } },
  { seq: 8, at: at(7), kind: 'gate', data: { passed: false, text: 'The tests failed.' } },
  { seq: 9, at: at(8), kind: 'run', data: { phase: 'end', outcome: 'ok', detail: null, duration_ms: 480000, cost_usd: 0.42, tokens: 52000 } },
];

export const VIEW: GitView = {
  at: at(9),
  branch: 'pm/33-tooling-one-npm-run-check',
  base: 'origin/main',
  ahead: 2,
  behind: 1,
  worktree: '/Users/me/.plandesk/worktrees/private-transfer-dubrovnik/task-33',
  commits: [{ sha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678', subject: 'Add npm run check', at: '2026-12-13T09:58:00+01:00' }],
  files: [
    { path: 'package.json', status: 'M', uncommitted: false, added: 1, removed: 0, binary: false, diff: '@@ -1 +1,2 @@\n {\n+  "check": "x"\n', cut: false },
    { path: 'docs/ü "q".md', status: 'A', uncommitted: true, added: 2, removed: 0, binary: false, diff: null, cut: true },
    { path: 'logo.png', status: 'A', uncommitted: true, added: null, removed: null, binary: true, diff: null, cut: false },
  ],
  uncommitted: 2,
  cut: true,
};

test('a feed file is the entries as JSON lines, line separators escaped', () => {
  assert.equal(ENTRIES.map(feedLine).join(''), readFileSync(join(FIXTURES, 'feed.jsonl'), 'utf8'));
  assert.ok(!feedLine(ENTRIES[2]).slice(0, -1).includes(' '));
});

test('a git file is the view as pretty JSON', () => {
  assert.equal(gitJson(VIEW), readFileSync(join(FIXTURES, 'git.json'), 'utf8'));
});
