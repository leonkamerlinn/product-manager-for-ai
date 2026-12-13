// One run's feed for the Agents window in the menu bar app: a file beside the run's log, one JSON
// line per entry, starting with the run's facts and ending with how it went. The app reads it as it
// grows. A write that fails is dropped: the feed must never touch the run.
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { entriesOf, feedLine, type FeedEntry, type FeedState } from './feed.ts';
import type { RunOutcome } from './run.ts';

export interface RunWatch {
  /** The run's worktree, branch and the base it is compared with: the feed's first line. */
  started(o: { worktree: string; branch: string; base: string }): void;
  /** One event of the CLI's stream. Never throws. */
  event(e: Record<string, unknown>): void;
  /** The run is over: its last line says how it went. */
  ended(o: RunOutcome): Promise<void>;
}

/** Where a run's feed is written: beside its log, `logs/task-<id>/<run>.feed.jsonl`. */
export function feedPath(home: string, taskId: number, runId: string): string {
  return join(home, 'logs', `task-${taskId}`, `${runId}.feed.jsonl`);
}

const outcomeOf = (o: RunOutcome): 'ok' | 'failed' | 'stopped' | 'limit' =>
  o.facts.limitedUntil !== null ? 'limit' : o.timedOut || (o.exitCode === null && o.started) ? 'stopped' : o.failure ? 'failed' : 'ok';

export function watchRun(o: {
  home: string;
  taskId: number;
  /** The run's log file name without `.jsonl`: one id per run. */
  runId: string;
  step: string;
  profile: string;
  model: string | null;
  effort: string | null;
  resumed: boolean;
  title: string;
  project: string;
  /** The task's page in Plan desk. */
  taskUrl: string;
  now?: () => number;
}): RunWatch {
  const now = o.now ?? Date.now;
  const began = now();
  const path = feedPath(o.home, o.taskId, o.runId);
  const state: FeedState = { tools: new Map() };
  let seq = 0;
  let cost: number | null = null;
  let tokens: number | null = null;

  const write = (e: Omit<FeedEntry, 'seq' | 'at'>) => {
    try {
      if (seq === 0) mkdirSync(dirname(path), { recursive: true });
      appendFileSync(path, feedLine({ seq: seq + 1, at: new Date(now()).toISOString(), ...e }));
      seq++;
    } catch {
      // a full disk or a missing folder: the run goes on without its feed
    }
  };

  return {
    started(where) {
      write({
        kind: 'run',
        data: {
          phase: 'start',
          step: o.step,
          profile: o.profile,
          model: o.model,
          effort: o.effort,
          resumed: o.resumed,
          task_id: o.taskId,
          title: o.title,
          project: o.project,
          task_url: o.taskUrl,
          worktree: where.worktree,
          branch: where.branch,
          base: where.base,
        },
      });
    },
    event(e) {
      try {
        for (const entry of entriesOf(e, state)) write(entry);
        if (e.type === 'result') {
          if (typeof e.total_cost_usd === 'number') cost = e.total_cost_usd;
          const u = e.usage as Record<string, unknown> | undefined;
          if (u) tokens = ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'].reduce((n, k) => n + (Number(u[k]) || 0), 0);
        }
      } catch {
        // an event the feed cannot read must not touch the run
      }
    },
    async ended(outcome) {
      write({ kind: 'run', data: { phase: 'end', outcome: outcomeOf(outcome), detail: outcome.failure, duration_ms: now() - began, cost_usd: cost, tokens } });
    },
  };
}
