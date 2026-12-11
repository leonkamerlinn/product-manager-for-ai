// The runner itself, against a real Plan desk in this process, a temporary repository and a
// stand-in for the `claude` CLI that calls Plan desk's MCP tools the way an agent would.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { startServer } from '../server/app.ts';
import type { RunnerInfo, TaskDetail } from '../server/domain/types.ts';
import { createClient, type RunnerClient } from '../runner/client.ts';
import { configPath, loadConfig, saveConfig, type RunnerConfig } from '../runner/config.ts';
import { createRunner, type Runner } from '../runner/loop.ts';
import { readStatus } from '../runner/status.ts';
import { isolateGit, makeRepoWithRemote, sh, tmp } from './support/git.ts';
import { alive, fakeClaudeCommand, starts, until } from './support/runner.ts';

isolateGit();

const RUNNER = 'runner-test-0001';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function world(t: TestContext, opts: { mode?: string; watchConfig?: boolean } = {}) {
  const server = await startServer({ dataDir: tmp('data'), port: 0, helper: async () => ({ text: 'stub' }) });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const home = tmp('home');
  const { repo } = makeRepoWithRemote();
  const bin = tmp('bin');
  const record = join(bin, 'starts.jsonl');
  const modeFile = join(bin, 'mode');
  writeFileSync(modeFile, opts.mode ?? 'work');
  const config: RunnerConfig = {
    server: base,
    max_active_tasks: 2,
    default_profile: 'claude',
    paused: false,
    run_timeout_minutes: 120,
    // Both profiles are the stand-in: a config with one driver still gets the default for the other, which is the real CLI.
    drivers: {
      claude: { command: fakeClaudeCommand(bin), permission_mode: 'auto', mcp_server: 'pm', strict_mcp: false },
      claude2: { command: fakeClaudeCommand(bin), config_dir: join(bin, 'profile2'), permission_mode: 'auto', mcp_server: 'pm', strict_mcp: false },
    },
    repos: { alpha: { path: repo } },
  };
  saveConfig(home, config);

  // The real client, with the queue calls counted and, when a test asks, held back.
  const real = createClient({ server: base });
  const calls = { queue: 0 };
  let gate: Promise<void> | null = null;
  let open = () => {};
  const client: RunnerClient = {
    ...real,
    queue: async (runnerId, have) => {
      calls.queue++;
      if (gate) await gate;
      return real.queue(runnerId, have);
    },
  };
  const hold = () => {
    let release!: () => void;
    gate = new Promise<void>((r) => (release = r));
    open = () => {
      gate = null;
      release();
    };
    return open;
  };

  const runners: Runner[] = [];
  const make = () => {
    const runner = createRunner({
      home,
      config: loadConfig(home),
      client,
      runnerId: RUNNER,
      host: 'test-mac',
      version: '0.0.0-test',
      driverEnv: { FAKE_CLAUDE: JSON.stringify({ server: base, record, modeFile }) },
      retryDelayMs: 0,
      watchConfig: opts.watchConfig ?? false,
      log: () => {},
    });
    runners.push(runner);
    return runner;
  };
  t.after(async () => {
    // A test that failed while it held the queue back must still end.
    open();
    for (const r of runners) await r.stop();
    // An agent a broken stop left behind would keep this process from ending.
    for (const s of starts(record)) {
      if (alive(s.pid)) process.kill(s.pid, 'SIGKILL');
    }
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });

  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text();
    return { status: res.status, data: data as any };
  };
  const detail = async (id: number) => (await api('GET', `/api/tasks/${id}`)).data as TaskDetail;
  const newTask = async (title: string, released = true) => {
    const made = await api('POST', '/api/tasks', { project: 'alpha', kind: 'feature', title, body: '', released });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    return made.data.id as number;
  };
  /** Waits until the task is in `status` and the runner has reported its run as ended. */
  const settled = (id: number, status: string, state = 'stopped') =>
    until(async () => {
      const d = await detail(id);
      return d.task.status === status && d.runtime?.state === state ? d : null;
    }, `task #${id} to be ${status} with its run ${state}`);
  const accept = async (id: number) => {
    const preview = (await api('GET', `/api/tasks/${id}/preview?kind=accept`)).data;
    assert.equal((await api('POST', `/api/tasks/${id}/send`, { kind: 'accept', hash: preview.hash })).status, 200);
  };
  const projectRunner = async () => ((await api('GET', '/api/projects')).data as { name: string; runner: RunnerInfo | null }[]).find((p) => p.name === 'alpha')!.runner!;

  return { server, base, home, repo, record, modeFile, config, client: real, calls, hold, make, api, detail, newTask, settled, accept, projectRunner, worktree: (id: number) => join(home, 'worktrees', 'alpha', `task-${id}`) };
}

