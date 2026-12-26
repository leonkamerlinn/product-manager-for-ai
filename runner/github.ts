// GitHub, through the owner's own `gh`: who is signed in, what repositories there are, and a
// program that runs without ever asking anything. Plan desk reads no token: gh keeps it.
import { spawn } from 'node:child_process';
import { signal as end } from './children.ts';

export type Account = { ok: true; login: string } | { ok: false; why: 'missing' | 'signed-out' | 'unreachable'; said: string };

export interface Repository {
  /** `owner/name`, as GitHub writes it. */
  name: string;
  private: boolean;
  pushed_at: string | null;
}

/** `owner/name`: nothing a program could take for an option, and nothing that leads elsewhere. */
export const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9_-]*\/(?!\.{1,2}$)[A-Za-z0-9._-]+$/;

/** How a program that was run came to a bad end. Its message is what it said, on one line. */
export class RunError extends Error {
  /** Its exit code; null when it did not start or was ended. */
  code: number | null;
  missing: boolean;
  /** All it wrote to its error output. */
  said: string;
  constructor(message: string, o: { code?: number | null; missing?: boolean; said?: string } = {}) {
    super(message);
    this.code = o.code ?? null;
    this.missing = o.missing ?? false;
    this.said = o.said ?? '';
  }
}

const ANSWER_MS = 60_000;
const KILL_AFTER_MS = 5000;

/** Nobody is there to answer a question: whoever would ask one fails, and says so. */
const ASK_NOTHING = { GH_PROMPT_DISABLED: '1', GH_HOST: 'github.com', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1', GIT_TERMINAL_PROMPT: '0', SSH_ASKPASS_REQUIRE: 'force', SSH_ASKPASS: '/usr/bin/false', LC_ALL: 'C' };

/** The line that says what went wrong: git's own `fatal:` where there is one, else the first. */
function reason(said: string): string {
  const lines = said.split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.findLast((l) => /^(fatal|error):/i.test(l)) ?? lines[0] ?? '';
}

/**
 * Runs a program and gives what it printed. It has a process group of its own, so that ending it
 * (by `signal`, or after `timeout`) ends what it started too: gh runs git, and git runs ssh.
 */
export function run(program: string, args: string[], o: { cwd?: string; signal?: AbortSignal; timeout?: number } = {}): Promise<string> {
  return new Promise((done, fail) => {
    const child = spawn(program, args, { cwd: o.cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: { ...process.env, ...ASK_NOTHING } });
    const { pid } = child;
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on('data', (c: Buffer) => out.push(c));
    child.stderr.on('data', (c: Buffer) => err.push(c));
    let stopped: string | null = null;
    let kill: ReturnType<typeof setTimeout> | undefined;
    const stop = (why: string) => {
      if (stopped !== null || pid === undefined) return;
      stopped = why;
      end(pid, 'SIGTERM');
      kill = setTimeout(() => end(pid, 'SIGKILL'), KILL_AFTER_MS);
    };
    const onAbort = () => stop(`${program} was stopped.`);
    const late = o.timeout === undefined ? undefined : setTimeout(() => stop(`${program} took longer than ${Math.round(o.timeout! / 1000)} seconds.`), o.timeout);
    const over = () => {
      clearTimeout(late);
      clearTimeout(kill);
      o.signal?.removeEventListener('abort', onAbort);
    };
    child.on('error', (e: NodeJS.ErrnoException) => {
      over();
      fail(new RunError(e.message, { missing: e.code === 'ENOENT' }));
    });
    child.on('close', (code) => {
      over();
      const said = Buffer.concat(err).toString('utf8');
      if (stopped !== null) return fail(new RunError(stopped, { said }));
      if (code !== 0) return fail(new RunError(reason(said) || `${program} ended with ${code ?? 'a signal'}.`, { code, said }));
      done(Buffer.concat(out).toString('utf8').trim());
    });
    if (o.signal?.aborted) onAbort();
    else o.signal?.addEventListener('abort', onAbort, { once: true });
  });
}

const api = (gh: string, path: string, jq: string, more: string[] = []) => run(gh, ['api', ...more, path, '--jq', jq], { timeout: ANSWER_MS });
const lines = (text: string) => text.split('\n').filter(Boolean);

/** Who is signed in to GitHub on this Mac, or what is in the way. */
export async function account(gh = 'gh'): Promise<Account> {
  try {
    return { ok: true, login: await api(gh, 'user', '.login') };
  } catch (e) {
    const { missing, code, said, message } = e as RunError;
    if (missing) return { ok: false, why: 'missing', said: 'GitHub’s program gh is not on this Mac.' };
    // 4 is gh's own code for "sign in first". 401: GitHub took the sign-in back.
    if (code === 4 || /HTTP 401/.test(said)) return { ok: false, why: 'signed-out', said: 'gh is not signed in to GitHub.' };
    return { ok: false, why: 'unreachable', said: message };
  }
}

const SHOWN = '{name: .full_name, private, pushed_at}';

/** Every repository the owner can reach: their own, shared with them, their organizations'. The newest first. */
export async function repositories(gh = 'gh'): Promise<Repository[]> {
  const all = lines(await api(gh, 'user/repos?per_page=100&sort=pushed', `.[] | ${SHOWN}`, ['--paginate'])).map((l) => JSON.parse(l) as Repository);
  return all.sort((a, b) => (b.pushed_at ?? '').localeCompare(a.pushed_at ?? ''));
}

/** The repositories that a name may mean: `owner/name` one or none, a name alone every one that is called so. */
export async function find(name: string, gh = 'gh'): Promise<Repository[]> {
  if (REPOSITORY.test(name)) {
    try {
      return [JSON.parse(await api(gh, `repos/${name}`, SHOWN)) as Repository];
    } catch (e) {
      if (/HTTP 404/.test((e as RunError).said)) return [];
      throw e;
    }
  }
  return (await repositories(gh)).filter((r) => r.name.split('/')[1].toLowerCase() === name.toLowerCase());
}

/** Who a new repository can belong to: the account, then its organizations. */
export async function owners(gh = 'gh'): Promise<string[]> {
  const login = await api(gh, 'user', '.login');
  // Not every sign-in may read them, and the account alone is an answer.
  const teams = await api(gh, 'user/orgs?per_page=100', '.[].login', ['--paginate']).catch(() => '');
  return [login, ...lines(teams)];
}
