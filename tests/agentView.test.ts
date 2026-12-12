// What the task page's Agent section makes of the runner's feed: runs grouped, steps named, tool
// names short, diffs read line by line, and when to follow the newest entry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffRows, following, groupRuns, openAfter, stepLabel, toolName } from '../web/src/agentView.ts';
import type { AgentEntry } from '../server/domain/types.ts';

test('stepLabel names each kind of step', () => {
  assert.equal(stepLabel('claim'), 'Planning');
  assert.equal(stepLabel('plan:2'), 'Revising the plan');
  assert.equal(stepLabel('msg:41'), 'Reading your message');
  assert.equal(stepLabel('start:3'), 'Starting the build');
  assert.equal(stepLabel('build:3'), 'Building');
  assert.equal(stepLabel('check:12'), 'Checking your results');
  assert.equal(stepLabel('something-new'), 'something-new');
});

let id = 0;
const e = (run_id: string, seq: number, kind: AgentEntry['kind'], data: Record<string, unknown>, at = `2026-12-13T10:00:0${seq}.000Z`): AgentEntry => ({ id: ++id, run_id, seq, at, kind, data });

test('groupRuns groups by run, newest first, with the start and end facts', () => {
  const entries = [
    e('r1', 1, 'run', { phase: 'start', step: 'claim', profile: 'claude2', model: 'opus', effort: null, resumed: false }),
    e('r1', 2, 'text', { text: 'Planning.' }),
    e('r1', 3, 'run', { phase: 'end', outcome: 'ok', duration_ms: 1000 }),
    e('r2', 1, 'run', { phase: 'start', step: 'build:1', profile: 'claude', model: null, effort: 'high', resumed: true }),
    e('r2', 2, 'tool', { id: 't', name: 'Bash', summary: 'npm test' }),
  ];
  const runs = groupRuns(entries);
  assert.deepEqual(
    runs.map((r) => [r.runId, r.label, r.profile, r.model, r.outcome, r.endedAt === null, r.entries.length]),
    [
      ['r2', 'Building', 'claude', null, null, true, 1],
      ['r1', 'Planning', 'claude2', 'opus', 'ok', false, 1],
    ],
  );
  assert.equal(runs[1].startedAt, '2026-12-13T10:00:01.000Z');
  // A run whose start was cut away still shows.
  assert.deepEqual(groupRuns([e('r3', 9, 'text', { text: 'late' })]).map((r) => [r.runId, r.label, r.entries.length]), [['r3', 'Run', 1]]);
});

test('toolName drops the server prefix of an MCP tool', () => {
  assert.equal(toolName('mcp__pm__report_progress'), 'report_progress');
  assert.equal(toolName('mcp__plugin_x__deep__thing'), 'deep__thing');
  assert.equal(toolName('Bash'), 'Bash');
});

test('diffRows reads a unified diff line by line', () => {
  const rows = diffRows('diff --git a/x b/x\nindex 1..2\n--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n same\n-old\n+new\n');
  assert.deepEqual(
    rows.map((r) => r.kind),
    ['meta', 'meta', 'meta', 'meta', 'hunk', 'ctx', 'del', 'add'],
  );
  assert.equal(rows[6].text, '-old');
  // The feed's own diffs have no header.
  assert.deepEqual(diffRows('-a\n+b').map((r) => r.kind), ['del', 'add']);
});

test('following is true at the bottom and false after scrolling up', () => {
  assert.equal(following({ scrollTop: 560, scrollHeight: 1000, clientHeight: 400 }), true);
  assert.equal(following({ scrollTop: 200, scrollHeight: 1000, clientHeight: 400 }), false);
  assert.equal(following({ scrollTop: 0, scrollHeight: 300, clientHeight: 400 }), true);
});

test('the section opens when a run starts and never closes by itself', () => {
  assert.equal(openAfter({ open: false, running: true, wasRunning: false }), true);
  assert.equal(openAfter({ open: true, running: false, wasRunning: true }), true, 'a run that ends leaves it open');
  assert.equal(openAfter({ open: false, running: false, wasRunning: true }), false, 'closed by hand stays closed');
  assert.equal(openAfter({ open: false, running: true, wasRunning: true }), false, 'closed by hand during a run stays closed');
});
