// A project's setup command, such as `npm ci`: run in a copy of the repository before an agent
// works there that cannot, or need not, install anything itself.
import { spawn } from 'node:child_process';

/** What it said last, when it fails: this much of it. */
const TAIL = 2000;
/** Asked to end, it has this long. */
const GRACE_MS = 5000;

/** Runs the command in `cwd`. Null when it worked; else what it said last. `signal` ends it, and whatever it started. */
export function setUp(command: string, cwd: string, o: { limitMs: number; signal?: AbortSignal; env?: Record<string, string>; graceMs?: number }): Promise<string | null> {
  return new Promise((done) => {
    if (o.signal?.aborted) return done('It was stopped.');
    const child = spawn('/bin/sh', ['-c', command], { cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: { ...process.env, ...o.env } });
    let tail = '';
    const hear = (c: Buffer) => (tail = (tail + c.toString('utf8')).slice(-TAIL));
    child.stdout.on('data', hear);
    child.stderr.on('data', hear);
    const kill = (how: NodeJS.Signals) => {
      try {
        process.kill(-child.pid!, how);
      } catch {
        // already gone
      }
    };
    let last: NodeJS.Timeout | undefined;
    const end = () => {
      kill('SIGTERM');
      last ??= setTimeout(() => kill('SIGKILL'), o.graceMs ?? GRACE_MS);
    };
    const late = setTimeout(end, o.limitMs);
    o.signal?.addEventListener('abort', end, { once: true });
    const finish = (failure: string | null) => {
      clearTimeout(late);
      clearTimeout(last);
      o.signal?.removeEventListener('abort', end);
      done(failure);
    };
    child.on('error', (e) => finish(e.message));
    child.on('close', (code, by) => finish(code === 0 ? null : tail.trim() || (by ? `stopped by ${by}` : `exit code ${code}`)));
  });
}
