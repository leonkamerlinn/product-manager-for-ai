// What the pages say about a runner: one line for a project (is a runner serving it?) and the tag
// on a task that an agent is working on right now.
import type { RunnerInfo, Runtime } from '../../server/domain/types.ts';
import { ago } from './time.ts';

export interface RunnerLine {
  /** ok: a runner is taking the project's tasks. quiet: it is paused, or gone. */
  tone: 'ok' | 'quiet';
  text: string;
}

/**
 * @param runner the project's runner as the server last described it, or null if none ever served it
 * @returns the line, or null when there is nothing to say
 */
export function runnerLine(runner: RunnerInfo | null, now = Date.now()): RunnerLine | null {
  if (!runner) return null;
  if (!runner.connected) return { tone: 'quiet', text: `The runner on ${runner.host} was last seen ${ago(runner.last_seen_at, now)}.` };
  if (runner.paused) return { tone: 'quiet', text: `The runner on ${runner.host} is paused.` };
  return { tone: 'ok', text: `A runner on ${runner.host} serves this project (${runner.running} of ${runner.max_active_tasks} running).` };
}

/** "Running on mac-mini" while an agent works on the task; null at any other time. */
export function runTag(runtime: Runtime | null): string | null {
  if (runtime?.state !== 'running') return null;
  return runtime.host ? `Running on ${runtime.host}` : 'Running';
}
