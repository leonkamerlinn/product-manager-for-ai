// The Problems page: errors and warnings, grouped by kind, kept in SQLite so deploys don't wipe them.
// Every hook calls record(), which never throws: a failure while recording must not change the
// answer the user or Claude gets.
import { EventEmitter } from 'node:events';
import type { DatabaseSync } from 'node:sqlite';
import { DomainError } from './domain/tasks.ts';

export type ProblemLevel = 'error' | 'warning';
export type ProblemSource = 'server' | 'claude' | 'helper' | 'sign-in' | 'browser' | 'runner';
export type ProblemFilter = 'open' | 'errors' | 'warnings' | 'resolved';
export const PROBLEM_FILTERS: readonly ProblemFilter[] = ['open', 'errors', 'warnings', 'resolved'];

export interface ProblemInput {
  level: ProblemLevel;
  source: ProblemSource;
  /** Route, tool or place, e.g. "GET /api/tasks/:id" or "start_implementation". */
  where?: string;
  message: string;
  stack?: string;
  context?: Record<string, string | number | null | undefined>;
}

export interface Problem {
  id: number;
  level: ProblemLevel;
  source: ProblemSource;
  title: string;
  where: string;
  detail: string;
  count: number;
  first_at: string;
  last_at: string;
  resolved_at: string | null;
  came_back: boolean;
  task_id: number | null;
}

export interface ProblemSummary {
  open_errors: number;
  open_warnings: number;
  claude_last_call: { at: string; what: string; project: string | null } | null;
  claude_last_refused: { at: string } | null;
  server_started_at: string;
}

export const MAX_TITLE = 200;
export const MAX_DETAIL = 16384;
export const MAX_GROUPS = 500;
export const KEEP_RESOLVED_DAYS = 30;
export const NOTIFY_EVERY_MS = 5000;

const UNCLEAN_STOP = 'The server stopped without shutting down cleanly (a crash, out of memory, or the machine restarted).';

/** Removes bearer tokens and sk-… API keys. */
export function redact(s: string): string {
  return s.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]').replace(/\bsk-[A-Za-z0-9_-]{8,}/g, '[redacted]');
}

