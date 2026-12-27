// One run: the task's worktree, the agent's CLI in it, and what the process said when it ended.
// Whether the step got done is not decided here: Plan desk answers that (see loop.ts).
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { AgentModel, HandInResult } from '../server/domain/types.ts';
import type { Built, RunnerItem } from './client.ts';
import { expandHome, type RunnerConfig } from './config.ts';
import type { AgentDriver, RunEnd, RunningAgent, StreamFacts } from './drivers.ts';
import { ensureGuardHooks, guardEnv } from './guard.ts';
import { putBack, VERDICT_SCHEMA, verdictOf } from './review.ts';
import { allowedServersOf, runSettings } from './runSettings.ts';
import type { PlannedRun } from './scheduler.ts';
import type { RunWatch } from './watch.ts';
import { baseRef, ensureWorktree, git, originUrl, WorkGone } from './worktree.ts';

/** A planned run with its session decided: a new id to start, or the one to go on in. */
export interface StepRun extends PlannedRun {
  sessionId: string;
  resume: boolean;
}

export interface RunDeps {
  home: string;
  config: RunnerConfig;
  driver: AgentDriver;
  /** A word for the task's page. */
  tell?: (text: string) => void;
  /** Called once the agent's process is there, so the caller can show and stop it. */
  onAgent?: (agent: RunningAgent) => void;
  /** The run's feed for the Agents window, made once its worktree is there; `runId` is the log file's name. */
  watch?: (o: { runId: string }) => RunWatch;
  /** How long the run may take. Default: the config's `run_timeout_minutes`. */
  timeoutMs?: number;
  now?: () => number;
}

export interface RunOutcome {
  /** null when the process was stopped by a signal or never started. */
  exitCode: number | null;
  facts: StreamFacts;
  /** The runner stopped it for taking too long. */
  timedOut: boolean;
  /** The hand-in gate let a `submit_for_review` through in this run (its marker is there). */
  gatePassed: boolean;
  sessionId: string;
  /** The CLI's output, as it came. */
  logPath: string;
  /** The CLI's process was started (false: the worktree could not be made). */
  started: boolean;
  /** In words, what went wrong with the process; null when it ran and ended without an error. */
  failure: string | null;
  worktree: string | null;
  branch: string | null;
  /** The task's copy was of a folder that is gone, and is here now. No agent was started: the next run makes a new copy its own, in a new session. */
  fresh: string | null;
  /** What Plan desk is told of the hand-in the run was about: the verdict of a review. */
  result: HandInResult | null;
  /** What the build of an agent without Plan desk's tools came to, for Plan desk (build.ts). */
  built: Built | null;
  /** The task waited for something else before it began. */
  late: boolean;
  /** As `fresh`, and the task's work was only in that copy: its next run would not find it. */
  workGone: string | null;
}

const NO_FACTS: StreamFacts = { init: false, mcpConnected: null, signedOut: false, limitedUntil: null, error: null, servers: [] };

/** In words, what went wrong with a CLI process; null when it ran and ended without an error. */
export function processFailure(profile: string, end: RunEnd): string | null {
  if (end.facts.error) return end.facts.error;
  const how = end.exitCode === null ? `stopped by ${end.signal ?? 'a signal'}` : `exit code ${end.exitCode}`;
  const said = end.lastError ? `: ${end.lastError}` : '.';
  if (!end.facts.init) return `The ${profile} CLI ended before its session started (${how})${said}`;
  if (end.exitCode !== 0) return `The ${profile} CLI ended early (${how})${said}`;
  return null;
}

/** 20261211-101500-123: sorts by time, and two attempts in one second still get a file each. */
const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, '').replace('T', '-').replace('.', '-').slice(0, 19);

export function logPathFor(home: string, taskId: number, key: string, now: number): string {
  return join(home, 'logs', `task-${taskId}`, `${stamp(now)}-${key.replace(/[^A-Za-z0-9]+/g, '-')}.jsonl`);
}

const span = (ms: number) => (ms >= 60_000 ? `${Math.round(ms / 60_000)} minutes` : `${Math.round(ms / 1000)} seconds`);

/** The outcome of a run that never started. */
export function noRun(sessionId: string, failure: string | null = null): RunOutcome {
  return { exitCode: null, facts: { ...NO_FACTS }, timedOut: false, gatePassed: false, sessionId, logPath: '', started: false, failure, worktree: null, branch: null, fresh: null, workGone: null, result: null, built: null, late: false };
}

/** The task has been built, in part at least. A plan may be changed in the middle of a build: the branch on record says that one began. */
export const hasWork = (item: RunnerItem): boolean => !!item.git?.branch || item.status === 'in_progress' || item.status === 'needs_review';

