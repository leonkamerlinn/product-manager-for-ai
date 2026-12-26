// The app's line to the runner: its local API (runner/local/server.ts) over the socket, what it
// tells by itself, and its own commands (sign in, add a repository, start at login).
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request, type ClientRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LocalEvent } from '../../../../runner/local/server.ts';
import { isFresh, readStatus } from '../../../../runner/status.ts';

/** `old`: it runs, and has no socket. It was started before this app came. */
export type Link = 'up' | 'down' | 'old';

/** Where the runner is on this Mac. An app started from the Finder has no PATH of the owner's. */
export interface Program {
  node: string;
  script: string;
  path: string;
}

export interface RunnerLink {
  call<T>(method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown): Promise<T>;
  /** A picture. */
  bytes(path: string): Promise<{ type: string; data: Buffer }>;
  /** Listens for as long as the app runs. */
  follow(): void;
  state(): Link;
  /** Runs one of the runner's commands to its end and gives the lines it printed. `signal` asks it to stop: it tidies up, and its last words are the error. */
  command(args: string[], o?: { signal?: AbortSignal }): Promise<string[]>;
  close(): void;
}

/** What is told to a command in a file: any length, any characters, never on a command line. */
export async function withFile<T>(text: string, use: (path: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'plandesk-'));
  try {
    const path = join(dir, 'told.txt');
    writeFileSync(path, text, { mode: 0o600 });
    return await use(path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The runner writes a line every 15 seconds: without one for this long, it is gone. */
const SILENT_MS = 40_000;

export function runnerLink(o: {
  home: string;
  program: Program | null;
  onEvent: (e: LocalEvent) => void;
  onLink: (link: Link) => void;
  retryMs?: number;
}): RunnerLink {
  const socketPath = `${o.home}/runner.sock`;
  let stream: ClientRequest | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let up = false;
  let closed = false;
  let told: Link | null = null;

  const state = (): Link => (up ? 'up' : isFresh(readStatus(o.home), Date.now()) ? 'old' : 'down');
  const tell = () => {
    const now = state();
    if (now !== told) o.onLink((told = now));
  };
  const why = () =>
    state() === 'old'
      ? 'The runner on this Mac is older than this app. Restart it: turn Start at login off and on again in Settings.'
      : 'The runner is not running. Turn on Start at login in Settings, and it runs again.';

  const ask = (method: string, path: string, body?: unknown) =>
    new Promise<{ status: number; type: string; data: Buffer }>((done, fail) => {
      const text = body === undefined ? undefined : JSON.stringify(body);
      const call = request({ socketPath, method, path, agent: false, headers: text === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) } }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => done({ status: res.statusCode ?? 0, type: res.headers['content-type'] ?? '', data: Buffer.concat(chunks) }));
        res.on('error', () => fail(new Error('The runner stopped in the middle of its answer.')));
      });
      call.on('error', () => fail(new Error(why())));
      call.end(text);
    });

  const refused = (data: Buffer): string => {
    try {
      return (JSON.parse(data.toString('utf8')) as { message?: string }).message || 'The runner refused.';
    } catch {
      return 'The runner refused.';
    }
  };

  function follow(): void {
    if (closed) return;
    let silent: ReturnType<typeof setTimeout> | undefined;
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      clearTimeout(silent);
      stream?.destroy();
      up = false;
      if (closed) return;
      tell();
      retry = setTimeout(follow, o.retryMs ?? 1000);
    };
    stream = request({ socketPath, path: '/events', agent: false }, (res) => {
      if (res.statusCode !== 200) return end();
      up = true;
      tell();
      const heard = () => {
        clearTimeout(silent);
        silent = setTimeout(end, SILENT_MS);
      };
      heard();
      let rest = '';
      res.setEncoding('utf8');
      res.on('data', (text: string) => {
        heard();
        const lines = (rest + text).split('\n');
        rest = lines.pop()!;
        for (const line of lines) if (line) o.onEvent(JSON.parse(line) as LocalEvent);
      });
      res.on('close', end);
      res.on('error', end);
    });
    stream.on('error', end);
    stream.end();
  }

  return {
    state,
    follow,
    async call<T>(method: string, path: string, body?: unknown) {
      const { status, data } = await ask(method, path, body);
      if (status !== 200) throw new Error(refused(data));
      return JSON.parse(data.toString('utf8')) as T;
    },
    async bytes(path) {
      const { status, type, data } = await ask('GET', path);
      if (status !== 200) throw new Error(refused(data));
      return { type, data };
    },
    command(args, { signal } = {}) {
      const { program } = o;
      if (!program) return Promise.reject(new Error('This app was not built with scripts/bundle.sh, so it does not know where the runner is.'));
      return new Promise((done, fail) => {
        const env = { ...process.env, PATH: program.path, PLANDESK_HOME: o.home };
        const stop = () => void child.kill('SIGTERM');
        const child = execFile(program.node, ['--disable-warning=ExperimentalWarning', program.script, ...args], { env, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
          signal?.removeEventListener('abort', stop);
          const lines = (text: string) => text.split('\n').filter((l) => l.trim());
          if (!error) return done(lines(stdout));
          if (error.code === 'ENOENT') return fail(new Error(`${program.node} could not be started. Build the app again with scripts/bundle.sh.`));
          fail(new Error(lines(stderr).at(-1) ?? lines(stdout).at(-1) ?? `The runner's command ended with code ${error.code} and said nothing.`));
        });
        if (signal?.aborted) stop();
        else signal?.addEventListener('abort', stop, { once: true });
      });
    },
    close() {
      closed = true;
      clearTimeout(retry);
      stream?.destroy();
    },
  };
}
