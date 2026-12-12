import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ApiError, failureMessage, fetchFailure, Lru, retryDelay, worthRetrying } from './load.ts';
import { keepStreamOpen, type LiveStream, type StreamLike } from './liveStream.ts';
import type {
  AgentEntry,
  GitView,
  Answer,
  Attachment,
  ClaudeView,
  Comment,
  ExecutionConfig,
  Hold,
  Kind,
  Message,
  MessageKind,
  ReplyImage,
  RunnerInfo,
  Runtime,
  Tag,
  Task,
  TaskDetail,
  TaskPage,
  TestOutcome,
  TestResult,
  Priority,
} from '../../server/domain/types.ts';
import type { Preview, ProjectSummary, TaskSummary } from '../../server/domain/tasks.ts';
import type { Problem, ProblemFilter, ProblemSummary } from '../../server/problems.ts';
import type { HelperSection } from '../../server/helper.ts';

export type { Preview, ProjectSummary, TaskSummary, Problem, ProblemFilter, ProblemSummary };

/**
 * A project in the top bar: its counts, when Claude last called for it (ISO, null if never), and the
 * runner that serves it (null when none ever did).
 */
export type ProjectInfo = ProjectSummary & { claude_last_call_at: string | null; runner: RunnerInfo | null };

/** The text the runner would pass to an agent for a task now, or why it starts none. */
export type RunnerPrompt = { text: string; key: string } | { text: null; reason: string };

export { ApiError };

async function call<T>(
  method: string,
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
  signal?: AbortSignal,
  /** Lets the request finish after the page is gone. */
  keepalive?: boolean,
): Promise<T> {
  const isRaw = body instanceof Blob;
  const res = await fetch(`/api${path}`, {
    method,
    signal,
    keepalive,
    headers: isRaw ? headers : body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: isRaw ? body : body !== undefined ? JSON.stringify(body) : undefined,
  }).catch((e: unknown) => {
    throw fetchFailure(e, navigator.onLine);
  });
  if (res.status === 401) {
    // Public mode: the session ended. Sign in, then come back here.
    window.location.href = `/login?next=${encodeURIComponent(window.location.pathname + window.location.hash)}`;
    throw new ApiError(401, 'unauthorized', 'Sign in again.');
  }
  if (res.status === 204) return undefined as T;
  const json = res.headers.get('content-type')?.includes('json');
  if (!res.ok) {
    // The server's refusals are JSON with a message; anything else (a proxy's error page) is put in our words.
    const data = json ? ((await res.json().catch(() => null)) as { error?: string; message?: string } | null) : null;
    throw new ApiError(res.status, data?.error ?? 'error', failureMessage(res.status, data?.message ?? null));
  }
  return (json ? await res.json() : { message: await res.text() }) as T;
}

export interface HelperReply {
  text: string;
  answer?: string | null;
  why?: string | null;
  model?: { key: string; label: string };
  usage?: { inputTokens: number; outputTokens: number; costUsd: number; costEstimated: boolean } | null;
}

export interface HelperModels {
  models: { key: string; label: string; vendor: string }[];
  default: string;
}

export interface AppConfig {
  publicMode: boolean;
  mcpUrl: string | null;
}

const imageHeaders = (file: File) => ({
  'content-type': file.type,
  'x-filename': encodeURIComponent(file.name || 'screenshot.png'),
});

