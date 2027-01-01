// The single source of truth for task state. Both the REST API (UI) and the MCP
// server (Claude) call these functions, so every guard applies to both.
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import {
  hashText,
  holdText,
  imageRef,
  nextStepFor,
  renderBrief,
  renderClaudeView,
  renderPeek,
  renderMessage,
  renderReviewPrompt,
  renderBuilderPrompt,
  renderRunnerPrompt,
  replyImageLabel,
  type MessageParts,
  type QA,
} from './render.ts';
import type {
  ActionItem,
  AgentModel,
  AgentProfile,
  Answer,
  Attachment,
  Builder,
  BuilderChoice,
  Builds,
  CheckAnswer,
  ClaudeView,
  ClosedTask,
  Comment,
  Delivery,
  EffortLevel,
  ExecutionConfig,
  GitContext,
  GitField,
  GitInput,
  HandIn,
  HandInResult,
  Hold,
  Kind,
  Message,
  MessageKind,
  NextStep,
  Priority,
  Progress,
  Project,
  Question,
  QuestionInput,
  RelatedTask,
  ReplyImage,
  Revision,
  RevisionDetail,
  Reviewer,
  ReviewChoice,
  RunnerInfo,
  RunnerItem,
  Runtime,
  RuntimeState,
  Status,
  Tag,
  Task,
  TaskDetail,
  TestOutcome,
  TestResult,
  TestStep,
  TestStepInput,
  ToClose,
} from './types.ts';
import { unsentOf } from './unsent.ts';
import {
  AGENT_MODELS,
  AGENT_PROFILES,
  BUILDERS,
  CLOSE_MAX,
  CHECK_KINDS,
  DELIVERIES,
  EFFORT_LEVELS,
  GIT_FIELDS,
  PRIORITIES,
  RUNTIME_STATES,
  STATUSES,
  TAGS,
  TEST_OUTCOMES,
} from './types.ts';
import { DomainError, type ErrorCode } from './errors.ts';
import { createHandIns, isChore, isHandInStep, normalizeResult } from './handIns.ts';
import { taskRefs } from './refs.ts';

export { DomainError, type ErrorCode };

export interface ChangeEvent {
  taskId: number | null;
  projectId: number;
  /** The user's own move put the task back in front of them (a reopening): not news to them. */
  byUser?: true;
}

export const IMAGE_TYPES: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
};
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_STEPS = 30;
const MAX_STEP_TEXT = 4000;
const MAX_NOTE = 5000;
const MAX_IMAGES_PER_ITEM = 10;
/** While Claude plans or builds a task, the user can send it a message (`note`). */
const WORKING: Status[] = ['planning', 'plan_accepted', 'in_progress'];

/**
 * SQL, for a task aliased t: the user's check request Claude hasn't answered (the latest message is
 * a check with no answer, and a reopening didn't drop it).
 */
const PENDING_CHECK_SQL = `EXISTS (
  SELECT 1 FROM messages m WHERE m.id = (SELECT MAX(id) FROM messages m2 WHERE m2.task_id = t.id)
    AND m.kind IN ('check', 'check_done')
    AND NOT EXISTS (SELECT 1 FROM check_answers c WHERE c.message_id = m.id)
    AND NOT EXISTS (SELECT 1 FROM check_dropped x WHERE x.message_id = m.id))`;

export interface TaskSummary extends Task {
  project: string;
  tags: Tag[];
  revision_count: number;
  attachment_count: number;
  /** The user's messages Claude should have read by now. While an accepted plan is on hold, its acceptance doesn't count: the brief delivers it. */
  unread_by_claude: number;
  branch: string | null;
  pr_url: string | null;
  /** 1 when Claude filed the task with create_task. */
  by_claude: number;
  /** Steps in the round the user can still test (0 when there is none). */
  test_step_count: number;
  /** The user asked Claude to check their results and Claude hasn't answered yet. */
  checking: boolean;
  /** What the finished build waits for; null while it is being built, and when the task is not in progress. */
  part: NextStep | null;
  priority: Priority;
  execution: ExecutionConfig;
  /** What a runner last reported about the task; null when no runner ever ran it. */
  runtime: Runtime | null;
  /** Claude added a note to the task that the user hasn't seen on its page yet. */
  new_note: boolean;
  /** What still keeps Claude from starting to build it: the day if it hasn't come, the tasks that aren't done. */
  hold: { not_before: string | null; waits_for: number[] } | null;
}

export interface ProjectSummary extends Project {
  task_count: number;
  needs_you: number;
}

export interface Preview {
  kind: MessageKind;
  body: string;
  hash: string;
  blockers: string[];
}

const now = () => new Date().toISOString();

// Branch names: no whitespace, control characters or ~^:?*[\ and no leading "-" (git check-ref-format, loosely).
const BRANCH_RE = /^(?!-)[^\s\x00-\x1f\x7f~^:?*[\\]+$/;
const CONTROL_RE = /[\x00-\x1f\x7f]/;
const SHA_RE = /^[0-9a-f]{7,64}$/;

function gitField(field: GitField, v: string): string {
  switch (field) {
    case 'branch':
      if (v.length > 250 || !BRANCH_RE.test(v)) {
        throw new DomainError('invalid_input', 'branch must be a git branch name: no spaces or control characters, at most 250 characters.');
      }
      return v;
    case 'worktree_path':
      if (v.length > 1024 || CONTROL_RE.test(v)) {
        throw new DomainError('invalid_input', 'worktree_path must be a single-line path of at most 1024 characters.');
      }
      return v;
    case 'pr_url': {
      // The UI renders it as a link, so only plain http(s) URLs get in.
      let url: URL | null = null;
      try {
        url = new URL(v);
      } catch {
        // reported below
      }
      if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || v.length > 2048) {
        throw new DomainError('invalid_input', 'pr_url must be a full http(s) URL without credentials, at most 2048 characters.');
      }
      return url.href;
    }
    case 'commit_sha': {
      const sha = v.toLowerCase();
      if (!SHA_RE.test(sha)) throw new DomainError('invalid_input', 'commit_sha must be a hex commit SHA of 7 to 64 characters.');
      return sha;
    }
  }
}

/** Validates the Git fields Claude passed. Missing and blank fields are left out (they keep their stored value). */
export function normalizeGit(input: GitInput | undefined): GitInput {
  const out: GitInput = {};
  for (const field of GIT_FIELDS) {
    const raw: unknown = input?.[field];
    if (raw === undefined || raw === null) continue;
    if (typeof raw !== 'string') throw new DomainError('invalid_input', `${field} must be a string.`);
    if (raw.trim()) out[field] = gitField(field, raw.trim());
  }
  return out;
}

/** Validates a list of tags: only known ones, duplicates dropped, returned in TAGS order. */
export function normalizeTags(raw: unknown): Tag[] {
  if (!Array.isArray(raw) || raw.some((t) => typeof t !== 'string' || !(TAGS as readonly string[]).includes(t))) {
    throw new DomainError('invalid_input', `Tags must be a list of: ${TAGS.join(', ')}.`);
  }
  return TAGS.filter((t) => raw.includes(t));
}

export function normalizePriority(raw: unknown): Priority {
  if (raw === null) return 'normal';
  if (typeof raw !== 'string' || !(PRIORITIES as readonly string[]).includes(raw)) {
    throw new DomainError('invalid_input', 'Priority must be high, normal or low.');
  }
  return raw as Priority;
}

function oneOf<T extends string>(raw: unknown, list: readonly T[], refusal: string): T | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string' || !(list as readonly string[]).includes(raw)) throw new DomainError('invalid_input', refusal);
  return raw as T;
}

/** Who runs a task. The call states all three; one left out (or null) is the runner's default. */
export function normalizeExecution(raw: unknown): ExecutionConfig {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new DomainError('invalid_input', 'Who runs a task is given as agent_profile, model and effort_level.');
  }
  const { agent_profile, model, effort_level } = raw as Record<string, unknown>;
  return {
    agent_profile: oneOf(agent_profile, AGENT_PROFILES, 'Run by must be claude, claude2 or manual.'),
    model: oneOf(model, AGENT_MODELS, 'Model must be fable, opus, sonnet or haiku.'),
    effort_level: oneOf(effort_level, EFFORT_LEVELS, 'Effort must be low, medium, high, xhigh or max.'),
  };
}

/** A review that has not started by then is told to the owner. */
const REVIEW_LATE_MS = 60 * 60_000;

/** Who can review: an account of Claude's. */
const REVIEWERS = ['claude', 'claude2'] as const satisfies readonly AgentProfile[];

function requireText(value: string | undefined, field: string): string {
  const v = (value ?? '').trim();
  if (!v) throw new DomainError('invalid_input', `${field} must not be empty.`);
  return v;
}

/** The name Antigravity has where an account of Claude's would stand. */
const ANTIGRAVITY = 'antigravity';
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;

/** What a run of an agent without Plan desk's tools ended with, as its runner says it. */
function normalizeBuilt(raw: unknown): { runner_id: string; key: string; session_id: string | null } & ({ result: 'done'; summary: string; steps: TestStepInput[]; git: GitInput } | { result: 'stuck'; reason: string }) {
  const refuse = (message: string): never => {
    throw new DomainError('invalid_input', message);
  };
  if (!isRecord(raw) || typeof raw.runner_id !== 'string' || typeof raw.key !== 'string') return refuse('A build gives runner_id, key and result.');
  const run = { runner_id: raw.runner_id, key: raw.key, session_id: shortText(raw.session_id, 200) ? raw.session_id : null };
  if (raw.result === 'stuck') return { ...run, result: 'stuck', reason: requireText(typeof raw.reason === 'string' ? raw.reason.slice(0, 8000) : '', 'The reason') };
  if (raw.result !== 'done') return refuse('result must be done or stuck.');
  const git = normalizeGit({ branch: raw.branch as string, commit_sha: raw.commit as string });
  return { ...run, result: 'done', summary: requireText(typeof raw.summary === 'string' ? raw.summary.slice(0, 20_000) : '', 'Summary'), steps: hasSteps(raw.test_steps as TestStepInput[]) ? normalizeSteps(raw.test_steps as TestStepInput[]) : [], git };
}

type Run = { runner_id: string; item_key: string | null; agent_profile: string | null; session_id: string | null };

/** A runner counts as connected for this long after its last hello. It says hello every 30 seconds. */
const RUNNER_QUIET_MS = 90_000;
const RUNNER_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

/** On a run that a runner left as running when it stopped without a word, once it has started again. */
const RUNNER_RESTARTED = 'The runner stopped unexpectedly while this ran. It is running again.';

/** What a runner says about itself, as stored. `stopping`: it said goodbye, so it is not connected. */
type StoredRunner = Omit<RunnerInfo, 'id' | 'last_seen_at' | 'connected'> & { stopping: boolean };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const shortText = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= max && !CONTROL_RE.test(v);
const isModel = (v: unknown): v is string => typeof v === 'string' && MODEL_RE.test(v);
const wholeNumber = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

/** A runner's hello: who it is, what it serves and how it is doing. */
export function normalizeHello(raw: unknown): { id: string; info: StoredRunner; starting: boolean } {
  const refuse = (message: string): never => {
    throw new DomainError('invalid_input', message);
  };
  if (!isRecord(raw)) return refuse('A hello gives id, host, version, projects, drivers, max_active_tasks, running and paused.');
  if (typeof raw.id !== 'string' || !RUNNER_ID_RE.test(raw.id)) refuse("A runner's id is 8 to 64 letters, digits, - or _.");
  if (!shortText(raw.host, 200)) refuse('A runner needs a host name.');
  if (!shortText(raw.version, 50)) refuse('A runner needs a version.');
  const projects: StoredRunner['projects'] = [];
  for (const p of Array.isArray(raw.projects) && raw.projects.length <= 200 ? raw.projects : refuse('projects must be a list.')) {
    if (!isRecord(p) || !shortText(p.name, 200) || !(DELIVERIES as readonly unknown[]).includes(p.deliver)) {
      refuse('Each project a runner serves needs a name and deliver: pr or branch.');
    }
    const name = (p.name as string).trim();
    if (!projects.some((x) => x.name === name)) projects.push({ name, deliver: p.deliver as Delivery });
  }
  const drivers: StoredRunner['drivers'] = [];
  for (const d of Array.isArray(raw.drivers) && raw.drivers.length <= 20 ? raw.drivers : refuse('drivers must be a list.')) {
    if (!isRecord(d) || !shortText(d.name, 50) || typeof d.ok !== 'boolean' || typeof d.detail !== 'string') {
      refuse('Each driver needs a name, ok (true or false) and detail.');
    }
    drivers.push({ name: d.name as string, ok: d.ok as boolean, detail: (d.detail as string).slice(0, 500) });
  }
  if (!wholeNumber(raw.max_active_tasks, 1, 64)) refuse('max_active_tasks must be a whole number from 1 to 64.');
  if (!wholeNumber(raw.running, 0, 1000)) refuse('running must be a whole number, 0 or more.');
  if (typeof raw.paused !== 'boolean') refuse('paused must be true or false.');
  const can = raw.can === undefined ? [] : raw.can;
  if (!Array.isArray(can) || can.length > 20 || !can.every((c) => shortText(c, 50))) return refuse('can must be a list of words.');
  let review: StoredRunner['review'] = null;
  if (raw.review !== undefined && raw.review !== null) {
    const r = raw.review;
    if (!isRecord(r) || typeof r.on !== 'boolean' || (r.profile !== null && !shortText(r.profile, 50))) return refuse('review gives on (true or false), profile, model and effort.');
    review = {
      on: r.on,
      profile: r.profile as string | null,
      model: oneOf(r.model, AGENT_MODELS, 'Model must be fable, opus, sonnet or haiku.'),
      effort: oneOf(r.effort, EFFORT_LEVELS, 'Effort must be low, medium, high, xhigh or max.'),
    };
  }
  let antigravity: StoredRunner['antigravity'] = null;
  if (raw.antigravity !== undefined && raw.antigravity !== null) {
    const a = raw.antigravity;
    if (!isRecord(a) || (a.model !== null && !isModel(a.model)) || !Array.isArray(a.models) || a.models.length > 200 || !a.models.every(isModel)) return refuse('antigravity gives model and models.');
    antigravity = { model: a.model as string | null, models: a.models as string[] };
  }
  if (raw.stopping !== undefined && typeof raw.stopping !== 'boolean') refuse('stopping must be true or false.');
  if (raw.starting !== undefined && typeof raw.starting !== 'boolean') refuse('starting must be true or false.');
  return {
    id: raw.id as string,
    info: {
      host: (raw.host as string).trim(),
      version: (raw.version as string).trim(),
      projects,
      drivers,
      max_active_tasks: raw.max_active_tasks as number,
      running: raw.running as number,
      paused: raw.paused as boolean,
      can: can as string[],
      review,
      antigravity,
      stopping: raw.stopping === true,
    },
    // Not stored: it is said once, by the first hello of a runner's process.
    starting: raw.starting === true,
  };
}

type RuntimeInput = Pick<Runtime, 'runner_id' | 'state' | 'agent_profile' | 'session_id' | 'item_key' | 'attempts' | 'detail' | 'started_at'>;

/** What a runner reports about a task. The call states the whole runtime: what is left out is cleared. */
export function normalizeRuntime(raw: unknown): RuntimeInput {
  const refuse = (message: string): never => {
    throw new DomainError('invalid_input', message);
  };
  if (!isRecord(raw) || typeof raw.runner_id !== 'string') return refuse('A runtime gives runner_id and state.');
  if (!(RUNTIME_STATES as readonly unknown[]).includes(raw.state)) refuse('state must be running, stopped, waiting or gave_up.');
  const text = (field: string, max: number): string | null => {
    const v = raw[field];
    if (v === undefined || v === null || v === '') return null;
    if (!shortText(v, max)) refuse(`${field} must be text of at most ${max} characters.`);
    return v as string;
  };
  if (raw.attempts !== undefined && !wholeNumber(raw.attempts, 0, 1000)) refuse('attempts must be a whole number, 0 or more.');
  if (raw.detail !== undefined && typeof raw.detail !== 'string') refuse('detail must be text.');
  const started = text('started_at', 40);
  if (started !== null && Number.isNaN(Date.parse(started))) refuse('started_at must be a time (ISO 8601).');
  return {
    runner_id: raw.runner_id,
    state: raw.state as RuntimeState,
    agent_profile: text('agent_profile', 50),
    session_id: text('session_id', 200),
    item_key: text('item_key', 100),
    attempts: (raw.attempts as number | undefined) ?? 0,
    detail: ((raw.detail as string | undefined) ?? '').slice(0, 2000),
    started_at: started === null ? null : new Date(started).toISOString(),
  };
}

/** Where each step stands in the order of work, by the first part of its key (see RunnerItem.key). */
const STAGE: Record<string, number> = { verify: 0, deliver: 0, msg: 1, check: 1, review: 1, fix: 1, finish: 1, start: 2, build: 3, plan: 4, claim: 5 };
const NO_HELLO = 'This runner has not said hello yet (PUT /runner/hello).';

/** A hold stops the start of building, so it can be set only in these. */
const HOLDABLE: Status[] = ['draft', 'planning', 'waiting_for_me', 'plan_accepted'];
const MAX_WAITS = 20;
/** The most tasks one peek shows. */
const MAX_PEEK = 50;

