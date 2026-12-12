// What Plan desk keeps of a runner's runs for the task page: the agent's feed and the task's git
// view. Only the runner that serves the task's project sends them; the owner reads them.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { openDb } from '../server/db.ts';
import { createDomain, DomainError } from '../server/domain/tasks.ts';
import { startServer } from '../server/app.ts';
import type { AgentEntryIn, GitView } from '../server/domain/types.ts';

const RUNNER = 'runner-mini-01';
const hello = (projects = [{ name: 'demo', deliver: 'pr' }], id = RUNNER) => ({
  id,
  host: 'mac-mini',
  version: '0.1.0',
  projects,
  drivers: [{ name: 'claude', ok: true, detail: '2.1.341' }],
  max_active_tasks: 2,
  running: 0,
  paused: false,
});

function setup() {
  let ms = Date.parse('2026-12-12T10:00:00.000Z');
  const db = openDb(':memory:');
  const d = createDomain(db, { uploadsDir: mkdtempSync(join(tmpdir(), 'pm-agent-')), now: () => ms });
  d.registerProject('demo');
  d.registerProject('other');
  const task = d.createTask({ project: 'demo', kind: 'feature', title: 'Fix the chart', body: '', released: true });
  return { d, db, task, tick: (seconds: number) => void (ms += seconds * 1000) };
}

function failure(fn: () => unknown): { code?: string; message?: string } {
  try {
    fn();
  } catch (e) {
    if (e instanceof DomainError) return { code: e.code, message: e.message };
    throw e;
  }
  return {};
}

const entry = (seq: number, kind: AgentEntryIn['kind'], data: Record<string, unknown>): AgentEntryIn => ({ seq, at: '2026-12-12T10:00:00.000Z', kind, data });
const batch = (entries: AgentEntryIn[], run_id = 'run-1', runner_id = RUNNER) => ({ runner_id, run_id, entries });

const VIEW: GitView = {
  at: '2026-12-12T10:00:05.000Z',
  branch: 'pm/1-fix-the-chart',
  base: 'origin/main',
  ahead: 2,
  behind: 0,
  worktree: '/Users/me/.plandesk/worktrees/demo/task-1',
  commits: [{ sha: 'a'.repeat(40), subject: 'Sync the crosshair', at: '2026-12-12T09:59:00.000Z' }],
  files: [{ path: 'src/sync.ts', status: 'M', uncommitted: true, added: 12, removed: 3, binary: false, diff: '@@ -1 +1 @@\n-a\n+b\n', cut: false }],
  uncommitted: 1,
  cut: false,
};

test('only the connected runner that serves the project may send entries', () => {
  const { d, task } = setup();
  const one = [entry(1, 'text', { text: 'Starting.' })];
  assert.equal(failure(() => d.addAgentEntries(task.id, batch(one))).code, 'invalid_state', 'no hello yet');
  d.runnerHello(hello([{ name: 'other', deliver: 'pr' }]));
  assert.equal(failure(() => d.addAgentEntries(task.id, batch(one))).code, 'invalid_state', "a runner of another project");
  d.runnerHello(hello([{ name: 'demo', deliver: 'pr' }], 'runner-other-02'));
  assert.equal(failure(() => d.addAgentEntries(task.id, batch(one))).code, 'invalid_state', 'not the runner that takes the project');
  assert.deepEqual(d.addAgentEntries(task.id, batch(one, 'run-1', 'runner-other-02')), { added: 1 });
});