export const api = {
  config: () => call<AppConfig>('GET', '/config'),
  projects: () => call<ProjectInfo[]>('GET', '/projects'),
  tasks: (project: string) => call<TaskSummary[]>('GET', `/projects/${encodeURIComponent(project)}/tasks`),
  needsYou: () => call<TaskSummary[]>('GET', '/needs-you'),
  /** The server's public key: a browser subscribes to push with it. */
  pushKey: () => call<{ key: string }>('GET', '/push/key'),
  /** Keeps this browser's push subscription. With `hello`, a first push goes out; `delivered` says whether the push service took it. */
  pushSubscribe: (subscription: PushSubscriptionJSON, hello: boolean) =>
    call<{ subscribed: true; delivered: boolean | null }>('POST', '/push/subscribe', { subscription, hello }),
  pushUnsubscribe: (endpoint: string) => call<{ subscribed: false }>('POST', '/push/unsubscribe', { endpoint }),
  /** The detail without related tasks, which cost a scan of the project (the edit form, Mark done). */
  task: (id: number) => call<TaskDetail>('GET', `/tasks/${id}?related=0`),
  /** The task page: the detail plus related tasks. */
  taskPage: (id: number) => call<TaskPage>('GET', `/tasks/${id}`),
  createTask: (t: { project: string; kind: Kind; title: string; body: string; released: boolean; tags: Tag[]; priority: Priority }) =>
    call<Task>('POST', '/tasks', t),
  setTags: (id: number, tags: Tag[]) => call<{ tags: Tag[] }>('PUT', `/tasks/${id}/tags`, { tags }),
  setPriority: (id: number, priority: Priority) => call<{ priority: Priority }>('PUT', `/tasks/${id}/priority`, { priority }),
  /** Who runs the task, with which model and effort; each null for the runner's default. */
  setExecution: (id: number, execution: ExecutionConfig) => call<{ execution: ExecutionConfig }>('PUT', `/tasks/${id}/execution`, execution),
  /** After the runner gave up on a task: let it try the step again. */
  retryRun: (id: number) => call<{ runtime: Runtime }>('POST', `/tasks/${id}/runtime/retry`),
  runnerPrompt: (id: number) => call<RunnerPrompt>('GET', `/tasks/${id}/runner-prompt`),
  agentEntries: (id: number, after: number) => call<{ entries: AgentEntry[]; more: boolean }>('GET', `/tasks/${id}/activity?after=${after}`),
  gitView: (id: number) => call<{ view: GitView | null }>('GET', `/tasks/${id}/git-view`),
  /** States the task's whole hold; with no day and no tasks it is cleared. */
  setHold: (id: number, hold: { not_before: string | null; waits_for: number[] }) => call<{ hold: Hold | null }>('PUT', `/tasks/${id}/hold`, hold),
  /** The task page shows Claude's notes up to this one, so the mark on the task's row goes. */
  seeNotes: (id: number, noteId: number) => call<void>('POST', `/tasks/${id}/notes/seen`, { note_id: noteId }),
  releaseMany: (ids: number[]) => call<{ released: number }>('POST', '/tasks/release', { ids }),
  close: (id: number, reason: string) => call<Task>('POST', `/tasks/${id}/close`, { reason }),
  reopen: (id: number) => call<Task>('POST', `/tasks/${id}/reopen`),
  updateTask: (id: number, patch: { title?: string; body?: string; kind?: Kind }) => call<Task>('PATCH', `/tasks/${id}`, patch),
  release: (id: number, released: boolean) => call<Task>('POST', `/tasks/${id}/release`, { released }),
  deleteTask: (id: number) => call<void>('DELETE', `/tasks/${id}`),
  upload: (taskId: number, file: File) => call<Attachment>('POST', `/tasks/${taskId}/attachments`, file, imageHeaders(file)),
  deleteAttachment: (id: number) => call<void>('DELETE', `/attachments/${id}`),
  saveResult: (stepId: number, outcome: TestOutcome | null, note: string) =>
    call<{ result: TestResult | null }>('PUT', `/test-steps/${stepId}/result`, { outcome, note }),
  uploadStepImage: (stepId: number, file: File) => call<ReplyImage>('POST', `/test-steps/${stepId}/images`, file, imageHeaders(file)),
  uploadCommentImage: (commentId: number, file: File) =>
    call<ReplyImage>('POST', `/comments/${commentId}/images`, file, imageHeaders(file)),
  deleteReplyImage: (id: number) => call<void>('DELETE', `/reply-images/${id}`),
  saveAnswer: (questionId: number, text: string) =>
    call<{ answer: Answer | null }>('PUT', `/questions/${questionId}/answer`, { text }),
  addComment: (taskId: number, body: string) => call<Comment>('POST', `/tasks/${taskId}/comments`, { body }),
  updateComment: (id: number, body: string) => call<Comment>('PATCH', `/comments/${id}`, { body }),
  deleteComment: (id: number, opts?: { keepalive?: boolean }) =>
    call<void>('DELETE', `/comments/${id}`, undefined, undefined, undefined, opts?.keepalive),
  preview: (taskId: number, kind: MessageKind) => call<Preview>('GET', `/tasks/${taskId}/preview?kind=${kind}`),
  send: (taskId: number, kind: MessageKind, hash: string, autoDone?: boolean) =>
    call<Message>('POST', `/tasks/${taskId}/send`, { kind, hash, auto_done: autoDone }),
  setAutoDone: (taskId: number, on: boolean) =>
    call<{ auto_done: TaskDetail['auto_done'] }>('PUT', `/tasks/${taskId}/auto-done`, { on }),
  done: (taskId: number) => call<Task>('POST', `/tasks/${taskId}/done`),
  claudeView: (taskId: number) => call<ClaudeView>('GET', `/tasks/${taskId}/claude-view`),
  helperModels: () => call<HelperModels>('GET', '/helper/models'),
  helper: (
    taskId: number,
    body: {
      mode: 'explain' | 'suggest' | 'ask';
      questionId?: number;
      section?: HelperSection;
      message?: string;
      history?: { role: 'user' | 'helper'; text: string }[];
      model?: string;
    },
    signal?: AbortSignal,
  ) => call<HelperReply>('POST', `/tasks/${taskId}/helper`, body, undefined, signal),
  problems: (filter: ProblemFilter) => call<Problem[]>('GET', `/problems?filter=${filter}`),
  problemSummary: () => call<ProblemSummary>('GET', '/problems/summary'),
  resolveProblem: (id: number) => call<Problem>('POST', `/problems/${id}/resolve`),
  reopenProblem: (id: number) => call<Problem>('POST', `/problems/${id}/reopen`),
  resolveAllProblems: (filter: ProblemFilter) => call<{ resolved: number }>('POST', '/problems/resolve-all', { filter }),
  problemTask: (id: number, project: string) => call<{ task_id: number }>('POST', `/problems/${id}/task`, { project }),
};