/** A hold's day: `YYYY-MM-DD` and a real date. Nothing (null, '') is no day. */
export function normalizeDay(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const ms = typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? Date.parse(`${raw}T00:00:00Z`) : NaN;
  // 2026-02-30 parses as 2 March: only a date that reads back the same is real.
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== raw) {
    throw new DomainError('invalid_input', 'not_before must be a date like 2026-12-09.');
  }
  return raw as string;
}

/** The two fields of a hold. Any other is refused: a misspelled field must not read as "no hold" and clear one. */
function holdInput(raw: unknown): { not_before?: unknown; waits_for?: unknown } {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new DomainError('invalid_input', 'A hold is given as not_before (a day) and waits_for (task numbers).');
  }
  const extra = Object.keys(raw).filter((k) => k !== 'not_before' && k !== 'waits_for');
  if (extra.length) {
    throw new DomainError('invalid_input', `A hold has only not_before and waits_for; ${extra.map((k) => `"${k}"`).join(', ')} is not one of them.`);
  }
  return raw;
}

/** The task numbers a hold waits for, each once. Nothing (null) is none. */
export function normalizeWaits(raw: unknown): number[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.some((id) => typeof id !== 'number' || !Number.isInteger(id) || id < 1)) {
    throw new DomainError('invalid_input', 'waits_for must be a list of task numbers.');
  }
  const ids = [...new Set(raw as number[])];
  if (ids.length > MAX_WAITS) throw new DomainError('invalid_input', `A task can wait for at most ${MAX_WAITS} tasks.`);
  return ids;
}

/** Sort weight: high first. */
const PRIORITY_RANK: Record<Priority, number> = { high: 0, normal: 1, low: 2 };

/** Validates test steps before anything is written. */
export function normalizeSteps(raw: unknown): TestStepInput[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_STEPS) {
    throw new DomainError('invalid_input', `test_steps must be a list of 1 to ${MAX_STEPS} steps.`);
  }
  return raw.map((s: { action?: unknown; expected?: unknown } | null, i) => {
    const action = typeof s?.action === 'string' ? s.action.trim() : '';
    const expected = typeof s?.expected === 'string' ? s.expected.trim() : '';
    if (!action || !expected) {
      throw new DomainError('invalid_input', `Step ${i + 1} needs both action (what to do) and expected (what the user should see).`);
    }
    if (action.length > MAX_STEP_TEXT || expected.length > MAX_STEP_TEXT) {
      throw new DomainError('invalid_input', `Step ${i + 1} is too long (at most ${MAX_STEP_TEXT} characters each).`);
    }
    return { action, expected };
  });
}

/** Steps were given: undefined and an empty list both mean none. */
function hasSteps(raw: unknown): boolean {
  return raw !== undefined && !(Array.isArray(raw) && raw.length === 0);
}

