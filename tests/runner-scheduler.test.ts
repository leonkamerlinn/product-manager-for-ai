// Which runs the runner starts: a pure function of the queue, what is running, the config and the limits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, type RunnerConfig } from '../runner/config.ts';
import { schedule } from '../runner/scheduler.ts';
import type { RunnerItem, Runtime } from '../server/domain/types.ts';

const NOW = Date.parse('2026-12-11T12:00:00Z');

function config(more: Partial<RunnerConfig> = {}): RunnerConfig {
  const c = loadConfig(mkdtempSync(join(tmpdir(), 'plandesk-sched-')));
  c.repos = { alpha: { path: '/repos/alpha' }, beta: { path: '/repos/beta' } };
  return { ...c, ...more };
}

function runtime(more: Partial<Runtime> = {}): Runtime {
  return {
    runner_id: 'runner-mini-01',
    host: 'mac-mini',
    execution_location: 'local_mac',
    agent_profile: 'claude',
    session_id: null,
    cloud_session_url: null,
    state: 'stopped',
    item_key: 'claim',
    attempts: 1,
    detail: '',
    started_at: null,
    updated_at: '2026-12-11T11:00:00.000Z',
    ...more,
  };
}

function item(task_id: number, more: Partial<RunnerItem> = {}): RunnerItem {
  return {
    task_id,
    title: `Task ${task_id}`,
    kind: 'feature',
    tags: [],
    priority: 'normal',
    status: 'draft',
    next_step: 'Queued for you.',
    hold: null,
    project: 'alpha',
    key: 'claim',
    execution: { agent_profile: null, model: null, effort_level: null },
    runtime: null,
    deliver: 'branch',
    git: null,
    waits_for_prs: [],
    undelivered_waits: [],
    hands_in: 'runner',
    hand_in: null,
    prompt: `prompt for ${task_id}`,
    ...more,
  };
}

const plan = (items: RunnerItem[], more: Partial<Parameters<typeof schedule>[0]> = {}) =>
  schedule({ items, running: [], config: config(), limited: {}, now: NOW, ...more });

test('starts items in queue order up to max_active_tasks', () => {
  const out = plan([item(5), item(2), item(9)]);
  assert.deepEqual(out.start.map((s) => s.item.task_id), [5, 2]);
  assert.deepEqual(out.skipped, [{ task_id: 9, reason: 'Waits for a free place: 2 tasks run at once.' }]);

  // What is running already takes its places.
  const one = plan([item(5), item(2), item(9)], { running: [7] });
  assert.deepEqual(one.start.map((s) => s.item.task_id), [5]);
  assert.deepEqual(plan([item(5)], { running: [7, 8] }).start, []);
  assert.deepEqual(plan([item(5), item(2), item(9)], { config: config({ max_active_tasks: 3 }) }).start.length, 3);
});

test('skips manual, gave_up, a project with no repository, a task already running', () => {
  const out = plan(
    [
      item(1, { execution: { agent_profile: 'manual', model: null, effort_level: null } }),
      item(2, { runtime: runtime({ state: 'gave_up', attempts: 3 }) }),
      item(3, { project: 'gamma' }),
      item(4),
      item(5),
    ],
    { running: [4] },
  );
  assert.deepEqual(out.start.map((s) => s.item.task_id), [5]);
  const why = Object.fromEntries(out.skipped.map((s) => [s.task_id, s.reason]));
  assert.match(why[1], /by hand/);
  assert.match(why[2], /gave up/);
  assert.match(why[3], /gamma/);
  assert.equal(why[4], undefined, 'a running task is not a skip: it is being worked on');

  // The runner gave up on a step, not on the task: a new step starts again.
  const next = plan([item(2, { key: 'plan:0', runtime: runtime({ state: 'gave_up', attempts: 3, item_key: 'claim' }) })]);
  assert.deepEqual(next.start.map((s) => s.item.task_id), [2]);
});

test('paused starts nothing', () => {
  const out = plan([item(1), item(2)], { config: config({ paused: true }) });
  assert.deepEqual(out.start, []);
  assert.deepEqual(out.skipped.map((s) => s.reason), ['The runner is paused.', 'The runner is paused.']);
});

