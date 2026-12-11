// The runner itself. It says hello, follows Plan desk's events, reads the queue, starts a run for
// each step that waits for an agent, and tells Plan desk how each run went. It never decides
// whether a step got done: a step is done when Plan desk's queue no longer has it.
import { randomUUID } from 'node:crypto';
import { ServerError, type Delivery, type HelloBody, type Queue, type RunnerClient, type RunnerItem, type Runtime, type RuntimeBody } from './client.ts';
import { expandHome, watchConfig, type RunnerConfig } from './config.ts';
import { ClaudeDriver, type AgentDriver, type RunningAgent } from './drivers.ts';
import { followEvents, type Down } from './events.ts';
import { runStep, type RunOutcome } from './run.ts';
import { schedule, type PlannedRun, type Schedule } from './scheduler.ts';
import { clearStatus, writeStatus, type RunnerStatus } from './status.ts';
import { deliveryOf } from './worktree.ts';

/** A runner counts as connected for 90 seconds after a hello. */
export const HELLO_MS = 30_000;
/** The queue is read at least this often, should an event be missed. */
export const SYNC_MS = 60_000;
export const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 15_000;
const CHECK_DRIVERS_MS = 5 * 60_000;
/** On a stop, how long the agents get to end before the runner goes on without them. */
const STOP_WAIT_MS = 15_000;

const NOT_DONE = 'The agent ended its reply without doing the step.';
const CUT = 'The runner was stopped while this ran. It goes on when the runner is back.';

export interface RunnerDeps {
  /** The runner's folder (`~/.plandesk`). */
  home: string;
  config: RunnerConfig;
  /** What is wrong with the config file, when `config` is not what the file says. */
  configError?: string | null;
  client: RunnerClient;
  /** Stays the same between starts: 8 to 64 letters, digits, - or _. */
  runnerId: string;
  host: string;
  version: string;
  /** Added to each agent's environment (the tests' stand-in for the CLI is told what to do this way). */
  driverEnv?: Record<string, string>;
  /** The drivers of a config. Default: a Claude driver for each. */
  makeDrivers?: (config: RunnerConfig) => Record<string, AgentDriver>;
  helloMs?: number;
  syncMs?: number;
  /** The pause before a failed step is tried again. */
  retryDelayMs?: number;
  maxAttempts?: number;
  /** Follow changes to the config file. Default: yes. */
  watchConfig?: boolean;
  log?: (line: string) => void;
  now?: () => number;
}

export interface Runner {
  start(): Promise<void>;
  /** Stops the agents, reports their runs as stopped and tells Plan desk the runner is going. */
  stop(): Promise<void>;
  /** Reads the queue and acts on it. Calls made while one is in flight wait together for one more. */
  sync(): Promise<void>;
  /** Resolves when no look at the queue is in flight or waiting. */
  idle(): Promise<void>;
  status(): RunnerStatus;
  stats(): { events: number; syncs: number };
}

interface ActiveRun {
  item: RunnerItem;
  profile: string;
  sessionId: string;
  resume: boolean;
  /** Which try of this step it is, from 1. */
  attempts: number;
  startedAt: string;
  agent: RunningAgent | null;
  /** Set when the run ended; it stays in the list until a later look at the queue judged it. */
  outcome: RunOutcome | null;
  /** The runner itself stopped it. */
  cut: boolean;
  ended: Promise<void>;
}