/** `today`: the current day as `YYYY-MM-DD` in UTC, which holds are measured against (tests set it). */
export function createDomain(db: DatabaseSync, opts: { uploadsDir: string; today?: () => string; now?: () => number }) {
  const today = opts.today ?? (() => new Date().toISOString().slice(0, 10));
  // The clock for whether a runner is still there, in milliseconds. Tests move it.
  const clock = opts.now ?? (() => Date.now());
  const uploadsDir = resolve(opts.uploadsDir);
  mkdirSync(uploadsDir, { recursive: true });
  const events = new EventEmitter();
  events.setMaxListeners(200);

  // ---------- small SQL helpers ----------
  const one = <T>(sql: string, ...p: SQLInputValue[]) => db.prepare(sql).get(...p) as T | undefined;
  const all = <T>(sql: string, ...p: SQLInputValue[]) => db.prepare(sql).all(...p) as unknown as T[];
  const run = (sql: string, ...p: SQLInputValue[]) => db.prepare(sql).run(...p);
  const insert = (sql: string, ...p: SQLInputValue[]) => Number(run(sql, ...p).lastInsertRowid);

  function tx<T>(fn: () => T): T {
    db.exec('BEGIN');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }

  const handIns = createHandIns({ one, all, run, insert }, now);

  function emit(task: Task | null, projectId?: number, byUser?: true) {
    events.emit('change', { taskId: task?.id ?? null, projectId: task?.project_id ?? projectId, ...(byUser && { byUser }) } as ChangeEvent);
  }

  // ---------- reads ----------
  function getTask(id: number): Task {
    const t = one<Task>('SELECT * FROM tasks WHERE id = ?', id);
    if (!t) throw new DomainError('not_found', `Task ${id} not found.`);
    return t;
  }

  /** The name of the project a task belongs to, or null when there is no such task. */
  function projectNameOfTask(id: number): string | null {
    const row = one<{ name: string }>('SELECT p.name FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.id = ?', id);
    return row?.name ?? null;
  }

  function getProject(name: string): Project {
    const p = one<Project>('SELECT * FROM projects WHERE name = ?', name);
    if (!p) throw new DomainError('not_found', `Project "${name}" not found. Call register_project first.`);
    return p;
  }

  function questionsOf(revisionId: number): (Question & { answer: Answer | null })[] {
    const rows = all<Question & { options: string | null }>(
      'SELECT * FROM questions WHERE revision_id = ? ORDER BY idx',
      revisionId,
    );
    return rows.map((q) => ({
      ...q,
      options: q.options ? (JSON.parse(q.options as unknown as string) as string[]) : [],
      answer: one<Answer>('SELECT * FROM answers WHERE question_id = ?', q.id) ?? null,
    }));
  }

  function buildWithOf(revisionId: number): RevisionDetail['build_with'] {
    const row = one<{ builder: Builder; why: string }>('SELECT builder, why FROM plan_builders WHERE revision_id = ?', revisionId);
    return row ? { ...row } : null;
  }

  function revisionsOf(taskId: number): RevisionDetail[] {
    return all<Revision>('SELECT * FROM revisions WHERE task_id = ? ORDER BY number', taskId).map((r) => ({
      ...r,
      questions: questionsOf(r.id),
      build_with: buildWithOf(r.id),
    }));
  }

  function unreadCount(taskId: number): number {
    return one<{ n: number }>('SELECT COUNT(*) AS n FROM messages WHERE task_id = ? AND delivered_at IS NULL', taskId)!.n;
  }

  /** Messages the user sent while Claude works on the task (not the acceptance) that Claude hasn't read. */
  function unreadNotes(taskId: number): number {
    return one<{ c: number }>("SELECT COUNT(*) AS c FROM messages WHERE task_id = ? AND kind = 'note' AND delivered_at IS NULL", taskId)!.c;
  }

  /** The user's check request Claude hasn't answered: the task's latest message, when it is a check. */
  function pendingCheck(taskId: number): Message | null {
    const m = one<Message>('SELECT * FROM messages WHERE task_id = ? ORDER BY id DESC LIMIT 1', taskId);
    if (!m || !CHECK_KINDS.includes(m.kind)) return null;
    if (one('SELECT 1 AS x FROM check_dropped WHERE message_id = ?', m.id)) return null;
    return one('SELECT 1 AS x FROM check_answers WHERE message_id = ?', m.id) ? null : m;
  }

  function gitOf(taskId: number): GitContext | null {
    const row = one<GitContext>(
      'SELECT branch, worktree_path, pr_url, commit_sha, updated_at FROM task_git WHERE task_id = ?',
      taskId,
    );
    return row ? { ...row } : null;
  }

  /** Stores the fields given (already validated); the others keep their value. */
  function saveGit(taskId: number, git: GitInput): void {
    if (!Object.keys(git).length) return;
    run(
      `INSERT INTO task_git (task_id, branch, worktree_path, pr_url, commit_sha, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(task_id) DO UPDATE SET
         branch = COALESCE(excluded.branch, task_git.branch),
         worktree_path = COALESCE(excluded.worktree_path, task_git.worktree_path),
         pr_url = COALESCE(excluded.pr_url, task_git.pr_url),
         commit_sha = COALESCE(excluded.commit_sha, task_git.commit_sha),
         updated_at = excluded.updated_at`,
      taskId,
      git.branch ?? null,
      git.worktree_path ?? null,
      git.pr_url ?? null,
      git.commit_sha ?? null,
      now(),
    );
  }

  function getTaskDetail(id: number): TaskDetail {
    const task = getTask(id);
    return {
      task,
      project: one<Project>('SELECT * FROM projects WHERE id = ?', task.project_id)!,
      attachments: all<Attachment>('SELECT * FROM attachments WHERE task_id = ? ORDER BY id', id),
      revisions: revisionsOf(id),
      comments: all<Comment>('SELECT * FROM comments WHERE task_id = ? ORDER BY id', id),
      messages: all<Message>('SELECT * FROM messages WHERE task_id = ? ORDER BY id', id),
      progress: all<Progress>('SELECT * FROM progress WHERE task_id = ? ORDER BY id', id),
      notes_seen_id: notesSeen(id),
      git: gitOf(id),
      by_claude: filedByClaude(id),
      tags: tagsOf(id),
      closed: one<{ reason: string; closed_at: string }>('SELECT reason, closed_at FROM task_closed WHERE task_id = ?', id) ?? null,
      reopened:
        one<{ from: 'done' | 'closed'; reopened_at: string }>('SELECT from_status AS "from", reopened_at FROM task_reopened WHERE task_id = ?', id) ??
        null,
      tests: stepsOf(id),
      reply_images: all<ReplyImage>('SELECT * FROM reply_images WHERE task_id = ? ORDER BY id', id),
      checks: all<CheckAnswer>('SELECT * FROM check_answers WHERE task_id = ? ORDER BY message_id', id),
      dropped_checks: all<{ id: number }>(
        'SELECT x.message_id AS id FROM check_dropped x JOIN messages m ON m.id = x.message_id WHERE m.task_id = ? ORDER BY x.message_id',
        id,
      ).map((x) => x.id),
      auto_done: autoDoneOf(id),
      hand_ins: handIns.list(id),
      priority: priorityOf(id),
      execution: executionOf(id),
      review: reviewChoiceOf(id),
      reviewer: reviewerOf(id),
      builder: builderChoiceOf(id),
      builds: buildsOf(id),
      runtime: runtimeOf(id),
      hold: holdOf(task),
      blocks: all<{ id: number; title: string; status: Status }>(
        `SELECT t.id, t.title, t.status FROM task_waits_for w JOIN tasks t ON t.id = w.task_id
         WHERE w.other_id = ? AND t.status IN (${HOLDABLE.map((s) => `'${s}'`).join(', ')}) ORDER BY t.id`,
        id,
      ).map((b) => ({ ...b })),
    };
  }

  /**
   * Tasks in the same project that this one mentions (#N) or that mention it, from every text a task
   * holds: title, description, plans, questions (with options) and answers, comments, progress, checks,
   * test steps and the close reason. It scans the whole project, so only the task page asks for it.
   */
  function relatedTasks(taskId: number): RelatedTask[] {
    const task = getTask(taskId);
    // One row per text, so a stray backtick or an open fence in one never hides a mention in another.
    const arms = [
      'SELECT t.id AS task_id, t.title AS text FROM tasks t WHERE t.project_id = ?',
      'SELECT t.id, t.body FROM tasks t WHERE t.project_id = ?',
      'SELECT r.task_id, r.plan FROM revisions r JOIN tasks t ON t.id = r.task_id WHERE t.project_id = ?',
      'SELECT r.task_id, r.changes FROM revisions r JOIN tasks t ON t.id = r.task_id WHERE t.project_id = ?',
      'SELECT r.task_id, q.text FROM questions q JOIN revisions r ON r.id = q.revision_id JOIN tasks t ON t.id = r.task_id WHERE t.project_id = ?',
      'SELECT r.task_id, o.value FROM questions q JOIN json_each(q.options) o JOIN revisions r ON r.id = q.revision_id JOIN tasks t ON t.id = r.task_id WHERE t.project_id = ?',
      'SELECT r.task_id, q.recommendation FROM questions q JOIN revisions r ON r.id = q.revision_id JOIN tasks t ON t.id = r.task_id WHERE t.project_id = ?',
      'SELECT r.task_id, a.text FROM answers a JOIN questions q ON q.id = a.question_id JOIN revisions r ON r.id = q.revision_id JOIN tasks t ON t.id = r.task_id WHERE t.project_id = ?',
      'SELECT c.task_id, c.body FROM comments c JOIN tasks t ON t.id = c.task_id WHERE t.project_id = ?',
      'SELECT g.task_id, g.text FROM progress g JOIN tasks t ON t.id = g.task_id WHERE t.project_id = ?',
      'SELECT k.task_id, k.note FROM check_answers k JOIN tasks t ON t.id = k.task_id WHERE t.project_id = ?',
      'SELECT x.task_id, x.reason FROM task_closed x JOIN tasks t ON t.id = x.task_id WHERE t.project_id = ?',
      'SELECT s.task_id, s.action FROM test_steps s JOIN tasks t ON t.id = s.task_id WHERE t.project_id = ?',
      'SELECT s.task_id, s.expected FROM test_steps s JOIN tasks t ON t.id = s.task_id WHERE t.project_id = ?',
      'SELECT s.task_id, tr.note FROM test_results tr JOIN test_steps s ON s.id = tr.step_id JOIN tasks t ON t.id = s.task_id WHERE t.project_id = ?',
    ];
    const texts = all<{ task_id: number; text: string | null }>(arms.join(' UNION ALL '), ...arms.map(() => task.project_id));
    const refs = new Map<number, Set<number>>();
    for (const row of texts) {
      if (!row.text) continue;
      const set = refs.get(row.task_id) ?? new Set<number>();
      for (const n of taskRefs(row.text)) set.add(n);
      refs.set(row.task_id, set);
    }
    const mentions = refs.get(task.id) ?? new Set<number>();
    const out: RelatedTask[] = [];
    for (const other of all<Task>('SELECT * FROM tasks WHERE project_id = ? AND id != ? ORDER BY id', task.project_id, task.id)) {
      const here = mentions.has(other.id);
      const there = refs.get(other.id)?.has(task.id) ?? false;
      if (!here && !there) continue;
      out.push({
        id: other.id,
        title: other.title,
        kind: other.kind,
        status: other.status,
        released: other.released,
        priority: priorityOf(other.id),
        // The same badge the list shows: Ready to test, Claude is checking.
        test_step_count: other.status === 'needs_review' ? currentSteps(other.id).length : 0,
        checking: other.status === 'needs_review' && !!pendingCheck(other.id),
        direction: here && there ? 'both' : here ? 'mentions' : 'mentioned_by',
      });
    }
    return out;
  }

  /** The newest note on the task that the user has seen (its progress id); 0 when none. */
  function notesSeen(taskId: number): number {
    return one<{ note_id: number }>('SELECT note_id FROM task_notes_seen WHERE task_id = ?', taskId)?.note_id ?? 0;
  }

  /** The task's hold as stored, with what it blocks today; null when none was set. */
  function holdOf(task: Task): Hold | null {
    const day = one<{ day: string }>('SELECT day FROM task_not_before WHERE task_id = ?', task.id)?.day ?? null;
    const others = all<{ id: number; title: string; status: Status }>(
      'SELECT o.id, o.title, o.status FROM task_waits_for w JOIN tasks o ON o.id = w.other_id WHERE w.task_id = ? ORDER BY o.id',
      task.id,
    );
    if (!day && !others.length) return null;
    const too_early = day !== null && today() < day;
    const waits_for = others.map((o) => ({ ...o, blocking: o.status !== 'done' }));
    return { not_before: day, too_early, waits_for, active: HOLDABLE.includes(task.status) && (too_early || waits_for.some((w) => w.blocking)) };
  }

  /** In words, what keeps Claude from starting to build the task now; null when nothing does. */
  function activeHold(task: Task): string | null {
    const hold = holdOf(task);
    return hold?.active ? holdText(hold) : null;
  }

  /** The tasks from `from` to `to` along "waits for", when `from` waits for `to` directly or through others. */
  function waitPath(from: number, to: number): number[] | null {
    const cameFrom = new Map<number, number | null>([[from, null]]);
    const queue = [from];
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
      for (const { other_id } of all<{ other_id: number }>('SELECT other_id FROM task_waits_for WHERE task_id = ?', id)) {
        if (cameFrom.has(other_id)) continue;
        cameFrom.set(other_id, id);
        if (other_id === to) {
          const path: number[] = [];
          for (let at: number | null = to; at !== null; at = cameFrom.get(at) ?? null) path.unshift(at);
          return path;
        }
        queue.push(other_id);
      }
    }
    return null;
  }

  function autoDoneOf(taskId: number): TaskDetail['auto_done'] {
    return one<{ set_at: string; used_at: string | null }>('SELECT set_at, used_at FROM task_auto_done WHERE task_id = ?', taskId) ?? null;
  }

  function stepsOf(taskId: number): (TestStep & { result: TestResult | null })[] {
    return all<TestStep>('SELECT * FROM test_steps WHERE task_id = ? ORDER BY round, idx', taskId).map((s) => ({
      ...s,
      result: one<TestResult>('SELECT * FROM test_results WHERE step_id = ?', s.id) ?? null,
    }));
  }

  /** The steps of the latest round while the user hasn't sent it; empty otherwise. */
  function currentSteps(taskId: number): TestStep[] {
    return all<TestStep>(
      `SELECT * FROM test_steps WHERE task_id = ? AND sent_message_id IS NULL
         AND round = (SELECT MAX(round) FROM test_steps WHERE task_id = ?) ORDER BY idx`,
      taskId,
      taskId,
    );
  }

  /** Adds the next round of steps (already validated). */
  function addRound(taskId: number, steps: TestStepInput[]): void {
    const round = (one<{ r: number | null }>('SELECT MAX(round) AS r FROM test_steps WHERE task_id = ?', taskId)!.r ?? 0) + 1;
    const t = now();
    steps.forEach((s, i) =>
      run(
        'INSERT INTO test_steps (task_id, round, idx, action, expected, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        taskId,
        round,
        i + 1,
        s.action,
        s.expected,
        t,
      ),
    );
  }

  function getStep(stepId: number): TestStep {
    const s = one<TestStep>('SELECT * FROM test_steps WHERE id = ?', stepId);
    if (!s) throw new DomainError('not_found', `Test step ${stepId} not found.`);
    return s;
  }

  /** Results and screenshots can change only on the current round of a task waiting for the user's test. */
  function requireEditableStep(step: TestStep): Task {
    const task = getTask(step.task_id);
    if (task.status !== 'needs_review' || !currentSteps(task.id).some((s) => s.id === step.id)) {
      throw new DomainError('invalid_state', 'These test results were already sent or are no longer current, so they can no longer be changed.');
    }
    return task;
  }

  function tagsOf(taskId: number): Tag[] {
    const set = all<{ tag: string }>('SELECT tag FROM task_tags WHERE task_id = ?', taskId).map((r) => r.tag);
    return TAGS.filter((t) => set.includes(t));
  }

  function writeTags(taskId: number, tags: Tag[]): void {
    run('DELETE FROM task_tags WHERE task_id = ?', taskId);
    for (const tag of tags) run('INSERT INTO task_tags (task_id, tag) VALUES (?, ?)', taskId, tag);
  }

  function filedByClaude(taskId: number): boolean {
    return !!one<{ x: number }>('SELECT 1 AS x FROM tasks_by_claude WHERE task_id = ?', taskId);
  }

  function lastQuestionNumber(taskId: number): number {
    return (
      one<{ n: number | null }>(
        'SELECT MAX(q.idx) AS n FROM questions q JOIN revisions r ON q.revision_id = r.id WHERE r.task_id = ?',
        taskId,
      )!.n ?? 0
    );
  }

  /** `inView`: the text being built contains the user's messages, so they count as read. */
  function nextStep(task: Task, inView = false): string {
    const latest = one<{ n: number | null; c: number }>(
      'SELECT MAX(number) AS n, COUNT(*) AS c FROM revisions WHERE task_id = ?',
      task.id,
    )!;
    return nextStepFor({
      status: task.status,
      released: !!task.released,
      revisionCount: latest.c,
      latestRevisionNumber: latest.n,
      hasUnreadMessages: !inView && unreadCount(task.id) > 0,
      nextQuestionNumber: lastQuestionNumber(task.id) + 1,
      check: task.status === 'needs_review' ? ((pendingCheck(task.id)?.kind as 'check' | 'check_done' | undefined) ?? null) : null,
      autoDone: !!autoDoneOf(task.id),
      hold: task.status === 'plan_accepted' ? activeHold(task) : null,
      handedIn: handIns.open(task.id)?.next ?? null,
      unreadNote: !inView && task.status === 'plan_accepted' && unreadNotes(task.id) > 0,
    });
  }

  function attachmentPath(a: { stored_name: string }): string {
    return resolve(uploadsDir, a.stored_name);
  }

  function requireStatus(task: Task, allowed: Status[], why: string): void {
    if (!allowed.includes(task.status)) {
      throw new DomainError('invalid_state', `${why} (task ${task.id} is "${task.status}").`);
    }
  }

  function setStatus(task: Task, status: Status): void {
    run('UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?', status, now(), task.id);
  }

  // ---------- projects ----------
  function registerProject(name: string): Project {
    const n = requireText(name, 'Project name');
    if (n.length > 200) throw new DomainError('invalid_input', 'Project name is too long.');
    const existing = one<Project>('SELECT * FROM projects WHERE name = ?', n);
    if (existing) return existing;
    const id = insert('INSERT INTO projects (name, created_at) VALUES (?, ?)', n, now());
    const p = one<Project>('SELECT * FROM projects WHERE id = ?', id)!;
    emit(null, p.id);
    return p;
  }

  function listProjects(): ProjectSummary[] {
    return all<ProjectSummary>(`
      SELECT p.*,
        (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id) AS task_count,
        (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.status IN ('waiting_for_me', 'needs_review')
           AND NOT ${PENDING_CHECK_SQL}) AS needs_you
      FROM projects p ORDER BY p.name`);
  }

  /** What deleting a project would take, and the connected Mac that serves it: it would be back at that one's next hello. */
  function projectDeletion(name: string): { exists: boolean; tasks: number; unfinished: number; served_by: string | null } {
    const p = one<Project>('SELECT * FROM projects WHERE name = ?', name);
    const count = p && one<{ tasks: number; unfinished: number }>("SELECT COUNT(*) AS tasks, COUNT(CASE WHEN status NOT IN ('done', 'closed') THEN 1 END) AS unfinished FROM tasks WHERE project_id = ?", p.id);
    return { exists: !!p, tasks: count?.tasks ?? 0, unfinished: count?.unfinished ?? 0, served_by: activeRunner(name)?.host ?? null };
  }

  /** Deletes a project with everything in it, for good. `tasks`: how many the user was told of; with another number there now, nothing goes. */
  function deleteProject(name: string, tasks: number): { deleted: number } {
    const project = getProject(name);
    const files = tx(() => {
      const there = projectDeletion(name);
      if (there.served_by) throw new DomainError('invalid_state', `The runner on ${there.served_by} works on ${name}. Remove the project there first.`);
      if (there.tasks !== tasks) throw new DomainError('invalid_state', `${name} has ${there.tasks} ${there.tasks === 1 ? 'task' : 'tasks'} now. Look again before you delete it.`);
      const stored = all<{ stored_name: string }>(
        `SELECT stored_name FROM attachments WHERE task_id IN (SELECT id FROM tasks WHERE project_id = ?)
         UNION ALL SELECT stored_name FROM reply_images WHERE task_id IN (SELECT id FROM tasks WHERE project_id = ?)`,
        project.id,
        project.id,
      );
      keepNewestTaskId();
      run('DELETE FROM tasks WHERE project_id = ?', project.id);
      run('DELETE FROM projects WHERE id = ?', project.id);
      return stored;
    });
    for (const f of files) removeFile(f.stored_name);
    emit(null, project.id);
    return { deleted: tasks };
  }

  /**
   * The highest number a task was ever given. The number of a deleted task is not given out again:
   * a runner may still have that task's past runs and its copy of the code, and an agent may still
   * work on it.
   */
  function newestTaskId(): number {
    return one<{ id: number }>("SELECT MAX(COALESCE((SELECT MAX(id) FROM tasks), 0), COALESCE((SELECT CAST(value AS INTEGER) FROM app_meta WHERE key = 'last_task_id'), 0)) AS id")!.id;
  }
  /** Before a task is deleted: afterwards nothing would say that its number was given out. */
  function keepNewestTaskId(): void {
    run("INSERT INTO app_meta (key, value) VALUES ('last_task_id', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", String(newestTaskId()));
  }

  // ---------- user actions ----------
  function createTask(input: {
    project: string;
    kind: Kind;
    title: string;
    body?: string;
    released?: boolean;
    tags?: Tag[];
    priority?: Priority;
  }): Task {
    const project = getProject(input.project);
    if (input.kind !== 'issue' && input.kind !== 'feature') {
      throw new DomainError('invalid_input', 'Kind must be "issue" or "feature".');
    }
    const title = requireText(input.title, 'Title');
    // Validated before anything is written, so a bad tag files nothing.
    const tags = input.tags === undefined ? [] : normalizeTags(input.tags);
    const priority = input.priority == null ? 'normal' : normalizePriority(input.priority);
    const t = now();
    const id = newestTaskId() + 1;
    run(
      'INSERT INTO tasks (id, project_id, kind, title, body, status, released, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id,
      project.id,
      input.kind,
      title,
      input.body ?? '',
      'draft',
      input.released ? 1 : 0,
      t,
      t,
    );
    writeTags(id, tags);
    writePriority(id, priority);
    const task = getTask(id);
    emit(task);
    return task;
  }

  function priorityOf(taskId: number): Priority {
    return one<{ priority: Priority }>('SELECT priority FROM task_priority WHERE task_id = ?', taskId)?.priority ?? 'normal';
  }

  function writePriority(taskId: number, priority: Priority): void {
    if (priority === 'normal') run('DELETE FROM task_priority WHERE task_id = ?', taskId);
    else {
      run(
        'INSERT INTO task_priority (task_id, priority, set_at) VALUES (?, ?, ?) ON CONFLICT(task_id) DO UPDATE SET priority = excluded.priority, set_at = excluded.set_at',
        taskId,
        priority,
        now(),
      );
    }
  }

  /** The priority, in any status. It orders Claude's work within a stage and never changes the flow. */
  function setPriority(taskId: number, raw: unknown): Priority {
    const task = getTask(taskId);
    const priority = normalizePriority(raw);
    writePriority(taskId, priority);
    emit(task);
    return priority;
  }

  function executionOf(taskId: number): ExecutionConfig {
    const row = one<ExecutionConfig>('SELECT agent_profile, model, effort_level FROM task_execution_config WHERE task_id = ?', taskId);
    return { agent_profile: row?.agent_profile ?? null, model: row?.model ?? null, effort_level: row?.effort_level ?? null };
  }

  /** Who runs the task, in any status. It changes who picks the task up, never the flow. */
  function setExecution(taskId: number, raw: unknown): ExecutionConfig {
    const task = getTask(taskId);
    const e = normalizeExecution(raw);
    if (!e.agent_profile && !e.model && !e.effort_level) run('DELETE FROM task_execution_config WHERE task_id = ?', taskId);
    else {
      run(
        `INSERT INTO task_execution_config (task_id, agent_profile, model, effort_level, set_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(task_id) DO UPDATE SET agent_profile = excluded.agent_profile, model = excluded.model,
           effort_level = excluded.effort_level, set_at = excluded.set_at`,
        taskId,
        e.agent_profile,
        e.model,
        e.effort_level,
        now(),
      );
    }
    if (e.agent_profile === 'manual') takenByHand(task);
    emit(task);
    return e;
  }

  /** The owner took the task from the runner: what was handed in is theirs now, and what was being put right is for their session. */
  function takenByHand(task: Task): void {
    const h = handIns.open(task.id);
    if (!h) return;
    if (h.next === 'fix' || h.next === 'finish') handIns.end(task.id, 'by_hand');
    else {
      if (h.next === 'review' || (h.next === 'verify' && reviewerOf(task.id)?.on)) markUnreviewed(h, 'You set the task to run by hand before it was reviewed.');
      giveToOwner(task, h, { undelivered: `You set it to run by hand before the runner had ${h.next === 'verify' ? 'checked' : 'pushed'} it.` });
    }
  }

  // ---------- the review ----------
  function reviewChoiceOf(taskId: number): ReviewChoice {
    const row = one<{ wanted: number | null; profile: AgentProfile | null }>('SELECT wanted, profile FROM task_review WHERE task_id = ?', taskId);
    return { on: row?.wanted == null ? null : row.wanted === 1, profile: row?.profile ?? null };
  }

  /** Who reviews the task, and finishes it when that is needed: by the runner's settings, but for what the owner said of this task. */
  function reviewerOf(taskId: number): Reviewer | null {
    const runner = runnerOf(projectNameOfTask(taskId)!);
    if (!runner?.can.includes('review') || !runner.review) return null;
    const choice = reviewChoiceOf(taskId);
    return { ...runner.review, on: choice.on ?? runner.review.on, profile: choice.profile ?? runner.review.profile };
  }

  /** The owner's word on one task's review. The whole of it: what is left out is as the settings say. */
  function setReview(taskId: number, raw: unknown): ReviewChoice {
    const task = getTask(taskId);
    const { on = null, profile: named = null } = isRecord(raw) ? raw : {};
    if (on !== null && typeof on !== 'boolean') throw new DomainError('invalid_input', 'Whether a task is reviewed is given as on: true, false or null.');
    const profile = oneOf(named, REVIEWERS, 'The reviewer must be claude or claude2.');
    tx(() => {
      run('DELETE FROM task_review WHERE task_id = ?', taskId);
      if (on !== null || profile) insert('INSERT INTO task_review (task_id, wanted, profile) VALUES (?, ?, ?)', taskId, on === null ? null : on ? 1 : 0, profile);
      if (handIns.open(taskId)?.next === 'review' && !(reviewerOf(taskId)?.on ?? on)) toOwnerNow(task, 'The review was turned off while the build waited for it.');
    });
    emit(task);
    return reviewChoiceOf(taskId);
  }

  // ---------- who builds ----------
  function builderChoiceOf(taskId: number): BuilderChoice {
    return { builder: null, model: null, ...one<BuilderChoice>('SELECT builder, model FROM task_builder WHERE task_id = ?', taskId) };
  }

  /** The owner's word, then the plan's, then Claude. The plan's counts only where Antigravity is on. */
  function buildsOf(taskId: number): Builds {
    const has = runnerOf(projectNameOfTask(taskId)!)?.antigravity ?? null;
    const choice = builderChoiceOf(taskId);
    const plan = one<{ builder: Builder }>("SELECT b.builder FROM plan_builders b JOIN revisions r ON r.id = b.revision_id WHERE r.task_id = ? AND r.state IN ('open', 'accepted') ORDER BY r.number DESC LIMIT 1", taskId)?.builder;
    const says = has ? plan : undefined;
    const by = choice.builder ?? says ?? 'claude';
    return { by, model: by === ANTIGRAVITY ? (choice.model ?? has?.model ?? null) : null, because: choice.builder ? 'owner' : says ? 'plan' : 'default', off: by === ANTIGRAVITY && !has };
  }

  /** The owner's word on who builds one task. The whole of it: what is left out is as the plan says. */
  function setBuilder(taskId: number, raw: unknown): BuilderChoice {
    const task = getTask(taskId);
    const { builder: named = null, model: wanted = null } = isRecord(raw) ? raw : {};
    const builder = oneOf(named, BUILDERS, 'Built by must be claude or antigravity.');
    if (wanted !== null && !isModel(wanted)) throw new DomainError('invalid_input', "The model must be one of Antigravity's, by its short name.");
    tx(() => {
      run('DELETE FROM task_builder WHERE task_id = ?', taskId);
      if (builder) insert('INSERT INTO task_builder (task_id, builder, model) VALUES (?, ?, ?)', taskId, builder, builder === ANTIGRAVITY ? wanted : null);
    });
    emit(task);
    return builderChoiceOf(taskId);
  }

  /** Is this step Antigravity's? It builds and puts right what it built; nothing of the orchestrator's, and no rebase: it cannot write to git. */
  function isAntigravitys(taskId: number, key: string): boolean {
    if (key.startsWith('fix:') && handIns.hasConflict(taskId)) return false;
    const builds = /^(?:start|build|fix):/.test(key) || (key.startsWith('msg:') && getTask(taskId).status === 'in_progress');
    return builds && executionOf(taskId).agent_profile !== 'manual' && roleOf(taskId, key) === 'work' && buildsOf(taskId).by === ANTIGRAVITY;
  }

  /** The owner has it without a review that was wanted. What the orchestrator finished has a mark of its own. */
  function markUnreviewed(h: HandIn, reason: string): void {
    handIns.set(h.id, h.by_orchestrator ? { mark: 'not_independent' } : { mark: 'not_reviewed', mark_reason: reason });
  }

  /** The owner does not wait for the runner or the reviewer. What is still to be pushed is pushed all the same. */
  function toOwnerNow(task: Task, reason: string): void {
    const h = handIns.open(task.id)!;
    if (h.next !== 'deliver') markUnreviewed(h, reason);
    inOwnersHands(task, h.summary, h.test_steps, false);
    if (h.next === 'review') goOn(getTask(task.id), h);
  }

  /** The reviews that have not started an hour after they could, with the reason: the owner is told once. */
  function lateReviews(): { id: number; title: string; project: string; hand_in: number; reason: string }[] {
    const hourAgo = new Date(clock() - REVIEW_LATE_MS).toISOString();
    return handIns.waitingForReview(hourAgo).flatMap((h) => {
      const task = getTask(h.task_id);
      const [project, runtime] = [projectNameOfTask(task.id)!, runtimeOf(task.id)];
      const mine = runtime?.item_key === `review:${h.id}` ? runtime : null;
      if (task.status !== 'in_progress' || mine?.state === 'running' || (mine?.started_at ?? '') > hourAgo) return [];
      const reason = !runnerOf(project)?.connected ? 'The runner on your Mac is not connected.' : mine?.state === 'waiting' && mine.detail ? mine.detail : 'It has not started yet.';
      return [{ id: task.id, title: task.title, project, hand_in: h.id, reason }];
    });
  }

  /** "Show it to me now". */
  function showNow(taskId: number): HandIn {
    const task = getTask(taskId);
    const h = handIns.open(taskId);
    if (task.status !== 'in_progress' || !h || h.next === 'fix' || h.next === 'finish') throw new DomainError('invalid_state', `Task ${taskId} has no finished build that waits.`);
    tx(() => toOwnerNow(task, 'You had it shown to you before it was reviewed.'));
    emit(task);
    return handIns.get(h.id)!;
  }

  /**
   * States the task's whole hold: the first day building may start and the tasks that must be done
   * first. With neither, the hold is cleared, which works in any status. `allowed` checks each task
   * it is to wait for.
   */
  /**
   * Replaces a task's hold with the one given, and says in words what that took out of the old one.
   * `byClaude`: Claude names only tasks it can see. A wait on a task it can't see was set by the user:
   * Claude may keep it by naming it again, and can't take it out.
   */
  function writeHold(task: Task, raw: unknown, byClaude = false): { hold: Hold | null; removed: string | null } {
    const input = holdInput(raw);
    const day = normalizeDay(input.not_before);
    const ids = normalizeWaits(input.waits_for);
    const before = holdOf(task);
    const had = before?.waits_for.map((w) => w.id) ?? [];
    if (ids.includes(task.id)) throw new DomainError('invalid_input', `Task ${task.id} can't wait for itself.`);
    for (const other of ids.map(getTask)) {
      if (other.project_id !== task.project_id) {
        throw new DomainError('invalid_input', `Task ${other.id} is in another project. A task can wait only for tasks in its own project.`);
      }
      if (byClaude && !had.includes(other.id)) visibleToClaude(other);
      // This task's own "waits for" rows are being replaced, and no path to it runs through them.
      const path = waitPath(other.id, task.id);
      if (path) {
        const through = path.slice(1, -1).map((id) => `#${id}`);
        throw new DomainError(
          'invalid_input',
          `Task ${task.id} can't wait for #${other.id}: #${other.id} already waits for it${through.length ? ` (through ${through.join(', ')})` : ''}, so that would be a circle.`,
        );
      }
    }
    const dropped = had.filter((id) => !ids.includes(id));
    if (byClaude) {
      const theirs = dropped.filter((id) => !isVisibleToClaude(getTask(id)));
      if (theirs.length) {
        throw new DomainError(
          'invalid_state',
          `Task ${task.id} waits for ${theirs.map((id) => `#${id}`).join(', ')}: the user set that, on a task you can't see. Only the user can take it out of the hold. Include ${theirs.join(', ')} in waits_for.`,
        );
      }
    }
    if ((day || ids.length) && !HOLDABLE.includes(task.status)) {
      throw new DomainError('invalid_state', `A hold stops the start of building, and task ${task.id} is already "${task.status}".`);
    }
    tx(() => {
      clearHold(task.id);
      const at = now();
      if (day) run('INSERT INTO task_not_before (task_id, day, set_at) VALUES (?, ?, ?)', task.id, day, at);
      for (const id of ids) run('INSERT INTO task_waits_for (task_id, other_id, set_at) VALUES (?, ?, ?)', task.id, id, at);
    });
    emit(task);
    const gone = [
      ...(before?.not_before && before.not_before !== day ? [`not before ${before.not_before}`] : []),
      ...(dropped.length ? [`waits for ${dropped.map((id) => `#${id}`).join(', ')}`] : []),
    ];
    return { hold: holdOf(task), removed: gone.length ? gone.join('; ') : null };
  }

  function clearHold(taskId: number): void {
    run('DELETE FROM task_not_before WHERE task_id = ?', taskId);
    run('DELETE FROM task_waits_for WHERE task_id = ?', taskId);
  }

  /** The user's hold on a task: it may wait for any task of the project, their own drafts included. */
  function setHold(taskId: number, raw: unknown): Hold | null {
    return writeHold(getTask(taskId), raw).hold;
  }

  /** Tags are labels only: they can change in any status and never change the flow. */
  function setTags(taskId: number, raw: unknown): Tag[] {
    const task = getTask(taskId);
    const tags = normalizeTags(raw);
    tx(() => writeTags(taskId, tags));
    emit(task);
    return tags;
  }

  function updateTask(id: number, patch: { title?: string; body?: string; kind?: Kind }): Task {
    const task = getTask(id);
    requireStatus(task, ['draft'], 'The task can only be edited before Claude claims it; add a comment instead');
    if (patch.kind && patch.kind !== 'issue' && patch.kind !== 'feature') {
      throw new DomainError('invalid_input', 'Kind must be "issue" or "feature".');
    }
    const title = patch.title !== undefined ? requireText(patch.title, 'Title') : task.title;
    run(
      'UPDATE tasks SET title = ?, body = ?, kind = ?, updated_at = ? WHERE id = ?',
      title,
      patch.body ?? task.body,
      patch.kind ?? task.kind,
      now(),
      id,
    );
    const updated = getTask(id);
    emit(updated);
    return updated;
  }

  function setReleased(id: number, released: boolean): Task {
    const task = getTask(id);
    requireStatus(task, ['draft'], 'Only drafts can be released or held back');
    run('UPDATE tasks SET released = ?, updated_at = ? WHERE id = ?', released ? 1 : 0, now(), id);
    const updated = getTask(id);
    emit(updated);
    return updated;
  }

  /** Sends every id that is still an unreleased draft; the rest (claimed or deleted meanwhile) are skipped. */
  function releaseMany(raw: unknown): number {
    if (!Array.isArray(raw) || raw.length > 1000 || raw.some((x) => !Number.isInteger(x) || (x as number) <= 0)) {
      throw new DomainError('invalid_input', 'ids must be a list of task ids.');
    }
    const ids = [...new Set(raw as number[])];
    const released = tx(() =>
      ids.flatMap((id) => {
        const r = run("UPDATE tasks SET released = 1, updated_at = ? WHERE id = ? AND status = 'draft' AND released = 0", now(), id);
        return Number(r.changes) === 1 ? [getTask(id)] : [];
      }),
    );
    for (const projectId of new Set(released.map((t) => t.project_id))) emit(null, projectId);
    return released.length;
  }

  /** "Won't do": any open task can be closed. Claude is refused from then on. */
  function closeTask(id: number, reason?: string): Task {
    const task = getTask(id);
    if (task.status === 'done' || task.status === 'closed') {
      throw new DomainError('invalid_state', `Task ${id} is already ${task.status}.`);
    }
    const why = String(reason ?? '').trim();
    if (why.length > 2000) throw new DomainError('invalid_input', 'The reason must be at most 2000 characters.');
    tx(() => {
      run('INSERT INTO task_closed (task_id, reason, closed_at) VALUES (?, ?, ?)', id, why, now());
      // Where it was, for reopening.
      run('INSERT INTO task_closed_from (task_id, status) VALUES (?, ?) ON CONFLICT(task_id) DO UPDATE SET status = excluded.status', id, task.status);
      // A plan still waiting for the user's review no longer waits.
      run("UPDATE revisions SET state = 'superseded' WHERE task_id = ? AND state = 'open'", id);
      handIns.end(id, 'closed');
      setStatus(task, 'closed');
    });
    emit(task);
    return getTask(id);
  }

  /**
   * The status a closed task goes back to. It was kept when the task was closed; for a task closed
   * before that was kept, the newest plan says where it was: none, waiting for the user (closing
   * superseded it), accepted, or sent back for changes.
   */
  function statusBeforeClose(id: number): Status {
    const kept = one<{ status: Status }>('SELECT status FROM task_closed_from WHERE task_id = ?', id)?.status;
    if (kept && kept !== 'closed' && kept !== 'done' && STATUSES.includes(kept)) return kept;
    const newest = one<{ state: Revision['state'] }>('SELECT state FROM revisions WHERE task_id = ? ORDER BY number DESC LIMIT 1', id);
    if (!newest) return 'draft';
    if (newest.state === 'accepted') {
      // Changes asked for at review, after that plan was accepted: Claude was to plan again.
      const last = one<{ kind: string }>("SELECT kind FROM messages WHERE task_id = ? AND kind IN ('accept', 'review_changes') ORDER BY id DESC LIMIT 1", id);
      return last?.kind === 'review_changes' ? 'planning' : 'plan_accepted';
    }
    if (newest.state === 'changes_requested') return 'planning';
    return 'waiting_for_me';
  }

  /**
   * "It broke again" and "I do want this": a done task goes back to the user's review, where they can
   * tell Claude what is wrong; a closed task goes back to where it was, and Claude may work on it again.
   */
  function reopenTask(id: number): Task {
    const task = getTask(id);
    if (task.status !== 'done' && task.status !== 'closed') {
      throw new DomainError('invalid_state', `Only a done or closed task can be reopened (task ${id} is "${task.status}").`);
    }
    tx(() => {
      if (task.status === 'done') {
        // The user reviews it again. "Claude may mark it done" was for the work that is now in doubt.
        run('DELETE FROM task_auto_done WHERE task_id = ?', id);
        // So was a check they asked for and didn't wait for: it must not hide the task from them,
        // nor let Claude's late answer mark it done again.
        const check = pendingCheck(id);
        if (check) run('INSERT INTO check_dropped (message_id, dropped_at) VALUES (?, ?) ON CONFLICT(message_id) DO NOTHING', check.id, now());
        setStatus(task, 'needs_review');
      } else {
        const status = statusBeforeClose(id);
        if (status === 'waiting_for_me') {
          // Closing superseded the plan that waited for the user; it waits again.
          run(
            "UPDATE revisions SET state = 'open' WHERE state = 'superseded' AND id = (SELECT id FROM revisions WHERE task_id = ? ORDER BY number DESC LIMIT 1)",
            id,
          );
        }
        run('DELETE FROM task_closed WHERE task_id = ?', id);
        run('DELETE FROM task_closed_from WHERE task_id = ?', id);
        if (status === 'needs_review') handIns.reopened(id);
        setStatus(task, status);
      }
      run(
        'INSERT INTO task_reopened (task_id, from_status, reopened_at) VALUES (?, ?, ?) ON CONFLICT(task_id) DO UPDATE SET from_status = excluded.from_status, reopened_at = excluded.reopened_at',
        id,
        task.status,
        now(),
      );
    });
    emit(task, undefined, true);
    return getTask(id);
  }

  function deleteTask(id: number): void {
    const task = getTask(id);
    requireStatus(task, ['draft'], 'Only drafts can be deleted');
    const files = all<Attachment>('SELECT * FROM attachments WHERE task_id = ?', id);
    tx(() => {
      keepNewestTaskId();
      run('DELETE FROM tasks WHERE id = ?', id);
    });
    for (const f of files) {
      try {
        unlinkSync(attachmentPath(f));
      } catch {
        // file already gone; nothing to clean up
      }
    }
    emit(task);
  }

  /** Checks an uploaded image and writes it to the uploads folder. Task images and screenshots share this. */
  function storeImage(file: { filename: string; mime: string; data: Buffer }): { filename: string; stored: string; mime: string; size: number } {
    const ext = IMAGE_TYPES[file.mime];
    if (!ext) throw new DomainError('invalid_input', 'Only PNG, JPEG, GIF and WebP images are supported.');
    if (file.data.length === 0) throw new DomainError('invalid_input', 'The image is empty.');
    if (file.data.length > MAX_IMAGE_BYTES) throw new DomainError('invalid_input', 'Images must be 10 MB or smaller.');
    const stored = `${randomUUID()}${ext}`;
    writeFileSync(resolve(uploadsDir, stored), file.data);
    const filename = (file.filename || `image${ext}`).replace(/[\r\n]/g, ' ').slice(0, 200);
    return { filename, stored, mime: file.mime, size: file.data.length };
  }

  function removeFile(storedName: string): void {
    try {
      unlinkSync(resolve(uploadsDir, storedName));
    } catch {
      // already gone
    }
  }

  function addAttachment(taskId: number, file: { filename: string; mime: string; data: Buffer }): Attachment {
    const task = getTask(taskId);
    requireStatus(task, ['draft'], 'Images can only be added before Claude claims the task');
    const img = storeImage(file);
    const id = insert(
      'INSERT INTO attachments (task_id, filename, stored_name, mime, size, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      taskId,
      img.filename,
      img.stored,
      img.mime,
      img.size,
      now(),
    );
    emit(task);
    return one<Attachment>('SELECT * FROM attachments WHERE id = ?', id)!;
  }

  function deleteAttachment(id: number): void {
    const a = one<Attachment>('SELECT * FROM attachments WHERE id = ?', id);
    if (!a) throw new DomainError('not_found', `Image ${id} not found.`);
    const task = getTask(a.task_id);
    requireStatus(task, ['draft'], 'Images can only be removed before Claude claims the task');
    run('DELETE FROM attachments WHERE id = ?', id);
    try {
      unlinkSync(attachmentPath(a));
    } catch {
      // already gone
    }
    emit(task);
  }

  function getAttachment(id: number): Attachment & { path: string } {
    const a = one<Attachment>('SELECT * FROM attachments WHERE id = ?', id);
    if (!a) throw new DomainError('not_found', `Image ${id} not found.`);
    return { ...a, path: attachmentPath(a) };
  }

  function saveAnswer(questionId: number, text: string): Answer | null {
    const q = one<Question>('SELECT * FROM questions WHERE id = ?', questionId);
    if (!q) throw new DomainError('not_found', `Question ${questionId} not found.`);
    const rev = one<Revision>('SELECT * FROM revisions WHERE id = ?', q.revision_id)!;
    const task = getTask(rev.task_id);
    const existing = one<Answer>('SELECT * FROM answers WHERE question_id = ?', questionId);
    if (rev.state !== 'open' || task.status !== 'waiting_for_me' || existing?.sent_message_id) {
      throw new DomainError('invalid_state', 'This answer was already sent and can no longer be changed.');
    }
    if (!text.trim()) {
      run('DELETE FROM answers WHERE question_id = ?', questionId);
      emit(task);
      return null;
    }
    run(
      `INSERT INTO answers (question_id, text, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(question_id) DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at`,
      questionId,
      text,
      now(),
    );
    emit(task);
    return one<Answer>('SELECT * FROM answers WHERE question_id = ?', questionId)!;
  }

  /** The user's draft result for a step. An empty result (no outcome, blank note) is removed. */
  function saveTestResult(stepId: number, input: { outcome?: unknown; note?: unknown }): TestResult | null {
    const step = getStep(stepId);
    const task = requireEditableStep(step);
    const raw = input.outcome ?? null;
    if (raw !== null && raw !== '' && !(TEST_OUTCOMES as readonly unknown[]).includes(raw)) {
      throw new DomainError('invalid_input', `outcome must be one of ${TEST_OUTCOMES.join(', ')}, or empty.`);
    }
    const outcome = raw === '' ? null : (raw as TestOutcome | null);
    const note = typeof input.note === 'string' ? input.note : '';
    if (note.length > MAX_NOTE) throw new DomainError('invalid_input', `The note must be at most ${MAX_NOTE} characters.`);
    if (!outcome && !note.trim()) {
      run('DELETE FROM test_results WHERE step_id = ?', stepId);
      emit(task);
      return null;
    }
    run(
      `INSERT INTO test_results (step_id, outcome, note, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(step_id) DO UPDATE SET outcome = excluded.outcome, note = excluded.note, updated_at = excluded.updated_at`,
      stepId,
      outcome,
      note,
      now(),
    );
    emit(task);
    return one<TestResult>('SELECT * FROM test_results WHERE step_id = ?', stepId)!;
  }

  /** A screenshot on a step of the current test round, or on a comment that hasn't been sent. */
  function addReplyImage(target: { stepId?: number; commentId?: number }, file: { filename: string; mime: string; data: Buffer }): ReplyImage {
    let task: Task;
    let stepId: number | null = null;
    let commentId: number | null = null;
    if (target.stepId !== undefined) {
      const step = getStep(target.stepId);
      task = requireEditableStep(step);
      stepId = step.id;
    } else if (target.commentId !== undefined) {
      const c = draftComment(target.commentId);
      task = getTask(c.task_id);
      commentId = c.id;
    } else {
      throw new DomainError('invalid_input', 'A screenshot belongs to a test step or a comment.');
    }
    const count = one<{ n: number }>(
      'SELECT COUNT(*) AS n FROM reply_images WHERE (step_id = ? AND ? IS NOT NULL) OR (comment_id = ? AND ? IS NOT NULL)',
      stepId,
      stepId,
      commentId,
      commentId,
    )!.n;
    if (count >= MAX_IMAGES_PER_ITEM) {
      throw new DomainError('invalid_input', `At most ${MAX_IMAGES_PER_ITEM} screenshots per step or comment.`);
    }
    const img = storeImage(file);
    const id = insert(
      'INSERT INTO reply_images (task_id, step_id, comment_id, filename, stored_name, mime, size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      task.id,
      stepId,
      commentId,
      img.filename,
      img.stored,
      img.mime,
      img.size,
      now(),
    );
    emit(task);
    return one<ReplyImage>('SELECT * FROM reply_images WHERE id = ?', id)!;
  }

  function getReplyImage(id: number): ReplyImage & { path: string } {
    const img = one<ReplyImage>('SELECT * FROM reply_images WHERE id = ?', id);
    if (!img) throw new DomainError('not_found', `Screenshot ${id} not found.`);
    return { ...img, path: resolve(uploadsDir, img.stored_name) };
  }

  function deleteReplyImage(id: number): void {
    const img = getReplyImage(id);
    if (img.sent_message_id) throw new DomainError('invalid_state', 'This screenshot was already sent and can no longer be removed.');
    run('DELETE FROM reply_images WHERE id = ?', id);
    removeFile(img.stored_name);
    emit(getTask(img.task_id));
  }

  function addComment(taskId: number, body: string): Comment {
    const task = getTask(taskId);
    requireStatus(
      task,
      [...WORKING, 'waiting_for_me', 'needs_review'],
      'Comments can be written while Claude plans or builds a task, or while a plan or a result waits for your review',
    );
    const text = requireText(body, 'Comment');
    const id = insert('INSERT INTO comments (task_id, body, created_at) VALUES (?, ?, ?)', taskId, text, now());
    emit(task);
    return one<Comment>('SELECT * FROM comments WHERE id = ?', id)!;
  }

  function draftComment(id: number): Comment {
    const c = one<Comment>('SELECT * FROM comments WHERE id = ?', id);
    if (!c) throw new DomainError('not_found', `Comment ${id} not found.`);
    if (c.sent_message_id) throw new DomainError('invalid_state', 'This comment was already sent and can no longer be changed.');
    return c;
  }

  function updateComment(id: number, body: string): Comment {
    const c = draftComment(id);
    run('UPDATE comments SET body = ? WHERE id = ?', requireText(body, 'Comment'), id);
    emit(getTask(c.task_id));
    return one<Comment>('SELECT * FROM comments WHERE id = ?', id)!;
  }

  function deleteComment(id: number): void {
    const c = draftComment(id);
    const images = all<ReplyImage>('SELECT * FROM reply_images WHERE comment_id = ?', id);
    run('DELETE FROM comments WHERE id = ?', id);
    for (const img of images) removeFile(img.stored_name);
    emit(getTask(c.task_id));
  }

  // ---------- the outbox: what goes back to Claude ----------
  interface Built extends Preview {
    task: Task;
    revision: RevisionDetail | undefined;
    commentIds: number[];
    /** The test round this message sends, frozen on send. */
    stepIds: number[];
    /** Screenshots on those steps and comments, frozen on send. */
    imageIds: number[];
  }

  function build(taskId: number, kind: MessageKind): Built {
    const task = getTask(taskId);
    const revisions = revisionsOf(taskId);
    const latest = revisions.at(-1);
    const comments = all<Comment>('SELECT * FROM comments WHERE task_id = ? AND sent_message_id IS NULL ORDER BY id', taskId);
    const images = all<ReplyImage>('SELECT * FROM reply_images WHERE task_id = ? AND sent_message_id IS NULL ORDER BY id', taskId);
    const imagesOf = (pick: (i: ReplyImage) => boolean) => images.filter(pick);
    /** The round of steps with the user's results and screenshots, as the message shows it. */
    const roundOf = (steps: TestStep[]): NonNullable<MessageParts['tests']> => {
      const results = new Map(stepsOf(taskId).map((s) => [s.id, s.result]));
      return {
        round: steps[0].round,
        steps: steps.map((s) => {
          const r = results.get(s.id) ?? null;
          const shots = imagesOf((i) => i.step_id === s.id);
          return { idx: s.idx, action: s.action, expected: s.expected, outcome: r?.outcome ?? null, note: r?.note ?? '', images: shots.map(imageRef) };
        }),
      };
    };
    const blockers: string[] = [];
    let qa: QA[] = [];
    let revision: RevisionDetail | undefined;
    let tests: MessageParts['tests'];
    let stepIds: number[] = [];

    if (kind === 'revise' || kind === 'accept') {
      revision = revisions.find((r) => r.state === 'open');
      if (task.status !== 'waiting_for_me' || !revision) {
        blockers.push('There is no plan waiting for your review.');
      } else {
        qa = revision.questions.map((q) => ({ idx: q.idx, text: q.text, answer: q.answer?.text.trim() ? q.answer.text : null }));
        if (kind === 'revise' && !comments.length && !qa.some((q) => q.answer)) {
          blockers.push('Add a comment or answer a question so Claude knows what to change.');
        }
        if (kind === 'accept') {
          const missing = qa.filter((q) => !q.answer).map((q) => `Q${q.idx}`);
          if (missing.length) blockers.push(`Answer every question before accepting (${missing.join(', ')} unanswered).`);
        }
      }
    } else if (kind === 'note') {
      if (!WORKING.includes(task.status)) {
        blockers.push('A message can be sent while Claude is planning or building this task.');
      } else if (!comments.length) {
        blockers.push('Write a message first.');
      }
    } else if (CHECK_KINDS.includes(kind)) {
      // The user asks Claude to check their results; the task stays with the user.
      const steps = task.status === 'needs_review' ? currentSteps(taskId) : [];
      if (task.status !== 'needs_review') {
        blockers.push('Claude can check your results once it has handed in its work.');
      } else {
        if (pendingCheck(taskId)) blockers.push("Claude hasn't answered your last check yet.");
        if (steps.length) {
          tests = roundOf(steps);
          stepIds = steps.map((s) => s.id);
          if (tests.steps.some((s) => s.outcome === 'fail')) {
            blockers.push("A step doesn't work. Use Send results to Claude so it can plan a fix.");
          } else if (tests.steps.some((s) => !s.outcome)) {
            // Sending freezes the whole round, so an unmarked step could never be tested in the app.
            blockers.push("Mark every step (Works, Doesn't work or Skip) before asking Claude to check.");
          }
        } else if (!comments.length) {
          blockers.push('Add a comment for Claude to check. You can attach screenshots to it.');
        }
      }
    } else {
      revision = latest;
      const steps = task.status === 'needs_review' ? currentSteps(taskId) : [];
      if (task.status !== 'needs_review') {
        blockers.push('Changes can be requested once Claude submits its work for review.');
      } else if (steps.length) {
        tests = roundOf(steps);
        stepIds = steps.map((s) => s.id);
        // A failure, a skip, a note or a screenshot is something Claude should hear about.
        const worthSending = tests.steps.some((s) => s.outcome === 'fail' || s.outcome === 'skip' || s.note.trim() || s.images.length);
        if (!comments.length && !worthSending) {
          blockers.push(
            tests.steps.every((s) => s.outcome === 'pass')
              ? 'Everything passed. Mark it done, or add a comment if Claude should do something next.'
              : 'Mark the steps you tested, or add a comment describing what needs to change.',
          );
        }
      } else if (!comments.length) {
        blockers.push('Add a comment describing what needs to change.');
      }
    }

    const commentParts = comments.map((c) => ({ text: c.body, images: imagesOf((i) => i.comment_id === c.id).map(imageRef) }));
    const sendable = new Set([...stepIds.map((id) => `s${id}`), ...comments.map((c) => `c${c.id}`)]);
    const imageIds = images.filter((i) => sendable.has(i.step_id ? `s${i.step_id}` : `c${i.comment_id}`)).map((i) => i.id);
    const body =
      blockers.length && !revision && !tests
        ? ''
        : renderMessage(kind, { revisionNumber: revision?.number ?? null, qa, comments: commentParts, tests });
    return { kind, body, hash: hashText(body), blockers, task, revision, commentIds: comments.map((c) => c.id), stepIds, imageIds };
  }

  function previewMessage(taskId: number, kind: MessageKind): Preview {
    const { body, hash, blockers } = build(taskId, kind);
    return { kind, body, hash, blockers };
  }

  /**
   * opts.autoDone (accept only): the user's "Claude may mark it done when it finishes" tick. Undefined
   * leaves the setting as it is. It isn't part of the message text: it can change later, so Claude
   * reads it from the brief and get_task.
   */
  function sendMessage(taskId: number, kind: MessageKind, hash: string, opts: { autoDone?: boolean } = {}): Message {
    const b = build(taskId, kind);
    if (b.blockers.length) throw new DomainError('invalid_state', b.blockers.join(' '));
    if (b.hash !== hash) {
      throw new DomainError('conflict', 'The message changed since you previewed it. Review the updated text and send again.');
    }
    const message = tx(() => {
      const id = insert(
        'INSERT INTO messages (task_id, revision_id, kind, body, created_at) VALUES (?, ?, ?, ?, ?)',
        taskId,
        b.revision?.id ?? null,
        kind,
        b.body,
        now(),
      );
      for (const cid of b.commentIds) run('UPDATE comments SET sent_message_id = ? WHERE id = ?', id, cid);
      for (const sid of b.stepIds) run('UPDATE test_steps SET sent_message_id = ? WHERE id = ?', id, sid);
      for (const iid of b.imageIds) run('UPDATE reply_images SET sent_message_id = ? WHERE id = ?', id, iid);
      if (kind === 'revise' || kind === 'accept') {
        for (const q of b.revision!.questions) {
          if (q.answer?.text.trim()) run('UPDATE answers SET sent_message_id = ? WHERE question_id = ?', id, q.id);
        }
      }
      if (kind === 'revise') {
        run("UPDATE revisions SET state = 'changes_requested' WHERE id = ?", b.revision!.id);
        setStatus(b.task, 'planning');
      } else if (kind === 'accept') {
        run("UPDATE revisions SET state = 'superseded' WHERE task_id = ? AND state = 'accepted'", taskId);
        run("UPDATE revisions SET state = 'accepted' WHERE id = ?", b.revision!.id);
        setStatus(b.task, 'plan_accepted');
        if (opts.autoDone !== undefined) writeAutoDone(taskId, opts.autoDone);
      } else if (kind === 'review_changes') {
        setStatus(b.task, 'planning');
      }
      if (!CHECK_KINDS.includes(kind)) handIns.interrupt(taskId);
      return one<Message>('SELECT * FROM messages WHERE id = ?', id)!;
    });
    emit(b.task);
    return message;
  }

  function writeAutoDone(taskId: number, on: boolean): void {
    if (on) {
      run('INSERT INTO task_auto_done (task_id, set_at, used_at) VALUES (?, ?, NULL) ON CONFLICT(task_id) DO NOTHING', taskId, now());
    } else {
      run('DELETE FROM task_auto_done WHERE task_id = ?', taskId);
    }
  }

  /** The user's "Claude may mark it done when it finishes", from the task page. */
  function setAutoDone(taskId: number, on: boolean): TaskDetail['auto_done'] {
    const task = getTask(taskId);
    if (task.status !== 'plan_accepted' && task.status !== 'in_progress') {
      throw new DomainError('invalid_state', 'Claude may mark it done can be changed after you accept the plan and before Claude finishes.');
    }
    writeAutoDone(taskId, on);
    emit(task);
    return autoDoneOf(taskId);
  }

  /**
   * The user has seen Claude's notes on the task, up to this one (a progress id), on its page. The
   * page says which, so a note that arrives while it loads isn't counted as seen.
   */
  function seeNotes(taskId: number, upTo: unknown): void {
    const task = getTask(taskId);
    if (typeof upTo !== 'number' || !Number.isInteger(upTo) || upTo < 1) {
      throw new DomainError('invalid_input', 'note_id must be the number of a note.');
    }
    const last = one<{ id: number | null }>("SELECT MAX(id) AS id FROM progress WHERE task_id = ? AND kind = 'task_note'", taskId)!.id ?? 0;
    const seen = Math.min(upTo, last);
    if (seen <= notesSeen(taskId)) return;
    run(
      `INSERT INTO task_notes_seen (task_id, note_id, seen_at) VALUES (?, ?, ?)
       ON CONFLICT(task_id) DO UPDATE SET note_id = excluded.note_id, seen_at = excluded.seen_at`,
      taskId,
      seen,
      now(),
    );
    emit(task, undefined, true);
  }

  function markDone(taskId: number): Task {
    const task = getTask(taskId);
    requireStatus(task, ['needs_review'], 'A task can be marked done after Claude submits it for review');
    setStatus(task, 'done');
    emit(task);
    return getTask(taskId);
  }

  /** What keeps an agent from closing the task, though the user asked it to: on its page they would be asked first, or refused. */
  function leftToUser(task: Task, finished: boolean): string | null {
    const { id, status } = task;
    if (status === 'done' || status === 'closed') return `It is ${status} already.`;
    if (one("SELECT 1 AS x FROM task_runtime WHERE task_id = ? AND state = 'running'", id)) return 'An agent is working on it. Stop it first.';
    const unsent = unsentOf({
      task,
      tests: stepsOf(id),
      comments: all<Comment>('SELECT * FROM comments WHERE task_id = ?', id),
      reply_images: all<ReplyImage>('SELECT * FROM reply_images WHERE task_id = ?', id),
    });
    if (unsent) return `${unsent.words}.`;
    return finished && status === 'needs_review' && pendingCheck(id) ? "Claude hasn't answered your last check yet." : null;
  }

  /**
   * The user asked an agent in a chat to close tasks. One that waits for their review and is finished
   * is done; any other is closed. Each can be reopened. What is left to the user holds up no other.
   */
  function closeAsked(raw: unknown): ClosedTask[] {
    const refuse = (message: string) => {
      throw new DomainError('invalid_input', message);
    };
    if (!Array.isArray(raw) || !raw.length || raw.length > CLOSE_MAX) return refuse(`Name 1 to ${CLOSE_MAX} tasks.`);
    const asked = new Map<number, ToClose>();
    for (const t of raw as Partial<ToClose>[]) {
      if (typeof t?.id !== 'number' || !Number.isInteger(t.id) || t.id < 1) return refuse('Each task needs its number.');
      if (typeof t.finished !== 'boolean') return refuse(`Task ${t.id}: say whether it is finished.`);
      const why = typeof t.why === 'string' ? t.why.trim() : '';
      if (!why || why.length > 2000) return refuse(`Task ${t.id}: say why, in at most 2000 characters.`);
      if (!asked.has(t.id)) asked.set(t.id, { id: t.id, finished: t.finished, why });
    }
    return [...asked.values()].map(({ id, finished, why }): ClosedTask => {
      const out: ClosedTask = { id, title: '', project: '', why, status: null, refused: null, waiting: [] };
      try {
        const task = getTask(id);
        visibleToClaude(task);
        out.title = task.title;
        out.project = one<Project>('SELECT * FROM projects WHERE id = ?', task.project_id)!.name;
        out.refused = leftToUser(task, finished);
        if (out.refused) return out;
        const done = finished && task.status === 'needs_review';
        // They asked for it, and the chat shows it: this is no news. A note before it may be.
        const last = one<{ id: number | null }>("SELECT MAX(id) AS id FROM progress WHERE task_id = ? AND kind = 'task_note'", id)!.id ?? 0;
        const note = insert("INSERT INTO progress (task_id, kind, text, created_at) VALUES (?, 'task_note', ?, ?)", id, `Claude ${done ? 'marked this done' : 'closed this'} in a chat, because you asked it to: ${why}`, now());
        if (last <= notesSeen(id)) seeNotes(id, note);
        if (done) markDone(id);
        else closeTask(id, why);
        out.status = done ? 'done' : 'closed';
        if (!done) out.waiting = all<{ id: number }>(`SELECT t.id FROM task_waits_for w JOIN tasks t ON t.id = w.task_id WHERE w.other_id = ? AND t.status IN (${HOLDABLE.map((s) => `'${s}'`).join(', ')}) ORDER BY t.id`, id).map((t) => t.id);
      } catch (e) {
        if (!(e instanceof DomainError)) throw e;
        out.refused = e.message;
      }
      return out;
    });
  }

  // ---------- views ----------
  /** The rows of the user's lists: each task with its project's name and what the lists show about it. */
  function summaries(where: string, ...params: SQLInputValue[]): TaskSummary[] {
    const rows = all<
      Omit<TaskSummary, 'tags' | 'checking' | 'new_note' | 'hold' | 'execution' | 'runtime'> & {
        has_runtime: number;
        exec_profile: AgentProfile | null;
        exec_model: AgentModel | null;
        exec_effort: EffortLevel | null;
        tags: string | null;
        checking: number;
        new_note: number;
        unread_notes: number;
        hold_day: string | null;
        hold_waits: string | null;
      }
    >(
      `SELECT t.*, p.name AS project,
        (SELECT COUNT(*) FROM revisions r WHERE r.task_id = t.id) AS revision_count,
        (SELECT COUNT(*) FROM attachments a WHERE a.task_id = t.id) AS attachment_count,
        (SELECT COUNT(*) FROM messages m WHERE m.task_id = t.id AND m.delivered_at IS NULL) AS unread_by_claude,
        (SELECT COUNT(*) FROM messages m WHERE m.task_id = t.id AND m.kind = 'note' AND m.delivered_at IS NULL) AS unread_notes,
        g.branch AS branch, g.pr_url AS pr_url,
        EXISTS(SELECT 1 FROM tasks_by_claude c WHERE c.task_id = t.id) AS by_claude,
        (SELECT GROUP_CONCAT(tg.tag) FROM task_tags tg WHERE tg.task_id = t.id) AS tags,
        (SELECT COUNT(*) FROM test_steps s WHERE s.task_id = t.id AND s.sent_message_id IS NULL
           AND s.round = (SELECT MAX(round) FROM test_steps s2 WHERE s2.task_id = t.id)) AS test_step_count,
        (t.status = 'needs_review' AND ${PENDING_CHECK_SQL}) AS checking,
        CASE WHEN t.status = 'in_progress' THEN (SELECT h.next FROM hand_ins h WHERE h.task_id = t.id AND h.next != 'over' ORDER BY h.id DESC LIMIT 1) END AS part,
        COALESCE((SELECT pr.priority FROM task_priority pr WHERE pr.task_id = t.id), 'normal') AS priority,
        x.agent_profile AS exec_profile, x.model AS exec_model, x.effort_level AS exec_effort,
        EXISTS(SELECT 1 FROM task_runtime rt WHERE rt.task_id = t.id) AS has_runtime,
        EXISTS(SELECT 1 FROM progress n WHERE n.task_id = t.id AND n.kind = 'task_note'
          AND n.id > COALESCE((SELECT ns.note_id FROM task_notes_seen ns WHERE ns.task_id = t.id), 0)) AS new_note,
        (SELECT nb.day FROM task_not_before nb WHERE nb.task_id = t.id) AS hold_day,
        (SELECT GROUP_CONCAT(w.other_id) FROM task_waits_for w JOIN tasks o ON o.id = w.other_id
           WHERE w.task_id = t.id AND o.status != 'done') AS hold_waits
       FROM tasks t JOIN projects p ON p.id = t.project_id LEFT JOIN task_git g ON g.task_id = t.id
         LEFT JOIN task_execution_config x ON x.task_id = t.id
       WHERE ${where} ORDER BY t.id DESC`,
      ...params,
    );
    const day = today();
    return rows.map(({ hold_day, hold_waits, unread_notes, exec_profile, exec_model, exec_effort, has_runtime, ...r }) => {
      const set = r.tags ? r.tags.split(',') : [];
      // Only what still blocks, and only while the task hasn't started.
      const not_before = hold_day && day < hold_day ? hold_day : null;
      const waits_for = hold_waits ? hold_waits.split(',').map(Number).sort((a, b) => a - b) : [];
      const hold = HOLDABLE.includes(r.status) && (not_before || waits_for.length) ? { not_before, waits_for } : null;
      // The acceptance of a plan on hold is read with the brief, when the hold is over: until then only what the user wrote since counts.
      const unread_by_claude = r.status === 'plan_accepted' && hold ? unread_notes : r.unread_by_claude;
      const execution = { agent_profile: exec_profile, model: exec_model, effort_level: exec_effort };
      const runtime = has_runtime ? runtimeOf(r.id) : null;
      return { ...r, unread_by_claude, tags: TAGS.filter((t) => set.includes(t)), checking: !!r.checking, new_note: !!r.new_note, hold, execution, runtime };
    });
  }

  function listTasks(project: string): TaskSummary[] {
    return summaries('t.project_id = ?', getProject(project).id);
  }

  /** The inbox: every task that waits for the user, in all projects. The same rule as a project's `needs_you`. */
  function needsYou(): TaskSummary[] {
    return summaries(`t.status IN ('waiting_for_me', 'needs_review') AND NOT ${PENDING_CHECK_SQL}`);
  }

  /**
   * Everything Claude reads about a task. Images: the screenshots of the newest message first, then
   * the task's own images, then older screenshots, so the inline cap keeps the freshest feedback.
   */
  /** A task's detail as Claude may see it: without the user's unsent drafts that wait for it. */
  function forClaude(detail: TaskDetail): TaskDetail {
    return { ...detail, blocks: detail.blocks.filter((b) => isVisibleToClaude(getTask(b.id))) };
  }

  function claudeView(taskId: number): ClaudeView {
    const detail = forClaude(getTaskDetail(taskId));
    const sent = detail.reply_images.filter((i) => i.sent_message_id !== null);
    const newestMessage = Math.max(0, ...sent.map((i) => i.sent_message_id!));
    const newest = sent.filter((i) => i.sent_message_id === newestMessage);
    const older = sent.filter((i) => i.sent_message_id !== newestMessage).reverse();
    const ordered = [...newest, ...older];
    const text = renderClaudeView(detail, attachmentPath, nextStep(detail.task, true), ordered);
    const img = (a: { filename: string; mime: string; stored_name: string }, label: string) => ({
      filename: a.filename,
      mime: a.mime,
      path: attachmentPath(a),
      label,
    });
    const shot = (i: ReplyImage) => img(i, replyImageLabel(detail, i));
    return {
      text,
      images: [...newest.map(shot), ...detail.attachments.map((a) => img(a, `Task image: ${a.filename}`)), ...older.map(shot)],
    };
  }

  // ---------- Claude actions (MCP) ----------
  /**
   * Claude sees tasks the user sent at least once and the ones it filed itself, never the user's own
   * drafts. `released` stays 1 after a claim, so a task the user never sent is still hidden once closed.
   */
  function isVisibleToClaude(task: Task): boolean {
    return !!task.released || filedByClaude(task.id);
  }

  function visibleToClaude(task: Task): void {
    if (!isVisibleToClaude(task)) {
      throw new DomainError('invalid_state', `Task ${task.id} has not been released to Claude yet.`);
    }
  }

  /** Every Claude action that does work refuses a closed task with this. */
  function notClosed(task: Task): void {
    if (task.status !== 'closed') return;
    const reason = one<{ reason: string }>('SELECT reason FROM task_closed WHERE task_id = ?', task.id)?.reason;
    throw new DomainError(
      'invalid_state',
      `The user closed task ${task.id}${reason ? ` (${reason})` : ''}. Stop working on it and don't change anything for it.`,
    );
  }

  function claudeListTasks(project: string, status?: Status): ActionItem[] {
    const p = getProject(project);
    const rows = status
      ? all<Task>('SELECT * FROM tasks WHERE project_id = ? AND status = ? ORDER BY id', p.id, status)
      : all<Task>('SELECT * FROM tasks WHERE project_id = ? ORDER BY id', p.id);
    return rows.filter(isVisibleToClaude).map(actionItem);
  }

  /**
   * Tasks in short, for looking only: it writes nothing, emits nothing and leaves the user's messages unread.
   * With numbers: those tasks, and a line for each one it cannot show. Without: every task Claude can see that
   * is not done or closed, or the ones with `status`.
   */
  function claudePeekTasks(project: string, opts: { taskIds?: number[]; status?: Status } = {}, nowMs = Date.now()): string {
    const p = getProject(project);
    const notShown: string[] = [];
    let tasks: Task[] = [];
    let total = 0;
    if (opts.taskIds?.length) {
      const ids = [...new Set(opts.taskIds)];
      if (ids.length > MAX_PEEK) throw new DomainError('invalid_input', `At most ${MAX_PEEK} task numbers at once.`);
      for (const id of ids) {
        const t = one<Task>('SELECT * FROM tasks WHERE id = ?', id);
        if (!t) notShown.push(`- #${id}: no such task.`);
        else if (t.project_id !== p.id) notShown.push(`- #${id}: in another project.`);
        else if (!isVisibleToClaude(t)) notShown.push(`- #${id}: not released to you.`);
        else if (opts.status && t.status !== opts.status) notShown.push(`- #${id}: its status is ${t.status}, not ${opts.status}.`);
        else tasks.push(t);
      }
      total = tasks.length;
    } else {
      const rows = opts.status
        ? all<Task>('SELECT * FROM tasks WHERE project_id = ? AND status = ? ORDER BY id', p.id, opts.status)
        : all<Task>("SELECT * FROM tasks WHERE project_id = ? AND status NOT IN ('done', 'closed') ORDER BY id", p.id);
      const visible = rows.filter(isVisibleToClaude);
      total = visible.length;
      tasks = visible.slice(0, MAX_PEEK);
    }
    const parts: string[] = [];
    if (!tasks.length) {
      parts.push('No tasks.');
    } else {
      const n = tasks.length;
      parts.push(
        total > n
          ? `${n} of ${total} tasks in project "${p.name}" (the first ${n} by number; pass task_ids or a status to see the others):`
          : `${n} task${n === 1 ? '' : 's'} in project "${p.name}":`,
      );
      for (const t of tasks) {
        // An accepted plan's acceptance comes with the brief: only what the user wrote since is unread.
        const unread = t.status === 'plan_accepted' ? unreadNotes(t.id) : unreadCount(t.id);
        parts.push(renderPeek(forClaude(getTaskDetail(t.id)), nextStep(t), unread, nowMs));
      }
    }
    if (notShown.length) parts.push(`Not shown:\n${notShown.join('\n')}`);
    return parts.join('\n\n');
  }

  /** A task as Claude's lists show it. */
  function actionItem(t: Task): ActionItem {
    return {
      task_id: t.id,
      title: t.title,
      kind: t.kind,
      tags: tagsOf(t.id),
      priority: priorityOf(t.id),
      status: t.status,
      next_step: nextStep(t),
      hold: activeHold(t),
    };
  }

  function claudeGetTask(taskId: number): ClaudeView {
    const task = getTask(taskId);
    visibleToClaude(task);
    const view = claudeView(taskId);
    const marked = run('UPDATE messages SET delivered_at = ? WHERE task_id = ? AND delivered_at IS NULL', now(), taskId);
    if (Number(marked.changes) > 0) emit(task);
    return view;
  }

  /** The user's messages Claude has not read yet, oldest first; they are marked read. */
  function claudeReadMessages(taskId: number): Message[] {
    const task = getTask(taskId);
    visibleToClaude(task);
    const unread = all<Message>('SELECT * FROM messages WHERE task_id = ? AND delivered_at IS NULL ORDER BY id', taskId);
    if (!unread.length) return [];
    run('UPDATE messages SET delivered_at = ? WHERE task_id = ? AND delivered_at IS NULL', now(), taskId);
    emit(task);
    return unread.map((m) => one<Message>('SELECT * FROM messages WHERE id = ?', m.id)!);
  }

  /**
   * Files a draft that waits for the user: Claude can read it but not claim it until the user sends it.
   * With test steps it is a test for the user instead: it goes straight to them (needs_review), tagged qa.
   */
  function claudeCreateTask(input: {
    project: string;
    kind: Kind;
    title: string;
    body?: string;
    tags?: Tag[];
    priority?: Priority;
    testSteps?: TestStepInput[];
  }): Task {
    const steps = hasSteps(input.testSteps) ? normalizeSteps(input.testSteps) : null;
    const baseTags = input.tags === undefined ? [] : normalizeTags(input.tags);
    const tags = steps ? normalizeTags([...baseTags, 'qa']) : baseTags;
    const task = tx(() => {
      const created = createTask({
        project: input.project,
        kind: input.kind,
        title: input.title,
        body: input.body,
        tags,
        priority: input.priority,
        released: false,
      });
      run('INSERT INTO tasks_by_claude (task_id, created_at) VALUES (?, ?)', created.id, now());
      if (steps) {
        addRound(created.id, steps);
        setStatus(created, 'needs_review');
      }
      return getTask(created.id);
    });
    emit(task);
    return task;
  }

  /** Claude labels a task it can see (never the user's own unsent drafts). */
  function claudeSetTags(taskId: number, raw: unknown): Tag[] {
    visibleToClaude(getTask(taskId));
    return setTags(taskId, raw);
  }

  /** Claude re-prioritizes a task it can see (never the user's own unsent drafts), in any status. */
  function claudeSetPriority(taskId: number, raw: unknown): Priority {
    visibleToClaude(getTask(taskId));
    return setPriority(taskId, raw);
  }

  /** Claude's hold on a task it can see; every task it is to wait for must be one Claude can see too. */
  function claudeSetHold(taskId: number, raw: unknown): { hold: Hold | null; removed: string | null } {
    const task = getTask(taskId);
    visibleToClaude(task);
    return writeHold(task, raw, true);
  }

  /**
   * Claude's note on a task it can see, in any status: it changes no status and no plan, and marks
   * none of the user's messages read. The user sees it on the task's page and as a mark on its row.
   */
  function claudeAddNote(taskId: number, note: string): Progress {
    const task = getTask(taskId);
    visibleToClaude(task);
    const text = requireText(note, 'Note');
    if (text.length > MAX_NOTE) throw new DomainError('invalid_input', `The note must be at most ${MAX_NOTE} characters.`);
    const id = insert("INSERT INTO progress (task_id, kind, text, created_at) VALUES (?, 'task_note', ?, ?)", taskId, text, now());
    emit(task);
    return one<Progress>('SELECT * FROM progress WHERE id = ?', id)!;
  }

  function claimTask(taskId: number): Task {
    const task = getTask(taskId);
    visibleToClaude(task);
    notClosed(task);
    if (task.status === 'draft' && !task.released) {
      throw new DomainError('invalid_state', `Task ${task.id} has not been released to Claude yet.`);
    }
    const r = run(
      "UPDATE tasks SET status = 'planning', updated_at = ? WHERE id = ? AND status = 'draft' AND released = 1",
      now(),
      taskId,
    );
    if (Number(r.changes) !== 1) {
      throw new DomainError('invalid_state', `Task ${taskId} is not a queued draft (status "${task.status}"); it may already be claimed.`);
    }
    const updated = getTask(taskId);
    emit(updated);
    return updated;
  }

  function submitPlan(taskId: number, input: { plan: string; questions?: QuestionInput[]; changes?: string; buildWith?: Builder; buildWithWhy?: string }): Revision {
    const task = getTask(taskId);
    visibleToClaude(task);
    notClosed(task);
    if (task.status === 'waiting_for_me') {
      throw new DomainError(
        'invalid_state',
        `Task ${taskId} has a plan waiting for the user. Do not change it; work on another task until the user replies.`,
      );
    }
    requireStatus(task, ['planning', 'plan_accepted', 'in_progress'], 'Plans can be submitted for claimed tasks only');
    if (unreadCount(taskId) > 0) {
      throw new DomainError('invalid_state', `The user sent feedback on task ${taskId} that you have not read. Call get_task first.`);
    }
    const plan = requireText(input.plan, 'Plan');
    const questions = (input.questions ?? []).map((q, i) => ({
      text: requireText(q.text, `Question ${i + 1}`),
      options: (q.options ?? []).map((o) => o.trim()).filter(Boolean),
      recommendation: q.recommendation?.trim() || null,
    }));
    const prev = one<{ n: number | null }>('SELECT MAX(number) AS n FROM revisions WHERE task_id = ?', taskId)!.n ?? 0;
    const changes = input.changes?.trim() || null;
    if (prev > 0 && !changes) {
      throw new DomainError('invalid_input', `Describe what changed since revision ${prev} in \`changes\`.`);
    }
    const builder = oneOf(input.buildWith, BUILDERS, 'build_with must be claude or antigravity.');
    const why = input.buildWithWhy?.trim().slice(0, 1000) ?? '';
    if (builder === ANTIGRAVITY && !why) throw new DomainError('invalid_input', 'Say in build_with_why why Antigravity should build it.');
    // Question numbers continue across revisions, so "Q3" always means one question.
    const firstIdx = lastQuestionNumber(taskId) + 1;
    const revision = tx(() => {
      run("UPDATE revisions SET state = 'superseded' WHERE task_id = ? AND state = 'open'", taskId);
      const id = insert(
        'INSERT INTO revisions (task_id, number, plan, changes, state, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        taskId,
        prev + 1,
        plan,
        changes,
        'open',
        now(),
      );
      questions.forEach((q, i) =>
        insert(
          'INSERT INTO questions (revision_id, idx, text, options, recommendation) VALUES (?, ?, ?, ?, ?)',
          id,
          firstIdx + i,
          q.text,
          q.options.length ? JSON.stringify(q.options) : null,
          q.recommendation,
        ),
      );
      if (builder) insert('INSERT INTO plan_builders (revision_id, builder, why) VALUES (?, ?, ?)', id, builder, why);
      handIns.replanned(taskId);
      setStatus(task, 'waiting_for_me');
      return one<Revision>('SELECT * FROM revisions WHERE id = ?', id)!;
    });
    emit(task);
    return revision;
  }

  function startImplementation(taskId: number, git?: GitInput): string {
    const task = getTask(taskId);
    visibleToClaude(task);
    notClosed(task);
    if (task.status === 'waiting_for_me') {
      throw new DomainError('invalid_state', `The plan for task ${taskId} is waiting for the user's review and answers. You cannot start yet; work on another task.`);
    }
    requireStatus(task, ['plan_accepted', 'in_progress'], 'Implementation can only start after the user accepts the plan');
    // A hold stops the start, not the re-reading of the brief of a task already being built.
    const held = task.status === 'plan_accepted' ? activeHold(task) : null;
    if (held) {
      throw new DomainError(
        'invalid_state',
        `Task ${taskId} is on hold: ${held}. Don't start it yet; work on another task. wait_for_activity hands it to you when the hold is over.`,
      );
    }
    const detail = getTaskDetail(taskId);
    const accepted = detail.revisions.filter((r) => r.state === 'accepted').at(-1);
    if (!accepted) throw new DomainError('invalid_state', `Task ${taskId} has no accepted plan.`);
    const unanswered = accepted.questions.filter((q) => !q.answer?.sent_message_id);
    if (unanswered.length) {
      throw new DomainError('invalid_state', `Accepted plan has unanswered questions (${unanswered.map((q) => `Q${q.idx}`).join(', ')}).`);
    }
    const acceptMessage = detail.messages.filter((m) => m.kind === 'accept' && m.revision_id === accepted.id).at(-1);
    const g = normalizeGit(git);
    tx(() => {
      saveGit(taskId, g);
      // The brief carries the acceptance message verbatim, so Claude has now read it.
      run('UPDATE messages SET delivered_at = ? WHERE task_id = ? AND delivered_at IS NULL', now(), taskId);
      if (task.status === 'plan_accepted') {
        setStatus(task, 'in_progress');
        // Building has started: the hold has done its work, and a later plan doesn't inherit it.
        clearHold(taskId);
      }
    });
    emit(task);
    return renderBrief({ ...detail, git: gitOf(taskId) }, accepted, acceptMessage, deliveringRun(taskId) ? 'runner' : 'agent');
  }

  function reportProgress(taskId: number, note: string, git?: GitInput): Progress {
    const task = getTask(taskId);
    visibleToClaude(task);
    notClosed(task);
    requireStatus(task, ['in_progress'], 'Progress can be reported while implementing');
    const text = requireText(note, 'Note');
    const g = normalizeGit(git);
    const id = tx(() => {
      saveGit(taskId, g);
      return insert("INSERT INTO progress (task_id, kind, text, created_at) VALUES (?, 'note', ?, ?)", taskId, text, now());
    });
    emit(task);
    return one<Progress>('SELECT * FROM progress WHERE id = ?', id)!;
  }

  function submitForReview(taskId: number, summary: string, git?: GitInput, testSteps?: TestStepInput[]): Task {
    const task = getTask(taskId);
    visibleToClaude(task);
    notClosed(task);
    requireStatus(task, ['in_progress'], 'Only tasks in progress can be submitted for review');
    if (unreadCount(taskId) > 0) {
      throw new DomainError('invalid_state', `The user sent you a message on task ${taskId} that you have not read. Call get_task first.`);
    }
    const text = requireText(summary, 'Summary');
    const g = normalizeGit(git);
    const steps = hasSteps(testSteps) ? normalizeSteps(testSteps) : [];
    // One that is open is answered by another, whoever hands it in: nothing gets past the check. "Me by hand" ends them.
    const before = handIns.open(taskId);
    const by = buildingRun(taskId) ?? (before && { runner_id: null, agent_profile: null, session_id: null });
    tx(() => {
      saveGit(taskId, g);
      if (by) handedIn(taskId, by, text, steps);
      else inOwnersHands(task, text, steps, true);
    });
    emit(task);
    return getTask(taskId);
  }

  /** Keeps what a run handed in: it waits for the runner's check now. */
  function handedIn(taskId: number, by: { runner_id: string | null; agent_profile: string | null; session_id: string | null }, summary: string, steps: TestStepInput[]): void {
    const deliver = handIns.open(taskId)?.deliver ?? (by.runner_id ? deliveryBy(by.runner_id, projectNameOfTask(taskId)!) : null);
    const accepted = one<{ id: number }>("SELECT id FROM revisions WHERE task_id = ? AND state = 'accepted' ORDER BY number DESC LIMIT 1", taskId);
    handIns.create({ taskId, revisionId: accepted?.id ?? 0, deliver, builder: by.agent_profile, sessionId: by.session_id, branch: gitOf(taskId)?.branch ?? null, summary, steps });
  }

  // ---------- builds by an agent without Plan desk's tools ----------
  /** The step that waits, when it is the one the runner names and Antigravity's to do. */
  function antigravitysStep(taskId: number, runnerId: string, key: string): Task {
    const task = getTask(taskId);
    if (!runnerById(runnerId)) throw new DomainError('invalid_state', NO_HELLO);
    if (stepOf(task)?.key !== key || !isAntigravitys(taskId, key)) throw new DomainError('invalid_state', `Task ${taskId} does not wait for that step any more.`);
    return task;
  }

  /** The user's pictures, by the names their files have here. */
  const picturesOf = (taskId: number) => claudeView(taskId).images.slice(0, 20).map((i) => ({ name: basename(i.path), label: i.label, path: i.path }));

  function builderPrompt(taskId: number): string {
    const detail = getTaskDetail(taskId);
    const accepted = detail.revisions.filter((r) => r.state === 'accepted').at(-1)!;
    const acceptMessage = detail.messages.filter((m) => m.kind === 'accept' && m.revision_id === accepted.id).at(-1);
    const h = handIns.open(taskId);
    return renderBuilderPrompt({ detail, accepted, acceptMessage, handIn: h?.next === 'fix' ? h : null, pictures: picturesOf(taskId) });
  }

  /**
   * The runner starts such an agent: the task is being built from now on, and what the owner wrote is
   * read. Gives the whole prompt, and the step's name as it is after that.
   */
  function beginBuild(taskId: number, raw: unknown): { key: string; prompt: string; pictures: string[] } {
    const { runner_id, key, branch, worktree_path } = (isRecord(raw) ? raw : {}) as Record<string, string | undefined>;
    antigravitysStep(taskId, String(runner_id), String(key));
    const prompt = builderPrompt(taskId);
    startImplementation(taskId, { branch, worktree_path });
    return { key: stepOf(getTask(taskId))!.key, prompt, pictures: picturesOf(taskId).map((p) => p.name) };
  }

  /** What came of it. */
  function built(taskId: number, raw: unknown): HandIn {
    const r = normalizeBuilt(raw);
    const task = antigravitysStep(taskId, r.runner_id, r.key);
    const by = { runner_id: r.runner_id, agent_profile: ANTIGRAVITY, session_id: r.session_id };
    tx(() => {
      if (r.result === 'done') {
        saveGit(taskId, r.git);
        handedIn(taskId, by, r.summary, r.steps);
      } else {
        handedIn(taskId, by, '', []);
        handIns.gaveUp(taskId, r.reason);
      }
    });
    emit(task);
    return handIns.open(taskId)!;
  }

  /** The run that works on the task now, when its runner delivers what is handed in. Also when that runner has gone quiet meanwhile: the work waits for it. */
  function deliveringRun(taskId: number): Run | null {
    const row = one<Run>("SELECT runner_id, item_key, agent_profile, session_id FROM task_runtime WHERE task_id = ? AND state = 'running'", taskId);
    return row && runnerById(row.runner_id)?.can.includes('deliver') ? row : null;
  }

  /** That one, when it is not the reviewer's: what is handed in meanwhile is not theirs. */
  function buildingRun(taskId: number): Run | null {
    const by = deliveringRun(taskId);
    return by?.item_key?.startsWith('review:') ? null : by;
  }

  const deliveryBy = (runnerId: string, project: string): Delivery | null => runnerById(runnerId)?.projects.find((p) => p.name === project)?.deliver ?? null;

  /** The build is finished: the owner tests it. `mayFinish`: it is done at once when they allowed that. */
  function inOwnersHands(task: Task, summary: string, steps: TestStepInput[], mayFinish: boolean): void {
    // Not when there is something for them to test, or a comment they were writing to Claude (they
    // should see the work first).
    const unsentComments = one<{ n: number }>('SELECT COUNT(*) AS n FROM comments WHERE task_id = ? AND sent_message_id IS NULL', task.id)!.n;
    const t = now();
    if (steps.length) addRound(task.id, steps);
    insert("INSERT INTO progress (task_id, kind, text, created_at) VALUES (?, 'review_summary', ?, ?)", task.id, summary, t);
    if (mayFinish && !!autoDoneOf(task.id) && !steps.length && unsentComments === 0) {
      run('UPDATE task_auto_done SET used_at = ? WHERE task_id = ?', t, task.id);
      setStatus(task, 'done');
    } else {
      setStatus(task, 'needs_review');
    }
  }

  /** A hand-in is over, one way or the other, and the owner has the task. `undelivered`: why its work is on this Mac only. */
  function giveToOwner(task: Task, h: HandIn, o: { undelivered?: string } = {}): void {
    const undelivered = o.undelivered ?? null;
    handIns.given(h.id, { undelivered });
    const { mark } = handIns.get(h.id)!;
    // They may have it already: what is delivered then is what they asked to have tried again.
    if (task.status === 'in_progress') inOwnersHands(task, h.summary, h.test_steps, undelivered === null && mark !== 'not_reviewed' && mark !== 'not_independent');
  }

  /** What a runner says became of the step that a hand-in waited for. */
  function handInResult(taskId: number, handInId: number, raw: unknown): HandIn {
    const task = getTask(taskId);
    const r = normalizeResult(raw);
    if (!runnerById(String((raw as { runner_id?: unknown }).runner_id))) throw new DomainError('invalid_state', NO_HELLO);
    const h = handIns.get(handInId);
    if (!h || h.task_id !== taskId) throw new DomainError('not_found', `Task ${taskId} has no such hand-in.`);
    const allowed: Record<HandInResult['result'], NextStep[]> = {
      verified: ['verify'],
      changed: ['review', 'deliver'],
      refused: ['verify', 'deliver'],
      conflict: ['verify', 'deliver'],
      delivered: ['deliver'],
      undelivered: ['verify', 'deliver'],
      reviewed: ['review'],
      unreviewed: ['review'],
    };
    if (!allowed[r.result].includes(h.next)) throw new DomainError('invalid_state', `Hand-in ${h.number} of task ${taskId} does not wait for that any more.`);
    if (r.result === 'reviewed' && r.commit !== h.commit_sha) throw new DomainError('invalid_state', `The review is of another commit than hand-in ${h.number} of task ${taskId}.`);
    // Brought up to date by the runner, and not delivered after all.
    const moved = (r.result === 'refused' || r.result === 'conflict' || r.result === 'undelivered') && h.next === 'deliver' ? (r.commit ?? null) : null;
    const git = moved ? normalizeGit({ commit_sha: moved }) : r.result === 'verified' ? normalizeGit({ branch: r.branch, commit_sha: r.commit }) : r.result === 'delivered' ? normalizeGit({ ...(r.pr_url !== null && { pr_url: r.pr_url }), commit_sha: r.commit }) : {};
    if (r.result === 'delivered' && r.pr_url !== null && !git.pr_url) throw new DomainError('invalid_input', 'pr_url must say where the pull request is.');
    tx(() => {
      saveGit(taskId, git);
      if (moved) handIns.set(h.id, { commit_sha: moved, rebased: 1 });
      switch (r.result) {
        case 'verified':
          handIns.set(h.id, { commit_sha: r.commit, base_sha: r.base, branch: git.branch ?? null, tests: r.tests, verified_at: new Date(clock()).toISOString(), refusal: null });
          moveOn(task, handIns.get(h.id)!);
          break;
        case 'delivered':
          // Said to change nothing, so nobody was asked to read it; and there are commits after all.
          if (r.pr_url !== null && h.mark === null && h.base_sha === h.commit_sha && reviewerOf(taskId)?.on) markUnreviewed(h, 'It had no commits when it was checked, and has some now.');
          handIns.set(h.id, { commit_sha: r.commit, tests: r.tests, rebased: r.rebased || h.rebased ? 1 : 0 });
          giveToOwner(task, h);
          break;
        case 'undelivered':
          giveToOwner(task, h, { undelivered: r.reason });
          break;
        case 'reviewed':
          handIns.reviewed(h, r);
          if (r.ok) goOn(task, h);
          break;
        case 'changed':
          // The review was of other commits. The owner who has it already does not wait for a second one.
          if (h.mark === 'reviewed') {
            if (task.status === 'in_progress') handIns.unreview(h.id);
            else markUnreviewed(h, 'Commits were added after the review.');
          }
          handIns.set(h.id, { next: 'verify' });
          break;
        case 'unreviewed':
          markUnreviewed(h, r.reason);
          goOn(task, h);
          break;
        default:
          // With the owner already, or with nobody left to put it right: the reason is theirs to read.
          if (task.status !== 'in_progress' || !handIns.sendBack(h, r.result, r.reason)) giveToOwner(task, h, { undelivered: r.reason });
      }
    });
    emit(task);
    return handIns.get(h.id)!;
  }

  /** A checked hand-in is reviewed next, unless it is the orchestrator's own, the owner has it already, or there is nothing to read. */
  function moveOn(task: Task, h: HandIn): void {
    if (h.by_orchestrator) handIns.set(h.id, { mark: 'not_independent' });
    else if (h.mark === null && task.status === 'in_progress' && h.base_sha !== h.commit_sha && reviewerOf(task.id)?.on) return handIns.set(h.id, { next: 'review' });
    goOn(task, h);
  }

  /** Then it goes to GitHub, where the project works with pull requests, or to the owner. */
  function goOn(task: Task, h: HandIn): void {
    if (h.deliver === 'pr') handIns.set(h.id, { next: 'deliver' });
    else giveToOwner(task, h, h.deliver === 'branch' ? {} : { undelivered: `The runner does not serve ${projectNameOfTask(task.id)} any more, so it did not push this.` });
  }

  /** The owner's "Try again" on work that could not be delivered. */
  function deliverAgain(taskId: number): HandIn {
    const task = getTask(taskId);
    const h = handIns.newest(taskId);
    if (!h || h.next !== 'over' || h.undelivered === null || (task.status !== 'needs_review' && task.status !== 'done')) {
      throw new DomainError('invalid_state', `Nothing of task ${taskId} waits to be delivered.`);
    }
    if (executionOf(taskId).agent_profile === 'manual') throw new DomainError('invalid_state', 'The task is set to run by hand. Set "Run by" to a runner profile first.');
    handIns.set(h.id, { next: h.commit_sha ? 'deliver' : 'verify', ended_at: null });
    emit(task);
    return handIns.get(h.id)!;
  }

  /**
   * Claude's answer to the user's check request. With ok on a check_done (the user ticked "Claude may
   * mark it done"), the task is done; otherwise it stays with the user.
   */
  function finishCheck(taskId: number, ok: boolean, note: string): { task: Task; markedDone: boolean } {
    const task = getTask(taskId);
    visibleToClaude(task);
    notClosed(task);
    requireStatus(task, ['needs_review'], 'A check can be answered only while the task waits for the user');
    const check = pendingCheck(taskId);
    if (!check) throw new DomainError('invalid_state', `There is no check request waiting on task ${taskId}.`);
    if (!check.delivered_at) {
      throw new DomainError('invalid_state', `Call get_task first: it shows the user's results and screenshots for task ${taskId}.`);
    }
    const text = requireText(note, 'Note');
    const markedDone = ok && check.kind === 'check_done';
    tx(() => {
      run(
        'INSERT INTO check_answers (message_id, task_id, ok, note, marked_done, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        check.id,
        taskId,
        ok ? 1 : 0,
        text,
        markedDone ? 1 : 0,
        now(),
      );
      if (markedDone) setStatus(task, 'done');
    });
    emit(task);
    return { task: getTask(taskId), markedDone };
  }

  // ---------- runners ----------
  type RunnerRow = { id: string; info: string; last_seen_at: string };

  function readRunner(row: RunnerRow): RunnerInfo {
    // `can` is not in what an older runner's last hello left here.
    const { stopping, can = [], review = null, antigravity = null, ...info } = JSON.parse(row.info) as StoredRunner;
    return { id: row.id, ...info, can, review, antigravity, last_seen_at: row.last_seen_at, connected: !stopping && clock() - Date.parse(row.last_seen_at) < RUNNER_QUIET_MS };
  }

  function runnerById(id: string): RunnerInfo | null {
    const row = one<RunnerRow>('SELECT * FROM runners WHERE id = ?', id);
    return row ? readRunner(row) : null;
  }

  /**
   * The runner of a project: a connected one that serves it (the lowest id, should two serve it, so
   * that only one of them gets its tasks), else the one that served it last. Null when none ever did.
   */
  function runnerOf(project: string): RunnerInfo | null {
    const serving = all<RunnerRow>('SELECT * FROM runners ORDER BY id')
      .map(readRunner)
      .filter((r) => r.projects.some((p) => p.name === project));
    return serving.find((r) => r.connected) ?? serving.sort((a, b) => b.last_seen_at.localeCompare(a.last_seen_at))[0] ?? null;
  }

  /** The connected runner that takes a project's tasks; null when there is none. */
  function activeRunner(project: string): RunnerInfo | null {
    const r = runnerOf(project);
    return r?.connected ? r : null;
  }

  /** The pages of these projects show the runner: tell them it changed. */
  function tellProjects(names: string[]): void {
    for (const name of new Set(names)) {
      const p = one<{ id: number }>('SELECT id FROM projects WHERE name = ?', name);
      if (p) emit(null, p.id);
    }
  }

  // A runner that dies says nothing. Each hello sets a timer for the moment it would count as gone,
  // so the pages (and a session waiting in wait_for_activity) hear of it without asking.
  const quiet = new Map<string, ReturnType<typeof setTimeout>>();
  function watchRunner(id: string, on: boolean): void {
    clearTimeout(quiet.get(id));
    quiet.delete(id);
    if (!on) return;
    const timer = setTimeout(() => {
      quiet.delete(id);
      try {
        const r = runnerById(id);
        if (r && !r.connected) tellProjects(r.projects.map((p) => p.name));
      } catch {
        // The database was closed meanwhile (a test's server stopped): nobody is left to tell.
      }
    }, RUNNER_QUIET_MS + 1000);
    timer.unref?.();
    quiet.set(id, timer);
  }

  /** A runner says it is there, which projects it serves and how it is doing. Also its heartbeat. */
  function runnerHello(raw: unknown): RunnerInfo {
    const h = normalizeHello(raw);
    const before = one<RunnerRow>('SELECT * FROM runners WHERE id = ?', h.id);
    const was = before ? readRunner(before) : null;
    for (const p of h.info.projects) registerProject(p.name);
    const info = JSON.stringify(h.info);
    run(
      'INSERT INTO runners (id, info, last_seen_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET info = excluded.info, last_seen_at = excluded.last_seen_at',
      h.id,
      info,
      new Date(clock()).toISOString(),
    );
    // It has just started, so nothing of its runs now. Back inside the 90 seconds (launchd restarts it at once),
    // the runs it left as running when it stopped without a word would read as running again.
    if (h.starting) {
      const cut = all<{ task_id: number }>("SELECT task_id FROM task_runtime WHERE runner_id = ? AND state = 'running'", h.id);
      if (cut.length) {
        run("UPDATE task_runtime SET state = 'stopped', detail = ?, updated_at = ? WHERE runner_id = ? AND state = 'running'", RUNNER_RESTARTED, new Date(clock()).toISOString(), h.id);
        for (const { task_id } of cut) {
          const task = one<Task>('SELECT * FROM tasks WHERE id = ?', task_id);
          if (task) emit(task);
        }
      }
    }
    const is = runnerById(h.id)!;
    // A heartbeat that says nothing new is not news. What the runner says, or its coming back, is.
    if (!before || before.info !== info || was!.connected !== is.connected) {
      tellProjects([...(was?.projects ?? []), ...is.projects].map((p) => p.name));
    }
    watchRunner(h.id, is.connected);
    return is;
  }

  type RuntimeRow = Omit<Runtime, 'host'> & { task_id: number };

  /** What a runner last reported about a task. A run of a runner that is gone is no longer running. */
  function runtimeOf(taskId: number): Runtime | null {
    const row = one<RuntimeRow>('SELECT * FROM task_runtime WHERE task_id = ?', taskId);
    if (!row) return null;
    const runner = runnerById(row.runner_id);
    return {
      runner_id: row.runner_id,
      host: runner?.host ?? '',
      execution_location: row.execution_location,
      agent_profile: row.agent_profile,
      session_id: row.session_id,
      cloud_session_url: row.cloud_session_url,
      state: row.state === 'running' && !runner?.connected ? 'stopped' : row.state,
      item_key: row.item_key,
      attempts: row.attempts,
      detail: row.detail,
      started_at: row.started_at,
      updated_at: row.updated_at,
    };
  }

  /** Whose session a step is part of. A review's is nobody's: the next one starts anew. */
  function roleOf(taskId: number, key: string | null): 'work' | 'finish' | null {
    if (key?.startsWith('review:')) return null;
    return key?.startsWith('finish:') || handIns.isFinishing(taskId) ? 'finish' : 'work';
  }

  /** The runtime as the next run of a step needs it: with the session that this step goes on in, and its account. */
  function runtimeFor(taskId: number, key: string): Runtime | null {
    const runtime = sessionFor(taskId, key);
    // Claude cannot go on in a session of Antigravity's, nor the other way round, and what one of them failed at the other has not tried.
    const foreign = !!runtime?.agent_profile && (runtime.agent_profile === ANTIGRAVITY) !== isAntigravitys(taskId, key);
    return foreign ? { ...runtime!, state: 'stopped', agent_profile: null, session_id: null, attempts: 0, detail: '' } : runtime;
  }

  function sessionFor(taskId: number, key: string): Runtime | null {
    const runtime = runtimeOf(taskId);
    const role = roleOf(taskId, key);
    // A task from before sessions were kept apart has only the one of its last run.
    if (!runtime || (role === 'work' && !one('SELECT 1 AS x FROM task_sessions WHERE task_id = ?', taskId))) return runtime;
    const mine = role && one<{ agent_profile: string | null; session_id: string | null }>('SELECT agent_profile, session_id FROM task_sessions WHERE task_id = ? AND role = ?', taskId, role);
    return { ...runtime, agent_profile: mine ? mine.agent_profile : null, session_id: mine ? mine.session_id : null };
  }

  /** Who runs a step: the task's own setting; for a review, and for what the orchestrator finishes, the reviewer; for a fix, whoever built it. */
  function executionFor(taskId: number, key: string): RunnerItem['execution'] {
    const own = executionOf(taskId);
    if (own.agent_profile === 'manual') return own;
    const reviewer = reviewerOf(taskId);
    if (reviewer && (key.startsWith('review:') || roleOf(taskId, key) === 'finish')) return { agent_profile: reviewer.profile as AgentProfile | null, model: reviewer.model, effort_level: reviewer.effort };
    if (isAntigravitys(taskId, key)) return { agent_profile: ANTIGRAVITY, model: buildsOf(taskId).model, effort_level: null };
    if (key.startsWith('fix:') && !own.agent_profile) {
      const builder = handIns.open(taskId)?.builder ?? null;
      return { ...own, agent_profile: builder === ANTIGRAVITY ? null : (builder as AgentProfile | null) };
    }
    return own;
  }

  function setRuntime(taskId: number, raw: unknown): Runtime {
    const task = getTask(taskId);
    const r = normalizeRuntime(raw);
    if (!runnerById(r.runner_id)) throw new DomainError('invalid_state', NO_HELLO);
    const role = roleOf(taskId, r.item_key);
    if (role) {
      run(
        `INSERT INTO task_sessions (task_id, role, agent_profile, session_id) VALUES (?, ?, ?, ?)
         ON CONFLICT(task_id, role) DO UPDATE SET agent_profile = excluded.agent_profile, session_id = excluded.session_id`,
        taskId,
        role,
        r.agent_profile,
        r.session_id,
      );
    }
    run(
      `INSERT INTO task_runtime (task_id, runner_id, execution_location, agent_profile, session_id, state, item_key, attempts, detail, started_at, updated_at)
       VALUES (?, ?, 'local_mac', ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(task_id) DO UPDATE SET runner_id = excluded.runner_id, execution_location = excluded.execution_location,
         agent_profile = excluded.agent_profile, session_id = excluded.session_id, state = excluded.state, item_key = excluded.item_key,
         attempts = excluded.attempts, detail = excluded.detail, started_at = excluded.started_at, updated_at = excluded.updated_at`,
      taskId,
      r.runner_id,
      r.agent_profile,
      r.session_id,
      r.state,
      r.item_key,
      r.attempts,
      r.detail,
      r.started_at,
      new Date(clock()).toISOString(),
    );
    emit(task);
    return runtimeOf(taskId)!;
  }

  /** The user's "try again" after the runner gave up: the step's attempts start over. The session is kept. */
  function retryRuntime(taskId: number): Runtime {
    const task = getTask(taskId);
    const row = one<{ state: RuntimeState }>('SELECT state FROM task_runtime WHERE task_id = ?', taskId);
    if (row?.state !== 'gave_up') throw new DomainError('invalid_state', 'The runner has not given up on this task.');
    run("UPDATE task_runtime SET state = 'stopped', attempts = 0, detail = '', updated_at = ? WHERE task_id = ?", new Date(clock()).toISOString(), taskId);
    emit(task);
    return runtimeOf(taskId)!;
  }

  // ---------- the order of work ----------
  /** The newest message Claude has not read (of the user's notes only, when asked); 0 when none. */
  function newestUnread(taskId: number, notesOnly = false): number {
    return (
      one<{ id: number | null }>(
        `SELECT MAX(id) AS id FROM messages WHERE task_id = ? AND delivered_at IS NULL${notesOnly ? " AND kind = 'note'" : ''}`,
        taskId,
      )!.id ?? 0
    );
  }

  /**
   * The step of a task that waits for Claude, named so that a later look can tell whether it is
   * still the same step (see RunnerItem.key), with its place in the order of work. Null when nothing
   * in the task waits for Claude.
   */
  function stepOf(t: Task): { key: string; rank: number } | null {
    const accepted = () =>
      one<{ id: number }>("SELECT id FROM revisions WHERE task_id = ? AND state = 'accepted' ORDER BY number DESC LIMIT 1", t.id)?.id ?? 0;
    let key: string | null = null;
    const handedIn = handIns.open(t.id);
    const itsStep = handedIn && `${handedIn.next}:${handedIn.id}`;
    if (t.status === 'draft') key = t.released ? 'claim' : null;
    else if (t.status === 'planning') {
      key =
        unreadCount(t.id) > 0
          ? `msg:${newestUnread(t.id)}`
          : `plan:${one<{ c: number }>('SELECT COUNT(*) AS c FROM revisions WHERE task_id = ?', t.id)!.c}`;
    }
    // An accepted plan on hold is not handed out, except to read a message the user sent on it.
    // The acceptance itself is unread until the brief carries it, so only a later message counts.
    else if (t.status === 'plan_accepted') key = !activeHold(t) ? `start:${accepted()}` : unreadNotes(t.id) > 0 ? `msg:${newestUnread(t.id, true)}` : null;
    else if (t.status === 'in_progress') key = unreadCount(t.id) > 0 ? `msg:${newestUnread(t.id)}` : (itsStep ?? `build:${accepted()}`);
    else if (t.status === 'needs_review') {
      const check = pendingCheck(t.id);
      key = check ? `check:${check.id}` : itsStep;
    }
    // The owner had it tried again after they marked it done.
    else if (t.status === 'done') key = itsStep;
    return key ? { key, rank: STAGE[key.split(':')[0]] } : null;
  }

  function inOrderOfWork<T extends ActionItem>(ranked: { rank: number; item: T }[]): T[] {
    return ranked
      .sort(
        (a, b) =>
          a.rank - b.rank || PRIORITY_RANK[a.item.priority] - PRIORITY_RANK[b.item.priority] || a.item.task_id - b.item.task_id,
      )
      .map((r) => r.item);
  }

  /**
   * With a runner on the project: is the task the runner's, or a session's that the user started by
   * hand? The runner's are the queued drafts, the tasks a runner has run before, and the tasks the
   * user picked a runner profile for. "manual" keeps a task for a session by hand.
   */
  function isRunners(t: Task): boolean {
    const profile = executionOf(t.id).agent_profile;
    if (profile === 'manual') return false;
    return (t.status === 'draft' && !!t.released) || profile !== null || builderChoiceOf(t.id).builder === ANTIGRAVITY || !!one('SELECT 1 AS x FROM task_runtime WHERE task_id = ?', t.id);
  }

  /** What a session started by hand should work on. A connected runner's tasks are left to the runner. */
  function actionable(project: string): ActionItem[] {
    const p = getProject(project);
    const runner = activeRunner(project);
    const ranked: { rank: number; item: ActionItem }[] = [];
    for (const t of all<Task>('SELECT * FROM tasks WHERE project_id = ? ORDER BY id', p.id)) {
      const step = stepOf(t);
      // What a runner's agent handed in waits for the runner, also while that is away.
      if (step && !isHandInStep(step.key) && !(runner && isRunners(t))) ranked.push({ rank: step.rank, item: actionItem(t) });
    }
    return inOrderOfWork(ranked);
  }

  function reviewPrompt(taskId: number): string {
    const detail = getTaskDetail(taskId);
    const accepted = detail.revisions.filter((r) => r.state === 'accepted').at(-1)!;
    const acceptMessage = detail.messages.filter((m) => m.kind === 'accept' && m.revision_id === accepted.id).at(-1);
    return renderReviewPrompt(detail, accepted, acceptMessage, handIns.open(taskId)!);
  }

  /** An older runner does not know the steps of a hand-in. */
  const knows = (runner: RunnerInfo, key: string): boolean => !isHandInStep(key) || runner.can.includes(key.startsWith('review:') ? 'review' : 'deliver');

  function runnerItem(t: Task, key: string, project: string, deliver: Delivery, handsIn: RunnerItem['hands_in']): RunnerItem {
    const item = actionItem(t);
    return {
      ...item,
      project,
      key,
      execution: executionFor(t.id, key),
      runtime: runtimeFor(t.id, key),
      deliver,
      git: gitOf(t.id),
      waits_for_prs: all<{ task_id: number; pr_url: string }>(
        'SELECT w.other_id AS task_id, g.pr_url FROM task_waits_for w JOIN task_git g ON g.task_id = w.other_id WHERE w.task_id = ? AND g.pr_url IS NOT NULL ORDER BY w.other_id',
        t.id,
      ).map((w) => ({ task_id: w.task_id, pr_url: w.pr_url })),
      undelivered_waits: all<{ id: number }>('SELECT other_id AS id FROM task_waits_for WHERE task_id = ? ORDER BY other_id', t.id)
        .map((w) => w.id)
        .filter(handIns.isUndelivered),
      hands_in: handsIn,
      hand_in: isHandInStep(key) ? handIns.open(t.id) : null,
      prompt: isChore(key) ? '' : key.startsWith('review:') ? reviewPrompt(t.id) : isAntigravitys(t.id, key) ? builderPrompt(t.id) : renderRunnerPrompt({ project, taskId: t.id, title: t.title, status: t.status, nextStep: item.next_step, deliver, handsIn, handIn: isHandInStep(key) ? handIns.open(t.id) : null, asksWhoBuilds: (t.status === 'draft' || t.status === 'planning') && !!runnerOf(project)?.antigravity }),
    };
  }

  /**
   * A runner's work: one item for each step that waits for an agent, in every project it serves, in
   * the order of work. And, for the tasks it says it has worktrees for, where each one stands, so it
   * can tidy up (a task that is gone, or of a project it no longer serves, is left out).
   */
  function runnerQueue(runnerId: string, have: number[] = []): { items: RunnerItem[]; tasks: { id: number; status: Status; pr_url: string | null; undelivered: boolean; by_hand: boolean }[] } {
    const runner = runnerById(runnerId);
    if (!runner) throw new DomainError('invalid_state', NO_HELLO);
    const ranked: { rank: number; item: RunnerItem }[] = [];
    const served: number[] = [];
    for (const { name, deliver } of runner.projects) {
      const p = one<Project>('SELECT * FROM projects WHERE name = ?', name);
      if (!p) continue;
      served.push(p.id);
      if (activeRunner(name)?.id !== runner.id) continue;
      for (const t of all<Task>('SELECT * FROM tasks WHERE project_id = ? ORDER BY id', p.id)) {
        const step = stepOf(t);
        if (step && isRunners(t) && knows(runner, step.key)) ranked.push({ rank: step.rank, item: runnerItem(t, step.key, name, deliver, handsInOf(runner)) });
      }
    }
    const ids = [...new Set(have.filter((n) => Number.isInteger(n) && n > 0))].slice(0, 500);
    const tasks =
      ids.length && served.length
        ? all<{ id: number; status: Status; pr_url: string | null }>(
            `SELECT t.id, t.status, g.pr_url FROM tasks t LEFT JOIN task_git g ON g.task_id = t.id
             WHERE t.id IN (${ids.map(() => '?').join(', ')}) AND t.project_id IN (${served.map(() => '?').join(', ')}) ORDER BY t.id`,
            ...ids,
            ...served,
          ).map((r) => ({ id: r.id, status: r.status, pr_url: r.pr_url, undelivered: handIns.isUndelivered(r.id), by_hand: executionOf(r.id).agent_profile === 'manual' }))
        : [];
    return { items: inOrderOfWork(ranked), tasks };
  }

  /** The text the runner would pass to an agent for the task now, with the step's key; or why there is none. */
  function runnerPrompt(taskId: number): { text: string; key: string } | { text: null; reason: string } {
    const t = getTask(taskId);
    const project = projectNameOfTask(taskId)!;
    const runner = activeRunner(project);
    if (!runner) return { text: null, reason: 'No runner is connected for this project.' };
    if (executionOf(taskId).agent_profile === 'manual') return { text: null, reason: 'This task is set to run by hand.' };
    const step = stepOf(t);
    if (!step) return { text: null, reason: 'The runner starts no agent for this task now: nothing in it waits for Claude.' };
    if (!isRunners(t)) {
      return { text: null, reason: 'A session by hand started this task. Set "Run by" to a runner profile to hand it to the runner.' };
    }
    if (step.key.startsWith('verify:')) return { text: null, reason: 'The runner checks what was handed in. It starts no agent for that.' };
    if (step.key.startsWith('deliver:')) return { text: null, reason: 'The runner pushes the work and opens the pull request. It starts no agent for that.' };
    const deliver = runner.projects.find((p) => p.name === project)!.deliver;
    return { text: runnerItem(t, step.key, project, deliver, handsInOf(runner)).prompt, key: step.key };
  }

  /** Who does what comes after the commit. */
  const handsInOf = (runner: RunnerInfo): RunnerItem['hands_in'] => (runner.can.includes('deliver') ? 'runner' : 'agent');

  /** Accepted plans that a hold keeps Claude from starting, so it can say what it is waiting for. */
  function onHold(project: string): ActionItem[] {
    const p = getProject(project);
    return all<Task>("SELECT * FROM tasks WHERE project_id = ? AND status = 'plan_accepted' ORDER BY id", p.id)
      .map(actionItem)
      .filter((i) => i.hold);
  }

  async function waitForActivity(project: string, timeoutMs: number, signal?: AbortSignal): Promise<ActionItem[]> {
    const p = getProject(project);
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const items = actionable(project);
      if (items.length) return items;
      const remaining = deadline - Date.now();
      if (remaining <= 0 || signal?.aborted) return [];
      await new Promise<void>((done) => {
        const finish = () => {
          clearTimeout(timer);
          events.off('change', onChange);
          signal?.removeEventListener('abort', finish);
          done();
        };
        const onChange = (e: ChangeEvent) => {
          if (e.projectId === p.id) finish();
        };
        const timer = setTimeout(finish, remaining);
        events.on('change', onChange);
        signal?.addEventListener('abort', finish, { once: true });
      });
    }
  }

  return {
    events,
    // projects
    registerProject,
    listProjects,
    projectDeletion,
    deleteProject,
    projectNameOfTask,
    // user
    createTask,
    updateTask,
    setTags,
    setReleased,
    releaseMany,
    closeTask,
    reopenTask,
    deleteTask,
    addAttachment,
    deleteAttachment,
    getAttachment,
    saveAnswer,
    addComment,
    updateComment,
    deleteComment,
    saveTestResult,
    addReplyImage,
    getReplyImage,
    deleteReplyImage,
    previewMessage,
    sendMessage,
    markDone,
    setAutoDone,
    setPriority,
    setExecution,
    retryRuntime,
    deliverAgain,
    showNow,
    lateReviews,
    toldOfLate: handIns.toldOfLate,
    setReview,
    setBuilder,
    beginBuild,
    built,
    picturesOf,
    handInResult,
    runnerPrompt,
    closeAsked,
    setHold,
    seeNotes,
    relatedTasks,
    listTasks,
    needsYou,
    getTaskDetail,
    claudeView,
    // claude
    claudeListTasks,
    claudeGetTask,
    claudePeekTasks,
    claudeReadMessages,
    claudeCreateTask,
    claudeSetTags,
    claudeSetPriority,
    claudeAddNote,
    claudeSetHold,
    claimTask,
    submitPlan,
    startImplementation,
    reportProgress,
    submitForReview,
    finishCheck,
    actionable,
    onHold,
    waitForActivity,
    // runners
    runnerHello,
    runnerOf,
    runnerQueue,
    setRuntime,
  };
}

export type Domain = ReturnType<typeof createDomain>;