/** Waits for the agent's end, and stops it when it takes too long: `tooLong` says so in words. */
export async function untilOver(deps: Pick<RunDeps, 'onAgent' | 'timeoutMs' | 'config'>, agent: RunningAgent): Promise<{ end: RunEnd; tooLong: string | null }> {
  deps.onAgent?.(agent);
  const limit = deps.timeoutMs ?? deps.config.run_timeout_minutes * 60_000;
  let tooLong: string | null = null;
  const timer = setTimeout(() => {
    tooLong = `The run took longer than ${span(limit)} and was stopped.`;
    agent.stop();
  }, limit);
  const end = await agent.done;
  clearTimeout(timer);
  return { end, tooLong };
}

export async function runStep(deps: RunDeps, run: StepRun): Promise<RunOutcome> {
  const { item } = run;
  const now = deps.now ?? Date.now;
  const logPath = logPathFor(deps.home, item.task_id, item.key, now());
  const outcome: RunOutcome = { ...noRun(run.sessionId), logPath };

  const repo = deps.config.repos[item.project];
  // Beside the run's log: the settings that attach the gate, and the marker the gate leaves.
  const settings = logPath.replace(/\.jsonl$/, '.settings.json');
  const marker = logPath.replace(/\.jsonl$/, '.gate.json');
  let tree: { path: string; branch: string; setAside: string | null };
  let env: Record<string, string>;
  let gateBase = '';
  // A review: the build that was handed in, which must be there afterwards as it was.
  const h = item.key.startsWith('review:') ? item.hand_in! : null;
  const asHandedIn = async () => {
    const ref = `refs/plandesk/review/${h!.id}-${stamp(now())}`;
    if (await putBack({ worktree: tree.path, branch: tree.branch, commit: h!.commit_sha!, ref })) {
      deps.tell?.(`the files of this task's copy were not as they were handed in when build ${h!.number} was reviewed. They are again. What was there is kept: git show ${ref}`);
    }
  };
  try {
    if (!repo) throw new Error(`No repository for project "${item.project}" in the runner's config.`);
    const repoPath = expandHome(repo.path);
    const hooks = ensureGuardHooks(deps.home);
    tree = await ensureWorktree({
      home: deps.home,
      project: item.project,
      repoPath,
      taskId: item.task_id,
      title: item.title,
      recordedBranch: item.git?.branch ?? null,
      hasWork: hasWork(item),
      onlyWithWork: !!h,
    });
    if (tree.setAside) return { ...outcome, fresh: tree.setAside };
    if (h) {
      // Somebody went on with it while it waited: that is checked first, and reviewed with the rest.
      if ((await git(tree.path, ['rev-parse', `refs/heads/${tree.branch}`])) !== h.commit_sha) return { ...outcome, result: { result: 'changed' } };
      await asHandedIn();
    }
    mkdirSync(dirname(settings), { recursive: true });
    gateBase = await baseRef(repoPath);
    const gate = { home: deps.home, repo: repoPath, worktree: tree.path, branch: tree.branch, base: gateBase, deliver: item.deliver, handsIn: item.hands_in ?? 'agent', marker, test: repo.test_command ?? null };
    const account = deps.config.drivers[run.profile];
    writeFileSync(settings, runSettings({ gate: h ? null : gate, allowedServers: account ? allowedServersOf(account) : null }));
    // What the agent's git pushes to the task's repository: nothing, where the runner does it (guard.ts).
    env = guardEnv({ hooks, branch: tree.branch, origin: await originUrl(repoPath), runnerPushes: item.hands_in === 'runner' });
  } catch (e) {
    if (e instanceof WorkGone) return { ...outcome, workGone: e.setAside };
    return { ...outcome, failure: `The task's worktree could not be made: ${(e as Error).message}` };
  }

  const watch = deps.watch?.({ runId: basename(logPath, '.jsonl') });
  watch?.started({ worktree: tree.path, branch: tree.branch, base: gateBase });
  const { end, tooLong } = await untilOver(deps, deps.driver.start({
    prompt: item.prompt,
    sessionId: run.sessionId,
    resume: run.resume,
    model: item.execution.model,
    effort: item.execution.effort_level,
    cwd: tree.path,
    settings,
    review: h ? { schema: VERDICT_SCHEMA } : undefined,
    logPath,
    env,
    onEvent: watch ? (e) => watch.event(e) : undefined,
  }));
  const done: RunOutcome = {
    ...outcome,
    exitCode: end.exitCode,
    facts: end.facts,
    timedOut: tooLong !== null,
    gatePassed: existsSync(marker),
    started: true,
    failure: tooLong ?? processFailure(run.profile, end),
    worktree: tree.path,
    branch: tree.branch,
  };
  if (h) {
    try {
      await asHandedIn();
      done.result = done.failure ? null : verdictOf(end.facts.structured, { commit: h.commit_sha!, profile: run.profile, model: item.execution.model as AgentModel | null, effort: item.execution.effort_level });
    } catch (e) {
      done.failure = (e as Error).message;
    }
  }
  try {
    await watch?.ended(done);
  } catch {
    // the feed is a convenience: the run's outcome stands
  }
  return done;
}
