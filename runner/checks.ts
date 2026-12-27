// The checks before a build is handed on: it is on the task's branch and committed, it has the
// newest default branch, and its tests pass. The hook of a run asks them while the agent is there
// to put things right (gate.ts); the runner asks them itself when nothing did.
//
// They change nothing in the repository.
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { withRepoLock } from './lock.ts';
import { git, wholeRef } from './worktree.ts';

/** A check that failed: what is wrong and what to do, for the agent. */
export class Refused extends Error {}

export interface WorkToCheck {
  /** The runner's folder: the repository's lock is there. */
  home: string;
  /** The repository the worktree belongs to. */
  repo: string;
  worktree: string;
  /** The branch the runner made the worktree for. */
  branch: string;
  /** What the branch must contain: `origin/<default branch>`, or a local branch where there is no remote. */
  base: string;
  /** The repository's test command; null when it has none. */
  test: string | null;
  /** How long the tests may take, in seconds. Default: twenty minutes. */
  testTimeout?: number;
  /** What goes between `git` and its command, for a git outside the agent's session (safeGit.ts). */
  safe?: string[];
  /** Added to the environment of the tests: the guard on pushes, when the runner starts them (guard.ts). */
  env?: Record<string, string>;
  /** Ends the tests. */
  signal?: AbortSignal;
  /** More to do after a rebase, in the words of the advice. */
  afterRebase?: string;
}

export interface Checked {
  head: string;
  baseHead: string;
  tests: 'passed' | 'none';
}

export const TEST_TIMEOUT_S = 20 * 60;
const FETCH_TIMEOUT_MS = 120_000;
const LOCK_WAIT_MS = 120_000;
const OUTPUT_LINES = 40;
const OUTPUT_CHARS = 4000;
export const AGAIN = 'then call submit_for_review again';

const span = (seconds: number) => (seconds >= 120 ? `${Math.round(seconds / 60)} minutes` : `${seconds} ${seconds === 1 ? 'second' : 'seconds'}`);

function tail(output: string): string {
  const lines = output.trimEnd().split('\n').slice(-OUTPUT_LINES).join('\n');
  return lines.length > OUTPUT_CHARS ? lines.slice(-OUTPUT_CHARS) : lines;
}

/** Runs the repository's tests in the worktree. Throws `Refused` when they fail or take too long. */
export function runTests(command: string, cwd: string, limitS: number, o: { signal?: AbortSignal; env?: Record<string, string> } = {}): Promise<void> {
  const { signal } = o;
  return new Promise((done, fail) => {
    const stopped = () => new Error(`The tests (${command}) were stopped.`);
    if (signal?.aborted) return fail(stopped());
    const child = spawn('sh', ['-c', command], { cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: { ...process.env, ...o.env } });
    let output = '';
    const keep = (chunk: Buffer) => {
      output = (output + chunk.toString('utf8')).slice(-64 * 1024);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    // The command and whatever it started.
    const stop = () => {
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        // already gone
      }
    };
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      stop();
    }, limitS * 1000);
    signal?.addEventListener('abort', stop, { once: true });
    const over = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
    };
    const said = () => (output.trim() ? ` The end of their output:\n${tail(output)}` : ' They printed nothing.');
    child.on('error', (e) => {
      over();
      fail(new Refused(`The tests (${command}) could not be started: ${e.message}`));
    });
    child.on('close', (code, by) => {
      over();
      if (signal?.aborted) return fail(stopped());
      if (late) return fail(new Refused(`The tests (${command}) did not finish in ${span(limitS)} and were stopped. Make them finish, commit, ${AGAIN}.${said()}`));
      if (code === 0) return done();
      const how = code === null ? `stopped by ${by}` : `exit code ${code}`;
      fail(new Refused(`The tests fail (${command}, ${how}). Fix what fails, commit, ${AGAIN}.${said()}`));
    });
  });
}

/** The default branch as the remote has it now: asked for by name, for an agent can write what a plain fetch brings. */
export async function fetchBase(o: Pick<WorkToCheck, 'home' | 'repo' | 'worktree' | 'base' | 'safe'>): Promise<string> {
  const safe = o.safe ?? [];
  const name = o.base.replace(/^origin\//, '');
  if (name !== o.base) await withRepoLock(o.home, o.repo, () => git(o.worktree, [...safe, 'fetch', '--quiet', 'origin', `+refs/heads/${name}:refs/remotes/origin/${name}`], { timeoutMs: FETCH_TIMEOUT_MS }), { waitMs: LOCK_WAIT_MS });
  return git(o.worktree, ['rev-parse', '--verify', `${wholeRef(o.base)}^{commit}`]);
}

export const contains = (cwd: string, commit: string, ancestor: string): Promise<boolean> =>
  git(cwd, ['merge-base', '--is-ancestor', ancestor, commit]).then(
    () => true,
    () => false,
  );

/** The worktree is on the task's branch, and everything in it is committed. Throws `Refused` when not. */
export async function inOrder(o: Pick<WorkToCheck, 'worktree' | 'branch' | 'safe'>): Promise<void> {
  const tree = o.worktree;
  // First of all: is this the task's branch? Advice about another branch would be advice to hand that in.
  const on = await git(tree, ['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => null);
  if (on !== o.branch) {
    const where = on === null ? 'is on no branch' : `is on the branch "${on}"`;
    throw new Refused(`This worktree ${where}, but the task's branch is "${o.branch}". Go back to it (git switch ${o.branch}) and hand the work in from there.`);
  }

  const dirty = await git(tree, [...(o.safe ?? []), 'status', '--porcelain']);
  if (dirty) {
    const lines = dirty.split('\n');
    const shown = lines.slice(0, 20).map((l) => `  ${l}`);
    if (lines.length > 20) shown.push(`  … and ${lines.length - 20} more`);
    throw new Refused(`Not everything is committed:\n${shown.join('\n')}\nCommit what belongs to the task (and remove what does not), ${AGAIN}.`);
  }

}

export async function checkWork(o: WorkToCheck): Promise<Checked> {
  const tree = o.worktree;
  // 1. The right branch, and everything is committed.
  await inOrder(o);

  // 2. The branch has the newest default branch, as the remote has it now.
  const baseHead = await fetchBase(o);
  if (!(await contains(tree, 'HEAD', baseHead))) {
    throw new Refused(`This branch does not have the newest ${o.base}. Rebase it (git rebase ${o.base}), resolve the conflicts, run the tests${o.afterRebase ?? ''}, ${AGAIN}.`);
  }

  // 3. The tests pass, on what is said to be checked.
  const head = await git(tree, ['rev-parse', 'HEAD']);
  if (o.test) await runTests(o.test, tree, o.testTimeout ?? TEST_TIMEOUT_S, o);
  return { head, baseHead, tests: o.test ? 'passed' : 'none' };
}

/** What the hook of a run writes down when it lets a hand-in through. */
export interface Marker {
  head: string;
  branch: string;
  tests: 'passed' | 'none';
  test_command: string | null;
}

/** The newest marker among a task's runs; null when no hook let anything through. */
export function lastMarker(home: string, taskId: number): Marker | null {
  const folder = join(home, 'logs', `task-${taskId}`);
  let names: string[];
  try {
    names = readdirSync(folder).filter((f) => f.endsWith('.gate.json')).sort().reverse();
  } catch {
    return null;
  }
  for (const name of names) {
    try {
      const m = JSON.parse(readFileSync(join(folder, name), 'utf8')) as Marker;
      if (typeof m.head === 'string' && typeof m.branch === 'string') return m;
    } catch {
      // half written: the one before it
    }
  }
  return null;
}
