// One run: the task's worktree, the agent's CLI in it, and what the process said when it ended.
// Whether the step got done is not decided here: Plan desk answers that (see loop.ts).
import { join } from 'node:path';
import { expandHome, type RunnerConfig } from './config.ts';
import type { AgentDriver, RunEnd, RunningAgent, StreamFacts } from './drivers.ts';
import type { PlannedRun } from './scheduler.ts';
import { ensureWorktree } from './worktree.ts';

/** A planned run with its session decided: a new id to start, or the one to go on in. */
export interface StepRun extends PlannedRun {
  sessionId: string;
  resume: boolean;
}

export interface RunDeps {
  home: string;
  config: RunnerConfig;
  driver: AgentDriver;
  /** Called once the agent's process is there, so the caller can show and stop it. */
  onAgent?: (agent: RunningAgent) => void;
  now?: () => number;
}

export interface RunOutcome {
  /** null when the process was stopped by a signal or never started. */
  exitCode: number | null;
  facts: StreamFacts;
  timedOut: boolean;
  sessionId: string;
  /** The CLI's output, as it came. */
  logPath: string;
  /** The CLI's process was started (false: the worktree could not be made). */
  started: boolean;
  /** In words, what went wrong with the process; null when it ran and ended without an error. */
  failure: string | null;
  worktree: string | null;
  branch: string | null;
}

const NO_FACTS: StreamFacts = { init: false, mcpConnected: null, limitedUntil: null, error: null };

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

export async function runStep(deps: RunDeps, run: StepRun): Promise<RunOutcome> {
  const { item } = run;
  const now = deps.now ?? Date.now;
  const logPath = logPathFor(deps.home, item.task_id, item.key, now());
  const outcome: RunOutcome = { exitCode: null, facts: { ...NO_FACTS }, timedOut: false, sessionId: run.sessionId, logPath, started: false, failure: null, worktree: null, branch: null };

  const repo = deps.config.repos[item.project];
  let tree: { path: string; branch: string };
  try {
    if (!repo) throw new Error(`No repository for project "${item.project}" in the runner's config.`);
    tree = await ensureWorktree({
      home: deps.home,
      project: item.project,
      repoPath: expandHome(repo.path),
      taskId: item.task_id,
      title: item.title,
      recordedBranch: item.git?.branch ?? null,
    });
  } catch (e) {
    return { ...outcome, failure: `The task's worktree could not be made: ${(e as Error).message}` };
  }

  const agent = deps.driver.start({
    prompt: item.prompt,
    sessionId: run.sessionId,
    resume: run.resume,
    model: item.execution.model,
    effort: item.execution.effort_level,
    cwd: tree.path,
    settings: null,
    logPath,
  });
  deps.onAgent?.(agent);
  const end = await agent.done;
  return { ...outcome, exitCode: end.exitCode, facts: end.facts, started: true, failure: processFailure(run.profile, end), worktree: tree.path, branch: tree.branch };
}
