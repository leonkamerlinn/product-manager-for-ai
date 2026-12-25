// A chat's CLI process: started in the chat's copy, written to and read from a line at a time, and
// ended with whatever it started. What the lines mean is protocol.ts; what follows from them is
// chats.ts.
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { signal } from '../children.ts';

export interface CliEnd {
  code: number | null;
  signal: string | null;
  /** The last line it wrote to its error output, or why it did not start. */
  said: string;
}

export interface Cli {
  pid: number;
  write(line: string): void;
  /** Lets it end by itself: nothing more is coming. */
  finish(): void;
  /** Ends it, and what it started: politely first. */
  kill(): void;
  done: Promise<CliEnd>;
}

/** After the process ends, whatever still holds its output open gets this long. */
const OUTPUT_GRACE_MS = 2000;
const KILL_AFTER_MS = 5000;

export function startCli(o: { command: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv; onLine: (line: string) => void }): Cli {
  // Its own process group, so ending it reaches the tools it started too.
  const child = spawn(o.command, o.args, { cwd: o.cwd, env: o.env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
  let ended = false;
  let rest = '';
  let err = '';
  let kill: ReturnType<typeof setTimeout> | undefined;
  const decoder = new StringDecoder('utf8');
  child.stdout.on('data', (chunk: Buffer) => {
    if (ended) return;
    const parts = (rest + decoder.write(chunk)).split('\n');
    rest = parts.pop() ?? '';
    for (const line of parts) o.onLine(line);
  });
  child.stderr.on('data', (chunk: Buffer) => (err = (err + chunk.toString('utf8')).slice(-4000)));
  // It may be gone before it read everything: `done` says so.
  child.stdin.on('error', () => {});

  const done = new Promise<CliEnd>((resolve) => {
    const finish = (code: number | null, by: string | null, said?: string) => {
      if (ended) return;
      if (rest) o.onLine(rest);
      ended = true;
      clearTimeout(kill);
      // What it left running in the background was its own. Only the group: the number may be another process's by now.
      try {
        if (child.pid) process.kill(-child.pid, 'SIGTERM');
      } catch {
        // nothing left
      }
      resolve({ code, signal: by, said: (said ?? err.trim().split('\n').pop() ?? '').trim().slice(0, 300) });
    };
    child.on('error', (e: NodeJS.ErrnoException) => finish(null, null, e.code === 'ENOENT' ? `${o.command} is not installed or not on the PATH.` : `Could not start ${o.command}: ${e.message}`));
    child.on('close', (code, by) => finish(code, by));
    child.on('exit', (code, by) => setTimeout(() => finish(code, by), OUTPUT_GRACE_MS).unref());
  });

  return {
    pid: child.pid ?? 0,
    done,
    write(line) {
      if (!ended && child.stdin.writable) child.stdin.write(line);
    },
    finish() {
      child.stdin.end();
    },
    kill() {
      if (ended || !child.pid) return;
      const { pid } = child;
      signal(pid, 'SIGTERM');
      clearTimeout(kill);
      kill = setTimeout(() => signal(pid, 'SIGKILL'), KILL_AFTER_MS);
      kill.unref();
    },
  };
}