test('entries are kept in order, cut to size, and read after an id', () => {
  const { d, task } = setup();
  d.runnerHello(hello());
  d.addAgentEntries(
    task.id,
    batch([
      entry(1, 'run', { phase: 'start', step: 'build:1', profile: 'claude2', model: null, effort: null, resumed: false, extra: 'dropped' }),
      entry(2, 'thinking', { text: 'x'.repeat(5000) }),
      entry(3, 'tool', { id: 't1', name: 'Bash', summary: 'npm test' }),
    ]),
  );
  const { entries, more } = d.agentEntries(task.id, 0);
  assert.equal(more, false);
  assert.deepEqual(entries.map((e) => [e.seq, e.kind, e.run_id]), [[1, 'run', 'run-1'], [2, 'thinking', 'run-1'], [3, 'tool', 'run-1']]);
  assert.equal((entries[1].data.text as string).length, 4096);
  assert.equal('extra' in entries[0].data, false);
  assert.deepEqual(d.agentEntries(task.id, entries[1].id).entries.map((e) => e.seq), [3]);
  assert.equal(failure(() => d.addAgentEntries(task.id, batch([entry(4, 'nonsense' as never, {})]))).code, 'invalid_input');
});

test('the same batch sent twice is kept once', () => {
  const { d, task } = setup();
  d.runnerHello(hello());
  const two = [entry(1, 'text', { text: 'a' }), entry(2, 'text', { text: 'b' })];
  assert.deepEqual(d.addAgentEntries(task.id, batch(two)), { added: 2 });
  assert.deepEqual(d.addAgentEntries(task.id, batch(two)), { added: 0 });
  assert.equal(d.agentEntries(task.id, 0).entries.length, 2);
});

test('past 5 MB a task loses its oldest runs first', () => {
  const { d, task } = setup();
  d.runnerHello(hello());
  // Each entry about 8 KB: 400 of them is about 3.3 MB a run.
  const big = (run: string) =>
    batch(
      Array.from({ length: 400 }, (_, i) => entry(i + 1, 'text', { text: `${run} ${'y'.repeat(8000)}` })),
      run,
    );
  d.addAgentEntries(task.id, big('run-1'));
  d.addAgentEntries(task.id, big('run-2'));
  const runs = new Set(d.agentEntries(task.id, 0, 500).entries.map((e) => e.run_id));
  assert.deepEqual([...runs], ['run-2']);
});

test('a task done or closed for 30 days loses its feed and git view; 29 days keeps them', () => {
  const { d, db, task, tick } = setup();
  d.runnerHello(hello());
  d.addAgentEntries(task.id, batch([entry(1, 'text', { text: 'a' })]));
  d.setGitView(task.id, { runner_id: RUNNER, view: VIEW });
  const closed = d.closeTask(task.id, 'not needed');
  db.prepare('UPDATE tasks SET updated_at = ? WHERE id = ?').run('2026-11-13T09:00:00.000Z', closed.id);
  // 29 days and 1 hour before now: kept.
  d.pruneAgentData();
  assert.equal(d.agentEntries(task.id, 0).entries.length, 1);
  tick(24 * 3600);
  d.pruneAgentData();
  assert.equal(d.agentEntries(task.id, 0).entries.length, 0);
  assert.equal(d.gitView(task.id), null);
});

test('a read gives at most 500 entries and says there are more', () => {
  const { d, task } = setup();
  d.runnerHello(hello());
  d.addAgentEntries(task.id, batch(Array.from({ length: 501 }, (_, i) => entry(i + 1, 'text', { text: String(i) }))));
  const first = d.agentEntries(task.id, 0);
  assert.equal(first.entries.length, 500);
  assert.equal(first.more, true);
  const rest = d.agentEntries(task.id, first.entries.at(-1)!.id);
  assert.deepEqual([rest.entries.length, rest.more], [1, false]);
});

test('the git view is replaced by the newest snapshot and checked', () => {
  const { d, task } = setup();
  d.runnerHello(hello());
  assert.equal(d.gitView(task.id), null);
  d.setGitView(task.id, { runner_id: RUNNER, view: VIEW });
  d.setGitView(task.id, { runner_id: RUNNER, view: { ...VIEW, ahead: 3 } });
  assert.equal(d.gitView(task.id)?.ahead, 3);
  assert.equal(failure(() => d.setGitView(task.id, { runner_id: RUNNER, view: { ...VIEW, files: 'all of them' } })).code, 'invalid_input');
  assert.equal(failure(() => d.setGitView(task.id, { runner_id: 'runner-nobody-9', view: VIEW })).code, 'invalid_state');
});

