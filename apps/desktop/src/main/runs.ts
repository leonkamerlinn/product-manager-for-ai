// What the runner's agents did, from the feed file of each run (<home>/logs/task-<id>/).
import { closeSync, openSync, readdirSync, readFileSync, readSync, fstatSync } from 'node:fs';
import { join } from 'node:path';
import type { FeedEntry } from '../../../../runner/feed.ts';
import type { AgentRun } from '../shared/bridge.ts';

const FEED = '.feed.jsonl';
const NAME = /^[A-Za-z0-9-]+$/;
/** The most characters of a tool's answer that the window shows. */
const SHOWN_MAX = 12_000;

const ls = (dir: string): string[] => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

/** A piece of a file: its beginning, or its end. */
function piece(path: string, bytes: number, end: boolean): string {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    const buffer = Buffer.alloc(Math.min(bytes, size));
    readSync(fd, buffer, 0, buffer.length, end ? size - buffer.length : 0);
    return buffer.toString('utf8');
  } finally {
    closeSync(fd);
  }
}

const entry = (line: string | undefined): FeedEntry | null => {
  try {
    return JSON.parse(line ?? '') as FeedEntry;
  } catch {
    return null;
  }
};
const text = (v: unknown) => (typeof v === 'string' ? v : '');

function read(path: string, task: number, name: string): AgentRun | null {
  const first = entry(piece(path, 64 * 1024, false).split('\n')[0]);
  if (first?.kind !== 'run' || first.data.phase !== 'start') return null;
  const tail = piece(path, 16 * 1024, true);
  const last = tail.endsWith('\n') ? entry(tail.trimEnd().split('\n').at(-1)) : null;
  const ended = last?.kind === 'run' && last.data.phase === 'end' ? last : null;
  const d = first.data;
  return {
    task,
    name,
    title: text(d.title) || `Task ${task}`,
    project: text(d.project),
    step: text(d.step),
    profile: text(d.profile),
    model: text(d.model) || null,
    started_at: first.at,
    ended_at: ended?.at ?? null,
    outcome: ended ? text(ended.data.outcome) || null : null,
    running: false,
  };
}

/** The running ones first, then the `limit` newest others. `running`: the tasks that run now. */
export function runs(home: string, running: Set<number>, limit = 60): AgentRun[] {
  const logs = join(home, 'logs');
  const feeds = ls(logs)
    .filter((f) => /^task-\d+$/.test(f))
    .flatMap((f) => ls(join(logs, f)).filter((n) => n.endsWith(FEED)).map((n) => ({ task: Number(f.slice(5)), name: n.slice(0, -FEED.length), path: join(logs, f, n) })))
    // A run's name begins with when it started.
    .sort((a, b) => (a.name < b.name ? 1 : -1));
  const seen = new Set<number>();
  const live: AgentRun[] = [];
  const past: AgentRun[] = [];
  for (const f of feeds) {
    const mayRun = running.has(f.task) && !seen.has(f.task);
    seen.add(f.task);
    if (!mayRun && past.length >= limit) continue;
    const run = read(f.path, f.task, f.name);
    if (!run) continue;
    run.running = mayRun && !run.ended_at;
    (run.running ? live : past).push(run);
  }
  return [...live, ...past.slice(0, limit)];
}

/** A run's entries after number `after`. */
export function runFeed(home: string, task: number, name: string, after: number): FeedEntry[] {
  if (!Number.isInteger(task) || !NAME.test(name)) throw new Error('There is no such run.');
  return readFileSync(join(home, 'logs', `task-${task}`, name + FEED), 'utf8')
    .split('\n')
    .map(entry)
    .filter((e): e is FeedEntry => e !== null && e.seq > after)
    .map((e) => {
      const said = e.data.text;
      return e.kind === 'result' && typeof said === 'string' && said.length > SHOWN_MAX ? { ...e, data: { ...e.data, text: said.slice(0, SHOWN_MAX), cut: true } } : e;
    });
}