test('a queued draft is planned with no session open', async (t) => {
  const w = await world(t);
  // The project is there from the runner's first hello; the task is sent before the runner starts.
  await w.client.hello({ id: RUNNER, host: 'test-mac', version: '0.0.0-test', projects: [{ name: 'alpha', deliver: 'branch' }], drivers: [], max_active_tasks: 2, running: 0, paused: false });
  const id = await w.newTask('Add CSV export');
  const shown = (await w.api('GET', `/api/tasks/${id}/runner-prompt`)).data as { text: string; key: string };
  assert.equal(shown.key, 'claim');

  await w.make().start();
  const d = await w.settled(id, 'waiting_for_me');

  const all = starts(w.record);
  assert.equal(all.length, 1, 'one run did it');
  const [s] = all;
  assert.equal(s.resumed, false);
  assert.match(s.sessionId, UUID);
  assert.equal(s.args[s.args.indexOf('-p') + 1], shown.text, 'the agent got the text the owner can read, unchanged');
  assert.equal(s.cwd, w.worktree(id), "it ran in the task's own folder");
  assert.equal(sh(s.cwd, 'rev-parse', '--abbrev-ref', 'HEAD'), `pm/${id}-add-csv-export`);
  assert.equal(d.revisions.length, 1);
  assert.deepEqual(
    { ...d.runtime, updated_at: '', started_at: '' },
    { runner_id: RUNNER, host: 'test-mac', execution_location: 'local_mac', agent_profile: 'claude', session_id: s.sessionId, cloud_session_url: null, state: 'stopped', item_key: 'claim', attempts: 1, detail: '', started_at: '', updated_at: '' },
  );
  assert.ok(d.runtime!.started_at, 'when the run started is on record');

  // The CLI's output is kept as it came.
  const logs = readdirSync(join(w.home, 'logs', `task-${id}`)).filter((f) => f.endsWith('.jsonl'));
  assert.equal(logs.length, 1);
  assert.match(readFileSync(join(w.home, 'logs', `task-${id}`, logs[0]), 'utf8'), /"subtype":"init"/);

  const status = await until(() => {
    const st = readStatus(w.home);
    return st && st.running.length === 0 && st.connection === 'connected' ? st : null;
  }, 'the status file');
  assert.equal(status.runner_id, RUNNER);
  assert.equal(status.pid, process.pid);
  assert.equal(status.waiting, 0);
  assert.deepEqual(status.profiles, [
    { name: 'claude', ok: true, detail: '9.9.9 (fake Claude Code)', limited_until: null },
    { name: 'claude2', ok: true, detail: '9.9.9 (fake Claude Code)', limited_until: null },
  ]);
  const seen = await w.projectRunner();
  assert.equal(seen.connected, true);
  assert.deepEqual(seen.projects, [{ name: 'alpha', deliver: 'branch' }]);
  assert.deepEqual(seen.drivers, [
    { name: 'claude', ok: true, detail: '9.9.9 (fake Claude Code)' },
    { name: 'claude2', ok: true, detail: '9.9.9 (fake Claude Code)' },
  ]);
});