test('the task detail says when there is a feed', () => {
  const { d, task } = setup();
  assert.equal(d.getTaskDetail(task.id).agent_view, null);
  d.runnerHello(hello());
  d.addAgentEntries(task.id, batch([entry(1, 'text', { text: 'a' })]));
  d.setGitView(task.id, { runner_id: RUNNER, view: VIEW });
  assert.deepEqual(d.getTaskDetail(task.id).agent_view, { runs: 1, last_at: '2026-12-12T10:00:00.000Z', git: true });
});

describe('over HTTP, local mode', () => {
  let server: Awaited<ReturnType<typeof startServer>>;
  let base: string;
  let taskId: number;
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
    return { status: res.status, data: res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text() };
  };

  before(async () => {
    server = await startServer({ dataDir: mkdtempSync(join(tmpdir(), 'pm-agent-http-')), port: 0, helper: async () => ({ text: 'stub' }) });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    assert.equal((await call('PUT', '/runner/hello', hello())).status, 200);
    const made = await call('POST', '/api/tasks', { project: 'demo', kind: 'feature', title: 'Fix the chart', body: '', released: true });
    taskId = made.data.id ?? made.data.task?.id;
    assert.ok(taskId, JSON.stringify(made.data));
  });
  after(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });

  /** What a server-sent event stream says in the next `ms` milliseconds. */
  async function heard(path: string, during: () => Promise<unknown>, ms = 600): Promise<string> {
    const ctrl = new AbortController();
    const res = await fetch(base + path, { signal: ctrl.signal });
    const reader = res.body!.getReader();
    let text = '';
    const reading = (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          text += new TextDecoder().decode(value);
        }
      } catch {
        // aborted
      }
    })();
    await new Promise((r) => setTimeout(r, 100));
    await during();
    await new Promise((r) => setTimeout(r, ms));
    ctrl.abort();
    await reading;
    return text;
  }

  test('an agent event reaches /api/events and not /runner/events', async () => {
    const send = () => call('POST', `/runner/tasks/${taskId}/activity`, batch([entry(1, 'text', { text: 'hi' })], 'run-http'));
    const browser = await heard('/api/events', send);
    assert.match(browser, new RegExp(`"type":"agent","taskId":${taskId},"part":"feed"`));
    const snapshot = await heard('/api/events', () => call('PUT', `/runner/tasks/${taskId}/git`, { runner_id: RUNNER, view: VIEW }));
    assert.match(snapshot, new RegExp(`"type":"agent","taskId":${taskId},"part":"git"`));
    const runner = await heard('/runner/events', () => call('POST', `/runner/tasks/${taskId}/activity`, batch([entry(2, 'text', { text: 'again' })], 'run-http')));
    assert.doesNotMatch(runner, /"type":"agent"/);
  });

  test('the owner reads the entries and the git view', async () => {
    assert.equal((await call('PUT', `/runner/tasks/${taskId}/git`, { runner_id: RUNNER, view: VIEW })).status, 204);
    const read = await call('GET', `/api/tasks/${taskId}/activity?after=0`);
    assert.equal(read.status, 200);
    assert.ok(read.data.entries.length >= 1);
    assert.equal((await call('GET', `/api/tasks/${taskId}/git-view`)).data.view.branch, VIEW.branch);
  });

  test('the activity route takes 300 KB; hello still refuses 300 KB with 413', async () => {
    const wide = batch(Array.from({ length: 40 }, (_, i) => entry(100 + i, 'text', { text: 'z'.repeat(7500) })), 'run-big');
    assert.ok(JSON.stringify(wide).length > 300_000);
    assert.equal((await call('POST', `/runner/tasks/${taskId}/activity`, wide)).status, 200);
    assert.equal((await call('PUT', '/runner/hello', { ...hello(), padding: 'p'.repeat(300_000) })).status, 413);
  });
});
