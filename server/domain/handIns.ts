// Builds that a runner's agents handed in. The record says what each one waits for (`next`), and
// the runner says what became of that step. A session by hand hands in to the owner directly and
// has no record here.
import type { SQLInputValue } from 'node:sqlite';
import { DomainError } from './errors.ts';
import { AGENT_MODELS, EFFORT_LEVELS, type AgentModel, type Delivery, type EffortLevel, type HandIn, type HandInResult, type NextStep, type Review, type ReviewProblem, type TestStepInput } from './types.ts';

interface Sql {
  one: <T>(sql: string, ...p: SQLInputValue[]) => T | undefined;
  all: <T>(sql: string, ...p: SQLInputValue[]) => T[];
  run: (sql: string, ...p: SQLInputValue[]) => unknown;
  insert: (sql: string, ...p: SQLInputValue[]) => number;
}

/** What became of a hand-in. `given`: the owner has it. The rest ended it, or sent it back. */
type Outcome = 'sent_back' | 'stuck' | 'refused' | 'conflict' | 'given' | 'message' | 'closed' | 'plan' | 'plan_of_orchestrator' | 'by_hand' | 'again';
type Row = Omit<HandIn, 'by_orchestrator' | 'rebased' | 'test_steps' | 'review' | 'conflict'> & { by_orchestrator: number; rebased: number; test_steps: string; outcome: Outcome | null };

/** In a row: refusals before somebody else takes over, and conflicts. */
const MAX_REFUSALS = 3;
const MAX_CONFLICTS = 2;
/** Since the owner last had it: how often a review sends a build back before the orchestrator finishes it. */
const MAX_SENT_BACK = 2;
const MAX_PROBLEMS = 50;

/** The steps the runner does itself, without an agent. */
export const isChore = (key: string): boolean => /^(?:verify|deliver):/.test(key);
/** The steps of a hand-in. A session by hand is never given one. */
export const isHandInStep = (key: string): boolean => /^(?:verify|review|fix|finish|deliver):/.test(key);

const COMMIT_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** What a runner reports, checked. `gitField`s (branch, pr_url) are the caller's to check. */
export function normalizeResult(raw: unknown): HandInResult {
  const refuse = (message: string): never => {
    throw new DomainError('invalid_input', message);
  };
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return refuse('A result gives runner_id and result.');
  const r = raw as Record<string, unknown>;
  const reason = () => {
    const said = typeof r.reason === 'string' ? r.reason.trim() : '';
    return said ? said.slice(0, 8000) : refuse('A reason must be given in words.');
  };
  const commit = () => (typeof r.commit === 'string' && COMMIT_RE.test(r.commit) ? r.commit : refuse('commit must be a whole commit id.'));
  const tests = () => (r.tests === 'passed' || r.tests === 'none' ? r.tests : refuse('tests must be passed or none.'));
  const text = (field: string) => (typeof r[field] === 'string' ? (r[field] as string) : refuse(`${field} must be text.`));
  const words = (v: unknown, max: number, what: string, empty = false): string => {
    const said = typeof v === 'string' ? v.trim() : null;
    if (said === null || (!said && !empty)) return refuse(`${what} must be given in words.`);
    return said.slice(0, max);
  };
  const problem = (raw: unknown): ReviewProblem => {
    const p = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
    return { file: words(p.file, 500, "A problem's file").replace(/\s+/g, ' '), line: Number.isInteger(p.line) && (p.line as number) > 0 ? (p.line as number) : null, what: words(p.what, 4000, 'What is wrong'), fix: words(p.fix, 4000, 'What to do about it') };
  };
  const known = <T extends string>(v: unknown, all: readonly T[]): T | null => (all.includes(v as T) ? (v as T) : null);
  switch (r.result) {
    case 'changed':
      return { result: 'changed' };
    case 'reviewed': {
      if (typeof r.ok !== 'boolean') return refuse('ok must be true or false.');
      if (!Array.isArray(r.problems) || r.problems.length > MAX_PROBLEMS) return refuse(`problems must be a list of at most ${MAX_PROBLEMS}.`);
      if (r.ok && r.problems.length) return refuse('A build that passed has no problems.');
      if (!r.ok && !r.problems.length) return refuse('A build is sent back for at least one problem.');
      const [model, effort]: [AgentModel | null, EffortLevel | null] = [known(r.model, AGENT_MODELS), known(r.effort, EFFORT_LEVELS)];
      return { result: 'reviewed', commit: commit(), ok: r.ok, note: words(r.note, 5000, 'The note', true), problems: r.problems.map(problem), profile: words(r.profile, 50, 'Who reviewed it'), model, effort };
    }
    case 'verified':
      return { result: 'verified', commit: commit(), base: typeof r.base === 'string' && COMMIT_RE.test(r.base) ? r.base : null, branch: text('branch'), tests: tests() };
    case 'refused':
    case 'conflict':
    case 'undelivered':
      return { result: r.result, reason: reason(), ...(r.commit !== undefined && { commit: commit() }) };
    case 'unreviewed':
      return { result: 'unreviewed', reason: reason() };
    case 'delivered':
      return { result: 'delivered', pr_url: r.pr_url === null ? null : text('pr_url'), commit: commit(), rebased: r.rebased === true, tests: tests() };
    default:
      return refuse('result must be verified, refused, conflict, delivered, undelivered, reviewed, unreviewed or changed.');
  }
}