const iso = (ms: number) => new Date(ms).toISOString();
const short = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export function createRunner(deps: RunnerDeps): Runner {
  const { home, client, runnerId, host, version } = deps;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((line: string) => console.log(`${iso(Date.now())} ${line}`));
  const maxAttempts = deps.maxAttempts ?? MAX_ATTEMPTS;
  const retryDelayMs = deps.retryDelayMs ?? RETRY_DELAY_MS;

  let config = deps.config;
  let configError = deps.configError ?? null;
  let drivers: Record<string, AgentDriver> = {};
  let health: Record<string, { ok: boolean; detail: string }> = {};
  let checkedAt = 0;
  /** By repository path: how its work is delivered, as its remote says. */
  const deliveries = new Map<string, Delivery>();

  const active = new Map<number, ActiveRun>();
  const limited: Record<string, number> = {};
  const notBefore: Record<number, number> = {};
  let connection: RunnerStatus['connection'] = 'reconnecting';
  let connectionDetail = 'Not connected yet.';
  let waiting = 0;
  let skipped: Schedule['skipped'] = [];
  let lastProblem: RunnerStatus['last_problem'] = null;
  /** How many runs the last hello told of. */
  let helloRunning = -1;
  let started = false;
  let stopping = false;
  let stopped: Promise<void> | null = null;
  const counts = { events: 0, syncs: 0 };
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const follow = new AbortController();
  let following: Promise<void> = Promise.resolve();
  let stopWatching: (() => void) | null = null;

  // ---------- what the runner knows about its connection ----------
  const up = () => {
    connection = 'connected';
    connectionDetail = '';
  };
  /** A call failed. A refusal of one call (a task that is gone) is not a lost connection. */
  function failed(e: unknown, what: string): void {
    const status = (e as { status?: number }).status;
    const message = (e as Error).message;
    log(`${what} failed: ${message}`);
    if (e instanceof ServerError && status !== 401 && status! < 500) return;
    connection = status === 401 ? 'sign_in_needed' : 'reconnecting';
    connectionDetail = message;
  }

  function status(): RunnerStatus {
    const t = now();
    return {
      version: 1,
      pid: process.pid,
      runner_id: runnerId,
      host,
      runner_version: version,
      server: client.server,
      updated_at: iso(t),
      connection,
      connection_detail: connectionDetail,
      paused: config.paused,
      max_active_tasks: config.max_active_tasks,
      running: [...active.values()]
        .filter((r) => !r.outcome)
        .map((r) => ({
          task_id: r.item.task_id,
          title: r.item.title,
          project: r.item.project,
          profile: r.profile,
          step: r.item.key,
          attempt: r.attempts,
          started_at: r.startedAt,
          pid: r.agent?.pid ?? 0,
        })),
      waiting,
      skipped,
      profiles: Object.keys(config.drivers).map((name) => ({
        name,
        ok: health[name]?.ok ?? false,
        detail: health[name]?.detail ?? 'Not checked yet.',
        limited_until: (limited[name] ?? 0) > t ? iso(limited[name]) : null,
      })),
      config_error: configError,
      last_problem: lastProblem,
    };
  }

  function saveStatus(): void {
    if (stopped) return;
    try {
      writeStatus(home, status());
    } catch (e) {
      log(`The status file could not be written: ${(e as Error).message}`);
    }
  }

  // ---------- drivers ----------
  function buildDrivers(): void {
    drivers = deps.makeDrivers
      ? deps.makeDrivers(config)
      : Object.fromEntries(Object.entries(config.drivers).map(([name, d]) => [name, new ClaudeDriver(name, d, { serverUrl: config.server, env: deps.driverEnv })]));
  }

  async function checkDrivers(): Promise<void> {
    const checked = await Promise.all(
      Object.entries(drivers).map(async ([name, d]) => [name, await d.check().catch((e: Error) => ({ ok: false, detail: e.message }))] as const),
    );
    health = Object.fromEntries(checked);
    checkedAt = now();
  }

  const unusable = () => Object.fromEntries(Object.entries(health).flatMap(([name, h]) => (h.ok ? [] : [[name, h.detail]])));

  // ---------- calls to Plan desk ----------
  async function projects(): Promise<HelloBody['projects']> {
    const out: HelloBody['projects'] = [];
    for (const [name, repo] of Object.entries(config.repos)) {
      const path = expandHome(repo.path);
      let deliver = repo.deliver ?? deliveries.get(path);
      if (!deliver) {
        deliver = await deliveryOf(path).catch((): Delivery => 'branch');
        deliveries.set(path, deliver);
      }
      out.push({ name, deliver });
    }
    return out;
  }

  /** Also the heartbeat. True when Plan desk took it. */
  async function hello(more: { stopping?: boolean } = {}): Promise<boolean> {
    const running = more.stopping ? 0 : [...active.values()].filter((r) => !r.outcome).length;
    try {
      await client.hello({
        id: runnerId,
        host,
        version,
        projects: await projects(),
        drivers: Object.entries(health).map(([name, h]) => ({ name, ok: h.ok, detail: h.detail })),
        max_active_tasks: config.max_active_tasks,
        running,
        paused: config.paused,
        ...more,
      });
      helloRunning = running;
      up();
      return true;
    } catch (e) {
      failed(e, 'The hello');
      return false;
    }
  }

  /** A Plan desk that lost its memory of this runner refuses with 409: say hello, then ask again. */
  async function withHello<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (e) {
      if (!(e instanceof ServerError) || e.status !== 409 || !(await hello())) throw e;
      return call();
    }
  }

  async function report(taskId: number, body: Omit<RuntimeBody, 'runner_id'>): Promise<Runtime | null> {
    try {
      const runtime = await withHello(() => client.setRuntime(taskId, { runner_id: runnerId, ...body }));
      up();
      return runtime;
    } catch (e) {
      failed(e, `The report on task #${taskId}`);
      return null;
    }
  }

  async function problem(level: 'error' | 'warning', where: string, message: string, context: Record<string, string | number>): Promise<void> {
    lastProblem = { at: iso(now()), message };
    log(`${level}: ${message}`);
    try {
      await client.reportProblem({ level, where, message, context });
    } catch (e) {
      failed(e, 'A problem report');
    }
  }

  // ---------- runs ----------
  const later = (ms: number, fn: () => void) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      fn();
    }, ms);
    timers.add(timer);
  };

  async function begin(planned: PlannedRun): Promise<void> {
    const { item, profile } = planned;
    const prior = item.runtime;
    // The count is Plan desk's, so a runner that was restarted goes on counting. A new step starts at one.
    const attempts = (prior && prior.item_key === item.key ? prior.attempts : 0) + 1;
    const sessionId = planned.sessionId ?? randomUUID();
    let done!: () => void;
    const run: ActiveRun = {
      item,
      profile,
      sessionId,
      resume: planned.sessionId !== null,
      attempts,
      startedAt: iso(now()),
      agent: null,
      outcome: null,
      cut: false,
      ended: new Promise<void>((r) => (done = r)),
    };
    active.set(item.task_id, run);
    const told = await report(item.task_id, { state: 'running', agent_profile: profile, session_id: sessionId, item_key: item.key, attempts, detail: '', started_at: run.startedAt });
    if (!told) {
      // Plan desk does not know of the run, so there is none. The next look at the queue tries again.
      active.delete(item.task_id);
      done();
      return;
    }
    log(`Task #${item.task_id} "${short(item.title, 60)}": step ${item.key} with ${profile}, attempt ${attempts}.`);
    const driver = drivers[profile];
    const blank: RunOutcome = { exitCode: null, facts: { init: false, mcpConnected: null, limitedUntil: null, error: null }, timedOut: false, sessionId, logPath: '', started: false, failure: null, worktree: null, branch: null };
    const going = driver
      ? runStep(
          {
            home,
            config,
            driver,
            now,
            onAgent: (agent) => {
              run.agent = agent;
              if (stopping) agent.stop();
              else saveStatus();
            },
          },
          { ...planned, sessionId, resume: run.resume },
        )
      : Promise.reject(new Error(`No driver named "${profile}" on this Mac.`));
    void going
      .catch((e: Error): RunOutcome => ({ ...blank, failure: `The run could not be started: ${e.message}` }))
      .then((outcome) => {
        run.outcome = outcome;
        done();
        // Whether the step got done is read from the queue.
        if (!stopping) void sync();
      });
  }

  /** The session the next run of the task goes on in: none when this run's never came to be. */
  const sessionAfter = (run: ActiveRun): string | null => {
    const o = run.outcome;
    if (!o?.started) return run.resume ? run.sessionId : null;
    return o.facts.init ? run.sessionId : null;
  };

  /** A run ended before this look at the queue: say how it went. */
  async function settle(run: ActiveRun, items: RunnerItem[]): Promise<void> {
    const { item } = run;
    const o = run.outcome!;
    active.delete(item.task_id);
    const where = `task #${item.task_id} (${item.project})`;
    const context = { task_id: item.task_id, project: item.project, step: item.key, profile: run.profile, attempts: run.attempts, log: o.logPath };
    // A CLI that ends before its session starts is how a changed flag or event shape shows.
    if (o.started && !o.facts.init && o.failure) await problem('warning', where, o.failure, context);

    const still = items.some((i) => i.task_id === item.task_id && i.key === item.key);
    const body: Omit<RuntimeBody, 'runner_id'> = {
      state: 'stopped',
      agent_profile: run.profile,
      session_id: sessionAfter(run),
      item_key: item.key,
      attempts: run.attempts,
      detail: '',
      started_at: run.startedAt,
    };
    if (!still) {
      log(`Task #${item.task_id}: step ${item.key} is done.`);
    } else {
      body.detail = o.failure ?? NOT_DONE;
      if (run.attempts >= maxAttempts) {
        body.state = 'gave_up';
        await problem('error', where, `The runner stopped trying task #${item.task_id} "${short(item.title, 80)}" after ${run.attempts} attempts: ${body.detail}`, context);
      } else if (retryDelayMs > 0) {
        notBefore[item.task_id] = now() + retryDelayMs;
        later(retryDelayMs + 10, () => void sync());
      }
    }
    const reported = await report(item.task_id, body);
    // The queue in hand was read before this report: what it says about the task's run is out of date.
    const runtime: Runtime = reported ?? {
      runner_id: runnerId,
      host,
      execution_location: 'local_mac',
      cloud_session_url: null,
      updated_at: iso(now()),
      state: body.state,
      agent_profile: run.profile,
      session_id: body.session_id ?? null,
      item_key: item.key,
      attempts: run.attempts,
      detail: body.detail ?? '',
      started_at: run.startedAt,
    };
    for (const i of items) if (i.task_id === item.task_id) i.runtime = runtime;
  }

  async function doSync(): Promise<void> {
    counts.syncs++;
    // Only runs that ended before the queue is read: it may be older than a later run's last call.
    const ended = [...active.values()].filter((r) => r.outcome !== null);
    let queue: Queue;
    try {
      queue = await withHello(() => client.queue(runnerId, []));
      up();
    } catch (e) {
      failed(e, 'Reading the queue');
      saveStatus();
      return;
    }
    if (stopping) return;
    for (const run of ended) await settle(run, queue.items);
    if (now() - checkedAt > CHECK_DRIVERS_MS) await checkDrivers();
    const plan = schedule({ items: queue.items, running: [...active.keys()], config, limited, notBefore, unusable: unusable(), now: now() });
    for (const planned of plan.start) {
      if (stopping) break;
      await begin(planned);
    }
    skipped = plan.skipped;
    waiting = queue.items.filter((i) => !active.has(i.task_id)).length;
    // The project's page says how many run: tell it when that changed.
    if (!stopping && active.size !== helloRunning) await hello();
    saveStatus();
  }

  // One look at the queue in flight, and at most one waiting: a burst of events is one more look.
  let inFlight: Promise<void> | null = null;
  let queued: Promise<void> | null = null;
  function sync(): Promise<void> {
    if (!started || stopping) return Promise.resolve();
    if (!inFlight) {
      const mine = doSync()
        .catch((e: Error) => log(`A look at the queue failed: ${e.stack ?? e.message}`))
        .finally(() => {
          if (inFlight === mine) inFlight = null;
        });
      inFlight = mine;
      return mine;
    }
    queued ??= inFlight.then(() => {
      queued = null;
      return sync();
    });
    return queued;
  }

  async function idle(): Promise<void> {
    while (inFlight || queued) await (queued ?? inFlight);
  }

  // ---------- the config file ----------
  const onGoodConfig = (next: RunnerConfig) => {
    config = next;
    configError = null;
    deliveries.clear();
    log('The config file changed. Using it.');
    void (async () => {
      buildDrivers();
      await checkDrivers();
      if (stopping) return;
      await hello();
      saveStatus();
      await sync();
    })().catch((e: Error) => log(`Taking over the new config failed: ${e.message}`));
  };
  const onBadConfig = (message: string) => {
    configError = message;
    log(`The config file is wrong; going on with the last good one. ${message}`);
    saveStatus();
  };

  // ---------- start and stop ----------
  const every = (ms: number, fn: () => void) => timers.add(setInterval(fn, ms));

  async function start(): Promise<void> {
    if (started) return;
    started = true;
    buildDrivers();
    await checkDrivers();
    await hello();
    following = followEvents({
      url: client.eventsUrl,
      headers: client.headers,
      onOpen: () => {
        up();
        // Whatever changed while the stream was down is in the queue.
        void sync();
      },
      onEvent: (event) => {
        // The Problems page changed: nothing in the queue did.
        if ((event as { type?: string } | null)?.type === 'problems') return;
        counts.events++;
        void sync();
      },
      onDown: (why: Down) => {
        failed(why, 'The event stream');
        saveStatus();
      },
      signal: follow.signal,
    });
    every(deps.helloMs ?? HELLO_MS, () => void hello().then(saveStatus));
    every(deps.syncMs ?? SYNC_MS, () => void sync());
    // Against the config in hand: the file may have been saved again since it was loaded.
    if (deps.watchConfig ?? true) stopWatching = watchConfig(home, onGoodConfig, onBadConfig, deps.config);
    await sync();
    saveStatus();
  }

  async function stopNow(): Promise<void> {
    stopping = true;
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    stopWatching?.();
    follow.abort();
    await idle();

    const runs = [...active.values()];
    for (const run of runs) {
      if (run.outcome) continue;
      run.cut = true;
      run.agent?.stop();
    }
    let giveUp: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.all(runs.map((r) => r.ended)), new Promise((r) => (giveUp = setTimeout(r, STOP_WAIT_MS)))]);
    clearTimeout(giveUp);
    for (const run of runs) {
      await report(run.item.task_id, {
        state: 'stopped',
        agent_profile: run.profile,
        session_id: sessionAfter(run),
        item_key: run.item.key,
        // A run the runner cut short is not a failed attempt.
        attempts: run.cut ? run.attempts - 1 : run.attempts,
        detail: run.cut ? CUT : '',
        started_at: run.startedAt,
      });
    }
    active.clear();
    await hello({ stopping: true });
    await following;
    // No status file reads as "not running" at once.
    clearStatus(home);
  }

  function stop(): Promise<void> {
    if (!started) return Promise.resolve();
    stopped ??= stopNow();
    return stopped;
  }

  return { start, stop, sync, idle, status, stats: () => ({ ...counts }) };
}
