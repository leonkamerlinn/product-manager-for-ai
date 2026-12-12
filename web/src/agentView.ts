// What the task page's Agent section makes of the runner's feed. Plain functions, so the tests
// run without a browser.
import type { AgentEntry } from '../../server/domain/types.ts';

/** A step's key (as the runner's queue gives it) in words. */
export function stepLabel(key: string): string {
  if (key === 'claim') return 'Planning';
  const kind = key.split(':')[0];
  const names: Record<string, string> = {
    plan: 'Revising the plan',
    msg: 'Reading your message',
    start: 'Starting the build',
    build: 'Building',
    check: 'Checking your results',
  };
  return names[kind] ?? key;
}

export interface RunGroup {
  runId: string;
  label: string;
  profile: string | null;
  model: string | null;
  effort: string | null;
  startedAt: string;
  endedAt: string | null;
  /** How the run ended (`ok`, `failed`, `stopped`, `limit`); null while it goes on. */
  outcome: string | null;
  detail: string | null;
  durationMs: number | null;
  costUsd: number | null;
  /** The run's entries between its start and its end, in order. */
  entries: AgentEntry[];
}

const text = (v: unknown) => (typeof v === 'string' ? v : null);
const num = (v: unknown) => (typeof v === 'number' ? v : null);

/** The feed by run, newest run first; each run's start and end become its header. */
export function groupRuns(entries: AgentEntry[]): RunGroup[] {
  const byRun = new Map<string, RunGroup>();
  for (const e of entries) {
    let g = byRun.get(e.run_id);
    if (!g) {
      g = { runId: e.run_id, label: 'Run', profile: null, model: null, effort: null, startedAt: e.at, endedAt: null, outcome: null, detail: null, durationMs: null, costUsd: null, entries: [] };
      byRun.set(e.run_id, g);
    }
    if (e.kind === 'run' && e.data.phase === 'start') {
      g.label = stepLabel(text(e.data.step) ?? '') || 'Run';
      g.profile = text(e.data.profile);
      g.model = text(e.data.model);
      g.effort = text(e.data.effort);
      g.startedAt = e.at;
    } else if (e.kind === 'run' && e.data.phase === 'end') {
      g.endedAt = e.at;
      g.outcome = text(e.data.outcome);
      g.detail = text(e.data.detail);
      g.durationMs = num(e.data.duration_ms);
      g.costUsd = num(e.data.cost_usd);
    } else g.entries.push(e);
  }
  // Newest first: by the first entry the page has of each run.
  return [...byRun.values()].reverse();
}

/** An MCP tool's own name, without `mcp__<server>__`. */
export function toolName(name: string): string {
  const m = /^mcp__[^_]+(?:_[^_]+)*?__(.+)$/.exec(name);
  return m ? m[1] : name;
}

export type DiffRowKind = 'add' | 'del' | 'ctx' | 'hunk' | 'meta';

/** A unified diff, one row a line. Git's headers are `meta`; the feed's own diffs have none. */
export function diffRows(diff: string): { kind: DiffRowKind; text: string }[] {
  const lines = diff.replace(/\n$/, '').split('\n');
  return lines.map((line) => {
    if (/^(diff --git |index |new file mode|deleted file mode|similarity index|rename (from|to) |Binary files |--- (a\/|\/dev\/null)|\+\+\+ (b\/|\/dev\/null))/.test(line)) return { kind: 'meta', text: line };
    if (line.startsWith('@@')) return { kind: 'hunk', text: line };
    if (line.startsWith('+')) return { kind: 'add', text: line };
    if (line.startsWith('-')) return { kind: 'del', text: line };
    return { kind: 'ctx', text: line };
  });
}

/** The list is at (or near) its bottom: new entries keep it there. */
export function following(o: { scrollTop: number; scrollHeight: number; clientHeight: number }): boolean {
  return o.scrollHeight - o.scrollTop - o.clientHeight <= 40;
}

/**
 * Whether the section is open after a render: it opens when a run starts, and never closes by
 * itself (not when the run ends while you read). What you close stays closed.
 */
export function openAfter(o: { open: boolean; running: boolean; wasRunning: boolean }): boolean {
  return o.open || (o.running && !o.wasRunning);
}
