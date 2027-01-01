// The runner's calls to Plan desk. In local mode there is no token; in hosted mode `token`
// gives the one to send (and renews it when needed).
import type { ClosedTask, Delivery, HandIn, HandInResult, Reviewer, RunnerInfo, RunnerItem, Runtime, RuntimeState, Status, TestStepInput, ToClose } from '../server/domain/types.ts';

export type { Delivery, HandIn, HandInResult, RunnerInfo, RunnerItem, Runtime, RuntimeState };

/** Plan desk answered, and refused. `message` is what it said. */
export class ServerError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ServerError';
    this.status = status;
    this.code = code;
  }
}

/** Plan desk read what it was told and does not take it: the same again would get the same answer. */
export const notTaken = (e: unknown): boolean => e instanceof ServerError && [400, 413, 422].includes(e.status);

export interface HelloBody {
  id: string;
  host: string;
  version: string;
  projects: { name: string; deliver: Delivery }[];
  drivers: { name: string; ok: boolean; detail: string }[];
  max_active_tasks: number;
  running: number;
  paused: boolean;
  /** `deliver`: it checks what is handed in, pushes it and opens the pull request. `review`: it reviews that too. An older Plan desk takes no notice. */
  can?: string[];
  review?: Reviewer;
  /** The owner lets Antigravity build; null when not. */
  antigravity?: { model: string | null; models: string[] } | null;
  /** The runner is going away on purpose: it counts as not connected at once. */
  stopping?: boolean;
  /** The runner's process has just started: what Plan desk still has as running under its id is not. */
  starting?: boolean;
}

/** The whole runtime of a task: what is left out is cleared. */
export interface RuntimeBody {
  runner_id: string;
  state: RuntimeState;
  agent_profile?: string | null;
  session_id?: string | null;
  item_key?: string | null;
  attempts?: number;
  detail?: string;
  started_at?: string | null;
}

export interface ProblemBody {
  level: 'error' | 'warning';
  where: string;
  message: string;
  context?: Record<string, string | number>;
}

/** What a build by an agent without Plan desk's tools came to. */
export type Built = { result: 'done'; summary: string; test_steps: TestStepInput[]; branch: string; commit: string } | { result: 'stuck'; reason: string };

export interface Queue {
  items: RunnerItem[];
  /** Where the tasks the runner has worktrees for stand. */
  tasks: { id: number; status: Status; pr_url: string | null; undelivered?: boolean; by_hand?: boolean }[];
}

export interface RunnerClient {
  server: string;
  eventsUrl: string;
  /** The headers for a call now: the token, when there is one. */
  headers(): Promise<Record<string, string>>;
  queue(runnerId: string, have: number[]): Promise<Queue>;
  hello(body: HelloBody): Promise<RunnerInfo>;
  setRuntime(taskId: number, body: RuntimeBody): Promise<Runtime>;
  /** What became of a build that was handed in. */
  handInResult(taskId: number, handInId: number, body: HandInResult & { runner_id: string }): Promise<HandIn>;
  /** An agent without Plan desk's tools begins on a step. `key` is the step's name as it is after that. */
  beginBuild(taskId: number, body: { runner_id: string; key: string; branch: string; worktree_path: string }): Promise<{ key: string; prompt: string; pictures: string[] }>;
  /** One of the user's pictures on the task. */
  picture(taskId: number, name: string): Promise<Buffer>;
  /** What came of that build. */
  built(taskId: number, body: Built & { runner_id: string; key: string; session_id: string | null }): Promise<HandIn>;
  /** On the task's page, and in what its next agent reads. */
  addNote(taskId: number, text: string): Promise<void>;
  /** The owner asked for it in a chat. */
  closeTasks(tasks: ToClose[]): Promise<ClosedTask[]>;
  reportProblem(body: ProblemBody): Promise<void>;
}

const cause = (e: unknown) => {
  const err = e as Error & { cause?: { code?: string; message?: string } };
  if (err.name === 'TimeoutError') return 'it took too long';
  return err.cause?.code ?? err.cause?.message ?? err.message;
};

export function createClient(opts: { server: string; token?: () => Promise<string | null>; timeoutMs?: number }): RunnerClient {
  const server = opts.server.replace(/\/+$/, '');
  const timeoutMs = opts.timeoutMs ?? 30_000;

  async function headers(): Promise<Record<string, string>> {
    const token = opts.token ? await opts.token() : null;
    return token ? { Authorization: `Bearer ${token}` } : {};
  }

  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const auth = await headers();
    let res: Response;
    try {
      res = await fetch(server + path, {
        method,
        headers: { ...auth, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'manual',
      });
    } catch (e) {
      throw new Error(`Plan desk at ${server} does not answer: ${cause(e)}.`);
    }
    const text = await res.text().catch(() => '');
    let data: Record<string, unknown> | null = null;
    try {
      const parsed: unknown = text ? JSON.parse(text) : null;
      if (typeof parsed === 'object' && parsed !== null) data = parsed as Record<string, unknown>;
    } catch {
      // not JSON: a proxy's page, or nothing
    }
    if (!res.ok) {
      // The runner side refuses a token the way OAuth says to. Another 401 is not about the runner's sign-in:
      // a Plan desk from before the runner asks for the owner's, and signing the runner in again changes nothing.
      if (res.status === 401 && !/^bearer\b/i.test(res.headers.get('www-authenticate') ?? '')) {
        throw new Error(`${server} answered 401 to ${method} ${path.split('?')[0]}, but not the way Plan desk's runner side does. Is the Plan desk there older than this runner, or is the address wrong?`);
      }
      const said = [data?.message, data?.error_description].find((v): v is string => typeof v === 'string' && v !== '');
      throw new ServerError(res.status, typeof data?.error === 'string' ? data.error : 'error', said ?? `Plan desk answered ${res.status} to ${method} ${path.split('?')[0]}.`);
    }
    return data as T;
  }

  return {
    server,
    eventsUrl: `${server}/runner/events`,
    headers,
    queue: (runnerId, have) => call<Queue>('GET', `/runner/queue?runner=${encodeURIComponent(runnerId)}${have.length ? `&have=${have.join(',')}` : ''}`),
    hello: async (body) => (await call<{ runner: RunnerInfo }>('PUT', '/runner/hello', body)).runner,
    setRuntime: async (taskId, body) => (await call<{ runtime: Runtime }>('PUT', `/runner/tasks/${taskId}/runtime`, body)).runtime,
    handInResult: async (taskId, handInId, body) => (await call<{ hand_in: HandIn }>('POST', `/runner/tasks/${taskId}/hand-ins/${handInId}`, body)).hand_in,
    beginBuild: (taskId, body) => call('POST', `/runner/tasks/${taskId}/build`, body),
    picture: async (taskId, name) => {
      const res = await fetch(`${server}/runner/tasks/${taskId}/pictures/${encodeURIComponent(name)}`, { headers: await headers(), signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });
      if (!res.ok) throw new ServerError(res.status, 'error', `Plan desk answered ${res.status} when it was asked for a picture of task #${taskId}.`);
      return Buffer.from(await res.arrayBuffer());
    },
    built: async (taskId, body) => (await call<{ hand_in: HandIn }>('POST', `/runner/tasks/${taskId}/built`, body)).hand_in,
    addNote: async (taskId, text) => {
      await call<unknown>('POST', `/runner/tasks/${taskId}/notes`, { text });
    },
    closeTasks: async (tasks) => (await call<{ tasks: ClosedTask[] }>('POST', '/runner/close-tasks', { tasks })).tasks,
    reportProblem: async (body) => {
      await call<null>('POST', '/runner/problems', body);
    },
  };
}