function cap(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

interface Row {
  id: number;
  level: ProblemLevel;
  source: ProblemSource;
  title: string;
  where_: string;
  detail: string;
  count: number;
  first_at: string;
  last_at: string;
  resolved_at: string | null;
  came_back: number;
  task_id: number | null;
}

function toProblem(r: Row): Problem {
  return {
    id: r.id,
    level: r.level,
    source: r.source,
    title: r.title,
    where: r.where_,
    detail: r.detail,
    count: r.count,
    first_at: r.first_at,
    last_at: r.last_at,
    resolved_at: r.resolved_at,
    came_back: !!r.came_back,
    task_id: r.task_id,
  };
}

const FILTER_SQL: Record<ProblemFilter, string> = {
  open: "resolved_at IS NULL ORDER BY level = 'error' DESC, last_at DESC",
  errors: "resolved_at IS NULL AND level = 'error' ORDER BY last_at DESC",
  warnings: "resolved_at IS NULL AND level = 'warning' ORDER BY last_at DESC",
  resolved: 'resolved_at IS NOT NULL ORDER BY resolved_at DESC',
};

function filterOf(value: unknown): ProblemFilter {
  if (PROBLEM_FILTERS.includes(value as ProblemFilter)) return value as ProblemFilter;
  throw new DomainError('invalid_input', 'filter must be open, errors, warnings or resolved.');
}

const projectStampKey = (project: string) => `claude_last_call:${cap(project, 200)}`;

export function createProblems(db: DatabaseSync, opts: { now?: () => number; notifyEveryMs?: number } = {}) {
  const clock = opts.now ?? Date.now;
  const iso = () => new Date(clock()).toISOString();
  const every = opts.notifyEveryMs ?? NOTIFY_EVERY_MS;
  const startedAt = iso();
  const events = new EventEmitter();
  events.setMaxListeners(200);

  // Open pages hear about new problems at most once per window, with a trailing notice.
  let lastNotice = -Infinity;
  let pendingNotice: ReturnType<typeof setTimeout> | undefined;
  function notify() {
    const t = Date.now();
    if (t - lastNotice >= every) {
      lastNotice = t;
      events.emit('problems');
      return;
    }
    if (pendingNotice) return;
    pendingNotice = setTimeout(() => {
      pendingNotice = undefined;
      lastNotice = Date.now();
      events.emit('problems');
    }, every - (t - lastNotice));
    pendingNotice.unref();
  }

  function prune() {
    const cutoff = new Date(clock() - KEEP_RESOLVED_DAYS * 24 * 60 * 60 * 1000).toISOString();
    db.prepare('DELETE FROM problems WHERE resolved_at IS NOT NULL AND last_at < ?').run(cutoff);
    const { n } = db.prepare('SELECT COUNT(*) AS n FROM problems').get() as { n: number };
    if (n <= MAX_GROUPS) return;
    db.prepare(
      `DELETE FROM problems WHERE id IN (
         SELECT id FROM problems
         ORDER BY CASE WHEN resolved_at IS NOT NULL THEN 0 WHEN level = 'warning' THEN 1 ELSE 2 END, last_at ASC
         LIMIT ?)`,
    ).run(n - MAX_GROUPS);
  }

  function record(p: ProblemInput): void {
    try {
      const message = redact(String(p.message ?? '')).trim() || '(no message)';
      const firstLine = message.split('\n', 1)[0].trim();
      const title = cap(firstLine, MAX_TITLE);
      const where = cap(redact(p.where ?? ''), 300);
      const lines: string[] = [];
      if (message !== title) lines.push(`message: ${message}`);
      for (const [k, v] of Object.entries(p.context ?? {})) {
        if (v === undefined || v === null || v === '') continue;
        // One line per value: a value can't forge another line of the detail.
        lines.push(`${k}: ${redact(String(v)).replace(/[\r\n]+/g, ' ')}`);
      }
      let detail = lines.join('\n');
      if (p.stack) detail += `${detail ? '\n\n' : ''}${redact(p.stack)}`;
      detail = cap(detail, MAX_DETAIL);
      const fingerprint = `${p.source}|${p.level}|${where}|${firstLine.replace(/\d+/g, '#')}`;
      const t = iso();

      const log = p.level === 'error' ? console.error : console.warn;
      log(`[problem] ${p.level} ${p.source}${where ? ` ${where}` : ''}: ${title}`);

      const existing = db.prepare('SELECT id, resolved_at FROM problems WHERE fingerprint = ?').get(fingerprint) as
        | { id: number; resolved_at: string | null }
        | undefined;
      if (existing) {
        db.prepare(
          `UPDATE problems SET count = count + 1, last_at = ?, title = ?, detail = ?, resolved_at = NULL,
             came_back = CASE WHEN resolved_at IS NOT NULL THEN 1 ELSE came_back END
           WHERE id = ?`,
        ).run(t, title, detail, existing.id);
        if (existing.resolved_at) notify();
        return;
      }
      db.prepare(
        `INSERT INTO problems (fingerprint, level, source, title, where_, detail, count, first_at, last_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      ).run(fingerprint, p.level, p.source, title, where, detail, t, t);
      prune();
      notify();
    } catch (e) {
      console.error('[problems] could not record a problem:', e);
    }
  }

  function get(id: number): Problem {
    const row = db.prepare('SELECT * FROM problems WHERE id = ?').get(id) as Row | undefined;
    if (!row) throw new DomainError('not_found', `Problem ${id} not found.`);
    return toProblem(row);
  }

  function list(filter: ProblemFilter): Problem[] {
    const f = filterOf(filter);
    return (db.prepare(`SELECT * FROM problems WHERE ${FILTER_SQL[f]}`).all() as unknown as Row[]).map(toProblem);
  }

  function resolve(id: number): Problem {
    get(id);
    db.prepare('UPDATE problems SET resolved_at = COALESCE(resolved_at, ?), came_back = 0 WHERE id = ?').run(iso(), id);
    notify();
    return get(id);
  }

  function reopen(id: number): Problem {
    get(id);
    db.prepare('UPDATE problems SET resolved_at = NULL WHERE id = ?').run(id);
    notify();
    return get(id);
  }

  function resolveAll(filter: ProblemFilter): number {
    const f = filterOf(filter);
    if (f === 'resolved') throw new DomainError('invalid_input', 'Those problems are already resolved.');
    const where = FILTER_SQL[f].split(' ORDER BY ')[0];
    const { changes } = db.prepare(`UPDATE problems SET resolved_at = ?, came_back = 0 WHERE ${where}`).run(iso());
    if (changes) notify();
    return Number(changes);
  }

  function linkTask(id: number, taskId: number): void {
    get(id);
    db.prepare('UPDATE problems SET task_id = ? WHERE id = ?').run(taskId, id);
    notify();
  }

  function setMeta(key: string, value: string) {
    db.prepare('INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  }

  function getMeta(key: string): string | null {
    const row = db.prepare('SELECT value FROM app_meta WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  function json<T>(value: string | null): T | null {
    if (!value) return null;
    try {
      return JSON.parse(value) as T;
    } catch {
      return null;
    }
  }

  /** Claude's call reached the server, past the sign-in check. Never notifies. */
  function noteClaudeCall(what: string, project?: string | null): void {
    try {
      const at = iso();
      setMeta('claude_last_call', JSON.stringify({ at, what: cap(what, 200), project: project ? cap(project, 200) : null }));
      // Per project too, so each project's page can say whether Claude is working on it.
      if (project) setMeta(projectStampKey(project), at);
    } catch (e) {
      console.error('[problems] could not stamp a call:', e);
    }
  }

  /** When Claude last called for this project (ISO), or null if it never has. */
  function lastCallAt(project: string): string | null {
    try {
      return getMeta(projectStampKey(project));
    } catch (e) {
      console.error('[problems] could not read a call stamp:', e);
      return null;
    }
  }

  /** A call with a bearer token that failed verification. Never notifies. */
  function noteRefusedCall(): void {
    try {
      setMeta('claude_last_refused', JSON.stringify({ at: iso() }));
    } catch (e) {
      console.error('[problems] could not stamp a refused call:', e);
    }
  }

  function summary(): ProblemSummary {
    const counts = db
      .prepare(
        `SELECT
           COALESCE(SUM(level = 'error'), 0) AS errors,
           COALESCE(SUM(level = 'warning'), 0) AS warnings
         FROM problems WHERE resolved_at IS NULL`,
      )
      .get() as { errors: number; warnings: number };
    return {
      open_errors: Number(counts.errors),
      open_warnings: Number(counts.warnings),
      claude_last_call: json(getMeta('claude_last_call')),
      claude_last_refused: json(getMeta('claude_last_refused')),
      server_started_at: startedAt,
    };
  }

  /** Production start: report a previous run that never stopped cleanly, then mark this one running. */
  function markRunning(): void {
    try {
      if (getMeta('running') === '1') {
        record({ level: 'warning', source: 'server', where: 'start', message: UNCLEAN_STOP, context: { 'previous start': getMeta('started_at') } });
      }
      setMeta('running', '1');
      setMeta('started_at', startedAt);
    } catch (e) {
      console.error('[problems] could not mark the server running:', e);
    }
  }

  function markStopped(): void {
    try {
      setMeta('running', '0');
    } catch (e) {
      console.error('[problems] could not mark the server stopped:', e);
    }
  }

  try {
    prune();
  } catch (e) {
    console.error('[problems] could not prune:', e);
  }

  return { record, get, list, resolve, reopen, resolveAll, linkTask, noteClaudeCall, lastCallAt, noteRefusedCall, summary, markRunning, markStopped, events };
}

export type Problems = ReturnType<typeof createProblems>;
