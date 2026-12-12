// The runner's calls to Plan desk. In local mode there is no token; in hosted mode `token`
// gives the one to send (and renews it when needed).
import type { AgentEntryIn, Delivery, GitView, RunnerInfo, RunnerItem, Runtime, RuntimeState, Status } from '../server/domain/types.ts';

export type { Delivery, RunnerInfo, RunnerItem, Runtime, RuntimeState };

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

export interface HelloBody {
  id: string;
  host: string;
  version: string;
  projects: { name: string; deliver: Delivery }[];
  drivers: { name: string; ok: boolean; detail: string }[];
  max_active_tasks: number;
  running: number;
  paused: boolean;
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

export interface Queue {
  items: RunnerItem[];
  /** Where the tasks the runner has worktrees for stand. */
  tasks: { id: number; status: Status; pr_url: string | null }[];
}

export interface RunnerClient {
  server: string;
  eventsUrl: string;
  /** The headers for a call now: the token, when there is one. */
  headers(): Promise<Record<string, string>>;
  queue(runnerId: string, have: number[]): Promise<Queue>;
  hello(body: HelloBody): Promise<RunnerInfo>;
  setRuntime(taskId: number, body: RuntimeBody): Promise<Runtime>;
  reportProblem(body: ProblemBody): Promise<void>;
  /** A batch of a run's live feed, for the task page. */
  addActivity(taskId: number, body: { runner_id: string; run_id: string; entries: AgentEntryIn[] }): Promise<void>;
  /** The task's worktree as it is now, for the task page. */
  setGitView(taskId: number, body: { runner_id: string; view: GitView }): Promise<void>;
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
    reportProblem: async (body) => {
      await call<null>('POST', '/runner/problems', body);
    },
    addActivity: async (taskId, body) => {
      await call<{ added: number }>('POST', `/runner/tasks/${taskId}/activity`, body);
    },
    setGitView: async (taskId, body) => {
      await call<null>('PUT', `/runner/tasks/${taskId}/git`, body);
    },
  };
}