test("the task's profile, else the default profile", () => {
  const out = plan(
    [item(1), item(2, { execution: { agent_profile: 'claude2', model: 'haiku', effort_level: 'low' } }), item(3)],
    { config: config({ max_active_tasks: 5, default_profile: 'claude' }) },
  );
  assert.deepEqual(out.start.map((s) => s.profile), ['claude', 'claude2', 'claude']);
  assert.deepEqual(plan([item(1)], { config: config({ default_profile: 'claude2' }) }).start.map((s) => s.profile), ['claude2']);

  // A profile with no driver on this Mac starts nothing, and says which.
  const c = config();
  delete c.drivers.claude2;
  const none = plan([item(2, { execution: { agent_profile: 'claude2', model: null, effort_level: null } })], { config: c });
  assert.deepEqual(none.start, []);
  assert.match(none.skipped[0].reason, /claude2/);
});

test('a limited profile hands over to the other; both limited starts nothing and says so', () => {
  const later = NOW + 3_600_000;
  const out = plan([item(1), item(2, { execution: { agent_profile: 'claude2', model: null, effort_level: null } })], { limited: { claude: later } });
  assert.deepEqual(out.start.map((s) => s.profile), ['claude2', 'claude2']);

  const both = plan([item(1)], { limited: { claude: later, claude2: later + 60_000 } });
  assert.deepEqual(both.start, []);
  assert.equal(both.skipped[0].reason, 'Every profile has reached its usage limit. The first is free again at 13:00 UTC.');

  // A limit that is over no longer counts.
  assert.deepEqual(plan([item(1)], { limited: { claude: NOW - 1 } }).start.map((s) => s.profile), ['claude']);
});

test("resumes the session in the item's runtime when there is one", () => {
  const out = plan([item(1, { runtime: runtime({ session_id: '0b1e6a4e-6a0e-4c0a-9a53-3a1f3f0c1d11' }) }), item(2), item(3, { runtime: runtime() })], {
    config: config({ max_active_tasks: 3 }),
  });
  assert.deepEqual(out.start.map((s) => s.sessionId), ['0b1e6a4e-6a0e-4c0a-9a53-3a1f3f0c1d11', null, null]);
});

test('a step that just failed waits before its next attempt', () => {
  const out = plan([item(1), item(2)], { notBefore: { 1: NOW + 10_000 } });
  assert.deepEqual(out.start.map((s) => s.item.task_id), [2]);
  assert.match(out.skipped[0].reason, /next attempt/);
  assert.deepEqual(plan([item(1)], { notBefore: { 1: NOW } }).start.length, 1);
});

test('a profile whose CLI cannot run starts nothing, and nothing is handed over to it', () => {
  const unusable = { claude: 'claude is not installed or not on the PATH.' };
  const second: Partial<RunnerItem> = { execution: { agent_profile: 'claude2', model: null, effort_level: null } };
  const a = plan([item(1), item(2, second)], { unusable });
  assert.deepEqual(a.start.map((r) => [r.item.task_id, r.profile]), [[2, 'claude2']]);
  assert.deepEqual(a.skipped, [{ task_id: 1, reason: 'The "claude" profile cannot run: claude is not installed or not on the PATH.' }]);
  // At its limit, claude2 has nobody to hand over to.
  const b = plan([item(2, second)], { unusable, limited: { claude2: NOW + 3_600_000 } });
  assert.deepEqual(b.start, []);
  assert.deepEqual(b.skipped, [{ task_id: 2, reason: 'The "claude2" profile has reached its usage limit and no other profile can take over. It is free again at 13:00 UTC.' }]);
});

test('a held task is skipped with its reason and listed as held; one the runner gave up on is not', () => {
  const reason = 'Waits for the pull request of task #4 to be merged: https://github.com/o/r/pull/9';
  const out = plan([item(1, { key: 'start:3' }), item(2)], { held: { 1: reason } });
  assert.deepEqual(out.start.map((s) => s.item.task_id), [2]);
  assert.deepEqual(out.skipped, [{ task_id: 1, reason }]);
  assert.deepEqual(out.held.map((h) => [h.item.task_id, h.reason]), [[1, reason]]);
  // "Gave up" must stay on the task: its Try again button hangs on it.
  const gaveUp = plan([item(1, { key: 'start:3', runtime: runtime({ state: 'gave_up', item_key: 'start:3' }) })], { held: { 1: reason } });
  assert.deepEqual(gaveUp.held, []);
  assert.match(gaveUp.skipped[0].reason, /gave up/);
  assert.deepEqual(plan([item(1)]).held, []);
});