export const fileUrl = (attachmentId: number) => `/api/attachments/${attachmentId}/file`;
export const replyImageUrl = (id: number) => `/api/reply-images/${id}/file`;

// ---------- live updates ----------
/**
 * Three kinds of change: tasks (everything the task pages show), problems (the Problems page and the
 * header count) and agent (a runner's live feed or git view of one task, every few seconds while it
 * runs). A recorded problem never reloads a task page, so a page whose load is refused can't
 * loop: refused, recorded, reloaded, refused again. An agent event reloads only the Agent section.
 */
export type LiveKind = 'tasks' | 'problems' | 'agent';
interface Listener {
  kind: LiveKind;
  /** The event as the server sent it; undefined after a reconnect, when anything may have changed. */
  fn: (event?: { type?: string; taskId?: number; part?: string }) => void;
}
const listeners = new Set<Listener>();
let stream: LiveStream | null = null;

function parsed(data: string): { type?: string; taskId?: number; part?: string } {
  try {
    return (JSON.parse(data) as { type?: string; taskId?: number; part?: string }) ?? {};
  } catch {
    return {};
  }
}

function kindOf(event: { type?: string }): LiveKind {
  return event.type === 'problems' ? 'problems' : event.type === 'agent' ? 'agent' : 'tasks';
}

/**
 * Calls `fn` with the task's id and the part that changed (`feed` or `git`) when a runner sent more
 * of its live view; with neither after a reconnect, when anything may have changed.
 */
export function onAgentEvent(fn: (taskId: number | null, part: 'feed' | 'git' | null) => void): () => void {
  ensureSource();
  const l: Listener = {
    kind: 'agent',
    fn: (e) => fn(typeof e?.taskId === 'number' ? e.taskId : null, e?.part === 'feed' || e?.part === 'git' ? e.part : null),
  };
  listeners.add(l);
  return () => listeners.delete(l);
}

