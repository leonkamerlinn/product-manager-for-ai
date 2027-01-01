// The runner itself. It says hello, follows Plan desk's events, reads the queue, starts a run for
// each step that waits for an agent, and tells Plan desk how each run went. It never decides
// whether a step got done: a step is done when Plan desk's queue no longer has it.
import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Limits } from './chat/chats.ts';
import { notTaken, ServerError, type Delivery, type HelloBody, type Queue, type RunnerClient, type RunnerItem, type Runtime, type RuntimeBody } from './client.ts';
import { startOf, stopLeftovers, writeChildren, type Child } from './children.ts';
import { expandHome, inTerminal, watchConfig, type RunnerConfig } from './config.ts';
import type { Desks, DeskState } from './desks.ts';
import { ClaudeDriver, sessionGone, type AgentDriver, type RunningAgent, type StreamFacts } from './drivers.ts';
import { followEvents, type Down } from './events.ts';
import { hasWork, noRun, runStep, type RunDeps, type RunOutcome } from './run.ts';
import { atItsLimit, schedule, type PlannedRun, type Schedule } from './scheduler.ts';
import { noteServers } from './servers.ts';
import { watchRun } from './watch.ts';
import { clearStatus, writeStatus, type RunnerStatus } from './status.ts';
import { ANTIGRAVITY, AntigravityDriver } from './antigravity.ts';
import { runBuild } from './build.ts';
import { withRepoLock } from './lock.ts';
import { isChore } from '../server/domain/handIns.ts';
import { createChores } from './chores.ts';
import { settleCopy } from './oldCopies.ts';
import { lookAtPlaces, readPlaces } from './places.ts';
import { awayReason, deliveryOf, prState, removeIfFinished, repoIsThere, settleInReview, worktreePath, worktreeTaskIds, type PrState } from './worktree.ts';

/** A runner counts as connected for 90 seconds after a hello. */
export const HELLO_MS = 30_000;
/** The queue is read at least this often, should an event be missed. */
export const SYNC_MS = 60_000;
export const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 15_000;
const CHECK_DRIVERS_MS = 5 * 60_000;
/** Antigravity's list of models comes over the network, and changes seldom. */
const ASK_MODELS_MS = 6 * 3_600_000;
/** How long GitHub's answer about a pull request that is not merged yet is good for. */
const PR_CHECK_MS = 60_000;
/** How often the worktrees of finished tasks are looked at. */
const TIDY_MS = 5 * 60_000;
/** A profile that reported a usage limit is left alone at least this long, whatever time the CLI gave. */
const LIMIT_MIN_MS = 60_000;
/** What is not the task's fault is waited out this long: a profile that cannot work, a run that could not start. */
const BACK_OFF_MS = 5 * 60_000;
/** A profile whose every try is a run that is paid for is tried less and less often, up to this far apart. */
const BACK_OFF_MAX_MS = 60 * 60_000;
/** On a stop, how long the agents get to end before the runner goes on without them. */
const STOP_WAIT_MS = 15_000;
/** So many looks at the queue in a row with an answer that Plan desk does not take in, and it is a problem. */
const UNTOLD_LOOKS = 3;

const NOT_DONE = 'The agent ended its reply without doing the step.';
const BY_OWNER = 'You stopped it. It goes on when you start it again.';
const CUT = 'The runner was stopped while this ran. It goes on when the runner is back.';

export interface RunnerDeps {
  /**
   * The config file now names another Plan desk. The runner does not take that over itself: whoever
   * made it stops it and makes another, with a client for the new address. Without this the file's
   * other settings are followed and `server` is not.
   */
  onServerChange?: (next: RunnerConfig) => void;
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
  /** GitHub's CLI. Default: `gh` on the PATH. */
  gh?: string;
  prCheckMs?: number;
  tidyMs?: number;
  /** The pauses between the tries of a delivery. */
  choreRetryMs?: number[];
  /** How long a run may take. Default: the config's `run_timeout_minutes`. */
  runTimeoutMs?: number;
  /** Which accounts reach Plan desk, for `status`. */
  desks?: Pick<Desks, 'of'>;
  /** What `status` says may have changed (the desktop app's window follows it). */
  onStatus?: () => void;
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
  /** The settings in use. */
  config(): RunnerConfig;
  /** What is known of the accounts' usage limits: the chats share it. */
  limits: Limits;
  /** The owner stops a task's run: no failed attempt, and the step waits until `startRun`. False when it does not run. */
  stopRun(taskId: number): boolean;
  startRun(taskId: number): Promise<void>;
  /** The tasks that wait until the owner starts them: they stopped them, or their work is gone. */
  stoppedByOwner(): number[];
  /** Of those, the ones whose work was only in a folder that is gone. */
  lostWork(): number[];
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
  /** The owner stopped it. */
  byOwner: boolean;
  /** Its step is gone, and nothing it does would count. */
  over: boolean;
  /** Ends what comes before there is an agent. */
  halt: AbortController;
  /** Its step is getting another name just now. */
  renaming: boolean;
  /** The last look at the queue that may still have the step by its old name. */
  renamedAt: number;
  /** Plan desk could not be told what came of it: why, and at how many looks when it was there. */
  untold: string;
  untoldLooks: number;
  ended: Promise<void>;
}