test('a review goes to whoever can take it; a build waits for its own account when that is signed out', () => {
  const c = config();
  const out = { claude2: 'It is signed out.' };
  const wants = { agent_profile: 'claude2' as const, model: null, effort_level: null };
  const plan = (key: string, more = {}) => schedule({ items: [item(1, { key, status: 'in_progress', execution: wants })], running: [], config: c, limited: {}, unusable: out, now: NOW, ...more });
  for (const key of ['review:4', 'finish:4']) assert.equal(plan(key).start[0].profile, 'claude', key);
  for (const key of ['build:4', 'fix:4']) assert.deepEqual([plan(key).start, plan(key).skipped[0].reason], [[], 'The "claude2" profile cannot run: It is signed out.'], key);
  const none = plan('review:4', { limited: { claude: NOW + 3_600_000 } });
  assert.deepEqual(none.start, []);
  assert.match(none.held[0].reason, /signed out/);
});

test('why a step of a build that was handed in waits is told; of the others only what holds them back', () => {
  const c = config({ max_active_tasks: 1 });
  const waits = (key: string, more = {}) => schedule({ items: [item(1, { key })], running: [9], config: c, limited: {}, now: NOW, ...more }).held.map((h) => h.reason);
  assert.deepEqual(waits('review:4'), ['Waits for a free place: 1 task runs at once.']);
  assert.deepEqual(waits('fix:4', { config: { ...c, paused: true } }), ['The runner is paused.']);
  assert.deepEqual(waits('build:4'), []);
  // Its page says already that the runner gave up, or that it tries again in a moment.
  const gaveUp = item(1, { key: 'fix:4', runtime: runtime({ state: 'gave_up', item_key: 'fix:4' }) });
  assert.deepEqual(schedule({ items: [gaveUp], running: [], config: c, limited: {}, now: NOW }).held, []);
  assert.deepEqual(waits('review:4', { running: [], notBefore: { 1: NOW + 1000 } }), []);
});

test('Antigravity: it hands over to nobody at its limit, and nobody hands over to it', () => {
  const on = config({ antigravity: { on: true, command: 'agy' } });
  const mine = (id: number, more: Partial<RunnerItem> = {}) => item(id, { key: 'start:1', status: 'plan_accepted', execution: { agent_profile: 'antigravity', model: null, effort_level: null }, ...more });
  assert.deepEqual(plan([mine(1, { runtime: runtime({ session_id: 'agy-1', agent_profile: 'antigravity', item_key: 'start:1' }) })], { config: on }).start.map((s) => [s.profile, s.sessionId]), [['antigravity', 'agy-1']]);
  const says = (more: Partial<Parameters<typeof schedule>[0]>) => {
    const out = plan([mine(1)], { config: on, ...more });
    assert.deepEqual([out.start, out.held.map((h) => h.item.task_id)], [[], [1]], 'the page says why it waits');
    return out.held[0].reason;
  };
  assert.match(says({ limited: { antigravity: NOW + 3 * 3_600_000 } }), /usage limit.*: 15:00 UTC\.$/);
  assert.match(says({ limited: { antigravity: NOW + 5 * 86_400_000 } }), /: 16 December, 12:00 UTC\.$/);
  assert.match(says({ config: config() }), /Antigravity is off on this Mac/);
  assert.match(says({ unusable: { antigravity: 'agy is not installed or not on the PATH.' } }), /agy is not installed/);
  // Its limits and Claude's say nothing of each other.
  assert.equal(plan([mine(1)], { config: on, limited: { claude: NOW + 1000, claude2: NOW + 1000 } }).start.length, 1);
  const claude = plan([item(2)], { config: on, limited: { claude: NOW + 1000, claude2: NOW + 1000 } });
  assert.deepEqual([claude.start, /Every profile/.test(claude.skipped[0].reason)], [[], true]);
  assert.match(plan([mine(1)], { config: on, held: { 1: 'You stopped it.' } }).held[0].reason, /You stopped it/);
});