// Whether the event stream is up. While it is down the pages may be out of date.
let connected = true;
const connectionListeners = new Set<() => void>();

function setConnected(next: boolean) {
  if (connected === next) return;
  connected = next;
  connectionListeners.forEach((fn) => fn());
}

function ensureSource() {
  if (stream) return;
  stream = keepStreamOpen({
    // An EventSource has everything the stream needs; only its handler types are wider.
    open: () => new EventSource('/api/events') as unknown as StreamLike,
    onMessage: (data) => {
      const event = parsed(data);
      const kind = kindOf(event);
      listeners.forEach((l) => l.kind === kind && l.fn(event));
    },
    onState: (up) => {
      const wasDown = !connected;
      setConnected(up);
      // Back after a gap: changes were missed, so refresh everything.
      if (up && wasDown) listeners.forEach((l) => l.fn());
    },
  });
}

/** False while the live-update stream is down (the server restarting, the network gone). */
export function useConnected(): boolean {
  return useSyncExternalStore(
    (fn) => {
      connectionListeners.add(fn);
      return () => connectionListeners.delete(fn);
    },
    () => connected,
  );
}

/** Calls `onChange` (debounced) whenever something of this kind changes on the server. */
export function useLive(onChange: () => void, kind: LiveKind = 'tasks') {
  const ref = useRef(onChange);
  ref.current = onChange;
  useEffect(() => {
    ensureSource();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const l: Listener = {
      kind,
      fn: () => {
        clearTimeout(timer);
        timer = setTimeout(() => ref.current(), 150);
      },
    };
    listeners.add(l);
    return () => {
      clearTimeout(timer);
      listeners.delete(l);
    };
  }, [kind]);
}

// The last results by cache key, so a page you have already seen opens at once.
const cache = new Lru<unknown>(30);

/**
 * Loads data, reloads on server changes.
 * - A failed reload keeps the data it had and sets `error`; a network or server failure is tried
 *   again (3 s, 10 s, then every 30 s, and when the browser is back online). A refusal isn't, so
 *   a page whose load is refused can't reload itself into a loop.
 * - Only "not found" drops the data.
 * - With a `cacheKey`, the last result for that key shows while the fresh one loads.
 */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[], kind: LiveKind = 'tasks', cacheKey?: string) {
  const cached = () => (cacheKey ? ((cache.get(cacheKey) as T | undefined) ?? null) : null);
  const [data, setData] = useState<T | null>(cached);
  const [error, setError] = useState<string | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;
  const keyRef = useRef(cacheKey);
  keyRef.current = cacheKey;
  // Each change of deps (and the unmount) starts a new generation: an answer for an older one is dropped.
  const generation = useRef(0);
  const retry = useRef<{ timer?: ReturnType<typeof setTimeout>; attempt: number }>({ attempt: 0 });

  const reload = (): Promise<void> => {
    const mine = generation.current;
    const key = keyRef.current;
    clearTimeout(retry.current.timer);
    return loadRef.current().then(
      (d) => {
        if (mine !== generation.current) return;
        if (key) cache.set(key, d);
        retry.current.attempt = 0;
        setData(d);
        setError(null);
      },
      (e: Error) => {
        if (mine !== generation.current) return;
        if (e instanceof ApiError && e.status === 404) {
          if (key) cache.delete(key);
          setData(null);
        }
        setError(e.message);
        if (worthRetrying(e)) {
          retry.current.timer = setTimeout(() => void reload(), retryDelay(retry.current.attempt));
          retry.current.attempt += 1;
        }
      },
    );
  };

  useEffect(() => {
    generation.current += 1;
    retry.current.attempt = 0;
    setData(cached());
    setError(null);
    void reload();
    return () => {
      generation.current += 1;
      clearTimeout(retry.current.timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  useEffect(() => {
    const onOnline = () => void reload();
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useLive(() => void reload(), kind);
  return { data, error, reload };
}