const iso = (ms: number) => new Date(ms).toISOString();
const hhmm = (ms: number) => iso(ms).slice(11, 16);
/** The steps that build: they start only on top of merged work, and end in a hand-in. */
const isBuild = (key: string) => key.startsWith('start:') || key.startsWith('build:');
const short = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const sameServer = (a: string, b: string) => a.replace(/\/+$/, '') === b.replace(/\/+$/, '');
const times = (n: number) => ['once', 'twice', 'three times'][n - 1] ?? `${n} times`;
const sentence = (text: string) => (/[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);

/** A task that waits for the owner's start. */
interface Stopped {
  /** The step they stopped. */
  key: string;
  /** Its work is gone, in words; null when the owner stopped it. */
  why: string | null;
}

/** By task: the step's key, or `{ key, why }`. */
function readStopped(file: string): [number, Stopped][] {
  try {
    return Object.entries(JSON.parse(readFileSync(file, 'utf8')) as Record<string, string | Partial<Stopped> | null>).flatMap(([id, s]): [number, Stopped][] => {
      if (!/^\d+$/.test(id)) return [];
      if (typeof s === 'string') return [[Number(id), { key: s, why: null }]];
      return typeof s?.key === 'string' && typeof s.why === 'string' ? [[Number(id), { key: s.key, why: s.why }]] : [];
    });
  } catch {
    return [];
  }
}

/** A note for a task's page, until Plan desk has it. */
interface Untold {
  task: number;
  text: string;
}
function readUntold(file: string): Untold[] {
  try {
    return (JSON.parse(readFileSync(file, 'utf8')) as Partial<Untold>[]).filter((n): n is Untold => typeof n?.task === 'number' && typeof n.text === 'string');
  } catch {
    return [];
  }
}

const workGone = (at: string) => `Its work was only in the deleted folder. The files are in ${at}. Start it to build it again.`;
/** For the owner and for the agent that goes on. */
const onlyThere = (project: string, at: string) => `the work on this task was only in the deleted folder of ${project}. Its branch is in no repository. The files are in ${at}`;
const replaced = (project: string, at: string) => `the folder of ${project} is another clone now, and this task's old copy was set aside. Commits that were not pushed and files that were not committed are only there: ${at}`;

export function createRunner(deps: RunnerDeps): Runner {
  const { home, client, runnerId, host, version } = deps;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((line: string) => console.log(`${iso(Date.now())} ${line}`));
  const maxAttempts = deps.maxAttempts ?? MAX_ATTEMPTS;
  const retryDelayMs = deps.retryDelayMs ?? RETRY_DELAY_MS;
  const prCheckMs = deps.prCheckMs ?? PR_CHECK_MS;
  const tidyMs = deps.tidyMs ?? TIDY_MS;

  let config = deps.config;
  let configError = deps.configError ?? null;
  let drivers: Record<string, AgentDriver> = {};
  let health: Record<string, { ok: boolean; detail: string }> = {};
  let checkedAt = 0;
  /** Antigravity's models, and when it was asked for them. */
  let models: string[] = [];
  let modelsAt = 0;
  /** By repository path: how its work is delivered, as its remote said last. It is asked each time, and this is for a folder that is gone. */
  const deliveries = new Map<string, Delivery>();
  /** The projects as the last hello said them. */
  let helloProjects = '';

  const active = new Map<number, ActiveRun>();
  const limited: Record<string, number> = {};
  /** By profile: why it cannot work (signed out, no connection to Plan desk), and until when it is left alone. It stays until a run with it works. */
  const down: Record<string, { detail: string; until: number; wait: number; since: number }> = {};
  /** What the profiles are like changed since the last hello. */
  let profilesChanged = false;
  const notBefore: Record<number, number> = {};
  /** By task: what kept its run from starting, as the owner was last told. */
  const couldNotStart = new Map<number, string>();
  /** By task: what waits for the owner's start. On file, so a runner that starts again leaves it alone too. */
  const stoppedFile = join(home, 'stopped.json');
  const untoldFile = join(home, 'notes.json');
  const ownerStopped = new Map<number, Stopped>(readStopped(stoppedFile));
  /** What Plan desk has yet to hear, as it is on file. */
  const untold: Untold[] = readUntold(untoldFile);
  /** The tasks that a step waits for, as of the last look. */
  let inQueue = new Set<number>();
  /** What GitHub said of a pull request, and when. */
  const prSeen = new Map<string, { state: PrState; at: number }>();
  let tidiedAt = 0;
  /** The agents that run now, as they are on record in children.json. */
  let children: Child[] = [];
  let connection: RunnerStatus['connection'] = 'reconnecting';
  let connectionDetail = 'Not connected yet.';
  let waiting = 0;
  let skipped: Schedule['skipped'] = [];
  let lastProblem: RunnerStatus['last_problem'] = null;
  /** How many runs the last hello told of. */
  let helloRunning = -1;
  /** Plan desk took a hello from this process. Its first one says that the runner has just started. */
  let announced = false;
  let announcing: Promise<boolean> | null = null;
  let started = false;
  let stopping = false;
  let stopped: Promise<void> | null = null;
  const counts = { events: 0, syncs: 0 };
  /** How often the queue was asked for. */
  let looks = 0;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const follow = new AbortController();
  let following: Promise<void> = Promise.resolve();
  let stopWatching: (() => void) | null = null;

  const chores = createChores({
    home,
    config: () => config,
    gh: deps.gh,
    retryMs: deps.choreRetryMs,
    now,
    log,
    send: async (taskId, handInId, result) => {
      await withHello(() => client.handInResult(taskId, handInId, { runner_id: runnerId, ...result }));
    },
    tell: tellTask,
    waits: sayWaiting,
    goesOn: async (item) => {
      const prior = item.runtime;
      await report(item.task_id, { state: 'stopped', agent_profile: prior?.agent_profile ?? null, session_id: prior?.session_id ?? null, item_key: item.key, attempts: 0, detail: '', started_at: null });
    },
    changed: () => void sync(),
    later: (ms, fn) => later(ms, fn),
  });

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

  const deskOf = (name: string): { desk?: DeskState } => {
    const desk = deps.desks?.of(name);
    return desk ? { desk } : {};
  };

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
      profiles: [...Object.keys(config.drivers), ...(config.antigravity.on ? [ANTIGRAVITY] : [])].map((name) => ({
        name,
        ...stateOf(name),
        limited_until: (limited[name] ?? 0) > t ? iso(limited[name]) : null,
        ...(name === ANTIGRAVITY && { models }),
        ...deskOf(name),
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
    deps.onStatus?.();
  }

  // ---------- what the owner stopped ----------
  function saveStopped(): void {
    try {
      writeFileSync(`${stoppedFile}.tmp`, `${JSON.stringify(Object.fromEntries([...ownerStopped].map(([id, s]) => [id, s.why === null ? s.key : s])))}\n`);
      renameSync(`${stoppedFile}.tmp`, stoppedFile);
    } catch (e) {
      log(`What you stopped could not be written down: ${(e as Error).message}`);
    }
  }

  /** Ends a run, whatever it is at. */
  const halt = (run: ActiveRun): void => {
    run.halt.abort();
    run.agent?.stop();
  };

  function stopRun(taskId: number): boolean {
    const run = active.get(taskId);
    if (!run || run.outcome) return false;
    run.byOwner = true;
    ownerStopped.set(taskId, { key: run.item.key, why: null });
    saveStopped();
    log(`Task #${taskId}: you stopped step ${run.item.key}.`);
    halt(run);
    return true;
  }

  async function startRun(taskId: number): Promise<void> {
    if (ownerStopped.delete(taskId)) saveStopped();
    await sync();
  }

  /** A step that is done, or that the owner has answered since, is another step now: that one runs. Work that is gone stays gone, whatever the step, and while there is none too. */
  function forgetStopped(items: RunnerItem[]): void {
    const over = [...ownerStopped].filter(([id, s]) => s.why === null && !items.some((i) => i.task_id === id && i.key === s.key));
    for (const [id] of over) ownerStopped.delete(id);
    if (over.length) saveStopped();
  }

  /** Those that would run if the owner had not stopped them, or if their work were there. */
  const stoppedNow = () => [...ownerStopped].filter(([id]) => inQueue.has(id));

  // ---------- notes on tasks ----------
  /** Keeps a note until Plan desk has it. */
  function tellTask(task: number, text: string): void {
    untold.push({ task, text });
    saveUntold();
  }
  function saveUntold(): void {
    try {
      writeFileSync(`${untoldFile}.tmp`, `${JSON.stringify(untold)}\n`);
      renameSync(`${untoldFile}.tmp`, untoldFile);
    } catch (e) {
      log(`The notes for Plan desk could not be written down: ${(e as Error).message}`);
    }
  }
  async function sayUntold(): Promise<void> {
    for (const note of [...untold]) {
      try {
        await client.addNote(note.task, `From the runner: ${note.text}`);
      } catch (e) {
        if (!(e instanceof ServerError) || (e.status !== 404 && e.status !== 400)) return failed(e, 'A note on a task');
        // A Plan desk from before runners left notes, or a task that is gone.
        await problem('warning', `task #${note.task}`, `Task #${note.task}: ${note.text}`, { task: note.task });
      }
      untold.splice(untold.indexOf(note), 1);
      saveUntold();
    }
  }

  // ---------- drivers ----------
  function buildDrivers(): void {
    drivers = deps.makeDrivers
      ? deps.makeDrivers(config)
      : Object.fromEntries(Object.entries(config.drivers).map(([name, d]) => [name, new ClaudeDriver(name, d, { serverUrl: config.server, env: deps.driverEnv })]));
    if (config.antigravity.on) drivers[ANTIGRAVITY] ??= new AntigravityDriver(config.antigravity, { env: deps.driverEnv });
    modelsAt = 0;
  }

  async function checkDrivers(): Promise<void> {
    const checked = await Promise.all(
      Object.entries(drivers).map(async ([name, d]) => [name, await d.check().catch((e: Error) => ({ ok: false, detail: e.message }))] as const),
    );
    health = Object.fromEntries(checked);
    const antigravity = drivers[ANTIGRAVITY];
    if (!antigravity) models = [];
    else if (antigravity instanceof AntigravityDriver && (modelsAt === 0 || now() - modelsAt > ASK_MODELS_MS)) {
      const said = await antigravity.models();
      if (said.length) [models, modelsAt] = [said, now()];
    }
    checkedAt = now();
  }

  /** How a profile is: what a run with it showed comes before what `--version` said. */
  const stateOf = (name: string): { ok: boolean; detail: string } =>
    down[name] ? { ok: false, detail: down[name].detail } : { ok: health[name]?.ok ?? false, detail: health[name]?.detail ?? 'Not checked yet.' };

  const unusable = () => {
    const out: Record<string, string> = Object.fromEntries(Object.entries(health).flatMap(([name, h]) => (h.ok ? [] : [[name, h.detail]])));
    // After a while a run is started with it again: that is how the runner learns it works.
    for (const [name, d] of Object.entries(down)) if (d.until > now()) out[name] ??= d.detail;
    return out;
  };

  /** Why a profile cannot work, as a run with it showed; null when the run does not say so. */
  function troubleOf(profile: string, facts: StreamFacts): string | null {
    if (profile === ANTIGRAVITY) return facts.signedOut ? `Antigravity is signed out. Run ${config.antigravity.command} login in a terminal; its steps go on by themselves after that.` : null;
    const d = config.drivers[profile];
    const cli = inTerminal(d);
    const then = 'its steps go on by themselves after that.';
    if (facts.signedOut) return `The ${profile} profile is signed out of Claude. Sign it in on this Mac (${cli} auth login); ${then}`;
    if (facts.init && facts.mcpConnected === false) {
      return `The ${profile} profile has no connection to Plan desk: its MCP server "${d?.mcp_server ?? 'pm'}" is not connected. Check it on this Mac (${cli} mcp list); ${then}`;
    }
    return null;
  }

  // ---------- calls to Plan desk ----------
  async function projects(): Promise<HelloBody['projects']> {
    return Promise.all(
      Object.entries(config.repos).map(async ([name, repo]) => {
        if (repo.deliver) return { name, deliver: repo.deliver };
        const path = expandHome(repo.path);
        if (repoIsThere(path)) deliveries.set(path, await deliveryOf(path));
        return { name, deliver: deliveries.get(path) ?? (readPlaces(home)[name]?.github ? 'pr' : 'branch') };
      }),
    );
  }

  const notePlaces = () => lookAtPlaces(home, config).catch((e: Error) => log(`Where the projects are could not be written down: ${e.message}`));

  /** The projects whose folder is not there now. */
  const away = () => new Set(Object.entries(config.repos).flatMap(([name, repo]) => (repoIsThere(expandHome(repo.path)) ? [] : [name])));

  /**
   * Also the heartbeat. True when Plan desk took it. Until it took one, every hello is the same
   * call, and it says that the runner has just started: no run begins before Plan desk heard that.
   */
  function hello(more: { stopping?: boolean } = {}): Promise<boolean> {
    if (announced || more.stopping) return sayHello(more);
    announcing ??= sayHello({ starting: true }).then((took) => {
      announced = took;
      announcing = null;
      return took;
    });
    return announcing;
  }

  async function sayHello(more: { stopping?: boolean; starting?: boolean }): Promise<boolean> {
    const running = more.stopping ? 0 : [...active.values()].filter((r) => !r.outcome).length;
    try {
      const serves = await projects();
      await client.hello({
        id: runnerId,
        host,
        version,
        projects: serves,
        drivers: Object.keys(health).map((name) => ({ name, ...stateOf(name) })),
        max_active_tasks: config.max_active_tasks,
        running,
        paused: config.paused,
        can: ['deliver', 'review'],
        review: { on: config.orchestrator.review, profile: config.orchestrator.profile ?? null, model: config.orchestrator.model, effort: config.orchestrator.effort },
        antigravity: config.antigravity.on ? { model: config.antigravity.model ?? null, models } : null,
        ...more,
      });
      helloRunning = running;
      helloProjects = JSON.stringify(serves);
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

  // ---------- the agents on record ----------
  function saveChildren(): void {
    try {
      writeChildren(home, children);
    } catch (e) {
      log(`The record of running agents could not be written: ${(e as Error).message}`);
    }
  }

  /** Puts a started agent on record, so a runner that starts after a crash of this one can stop it. */
  async function remember(run: ActiveRun, pid: number): Promise<void> {
    const started = await startOf(pid);
    // It may have ended while `ps` was asked.
    if (!started || run.outcome || stopped) return;
    children.push({ pid, started, task_id: run.item.task_id });
    saveChildren();
  }

  function forget(pid: number | undefined): void {
    if (pid === undefined || !children.some((c) => c.pid === pid)) return;
    children = children.filter((c) => c.pid !== pid);
    saveChildren();
  }

  // ---------- runs ----------
  const later = (ms: number, fn: () => void) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      fn();
    }, ms);
    timers.add(timer);
  };

  /** Plan desk begins the build of an agent that cannot do so itself, and the step has another name from then on. */
  async function beginBuild(run: ActiveRun, where: { branch: string; worktree_path: string }, running: () => Promise<unknown>): Promise<{ prompt: string; pictures: string[] }> {
    run.renaming = true;
    try {
      const told = await withHello(() => client.beginBuild(run.item.task_id, { runner_id: runnerId, key: run.item.key, ...where }));
      run.item = { ...run.item, key: told.key };
      await running();
      return told;
    } finally {
      run.renamedAt = looks;
      run.renaming = false;
    }
  }

  async function begin(planned: PlannedRun): Promise<void> {
    const { item, profile } = planned;
    const prior = item.runtime;
    // The count is Plan desk's, so a runner that was restarted goes on counting. A new step starts at one.
    const attempts = (prior && prior.item_key === item.key ? prior.attempts : 0) + 1;
    const antigravity = profile === ANTIGRAVITY;
    // Antigravity gives its sessions their names itself.
    const sessionId = planned.sessionId ?? (antigravity ? '' : randomUUID());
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
      byOwner: false,
      over: false,
      halt: new AbortController(),
      renaming: false,
      renamedAt: 0,
      untold: '',
      untoldLooks: 0,
      ended: new Promise<void>((r) => (done = r)),
    };
    active.set(item.task_id, run);
    const running = () => report(item.task_id, { state: 'running', agent_profile: profile, session_id: sessionId || null, item_key: run.item.key, attempts, detail: '', started_at: run.startedAt });
    const told = await running();
    if (!told) {
      // Plan desk does not know of the run, so there is none. The next look at the queue tries again.
      active.delete(item.task_id);
      done();
      return;
    }
    log(`Task #${item.task_id} "${short(item.title, 60)}": step ${item.key} with ${profile}, attempt ${attempts}.`);
    const driver = drivers[profile];
    const common = (d: AgentDriver): RunDeps => ({
      home,
      config,
      driver: d,
      now,
      timeoutMs: deps.runTimeoutMs,
      watch: ({ runId }) =>
        watchRun({
          home,
          taskId: item.task_id,
          runId,
          step: run.item.key,
          profile,
          model: item.execution.model,
          effort: item.execution.effort_level,
          resumed: run.resume,
          title: item.title,
          project: item.project,
          taskUrl: `${config.server.replace(/\/+$/, '')}/#/t/${item.task_id}`,
        }),
      tell: (text) => tellTask(item.task_id, text),
      onAgent: (agent) => {
        run.agent = agent;
        if (stopping || run.byOwner || run.over) agent.stop();
        else saveStatus();
        void remember(run, agent.pid);
      },
    });
    const step = { ...planned, sessionId, resume: run.resume };
    const going = !driver
      ? Promise.reject(new Error(`No driver named "${profile}" on this Mac.`))
      : antigravity
        ? runBuild({ ...common(driver), signal: run.halt.signal, begin: (where) => beginBuild(run, where, running), picture: (name) => client.picture(item.task_id, name) }, step)
        : runStep(common(driver), step);
    void going
      .catch((e: Error): RunOutcome => noRun(sessionId, `The run could not be started: ${e.message}`))
      .then((outcome) => {
        run.outcome = outcome;
        if (outcome.late) run.over = true;
        if (outcome.workGone) {
          // On file at once: the next run would find no old copy, and begin as if nothing had been there.
          ownerStopped.set(item.task_id, { key: item.key, why: workGone(outcome.workGone) });
          saveStopped();
        }
        // On file at once too: nothing else says where they are.
        if (outcome.workGone) tellTask(item.task_id, onlyThere(item.project, outcome.workGone));
        else if (outcome.fresh && hasWork(item)) tellTask(item.task_id, replaced(item.project, outcome.fresh));
        forget(run.agent?.pid);
        done();
        // Whether the step got done is read from the queue.
        if (!stopping) void sync();
      });
  }

  /** The session the next run of the task goes on in: none when this run's never came to be. */
  const sessionAfter = (run: ActiveRun): string | null => {
    const o = run.outcome;
    // It knows a copy that is no longer there.
    if (o?.fresh || o?.workGone) return null;
    if (!o?.started) return (run.resume && run.sessionId) || null;
    // Stopped by the owner before it said a word: the session is as it was.
    return (o.facts.init || (run.byOwner && run.resume) ? o.sessionId : null) || null;
  };

  /** Tells what came of the hand-in a run was about, or of a build by an agent that cannot say so itself. False when Plan desk could not be told: it is said again at the next look. */
  async function sayResult(run: ActiveRun): Promise<boolean> {
    const o = run.outcome!;
    const { task_id, key } = run.item;
    if ((!o.result && !o.built) || run.over) return true;
    try {
      if (o.built) await withHello(() => client.built(task_id, { ...o.built!, runner_id: runnerId, key, session_id: o.sessionId || null }));
      else await withHello(() => client.handInResult(task_id, run.item.hand_in!.id, { runner_id: runnerId, ...o.result! }));
    } catch (e) {
      // It waits for that no more: the owner wrote meanwhile, or closed it.
      if (e instanceof ServerError && (e.status === 409 || e.status === 404)) log(`Task #${run.item.task_id}: what step ${run.item.key} found came too late.`);
      else if (notTaken(e)) o.failure = (e as Error).message;
      else {
        failed(e, `What step ${run.item.key} of task #${run.item.task_id} found`);
        run.untold = (e as Error).message;
        return false;
      }
    }
    o.result = null;
    o.built = null;
    return true;
  }

  /**
   * Ends the runs that work for nothing: a review that nobody waits for any more, a build by
   * Antigravity whose step is gone or is Claude's now (it could not tell by itself), and the finishing
   * of a task that is closed or that the owner took over. Any other run ends its step by itself.
   * `look`: which look at the queue this one is.
   */
  function stopTheOver(queue: Queue, look: number): void {
    for (const run of active.values()) {
      if (run.outcome || run.over) continue;
      const { key, task_id } = run.item;
      const task = queue.tasks.find((t) => t.id === task_id);
      const taken = !task || task.status === 'closed' || task.status === 'done' || !!task.by_hand;
      const item = queue.items.find((i) => i.task_id === task_id && i.key === key);
      if (run.profile === ANTIGRAVITY) {
        if (run.renaming || look <= run.renamedAt || item?.execution.agent_profile === ANTIGRAVITY) continue;
      } else if (key.startsWith('review:') ? item : !(key.startsWith('finish:') && taken)) continue;
      run.over = true;
      log(`Task #${task_id}: step ${key} is not waited for any more. It is stopped.`);
      halt(run);
    }
  }

  /** A run ended before this look at the queue: say how it went. */
  async function settle(run: ActiveRun, queue: Queue): Promise<void> {
    const { item } = run;
    const items = queue.items;
    const o = run.outcome!;
    active.delete(item.task_id);
    const where = `task #${item.task_id} (${item.project})`;
    const context = { task_id: item.task_id, project: item.project, step: item.key, profile: run.profile, attempts: run.attempts, log: o.logPath };
    // The tool servers the session loaded: the settings window offers them by account.
    if (o.facts.servers.length) {
      try {
        noteServers(home, run.profile, o.facts.servers);
      } catch {
        // a convenience for the window: a full disk must not stop the runner
      }
    }
    // A usage limit: the profile is left alone until it is over.
    const atLimit = o.facts.limitedUntil !== null;
    if (atLimit) limited[run.profile] = Math.max(o.facts.limitedUntil!, now() + LIMIT_MIN_MS);
    // A session the CLI no longer has (it keeps them 30 days): the next run starts a new one.
    const gone = o.started && sessionGone(o.facts, run.resume);
    // The profile itself cannot work: that is not the task's fault, and the next task would fare the same.
    const trouble = o.started ? troubleOf(run.profile, o.facts) : null;
    if (o.started) couldNotStart.delete(item.task_id);
    if (o.started && o.facts.init && !trouble && down[run.profile]) {
      delete down[run.profile];
      profilesChanged = true;
    }
    // A CLI that ends before its session starts is how a changed flag or event shape shows.
    if (o.started && !o.facts.init && o.failure && !gone && !atLimit && !trouble && !run.byOwner) await problem('warning', where, o.failure, context);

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
      log(`Task #${item.task_id}: step ${item.key} is ${run.over ? 'over' : 'done'}.`);
      // The CLI ignores, without a word, a settings file it finds invalid: then nothing checked the hand-in.
      const status = queue.tasks.find((t) => t.id === item.task_id)?.status;
      if (item.hands_in !== 'runner' && isBuild(item.key) && !o.gatePassed && (status === 'needs_review' || status === 'done')) {
        await problem(
          'warning',
          where,
          `Task #${item.task_id} "${short(item.title, 80)}" was handed in without the runner's check before a hand-in: the settings file of that run was not used. Its branch may be behind the default branch, or untested.`,
          context,
        );
      }
    } else if (o.workGone) {
      body.state = 'waiting';
      body.attempts = run.attempts - 1;
      body.detail = ownerStopped.get(item.task_id)?.why ?? '';
      log(`Task #${item.task_id}: ${body.detail}`);
    } else if (run.over) {
      // Somebody else does it now.
      body.attempts = run.attempts - 1;
    } else if (run.byOwner) {
      body.attempts = run.attempts - 1;
      body.detail = BY_OWNER;
    } else if (o.fresh) {
      body.attempts = run.attempts - 1;
      body.detail = `The folder of ${item.project} is another one now. The files of the old copy are in ${o.fresh}. The step goes on in a new copy.`;
      log(`Task #${item.task_id}: ${body.detail}`);
    } else if (atLimit) {
      // Not a failed attempt: the step was cut short, and goes on in the same session.
      body.attempts = run.attempts - 1;
      body.detail = run.profile === ANTIGRAVITY ? atItsLimit(limited[run.profile], now()) : `The ${run.profile} profile reached its usage limit (over at ${hhmm(limited[run.profile])} UTC). The step goes on under another profile, or when the limit is over.`;
      log(`Task #${item.task_id}: ${body.detail}`);
    } else if (trouble) {
      // No attempt of the task is used, and nothing more is started with the profile for a while.
      body.attempts = run.attempts - 1;
      body.detail = trouble;
      const was = down[run.profile];
      // A run that was under way when the profile was set aside says nothing new about it.
      if (!was || Date.parse(run.startedAt) >= was.since) {
        // Signed out, a try ends at once and costs nothing. Without Plan desk's connection it is a whole run: those are spaced out.
        const wait = was?.detail === trouble && !o.facts.signedOut ? Math.min(was.wait * 2, BACK_OFF_MAX_MS) : BACK_OFF_MS;
        down[run.profile] = { detail: trouble, until: now() + wait, wait, since: now() };
        profilesChanged = true;
        if (was?.detail !== trouble) await problem('warning', `profile ${run.profile}`, trouble, context);
      }
    } else if (gone) {
      body.attempts = run.attempts - 1;
      body.detail = 'The session of this step is no longer on this Mac. The next attempt starts a new one.';
      log(`Task #${item.task_id}: ${body.detail}`);
    } else if (!o.started) {
      // No agent ran (the repository's remote could not be reached, say): not an attempt either, and a later try may well work.
      const why = sentence(o.failure ?? 'The run could not be started.');
      body.attempts = run.attempts - 1;
      body.detail = `${why} The runner tries again in ${BACK_OFF_MS / 60_000} minutes.`;
      notBefore[item.task_id] = now() + BACK_OFF_MS;
      if (couldNotStart.get(item.task_id) !== why) await problem('warning', where, `Task #${item.task_id} "${short(item.title, 80)}" could not be started: ${why}`, context);
      couldNotStart.set(item.task_id, why);
      log(`Task #${item.task_id}: ${body.detail}`);
    } else if (item.key.startsWith('review:') && run.attempts >= maxAttempts) {
      // The owner does not wait for a verdict that does not come.
      o.result = { result: 'unreviewed', reason: `The review was tried ${times(run.attempts)}, and gave no verdict. The last time: ${sentence(o.failure ?? NOT_DONE)}` };
      if (!(await sayResult(run))) return void active.set(item.task_id, run);
      items.splice(items.findIndex((i) => i.key === item.key), 1);
      later(0, () => void sync());
    } else if (run.profile === ANTIGRAVITY && run.attempts >= maxAttempts) {
      // As good as stuck: the orchestrator goes on.
      o.built = { result: 'stuck', reason: `Antigravity tried ${times(run.attempts)}, and each time it failed. The last time: ${sentence(o.failure ?? NOT_DONE)}` };
      if (!(await sayResult(run))) return void active.set(item.task_id, run);
      items.splice(items.findIndex((i) => i.key === item.key), 1);
      later(0, () => void sync());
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
    // A review has a session of its own: what comes after it goes on in another one, which Plan desk named.
    const review = (key: string) => key.startsWith('review:');
    // So have Claude and Antigravity.
    const same = (i: RunnerItem) => review(i.key) === review(item.key) && (i.execution.agent_profile === ANTIGRAVITY) === (run.profile === ANTIGRAVITY);
    for (const i of items) if (i.task_id === item.task_id && same(i)) i.runtime = runtime;
  }

  // ---------- builds that wait for a pull request ----------
  async function prStateOf(url: string): Promise<PrState> {
    const seen = prSeen.get(url);
    // Merged stays merged. Anything else is asked again after a while.
    if (seen && (seen.state === 'merged' || now() - seen.at < prCheckMs)) return seen.state;
    const state = await prState(url, deps.gh);
    prSeen.set(url, { state, at: now() });
    return state;
  }

  /**
   * By task: why its build must not start yet. Plan desk's hold ends when the awaited task is done;
   * its work is on the default branch only once its pull request is merged, and that GitHub knows.
   */
  async function heldBack(items: RunnerItem[]): Promise<Record<number, string>> {
    const held: Record<number, string> = {};
    if (config.paused) return held;
    for (const item of items) {
      if (!isBuild(item.key) || active.has(item.task_id) || item.execution.agent_profile === 'manual') continue;
      const [away] = item.undelivered_waits ?? [];
      if (away !== undefined) {
        held[item.task_id] = `Task #${away} is finished, but its work is not on GitHub yet. Press Try again there, or push its branch yourself and set this task to run by hand.`;
        continue;
      }
      for (const { task_id, pr_url } of item.waits_for_prs) {
        const state = await prStateOf(pr_url);
        if (state === 'merged') continue;
        held[item.task_id] =
          state === 'open'
            ? `Waits for the pull request of task #${task_id} to be merged: ${pr_url}`
            : state === 'closed'
              ? `The pull request of task #${task_id} was closed without a merge: ${pr_url}. Merge it, or set this task to run by hand.`
              : `GitHub could not be asked whether the pull request of task #${task_id} is merged: ${pr_url}. Check gh on this Mac (gh auth status).`;
        break;
      }
    }
    return held;
  }

  /** Tells Plan desk that a task waits, and why. Once: every report is an event, and every event a look at the queue. */
  async function sayWaiting(item: RunnerItem, reason: string): Promise<void> {
    const prior = item.runtime;
    if (prior?.state === 'waiting' && prior.detail === reason && prior.item_key === item.key) return;
    const runtime = await report(item.task_id, {
      state: 'waiting',
      agent_profile: prior?.agent_profile ?? null,
      session_id: prior?.session_id ?? null,
      item_key: item.key,
      attempts: prior?.item_key === item.key ? prior.attempts : 0,
      detail: reason,
      started_at: null,
    });
    if (runtime) item.runtime = runtime;
  }

  // ---------- tidying up ----------
  /** Removes the worktrees of tasks that are over. `trees`: by task id, the project its worktree is of. */
  async function tidy(tasks: Queue['tasks'], trees: Map<number, string>): Promise<void> {
    for (const task of tasks) {
      if (stopping) return;
      const project = trees.get(task.id);
      const repo = project === undefined ? undefined : config.repos[project];
      const inReview = task.status === 'needs_review';
      if (project === undefined || !repo || active.has(task.id) || chores.busy().includes(task.id) || (!inReview && task.status !== 'done' && task.status !== 'closed')) continue;
      const repoPath = expandHome(repo.path);
      if (!repoIsThere(repoPath)) continue;
      try {
        if (inReview) {
          const found = await settleInReview({ home, project, repoPath, taskId: task.id });
          if (!found) continue;
          if (!found.there) {
            ownerStopped.set(task.id, { key: 'review', why: workGone(found.setAside) });
            saveStopped();
          }
          tellTask(task.id, (found.there ? replaced : onlyThere)(project, found.setAside));
          log(`Task #${task.id} is in review, and its worktree is of another folder: it is in ${found.setAside} now.`);
          continue;
        }
        // Finished, and only here so far: "Try again" needs the copy.
        if (task.undelivered) continue;
        const setAside = await withRepoLock(home, repoPath, () => settleCopy({ home, project, repoPath, copy: worktreePath(home, project, task.id) }));
        if (setAside) {
          tellTask(task.id, replaced(project, setAside));
          log(`Task #${task.id} is ${task.status}, and its worktree is of another folder: it is in ${setAside} now.`);
        }
        const removed = await removeIfFinished({ home, project, repoPath, taskId: task.id, status: task.status, prUrl: task.pr_url, prStateOf });
        if (removed) log(`Task #${task.id} is ${task.status}: its worktree was removed. Its branch stays.`);
      } catch (e) {
        log(`The worktree of task #${task.id} could not be removed: ${(e as Error).message}`);
      }
    }
  }

  async function doSync(): Promise<void> {
    counts.syncs++;
    // Only runs that ended before the queue is read: it may be older than a later run's last call.
    const ended = [...active.values()].filter((r) => r.outcome !== null);
    // The tasks that have a worktree here: Plan desk says where each of them stands.
    const trees = new Map<number, string>();
    for (const project of Object.keys(config.repos)) for (const id of worktreeTaskIds(home, project)) trees.set(id, project);
    // Not before Plan desk heard that this runner has just started: see hello().
    if (!announced && !(await hello())) {
      saveStatus();
      return;
    }
    // A folder came back, or got a remote: the agents are told how to hand their work in by what the hello says.
    if (JSON.stringify(await projects()) !== helloProjects) {
      await hello();
      await notePlaces();
    }
    // What a review said, first: the queue goes by it. What could not be said holds up its own task only.
    const told: ActiveRun[] = [];
    for (const run of ended) if (await sayResult(run)) told.push(run);
    let queue: Queue;
    let look: number;
    try {
      look = ++looks;
      queue = await withHello(() => client.queue(runnerId, [...trees.keys()]));
      up();
    } catch (e) {
      failed(e, 'Reading the queue');
      saveStatus();
      return;
    }
    if (stopping) return;
    stopTheOver(queue, look);
    inQueue = new Set(queue.items.map((i) => i.task_id));
    for (const run of told) await settle(run, queue);
    for (const run of ended) {
      // Plan desk is there, and has trouble with this one: the task stands still, and nobody would know why.
      if (told.includes(run) || ++run.untoldLooks !== UNTOLD_LOOKS) continue;
      const { task_id, key, project } = run.item;
      await problem('error', `task #${task_id}`, `Plan desk does not take in what came of step ${key} of task #${task_id}: ${run.untold} The runner goes on trying.`, { task_id, project, step: key });
    }
    // Before the next agent starts: it reads them on the task.
    await sayUntold();
    if (now() - checkedAt > CHECK_DRIVERS_MS) await checkDrivers();
    forgetStopped(queue.items);
    const held = await heldBack(queue.items);
    for (const [id, s] of ownerStopped) held[id] = s.why ?? BY_OWNER;
    const gone = away();
    for (const i of queue.items) if (gone.has(i.project)) held[i.task_id] = awayReason(i.project);
    // First: what is out of date by now is stopped before an agent starts in the same copy.
    await chores.look({ items: queue.items, running: active, held });
    const plan = schedule({ items: queue.items, running: [...active.keys()], busy: chores.busy(), config, limited, notBefore, unusable: unusable(), held, now: now() });
    for (const h of plan.held) await sayWaiting(h.item, h.reason);
    for (const planned of plan.start) {
      if (stopping) break;
      await begin(planned);
    }
    skipped = plan.skipped;
    waiting = queue.items.filter((i) => !active.has(i.task_id) && !isChore(i.key)).length;
    // The project's page says how many run, and how the profiles are: tell it when that changed.
    if (!stopping && (active.size !== helloRunning || profilesChanged)) {
      profilesChanged = false;
      await hello();
    }
    saveStatus();
    if (!stopping && now() - tidiedAt >= tidyMs) {
      tidiedAt = now();
      await notePlaces();
      await tidy(queue.tasks, trees);
      await sayUntold();
    }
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
    // Another Plan desk: the client, the event stream, the sign-in and everything that runs belong to the one before.
    if (deps.onServerChange && sameServer(next.server, config.server) === false) {
      log(`The config file names another Plan desk (${next.server}). Starting over with it.`);
      deps.onServerChange(next);
      return;
    }
    config = next;
    configError = null;
    // A project that is new here is noted at once.
    tidiedAt = 0;
    // What was wrong with a profile may be what the file now puts right.
    for (const name of Object.keys(down)) delete down[name];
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
    // Agents of a runner that died without stopping them: nobody would tell Plan desk how they end.
    const left = await stopLeftovers(home).catch((): number[] => []);
    if (left.length) {
      log(`Stopped ${left.length} ${left.length === 1 ? 'agent' : 'agents'} that an earlier runner left running (${left.map((id) => `task #${id}`).join(', ')}). Their sessions go on in new runs.`);
    }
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
      halt(run);
    }
    let giveUp: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.all([...runs.map((r) => r.ended), chores.stop()]), new Promise((r) => (giveUp = setTimeout(r, STOP_WAIT_MS)))]);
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
    children = [];
    saveChildren();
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

  const limits: Limits = {
    until: (profile) => limited[profile] ?? 0,
    note(profile, until) {
      limited[profile] = Math.max(until, now() + LIMIT_MIN_MS);
      saveStatus();
    },
  };

  return { start, stop, sync, idle, status, config: () => config, limits, stopRun, startRun, stoppedByOwner: () => stoppedNow().map(([id]) => id), lostWork: () => stoppedNow().filter(([, s]) => s.why !== null).map(([id]) => id), stats: () => ({ ...counts }) };
}
