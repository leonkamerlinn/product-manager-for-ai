// One run's feed for the Agents window in the menu bar app: a file beside the run's log, one JSON
// line per entry, starting with the run's facts and ending with how it went, and the task's git
// state (git.json) after the agent changes files. The app reads both as they change. A write or a
// snapshot that fails is dropped: neither may touch the run.
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { entriesOf, feedLine, type FeedEntry, type FeedState } from './feed.ts';
import { gitSnapshot, writeGitView, type GitView } from './gitView.ts';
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

/** How long a run's end waits for its last git snapshot. */
const END_WAIT_MS = 3000;

/** The tools whose answer may mean the worktree changed. */
const CHANGES = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'Bash']);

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
  /** A git snapshot at most this often while the agent changes files (5000). */
  snapshotEveryMs?: number;
  /** How a snapshot is taken (the tests count them). */
  snapshot?: (o: { worktree: string; branch: string; base: string }) => Promise<GitView>;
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

  // Git snapshots: at most one every `every` ms while files change, and one at the end.
  const every = o.snapshotEveryMs ?? 5000;
  const snapshot = o.snapshot ?? gitSnapshot;
  let tree: { worktree: string; branch: string; base: string } | null = null;
  let lastAt = -Infinity;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let taking: Promise<void> | null = null;
  const take = (): Promise<void> => {
    if (!tree) return Promise.resolve();
    const where = tree;
    taking = (async () => {
      try {
        writeGitView(o.home, o.taskId, await snapshot(where));
      } catch {
        // a snapshot that fails is skipped; the next one tries again
      }
      // Measured from the end: a slow snapshot is not followed at once by another.
      lastAt = now();
    })();
    return taking;
  };
  const soon = () => {
    if (timer || !tree) return;
    timer = setTimeout(() => {
      timer = null;
      void (taking ?? Promise.resolve()).then(take);
    }, Math.max(0, lastAt + every - now()));
    timer.unref?.();
  };

  return {
    started(where) {
      tree = where;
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
        const entries = entriesOf(e, state);
        for (const entry of entries) write(entry);
        if (entries.some((x) => x.kind === 'result' && CHANGES.has(state.tools.get(String(x.data.id)) ?? ''))) soon();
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
      if (timer) clearTimeout(timer);
      timer = null;
      // The last snapshot gets a few seconds; past that it is written whenever it is done, and the run's end does not wait.
      const last = (taking ?? Promise.resolve()).then(take);
      await Promise.race([last, new Promise<void>((r) => setTimeout(r, END_WAIT_MS).unref())]);
      write({ kind: 'run', data: { phase: 'end', outcome: outcomeOf(outcome), detail: outcome.failure, duration_ms: now() - began, cost_usd: cost, tokens } });
    },
  };
}
