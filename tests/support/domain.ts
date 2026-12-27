// A domain on an empty database, with a clock the test moves and a runner that serves the project.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { openDb } from '../../server/db.ts';
import { createDomain, DomainError, type Domain } from '../../server/domain/tasks.ts';
import type { HandIn, HandInResult, ReviewProblem, RunnerItem, TestStepInput } from '../../server/domain/types.ts';

export const RUNNER = 'runner-mini-01';
export const SHA = (n: number) => String(n).padStart(40, 'a');
export const STEPS: TestStepInput[] = [{ action: 'Open it', expected: 'It is there' }];

export function helloOf(more: Record<string, unknown> = {}) {
  return {
    id: RUNNER,
    host: 'mac-mini',
    version: '0.1.0',
    projects: [{ name: 'demo', deliver: 'pr' }],
    drivers: [{ name: 'claude', ok: true, detail: '2.1.341' }],
    max_active_tasks: 2,
    running: 0,
    paused: false,
    can: ['deliver'],
    ...more,
  };
}

export function setup(hello: Record<string, unknown> | null = {}, db: DatabaseSync = openDb(':memory:')) {
  let ms = Date.parse('2026-12-27T10:00:00.000Z');
  const d = createDomain(db, { uploadsDir: mkdtempSync(join(tmpdir(), 'pm-hand-ins-')), now: () => ms });
  d.registerProject('demo');
  if (hello) d.runnerHello(helloOf(hello));
  return { d, db, tick: (seconds: number) => void (ms += seconds * 1000) };
}

export function failure(fn: () => unknown): { code?: string; message?: string } {
  try {
    fn();
  } catch (e) {
    if (e instanceof DomainError) return { code: e.code, message: e.message };
    throw e;
  }
  return {};
}

/** The task's item in the runner's queue; null when there is none. */
export const itemOf = (d: Domain, id: number): RunnerItem | null => d.runnerQueue(RUNNER).items.find((i) => i.task_id === id) ?? null;
export const keyOf = (d: Domain, id: number): string | null => itemOf(d, id)?.key ?? null;

export const accept = (d: Domain, id: number) => d.sendMessage(id, 'accept', d.previewMessage(id, 'accept').hash);
export function note(d: Domain, id: number, text: string) {
  d.addComment(id, text);
  return d.sendMessage(id, 'note', d.previewMessage(id, 'note').hash);
}

/** A task that a runner builds now. */
export function building(d: Domain, title = 'Add the export', plan = 'the plan', project = 'demo') {
  const t = d.createTask({ project, kind: 'feature', title, body: '', released: true });
  d.claimTask(t.id);
  d.submitPlan(t.id, { plan });
  accept(d, t.id);
  runs(d, t.id);
  d.startImplementation(t.id, { branch: `pm/${t.id}`, worktree_path: `/w/task-${t.id}` });
  return t.id;
}

/** The newest hand-in. */
export const last = (d: Domain, id: number): HandIn => d.getTaskDetail(id).hand_ins.at(-1)!;

/** The runner reports that it runs the task's step now. */
export function runs(d: Domain, id: number, more: Record<string, unknown> = {}) {
  const item = itemOf(d, id);
  d.setRuntime(id, { runner_id: RUNNER, state: 'running', agent_profile: 'claude', session_id: 'session-1', item_key: item?.key ?? null, attempts: 1, ...more });
}

/** The agent of a run hands the build in. */
export function handIn(d: Domain, id: number, summary = 'Added it.', steps: TestStepInput[] = STEPS): HandIn {
  d.submitForReview(id, summary, { branch: `pm/${id}` }, steps);
  return d.getTaskDetail(id).hand_ins.at(-1)!;
}

export const says = (d: Domain, id: number, result: HandInResult, handInId = d.getTaskDetail(id).hand_ins.at(-1)!.id): HandIn => d.handInResult(id, handInId, { runner_id: RUNNER, ...result });
export const verified = (d: Domain, id: number, n = 1, tests: 'passed' | 'none' = 'passed') => says(d, id, { result: 'verified', commit: SHA(n), base: SHA(0), branch: `pm/${id}`, tests });

/** A runner that reviews what is handed in, as it does from the start. */
export const REVIEWS = { can: ['deliver', 'review'], review: { on: true, profile: null, model: 'opus', effort: 'high' } };
export const PROBLEM: ReviewProblem = { file: 'src/export.ts', line: 12, what: 'It leaves out the last row.', fix: 'Go up to and with the last one.' };
const by = { profile: 'claude', model: 'opus', effort: 'high' } as const;
export const passes = (d: Domain, id: number, n = 1, note = '') => says(d, id, { result: 'reviewed', commit: SHA(n), ok: true, note, problems: [], ...by });
export const sendsBack = (d: Domain, id: number, n = 1, problems = [PROBLEM]) => says(d, id, { result: 'reviewed', commit: SHA(n), ok: false, note: '', problems, ...by });
/** The builder hands in again, checked. */
export function again(d: Domain, id: number, n: number, session = 'session-1', tests: 'passed' | 'none' = 'passed') {
  runs(d, id, { session_id: session });
  handIn(d, id, `Try ${n}.`);
  verified(d, id, n, tests);
}
