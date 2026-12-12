// One git operation at a time per repository. Two tasks of one repository share its refs and
// objects, and the gate (another process) fetches too, so the lock is a file both can take.
//
// A crash must never leave a repository locked. The file holds its owner's process id and the time
// it was taken. A waiter takes it over when that process is gone, or, in case the id was given to
// another program since, when the lock is older than ten minutes: no git call of the runner's is
// allowed that long.
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

export interface LockOptions {
  /** A lock older than this is taken over whoever holds it. Default: ten minutes. */
  staleMs?: number;
  /** How long to wait for a holder that is alive before giving up. Default: fifteen minutes. */
  waitMs?: number;
  now?: () => number;
  /** Whether a process id belongs to a running process. */
  alive?: (pid: number) => boolean;
}

interface Held {
  pid: number;
  at: number;
  token: string;
}

/** A file that is not a whole lock yet (or never will be) counts as held this long after it was written. */
const HALF_WRITTEN_MS = 3000;
/** The takeover itself takes microseconds. One that began this long ago was left by a crash. */
const TAKEOVER_LEFT_MS = 5000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const code = (e: unknown) => (e as NodeJS.ErrnoException)?.code;

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // Not ours to signal, but there.
    return code(e) === 'EPERM';
  }
}

/** The lock file of a repository: one per real path, whichever way the path was written. */
export function lockPath(home: string, repoPath: string): string {
  let real = resolve(repoPath);
  try {
    real = realpathSync(real);
  } catch {
    // not there (yet): its written path names it
  }
  const name = basename(real).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 40) || 'repo';
  return join(home, 'locks', `${name}-${createHash('sha256').update(real).digest('hex').slice(0, 12)}.lock`);
}

/** Runs `fn` while holding the repository's lock. The lock is released when `fn` ends, however it ends. */
export function withRepoLock<T>(home: string, repoPath: string, fn: () => Promise<T>, opts: LockOptions = {}): Promise<T> {
  return withFileLock(lockPath(home, repoPath), repoPath, fn, opts);
}

/** The same lock for anything else two of the runner's processes must not do at once. `what` names it in the error of a waiter that gave up. */
export async function withFileLock<T>(file: string, what: string, fn: () => Promise<T>, opts: LockOptions = {}): Promise<T> {
  const { staleMs = 10 * 60_000, waitMs = 15 * 60_000, now = Date.now, alive = isAlive } = opts;
  mkdirSync(dirname(file), { recursive: true });
  const token = randomBytes(8).toString('hex');
  const mine = () => JSON.stringify({ pid: process.pid, at: now(), token } satisfies Held);

  /** The lock as it is in the file. `null`: no file. `'unreadable'`: a file that is not a lock. */
  const read = (): Held | null | 'unreadable' => {
    let raw: string;
    try {
      raw = readFileSync(file, 'utf8');
    } catch (e) {
      if (code(e) === 'ENOENT') return null;
      throw e;
    }
    try {
      const h = JSON.parse(raw) as Held;
      if (Number.isInteger(h.pid) && typeof h.at === 'number') return h;
    } catch {
      // half-written, or not ours
    }
    return 'unreadable';
  };

  const stale = (held: Held | 'unreadable'): boolean => {
    if (held === 'unreadable') {
      try {
        return now() - statSync(file).mtimeMs > HALF_WRITTEN_MS;
      } catch {
        return false;
      }
    }
    return !alive(held.pid) || now() - held.at > staleMs;
  };

  /**
   * Puts our lock in the place of a stale one. Only one waiter at a time may look and replace (the
   * `.takeover` file), and each looks again once it is its turn: so of two waiters that both saw
   * the stale lock, the second finds a fresh one and waits like everybody else.
   */
  const takeOver = (): boolean => {
    const turn = `${file}.takeover`;
    try {
      writeFileSync(turn, String(process.pid), { flag: 'wx' });
    } catch (e) {
      if (code(e) !== 'EEXIST') throw e;
      try {
        if (Date.now() - statSync(turn).mtimeMs > TAKEOVER_LEFT_MS) unlinkSync(turn);
      } catch {
        // gone already
      }
      return false;
    }
    try {
      const held = read();
      if (held === null || !stale(held)) return false;
      const tmp = `${file}.${process.pid}.${token}`;
      writeFileSync(tmp, mine());
      // A rename, so the lock file is never missing: nobody can create one in between.
      renameSync(tmp, file);
      return true;
    } finally {
      try {
        unlinkSync(turn);
      } catch {
        // taken away as left behind: nothing to do
      }
    }
  };

  const acquire = async (): Promise<void> => {
    const began = Date.now();
    for (;;) {
      try {
        writeFileSync(file, mine(), { flag: 'wx' });
        return;
      } catch (e) {
        if (code(e) !== 'EEXIST') throw e;
      }
      const held = read();
      if (held === null) continue; // released this instant
      if (stale(held) && takeOver()) return;
      if (Date.now() - began > waitMs) {
        const who = held === 'unreadable' ? 'another program' : `process ${held.pid} since ${new Date(held.at).toISOString()}`;
        throw new Error(`${what} is locked by ${who} (${file}).`);
      }
      await sleep(40 + Math.random() * 40);
    }
  };

  const release = () => {
    // Only our own: after ten minutes somebody else may hold it by now.
    const held = read();
    if (held !== null && held !== 'unreadable' && held.token === token) {
      try {
        unlinkSync(file);
      } catch {
        // gone already
      }
    }
  };

  await acquire();
  try {
    return await fn();
  } finally {
    release();
  }
}
