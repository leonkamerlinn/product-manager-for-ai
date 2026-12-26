// The calls this app makes to Plan desk's server itself, with the owner's sign-in.

/** As `GET /api/projects/:name/deletion` gives it. */
interface OnServer {
  exists: boolean;
  tasks: number;
  unfinished: number;
  /** The Mac whose runner works on it now. */
  served_by: string | null;
}

export interface PlanDeskServer {
  /** What deleting a project would delete. */
  look(project: string): Promise<OnServer>;
  /** Deletes it with its tasks, when there are still that many. */
  remove(project: string, tasks: number): Promise<void>;
}

const ANSWER_MS = 30_000;

export function planDesk(o: { server: () => string; fetch: (url: string, init?: RequestInit) => Promise<Response> }): PlanDeskServer {
  async function ask(path: string, method?: string): Promise<unknown> {
    let res: Response;
    try {
      res = await o.fetch(new URL(path, o.server()).href, { method, signal: AbortSignal.timeout(ANSWER_MS) });
    } catch {
      throw new Error('Plan desk could not be reached. Check the network, then try again.');
    }
    const body = (await res.json().catch(() => null)) as { message?: string } | null;
    if (res.ok && body) return body;
    if (res.status === 401) throw new Error('Sign in to Plan desk first.');
    // A server from before there was this call knows no such address.
    if (res.status === 404) throw new Error("Update Plan desk's server first.");
    throw new Error(body?.message ?? `Plan desk answered with an error (${res.status}). Try again in a moment.`);
  }
  const at = (project: string) => `/api/projects/${encodeURIComponent(project)}`;
  return {
    look: async (project) => (await ask(`${at(project)}/deletion`)) as OnServer,
    remove: async (project, tasks) => void (await ask(`${at(project)}?tasks=${tasks}`, 'DELETE')),
  };
}