export function createHandIns({ one, all, run, insert }: Sql, now: () => string) {
  function reviewOf(id: number): Review | null {
    const r = one<Omit<Review, 'problems'> & { problems: string }>('SELECT verdict, note, problems, profile, model, effort, created_at FROM reviews WHERE hand_in_id = ?', id);
    return r ? { ...r, problems: JSON.parse(r.problems) as ReviewProblem[] } : null;
  }
  const read = ({ outcome, ...r }: Row): HandIn => ({ ...r, conflict: outcome === 'conflict', by_orchestrator: !!r.by_orchestrator, rebased: !!r.rebased, test_steps: JSON.parse(r.test_steps) as TestStepInput[], review: reviewOf(r.id) });

  const list = (taskId: number): HandIn[] => all<Row>('SELECT * FROM hand_ins WHERE task_id = ? ORDER BY id', taskId).map(read);
  const newest = (taskId: number): Row | undefined => one<Row>('SELECT * FROM hand_ins WHERE task_id = ? ORDER BY id DESC LIMIT 1', taskId);

  /** The hand-in that waits for a step; null when the newest one is over, or there is none. */
  function open(taskId: number): HandIn | null {
    const h = newest(taskId);
    return h && h.next !== 'over' ? read(h) : null;
  }

  function set(id: number, to: Partial<Row>): void {
    const fields = Object.keys(to) as (keyof Row)[];
    run(`UPDATE hand_ins SET ${fields.map((f) => `${f} = ?`).join(', ')} WHERE id = ?`, ...fields.map((f) => to[f] as SQLInputValue), id);
  }

  /** How often in a row, up to now, a hand-in from this plan came to such an end. Being cut short by a message says nothing. */
  function inARow(taskId: number, outcome: Outcome, passing: Outcome[] = []): number {
    let n = 0;
    let plan: number | null = null;
    let by: number | null = null;
    for (const h of all<Row>('SELECT * FROM hand_ins WHERE task_id = ? ORDER BY id DESC', taskId)) {
      plan ??= h.revision_id;
      by ??= h.by_orchestrator;
      if (h.revision_id !== plan || h.by_orchestrator !== by) break;
      if (h.outcome === outcome) n++;
      else if (h.outcome !== 'message' && h.outcome !== 'again' && !passing.includes(h.outcome!)) break;
    }
    return n;
  }

  /** Is what comes next the orchestrator's own work? Then its hand-in is too. */
  function isFinishing(taskId: number): boolean {
    const h = newest(taskId);
    if (!h) return false;
    return h.next === 'finish' || h.outcome === 'plan_of_orchestrator' || (h.by_orchestrator === 1 && (h.outcome === 'message' || h.outcome === 'again'));
  }

  function create(o: { taskId: number; revisionId: number; deliver: Delivery | null; builder: string | null; sessionId: string | null; branch: string | null; summary: string; steps: TestStepInput[] }): void {
    const before = newest(o.taskId);
    const byOrchestrator = isFinishing(o.taskId);
    // One that waited for the runner or the reviewer is replaced; one that was sent back is answered.
    if (before && before.next !== 'over') set(before.id, { next: 'over', ended_at: now(), ...(before.outcome === null && { outcome: 'again' }) });
    insert(
      `INSERT INTO hand_ins (task_id, number, revision_id, next, deliver, by_orchestrator, builder, session_id, branch, summary, test_steps, created_at)
       VALUES (?, ?, ?, 'verify', ?, ?, ?, ?, ?, ?, ?, ?)`,
      o.taskId,
      (before?.number ?? 0) + 1,
      o.revisionId,
      o.deliver,
      byOrchestrator ? 1 : 0,
      o.builder,
      o.sessionId,
      o.branch,
      o.summary,
      JSON.stringify(o.steps),
      now(),
    );
  }

  /** The builder gave up on the newest one: the orchestrator goes on from there. */
  function gaveUp(taskId: number, reason: string): void {
    set(newest(taskId)!.id, { next: 'finish', outcome: 'stuck', stuck: reason });
  }

  /** Ends the hand-in that waits, whatever for, and says why. */
  function end(taskId: number, outcome: Outcome): void {
    const h = newest(taskId);
    if (h && h.next !== 'over') set(h.id, { next: 'over', outcome, ended_at: now() });
  }

  /** The owner wrote: what the runner or the reviewer was at is out of date. What is being put right goes on. */
  function interrupt(taskId: number): void {
    const next = open(taskId)?.next;
    if (next === 'verify' || next === 'review' || next === 'deliver') end(taskId, 'message');
  }

  /** The agent hands in a changed plan instead: the owner decides on it. */
  function replanned(taskId: number): void {
    end(taskId, isFinishing(taskId) ? 'plan_of_orchestrator' : 'plan');
  }

  /**
   * The runner refused it, or could not bring it up to date: who puts that right. Null: nobody is
   * left to, and the owner gets it.
   */
  function sendBack(h: HandIn, outcome: 'refused' | 'conflict', reason: string): NextStep | null {
    set(h.id, { outcome, refusal: reason });
    const refusals = inARow(h.task_id, 'refused');
    const conflicts = inARow(h.task_id, 'conflict', ['refused']);
    const enough = refusals >= MAX_REFUSALS || conflicts >= (h.by_orchestrator ? MAX_REFUSALS : MAX_CONFLICTS);
    const next = h.by_orchestrator ? (enough ? null : 'finish') : enough ? 'finish' : 'fix';
    if (next) set(h.id, { next });
    return next;
  }

  /** How often a review sent back what was built from this plan, since the owner last had it. */
  function timesSentBack(taskId: number): number {
    let n = 0;
    let plan: number | null = null;
    for (const h of all<Row>('SELECT * FROM hand_ins WHERE task_id = ? ORDER BY id DESC', taskId)) {
      plan ??= h.revision_id;
      if (h.revision_id !== plan || h.outcome === 'given' || h.outcome === 'by_hand' || h.outcome === 'closed') break;
      if (h.outcome === 'sent_back') n++;
    }
    return n;
  }

  /** Keeps what the reviewer said. Sent back: to the builder the first time, then to the orchestrator. */
  function reviewed(h: HandIn, r: Extract<HandInResult, { result: 'reviewed' }>): void {
    insert(
      'INSERT OR REPLACE INTO reviews (hand_in_id, commit_sha, verdict, note, problems, profile, model, effort, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      h.id,
      r.commit,
      r.ok ? 'passed' : 'sent_back',
      r.note,
      JSON.stringify(r.problems),
      r.profile,
      r.model,
      r.effort,
      now(),
    );
    if (r.ok) return set(h.id, { mark: 'reviewed' });
    set(h.id, { outcome: 'sent_back' });
    set(h.id, { next: timesSentBack(h.task_id) >= MAX_SENT_BACK ? 'finish' : 'fix' });
  }

  /** The builds that have waited for their review since `before`, and that the owner was not told of. */
  const waitingForReview = (before: string) => all<{ id: number; task_id: number; verified_at: string }>("SELECT id, task_id, verified_at FROM hand_ins WHERE ended_at IS NULL AND next = 'review' AND late_told_at IS NULL AND verified_at <= ? ORDER BY id", before);
  const toldOfLate = (id: number): void => void run('UPDATE hand_ins SET late_told_at = ? WHERE id = ?', now(), id);

  /** Its review was of another commit. */
  function unreview(id: number): void {
    run('DELETE FROM reviews WHERE hand_in_id = ?', id);
    set(id, { mark: null });
  }

  /** The owner has it now. */
  const given = (id: number, more: Partial<Row> = {}) => set(id, { next: 'over', outcome: 'given', ended_at: now(), ...more });

  /** It came back because the runner could not bring its branch up to date. */
  const hasConflict = (taskId: number): boolean => newest(taskId)?.outcome === 'conflict';

  /** Opened again, with the owner: what was still on its way to GitHub when the task was closed can be tried again. */
  function reopened(taskId: number): void {
    const h = newest(taskId);
    if (h?.outcome === 'closed' && h.deliver === 'pr') set(h.id, { undelivered: 'The task was closed before its work got to GitHub.' });
  }

  /** Its work is on this Mac only, as far as Plan desk knows. */
  function isUndelivered(taskId: number): boolean {
    const h = newest(taskId);
    return !!h && (h.undelivered !== null || h.next === 'verify' || h.next === 'deliver');
  }

  return { list, open, newest: (taskId: number): HandIn | null => (newest(taskId) ? read(newest(taskId)!) : null), get: (id: number): HandIn | null => { const h = one<Row>('SELECT * FROM hand_ins WHERE id = ?', id); return h ? read(h) : null; }, set, create, gaveUp, end, interrupt, replanned, sendBack, reviewed, unreview, waitingForReview, toldOfLate, given, isFinishing, isUndelivered, hasConflict, reopened };
}
