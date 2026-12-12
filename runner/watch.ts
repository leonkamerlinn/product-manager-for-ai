// One run's live view for the task page: its feed (a start, the agent's entries, an end with how
// it went) and, once the run knows its worktree, snapshots of the task's git state.
import type { RunnerClient } from './client.ts';
import { entriesOf, type FeedState } from './feed.ts';
import { feedSender } from './feedSender.ts';
import type { RunOutcome } from './run.ts';

export interface RunWatch {
  /** The run's worktree, branch and the base it is compared with. */
  started(o: { worktree: string; branch: string; base: string }): void;
  /** One event of the CLI's stream. Never throws. */
  event(e: Record<string, unknown>): void;
  /** The run is over: its end goes out, and what waits is sent. */
  ended(o: RunOutcome): Promise<void>;
}

const outcomeOf = (o: RunOutcome): 'ok' | 'failed' | 'stopped' | 'limit' =>
  o.facts.limitedUntil !== null ? 'limit' : o.timedOut || (o.exitCode === null && o.started) ? 'stopped' : o.failure ? 'failed' : 'ok';

export function watchRun(o: {
  client: RunnerClient;
  runnerId: string;
  taskId: number;
  /** The run's log file name without `.jsonl`: one id per run, the same on the Mac and on the page. */
  runId: string;
  step: string;
  profile: string;
  model: string | null;
  effort: string | null;
  resumed: boolean;
  now?: () => number;
}): RunWatch {
  const now = o.now ?? Date.now;
  const began = now();
  const state: FeedState = { tools: new Map() };
  const sender = feedSender({ send: (entries) => o.client.addActivity(o.taskId, { runner_id: o.runnerId, run_id: o.runId, entries }), now });
  let cost: number | null = null;
  let tokens: number | null = null;
  sender.push({ kind: 'run', data: { phase: 'start', step: o.step, profile: o.profile, model: o.model, effort: o.effort, resumed: o.resumed } });

  return {
    started() {
      // Git snapshots come with the next task.
    },
    event(e) {
      try {
        for (const entry of entriesOf(e, state)) sender.push(entry);
        if (e.type === 'result') {
          if (typeof e.total_cost_usd === 'number') cost = e.total_cost_usd;
          const u = e.usage as Record<string, unknown> | undefined;
          if (u) tokens = ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'].reduce((n, k) => n + (Number(u[k]) || 0), 0);
        }
      } catch {
        // The view is a convenience: an event it cannot read must not touch the run.
      }
    },
    async ended(outcome) {
      sender.push({
        kind: 'run',
        data: { phase: 'end', outcome: outcomeOf(outcome), detail: outcome.failure, duration_ms: now() - began, cost_usd: cost, tokens, dropped: sender.dropped() },
      });
      await sender.close();
    },
  };
}
