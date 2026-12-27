// The world the runner's tests run in: a real Plan desk in this process, a temporary repository
// with a remote, a runner's home folder, and a stand-in for the `claude` CLI under both profiles.
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { startServer } from '../../server/app.ts';
import type { RunnerInfo, TaskDetail } from '../../server/domain/types.ts';
import { createClient, type RunnerClient } from '../../runner/client.ts';
import { loadConfig, saveConfig, type RunnerConfig } from '../../runner/config.ts';
import { createRunner, type Runner, type RunnerDeps } from '../../runner/loop.ts';
import { fakeGh } from './fake-gh.ts';
import { makeRepo, makeRepoWithRemote, sh, tmp } from './git.ts';
import { alive, fakeAgyCommand, fakeClaudeCommand, starts, until } from './runner.ts';

export const RUNNER = 'runner-test-0001';

export interface WorldOptions {
  /** What the stand-in CLI does (it reads this at each start, so a test can change it: see `modeFile`). */
  mode?: string;
  watchConfig?: boolean;
  /** More for the stand-in CLI: `byConfigDir`, `prUrl`, `resetsAt`. */
  spec?: Record<string, unknown>;
  /** More for the runner: its `gh`, a short run timeout, fewer attempts. */
  deps?: Partial<RunnerDeps>;
  /** More for the repository's entry in the config: `test_command`, `deliver`. */
  repo?: Partial<RunnerConfig['repos'][string]>;
  /** The project is on the stand-in GitHub, as someone/alpha: its work is handed in as a pull request. */
  github?: boolean;
  /** Builds are reviewed, and this is what the reviews answer (see `reviews` in fake-claude.ts). Left out: the review is off. */
  reviews?: Record<string, unknown>[];
  /** Who reviews. */
  orchestrator?: Partial<RunnerConfig['orchestrator']>;
  /** Antigravity is on, and this is what it does each time it is started (see `runs` in fake-agy.ts). */
  agy?: Record<string, unknown>[];
  /** Plan desk is from before runners delivered: it does not take in that this one can. */
  olderServer?: boolean;
}

function onGitHub() {
  const gh = fakeGh(tmp('gh'));
  Object.assign(process.env, gh.ssh);
  const remote = gh.repository('someone/alpha', { from: makeRepo() });
  const repo = join(tmp('clone'), 'alpha');
  sh(tmp('cwd'), 'clone', '-q', 'git@github.com:someone/alpha.git', repo);
  return { gh, repo, remote };
}

/** A Plan desk in this process, a repository with a remote, a runner's home, and the stand-in CLI for both profiles. */
export async function world(t: TestContext, opts: WorldOptions = {}) {
  const server = await startServer({ dataDir: tmp('data'), port: 0, helper: async () => ({ text: 'stub' }) });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const home = tmp('home');
  const { gh, repo, remote } = opts.github ? onGitHub() : { gh: null, ...makeRepoWithRemote() };
  const bin = tmp('bin');
  const record = join(bin, 'starts.jsonl');
  const modeFile = join(bin, 'mode');
  writeFileSync(modeFile, opts.mode ?? 'work');
  const reviews = join(bin, 'reviews.json');
  writeFileSync(reviews, JSON.stringify(opts.reviews ?? []));
  // Antigravity's stand-in: what it does can be changed while the runner works (`agy.set`).
  const agyFile = join(bin, 'agy.json');
  const agyStarts = join(bin, 'agy-starts.jsonl');
  const setAgy = (spec: Record<string, unknown>) => writeFileSync(agyFile, JSON.stringify({ record: agyStarts, sessions: join(bin, 'agy-sessions'), ...spec }));
  setAgy({ runs: opts.agy ?? [] });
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
    repos: { alpha: { path: repo, ...opts.repo } },
    orchestrator: { model: 'opus', effort: 'high', review: !!opts.reviews, ...opts.orchestrator },
    antigravity: { on: !!opts.agy, command: fakeAgyCommand(bin) },
  };
  saveConfig(home, config);

  // The real client, with the queue calls counted and, when a test asks, held back.
  const real = createClient({ server: base });
  const calls = { queue: 0, runtime: [] as { task: number; state: string; detail: string }[], results: [] as string[] };
  let gate: Promise<void> | null = null;
  let open = () => {};
  const client: RunnerClient = {
    ...real,
    hello: (body) => real.hello(opts.olderServer ? { ...body, can: undefined } : body),
    handInResult: async (taskId, handInId, body) => {
      calls.results.push(body.result);
      return real.handInResult(taskId, handInId, body);
    },
    queue: async (runnerId, have) => {
      calls.queue++;
      if (gate) await gate;
      return real.queue(runnerId, have);
    },
    setRuntime: async (taskId, body) => {
      calls.runtime.push({ task: taskId, state: body.state, detail: body.detail ?? '' });
      return real.setRuntime(taskId, body);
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
  /** What the runner logged. */
  const lines: string[] = [];
  const make = (more: Partial<RunnerDeps> = {}) => {
    const runner = createRunner({
      home,
      config: loadConfig(home),
      client,
      runnerId: RUNNER,
      host: 'test-mac',
      version: '0.0.0-test',
      driverEnv: { FAKE_CLAUDE: JSON.stringify({ server: base, record, modeFile, reviews, ...opts.spec }), FAKE_AGY: agyFile },
      retryDelayMs: 0,
      watchConfig: opts.watchConfig ?? false,
      choreRetryMs: [0, 0],
      ...(gh && { gh: gh.command }),
      log: (line) => lines.push(line),
      ...opts.deps,
      ...more,
    });
    runners.push(runner);
    return runner;
  };
  t.after(async () => {
    // A test that failed while it held the queue back must still end.
    open();
    for (const r of runners) await r.stop();
    // An agent a broken stop left behind would keep this process from ending.
    for (const s of [...starts(record), ...starts(agyStarts)]) {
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

  const done = async (id: number) => assert.equal((await api('POST', `/api/tasks/${id}/done`, {})).status, 200);
  const problems = () => server.problems.list('open');

  const agy = { set: setAgy, starts: () => starts(agyStarts) as (ReturnType<typeof starts>[number] & { prompt: string; files: string[]; tests: string | null })[] };
  return { server, agy, gh: gh!, base, home, repo, remote, bin, record, modeFile, config, client: real, calls, lines, hold, make, api, detail, newTask, settled, accept, done, problems, projectRunner, worktree: (id: number) => join(home, 'worktrees', 'alpha', `task-${id}`) };
}