test("an accepted plan is built in the task's worktree", async (t) => {
  const w = await world(t);
  await w.make().start();
  const id = await w.newTask('Add CSV export');
  await w.settled(id, 'waiting_for_me');
  await w.accept(id);
  const d = await w.settled(id, 'needs_review');

  const all = starts(w.record);
  assert.equal(all.length, 2);
  assert.equal(all[1].resumed, true, 'the build goes on in the session that planned');
  assert.equal(all[1].sessionId, all[0].sessionId);
  assert.equal(all[1].cwd, w.worktree(id));
  assert.match(all[1].args[all[1].args.indexOf('-p') + 1], /Step: Plan revision 1 was accepted\./);

  const tree = w.worktree(id);
  const branch = `pm/${id}-add-csv-export`;
  assert.equal(sh(tree, 'rev-parse', '--abbrev-ref', 'HEAD'), branch);
  assert.equal(readFileSync(join(tree, `task-${id}.txt`), 'utf8'), 'built by the fake agent\n');
  assert.equal(sh(tree, 'status', '--porcelain'), '');
  assert.deepEqual({ branch: d.git!.branch, worktree_path: d.git!.worktree_path, commit_sha: d.git!.commit_sha }, { branch, worktree_path: tree, commit_sha: sh(tree, 'rev-parse', 'HEAD') });
  assert.equal(d.runtime!.item_key, `start:${d.revisions[0].id}`);
  assert.equal(d.runtime!.attempts, 1, 'a new step starts its count again');
  assert.equal(d.runtime!.session_id, all[0].sessionId);

  // The owner's own checkout is as it was.
  assert.equal(sh(w.repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  assert.equal(sh(w.repo, 'status', '--porcelain'), '');
  assert.equal(existsSync(join(w.repo, `task-${id}.txt`)), false);
});

test('a run that does nothing is tried three times, then the runner gives up with a Problem', async (t) => {
  const w = await world(t, { mode: 'nothing' });
  const runner = w.make();
  await runner.start();
  const id = await w.newTask('Nobody does this');
  const d = await w.settled(id, 'draft', 'gave_up');

  const all = starts(w.record);
  assert.equal(all.length, 3);
  assert.deepEqual(all.map((s) => s.resumed), [false, true, true], 'the second and third attempt go on in the first one\'s session');
  assert.equal(new Set(all.map((s) => s.sessionId)).size, 1);
  assert.equal(d.runtime!.attempts, 3);
  assert.equal(d.runtime!.item_key, 'claim');
  assert.equal(d.runtime!.detail, 'The agent ended its reply without doing the step.');

  const problems = w.server.problems.list('open').filter((p) => p.source === 'runner');
  assert.equal(problems.length, 1);
  assert.equal(problems[0].level, 'error');
  assert.equal(problems[0].title, `The runner stopped trying task #${id} "Nobody does this" after 3 attempts: The agent ended its reply without doing the step.`);
  assert.equal(problems[0].where, `task #${id} (alpha)`);
  assert.match(problems[0].detail, /step: claim/);
  assert.match(problems[0].detail, /profile: claude/);
  assert.match(problems[0].detail, new RegExp(`log: ${join(w.home, 'logs', `task-${id}`)}`));

  // It stays given up: more looks at the queue start nothing.
  await runner.sync();
  await runner.sync();
  assert.equal(starts(w.record).length, 3);
  const status = readStatus(w.home)!;
  assert.deepEqual(status.skipped, [{ task_id: id, reason: 'The runner gave up on this step. Press Try again on the task.' }]);
  assert.equal(status.waiting, 1);
  assert.match(status.last_problem!.message, /stopped trying task/);
});

test('Try again starts it once more', async (t) => {
  const w = await world(t, { mode: 'nothing' });
  await w.make().start();
  const id = await w.newTask('Second chance');
  await w.settled(id, 'draft', 'gave_up');
  assert.equal(starts(w.record).length, 3);

  // This time the agent does its work.
  writeFileSync(w.modeFile, 'work');
  assert.equal((await w.api('POST', `/api/tasks/${id}/runtime/retry`)).status, 200);
  const d = await w.settled(id, 'waiting_for_me');
  const all = starts(w.record);
  assert.equal(all.length, 4);
  assert.equal(all[3].resumed, true);
  assert.equal(all[3].sessionId, all[0].sessionId);
  assert.equal(d.runtime!.attempts, 1, 'the count started over');
  assert.equal(d.runtime!.detail, '');
});

test('a CLI that ends before its session starts: a Problem says so, and no session is left to resume', async (t) => {
  const w = await world(t, { mode: 'crash' });
  await w.make().start();
  const id = await w.newTask('The CLI is broken');
  const d = await w.settled(id, 'draft', 'gave_up');

  const all = starts(w.record);
  assert.equal(all.length, 3);
  assert.deepEqual(all.map((s) => s.resumed), [false, false, false], 'there was never a session to go on in');
  assert.equal(new Set(all.map((s) => s.sessionId)).size, 3);
  assert.equal(d.runtime!.session_id, null);
  assert.match(d.runtime!.detail, /^The claude CLI ended before its session started \(exit code 1\): error: unknown option '--permission-prompts'/);

  const problems = w.server.problems.list('open').filter((p) => p.source === 'runner');
  const early = problems.find((p) => p.level === 'warning')!;
  assert.match(early.title, /^The claude CLI ended before its session started \(exit code 1\)/);
  assert.equal(early.count, 3);
  assert.equal(problems.filter((p) => p.level === 'error').length, 1, 'and the give-up');
});

test('fifty change events cause one sync in flight and one waiting', async (t) => {
  const w = await world(t);
  const runner = w.make();
  await runner.start();
  await runner.idle();
  const before = w.calls.queue;
  const open = w.hold();

  // Fifty changes while the first look at the queue is still on its way.
  for (let i = 0; i < 50; i++) await w.newTask(`Not sent yet ${i}`, false);
  await until(() => runner.stats().events >= 50, 'fifty events to arrive');
  for (let last = -1; last !== runner.stats().events; ) {
    last = runner.stats().events;
    await new Promise((r) => setTimeout(r, 150));
  }
  assert.equal(w.calls.queue, before + 1, 'one look at the queue is in flight; every later event waits as one');

  open();
  await runner.idle();
  assert.equal(w.calls.queue, before + 2, 'one more look, for all of them');
  assert.equal(starts(w.record).length, 0);
});

test('a clean stop stops the child and says hello with stopping', async (t) => {
  const w = await world(t, { mode: 'hang' });
  const runner = w.make();
  await runner.start();
  const id = await w.newTask('Long work');
  const [s] = await until(() => (starts(w.record).length ? starts(w.record) : null), 'the agent to start');
  await until(async () => (await w.detail(id)).runtime?.state === 'running', 'the run to be reported');
  const status = await until(() => (readStatus(w.home)?.running[0]?.pid ? readStatus(w.home) : null), 'the status to show the run');
  assert.deepEqual(
    status.running.map((r) => [r.task_id, r.title, r.project, r.profile, r.step, r.attempt]),
    [[id, 'Long work', 'alpha', 'claude', 'claim', 1]],
  );
  await until(async () => (await w.projectRunner()).running === 1, 'the hello to say one is running');
  assert.equal(alive(s.pid), true);

  await runner.stop();
  await until(() => !alive(s.pid), 'the agent to be gone');
  const d = await w.detail(id);
  assert.equal(d.task.status, 'draft');
  assert.equal(d.runtime!.state, 'stopped');
  assert.equal(d.runtime!.attempts, 0, 'a run the runner cut short is not a failed attempt');
  assert.equal(d.runtime!.session_id, s.sessionId);
  assert.equal(d.runtime!.detail, 'The runner was stopped while this ran. It goes on when the runner is back.');
  const seen = await w.projectRunner();
  assert.equal(seen.connected, false, 'it said it is stopping: not connected at once, not after 90 seconds');
  assert.equal(seen.running, 0);
  assert.equal(readStatus(w.home), null, 'no status file: not running');
  await runner.stop();

  // The runner is started again: the step goes on in the session it had.
  writeFileSync(w.modeFile, 'work');
  await w.make().start();
  const after = await w.settled(id, 'waiting_for_me');
  const all = starts(w.record);
  assert.equal(all.length, 2);
  assert.equal(all[1].resumed, true);
  assert.equal(all[1].sessionId, s.sessionId);
  assert.equal(after.runtime!.attempts, 1);
});

test('a broken config file: the runner goes on with the last good one and its status says what is wrong', async (t) => {
  const w = await world(t, { watchConfig: true });
  const runner = w.make();
  await runner.start();

  // Half a file, as when an editor is in the middle of saving.
  writeFileSync(configPath(w.home), '{ "server": "http://127.0.0.1:1", "repos": ');
  const broken = await until(() => (readStatus(w.home)?.config_error ? readStatus(w.home) : null), 'the status to say what is wrong');
  assert.match(broken.config_error!, /config\.json is not valid JSON/);
  const id = await w.newTask('Still works');
  await w.settled(id, 'waiting_for_me');
  assert.equal(starts(w.record).length, 1);

  // A whole file with a wrong value is refused the same way.
  writeFileSync(configPath(w.home), JSON.stringify({ ...w.config, max_active_tasks: 0 }));
  await until(() => /max_active_tasks/.test(readStatus(w.home)?.config_error ?? ''), 'the status to name the field');

  // The file is right again, and says to pause.
  saveConfig(w.home, { ...w.config, paused: true });
  await until(() => {
    const st = readStatus(w.home);
    return st && st.config_error === null && st.paused;
  }, 'the status to follow the file');
  await until(async () => (await w.projectRunner()).paused, 'the hello to say paused');
  const second = await w.newTask('Not while paused');
  await runner.sync();
  assert.equal(starts(w.record).length, 1);
  assert.deepEqual(readStatus(w.home)!.skipped, [{ task_id: second, reason: 'The runner is paused.' }]);
});

test('a config saved while the runner was starting is followed', async (t) => {
  const w = await world(t, { watchConfig: true });
  const runner = w.make(); // holds the config as it was loaded
  saveConfig(w.home, { ...w.config, paused: true });
  await runner.start();
  await until(() => readStatus(w.home)?.paused === true, 'the status to follow the file');
  await until(async () => (await w.projectRunner()).paused, 'the hello to say paused');
});
