import { useEffect, useRef, useState } from 'react';
import type {
  Answer,
  Attachment,
  ClaudeView,
  Comment,
  Kind,
  Message,
  MessageKind,
  ReplyImage,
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

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function call<T>(
  method: string,
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
  signal?: AbortSignal,
): Promise<T> {
  const isRaw = body instanceof Blob;
  const res = await fetch(`/api${path}`, {
    method,
    signal,
    headers: isRaw ? headers : body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: isRaw ? body : body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) {
    // Public mode: the session ended. Sign in, then come back here.
    window.location.href = `/login?next=${encodeURIComponent(window.location.pathname + window.location.hash)}`;
    throw new ApiError(401, 'unauthorized', 'Sign in again.');
  }
  if (res.status === 204) return undefined as T;
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : { message: await res.text() };
  if (!res.ok) throw new ApiError(res.status, data.error ?? 'error', data.message ?? `Request failed (${res.status}).`);
  return data as T;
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
  projects: () => call<ProjectSummary[]>('GET', '/projects'),
  tasks: (project: string) => call<TaskSummary[]>('GET', `/projects/${encodeURIComponent(project)}/tasks`),
  /** The detail without related tasks, which cost a scan of the project (the edit form, Mark done). */
  task: (id: number) => call<TaskDetail>('GET', `/tasks/${id}?related=0`),
  /** The task page: the detail plus related tasks. */
  taskPage: (id: number) => call<TaskPage>('GET', `/tasks/${id}`),
  createTask: (t: { project: string; kind: Kind; title: string; body: string; released: boolean; tags: Tag[]; priority: Priority }) =>
    call<Task>('POST', '/tasks', t),
  setTags: (id: number, tags: Tag[]) => call<{ tags: Tag[] }>('PUT', `/tasks/${id}/tags`, { tags }),
  setPriority: (id: number, priority: Priority) => call<{ priority: Priority }>('PUT', `/tasks/${id}/priority`, { priority }),
  releaseMany: (ids: number[]) => call<{ released: number }>('POST', '/tasks/release', { ids }),
  close: (id: number, reason: string) => call<Task>('POST', `/tasks/${id}/close`, { reason }),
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
  deleteComment: (id: number) => call<void>('DELETE', `/comments/${id}`),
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
 * Two kinds of change: tasks (everything the task pages show) and problems (the Problems page and the
 * header count). A recorded problem never reloads a task page, so a page whose load is refused can't
 * loop: refused, recorded, reloaded, refused again.
 */
export type LiveKind = 'tasks' | 'problems';
interface Listener {
  kind: LiveKind;
  fn: () => void;
}
const listeners = new Set<Listener>();
let source: EventSource | null = null;

function kindOf(data: string): LiveKind {
  try {
    return (JSON.parse(data) as { type?: string })?.type === 'problems' ? 'problems' : 'tasks';
  } catch {
    return 'tasks';
  }
}

function ensureSource() {
  if (source) return;
  source = new EventSource('/api/events');
  source.onmessage = (e: MessageEvent<string>) => {
    const kind = kindOf(e.data);
    listeners.forEach((l) => l.kind === kind && l.fn());
  };
  source.onerror = () => {
    // EventSource reconnects by itself; refresh everything once it is back.
    source!.onopen = () => listeners.forEach((l) => l.fn());
  };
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

/** Loads data, reloads on server changes. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[], kind: LiveKind = 'tasks') {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;
  const reload = () =>
    loadRef
      .current()
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  useEffect(() => {
    setData(null);
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useLive(() => void reload(), kind);
  return { data, error, reload };
}
