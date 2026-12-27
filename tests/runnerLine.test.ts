import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runnerLine, runTag } from '../web/src/runnerLine.ts';
import type { RunnerInfo, Runtime } from '../server/domain/types.ts';

const NOW = Date.parse('2026-12-11T12:00:00.000Z');
const minAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();

const runner = (more: Partial<RunnerInfo> = {}): RunnerInfo => ({
  id: 'runner-mini-01',
  host: 'mac-mini',
  version: '0.1.0',
  projects: [{ name: 'demo', deliver: 'pr' }],
  drivers: [{ name: 'claude', ok: true, detail: '' }],
  max_active_tasks: 2,
  running: 1,
  paused: false,
  can: ['deliver'],
  review: null,
  antigravity: null,
  last_seen_at: minAgo(0),
  connected: true,
  ...more,
});

const runtime = (more: Partial<Runtime> = {}): Runtime => ({
  runner_id: 'runner-mini-01',
  host: 'mac-mini',
  execution_location: 'local_mac',
  agent_profile: 'claude',
  session_id: null,
  cloud_session_url: null,
  state: 'running',
  item_key: 'claim',
  attempts: 1,
  detail: '',
  started_at: minAgo(1),
  updated_at: minAgo(1),
  ...more,
});

test('a connected runner', () => {
  assert.deepEqual(runnerLine(runner(), NOW), { tone: 'ok', text: 'A runner on mac-mini serves this project (1 of 2 running).' });
  assert.equal(runnerLine(runner({ running: 0, max_active_tasks: 1 }), NOW)?.text, 'A runner on mac-mini serves this project (0 of 1 running).');
  assert.deepEqual(runnerLine(runner({ paused: true }), NOW), { tone: 'quiet', text: 'The runner on mac-mini is paused.' });
});

test('a runner that went quiet', () => {
  assert.deepEqual(runnerLine(runner({ connected: false, last_seen_at: minAgo(12) }), NOW), {
    tone: 'quiet',
    text: 'The runner on mac-mini was last seen 12 min ago.',
  });
  assert.equal(
    runnerLine(runner({ connected: false, paused: true, last_seen_at: minAgo(180) }), NOW)?.text,
    'The runner on mac-mini was last seen 3 h ago.',
    'gone matters more than paused',
  );
  assert.equal(runnerLine(null, NOW), null, 'no runner ever served the project');
});

test('the tag', () => {
  assert.equal(runTag(runtime()), 'Running on mac-mini');
  assert.equal(runTag(runtime({ host: '' })), 'Running', 'a runner that is no longer known');
  for (const state of ['stopped', 'waiting', 'gave_up'] as const) assert.equal(runTag(runtime({ state })), null, state);
  assert.equal(runTag(null), null);
});
