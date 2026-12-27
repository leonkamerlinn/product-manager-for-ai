// REST API for the web UI.
import express, { Router, type Request, type Response, type NextFunction } from 'express';
import { DomainError, IMAGE_TYPES, MAX_IMAGE_BYTES, type Domain } from './domain/tasks.ts';
import { eventStream } from './events.ts';
import type { MessageKind, TaskPage } from './domain/types.ts';
import {
  buildHelperPrompt,
  HELPER_SECTIONS,
  HelperUnavailableError,
  parseSuggestion,
  type HelperMode,
  type HelperRunner,
  type HelperSection,
} from './helper.ts';
import { defaultHelperModel, enabledHelperModels, resolveHelperModel } from './helperModels.ts';
import { MAX_TITLE, type Problem, type ProblemFilter, type Problems, type ProblemSource } from './problems.ts';

const HTTP_STATUS: Record<string, number> = {
  not_found: 404,
  invalid_input: 400,
  invalid_state: 409,
  conflict: 412,
};

export function id(req: Request, name = 'id'): number {
  const n = Number(req.params[name]);
  if (!Number.isInteger(n) || n <= 0) throw new DomainError('invalid_input', `Invalid ${name}.`);
  return n;
}

function messageKind(value: unknown): MessageKind {
  const kinds: MessageKind[] = ['revise', 'accept', 'review_changes', 'note', 'check', 'check_done'];
  if (kinds.includes(value as MessageKind)) return value as MessageKind;
  throw new DomainError('invalid_input', 'kind must be revise, accept, review_changes, note, check or check_done.');
}

/** An uploaded image: the raw body, its type, and the file name from X-Filename. */
function readImage(req: Request): { filename: string; mime: string; data: Buffer } {
  if (!Buffer.isBuffer(req.body)) {
    throw new DomainError('invalid_input', 'Only PNG, JPEG, GIF and WebP images are supported.');
  }
  let filename = 'image';
  try {
    filename = decodeURIComponent(String(req.headers['x-filename'] ?? 'image'));
  } catch {
    // keep the default name
  }
  const mime = String(req.headers['content-type']).split(';')[0].trim();
  return { filename, mime, data: req.body };
}

const rawImage = express.raw({ type: Object.keys(IMAGE_TYPES), limit: MAX_IMAGE_BYTES });

/** Route pattern for the Problems page, e.g. "GET /api/tasks/:id": numbers never split a group. */
export function routeOf(req: Request): string {
  const path = req.route?.path ? `${req.baseUrl}${req.route.path}` : `${req.baseUrl}${req.path}`.replace(/\/\d+(?=\/|$)/g, '/:id');
  return `${req.method} ${path}`;
}

const SOURCE_LABEL: Record<ProblemSource, string> = {
  server: 'the server',
  claude: "Claude's tools",
  helper: 'the helper',
  'sign-in': 'sign-in',
  browser: 'the browser',
  runner: 'the runner',
};

function taskBody(p: Problem): string {
  // The title and detail can hold text from outside (error messages, browser reports), so both go in
  // a code block whose fence is longer than any run of backticks inside: nothing can close it early.
  const quoted = p.detail ? `${p.title}\n\n${p.detail}` : p.title;
  const longest = Math.max(0, ...(quoted.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return [
    `From the Problems page: ${p.level === 'error' ? 'an error' : 'a warning'} from ${SOURCE_LABEL[p.source]}${p.where ? ` in \`${p.where.replace(/`/g, "'")}\`` : ''}.`,
    '',
    `Seen ${p.count} time${p.count === 1 ? '' : 's'}: first ${p.first_at}, last ${p.last_at}.`,
    '',
    fence,
    quoted,
    fence,
  ].join('\n');
}

/** Fixed text per body-parser error: the library's own message can quote what the client sent. */
const BODY_ERRORS: Record<string, { code: string; message: string }> = {
  'entity.parse.failed': { code: 'invalid_input', message: 'The request body is not valid JSON.' },
  'entity.too.large': { code: 'too_large', message: 'The request is too large.' },
  'encoding.unsupported': { code: 'invalid_input', message: 'The request body uses an unsupported content encoding.' },
  'charset.unsupported': { code: 'invalid_input', message: 'The request body uses an unsupported charset.' },
  'parameters.too.many': { code: 'invalid_input', message: 'The form has too many fields.' },
  'request.size.invalid': { code: 'invalid_input', message: "The request body doesn't match its declared size." },
};

/**
 * One error handler for the /api router and the whole app (body parsing, /mcp, the sign-in routes).
 * - A refusal (DomainError) is a warning, except not found and "the preview changed".
 * - A body the client sent wrong (a body-parser error with a 4xx status) is a warning with a fixed
 *   message, answered with its own status. A client that went away is not recorded.
 * - Anything else is an error, including sendFile's 404 for a file missing on disk.
 */
export function errorHandler(problems: Problems, opts: { tooLarge?: string } = {}) {
  return (err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const where = routeOf(req);
    // The response already started: it can't carry an error any more, so close it rather than leave it hanging.
    const answer = (status: number, body: { error: string; message: string }) => {
      if (res.headersSent) res.destroy();
      else res.status(status).json(body);
    };
    if (err instanceof DomainError) {
      if (err.code !== 'not_found' && err.code !== 'conflict') {
        problems.record({ level: 'warning', source: 'server', where, message: err.message, context: { code: err.code } });
      }
      answer(HTTP_STATUS[err.code] ?? 400, { error: err.code, message: err.message });
      return;
    }
    const e = err as { type?: string; status?: number; message?: string; stack?: string };
    if (e?.type === 'request.aborted') {
      if (res.headersSent) res.destroy();
      return;
    }
    if (typeof e?.type === 'string' && typeof e.status === 'number' && e.status >= 400 && e.status < 500) {
      const known = BODY_ERRORS[e.type] ?? { code: 'invalid_input', message: `The request body was refused (${e.type}).` };
      const message = e.type === 'entity.too.large' && opts.tooLarge ? opts.tooLarge : known.message;
      problems.record({ level: 'warning', source: 'server', where, message: known.message });
      answer(e.status, { error: known.code, message });
      return;
    }
    problems.record({ level: 'error', source: 'server', where, message: e?.message ?? String(err), stack: e?.stack, context: { status: e?.status } });
    // The message can name files and internals; it stays on the Problems page. A 4xx (a file missing on disk) keeps its status.
    const status = typeof e?.status === 'number' && e.status >= 400 && e.status < 500 ? e.status : 500;
    answer(status, { error: 'server_error', message: "Unexpected error. It's recorded on the Problems page." });
  };
}

const REPORTS_PER_MINUTE = 20;
const cut = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : undefined);

export function apiRouter(domain: Domain, helper: HelperRunner, problems: Problems): Router {
  const r = Router();
  let reports: number[] = [];

  r.get('/projects', (_req, res) => {
    // With Claude's last call for each project, so its page can say whether Claude is working on it.
    // And the runner that serves it, if one does, connected or not.
    res.json(domain.listProjects().map((p) => ({ ...p, claude_last_call_at: problems.lastCallAt(p.name), runner: domain.runnerOf(p.name) })));
  });

  /** The home page: what waits for the user, in every project. */
  r.get('/needs-you', (_req, res) => {
    res.json(domain.needsYou());
  });

  r.get('/projects/:name/tasks', (req, res) => {
    res.json(domain.listTasks(String(req.params.name)));
  });

  /** What deleting a project would take. A page or an app asks this first: a server without the call answers 404. */
  r.get('/projects/:name/deletion', (req, res) => {
    res.json(domain.projectDeletion(String(req.params.name)));
  });

  // For good, with all its tasks. `tasks`: how many the user was told of.
  r.delete('/projects/:name', (req, res) => {
    const tasks = String(req.query.tasks ?? '');
    if (!/^\d{1,9}$/.test(tasks)) throw new DomainError('invalid_input', 'Say how many tasks the project has: ?tasks=<number>.');
    res.json(domain.deleteProject(String(req.params.name), Number(tasks)));
  });

  r.post('/tasks', (req, res) => {
    const { project, kind, title, body, released, tags, priority } = req.body ?? {};
    res.status(201).json(domain.createTask({ project, kind, title, body, released: !!released, tags, priority }));
  });

  // Several drafts at once ("Send all"); ids that are no longer unsent drafts are skipped.
  r.post('/tasks/release', (req, res) => {
    res.json({ released: domain.releaseMany(req.body?.ids) });
  });

  // Related tasks cost a scan of the project; callers that don't show them pass ?related=0. The default
  // includes them, so a task page loaded before this change keeps working.
  r.get('/tasks/:id', (req, res) => {
    const detail = domain.getTaskDetail(id(req));
    if (req.query.related === '0') return void res.json(detail);
    const page: TaskPage = { ...detail, related: domain.relatedTasks(id(req)) };
    res.json(page);
  });

  r.patch('/tasks/:id', (req, res) => {
    const { title, body, kind } = req.body ?? {};
    res.json(domain.updateTask(id(req), { title, body, kind }));
  });

  r.post('/tasks/:id/release', (req, res) => {
    res.json(domain.setReleased(id(req), req.body?.released !== false));
  });

  r.put('/tasks/:id/priority', (req, res) => {
    res.json({ priority: domain.setPriority(id(req), req.body?.priority) });
  });

  // Who runs the task: { agent_profile, model, effort_level }, each null for the runner's default.
  r.put('/tasks/:id/execution', (req, res) => {
    res.json({ execution: domain.setExecution(id(req), req.body) });
  });

  /** After the runner gave up on a task: let it try the step again. */
  /** "Try again", for finished work that could not be pushed or opened as a pull request. */
  r.post('/tasks/:id/deliver-again', (req, res) => {
    res.json({ hand_in: domain.deliverAgain(id(req)) });
  });

  /** "Show it to me now": the owner does not wait for the review. */
  r.post('/tasks/:id/show-now', (req, res) => {
    res.json({ hand_in: domain.showNow(id(req)) });
  });

  r.put('/tasks/:id/review', (req, res) => {
    res.json({ review: domain.setReview(id(req), req.body) });
  });

  /** Who builds the task: { builder: 'claude' | 'antigravity' | null, model }. Null: as the plan says. */
  r.put('/tasks/:id/builder', (req, res) => {
    res.json({ builder: domain.setBuilder(id(req), req.body) });
  });

  r.post('/tasks/:id/runtime/retry', (req, res) => {
    res.json({ runtime: domain.retryRuntime(id(req)) });
  });

  /** The exact text the runner would pass to an agent for the task now, or why it starts none. */
  r.get('/tasks/:id/runner-prompt', (req, res) => {
    res.json(domain.runnerPrompt(id(req)));
  });

  // The task page has shown Claude's notes up to this one: the mark on the task's row goes.
  r.post('/tasks/:id/notes/seen', (req, res) => {
    domain.seeNotes(id(req), req.body?.note_id);
    res.status(204).end();
  });

  // The whole hold: { not_before, waits_for }. With neither, it is cleared.
  r.put('/tasks/:id/hold', (req, res) => {
    res.json({ hold: domain.setHold(id(req), req.body) });
  });

  r.put('/tasks/:id/tags', (req, res) => {
    res.json({ tags: domain.setTags(id(req), req.body?.tags) });
  });

  r.post('/tasks/:id/close', (req, res) => {
    res.json(domain.closeTask(id(req), req.body?.reason === undefined ? undefined : String(req.body.reason)));
  });

  r.post('/tasks/:id/reopen', (req, res) => {
    res.json(domain.reopenTask(id(req)));
  });

  r.delete('/tasks/:id', (req, res) => {
    domain.deleteTask(id(req));
    res.status(204).end();
  });

  r.post('/tasks/:id/attachments', rawImage, (req, res) => {
    res.status(201).json(domain.addAttachment(id(req), readImage(req)));
  });

  r.get('/attachments/:id/file', (req, res) => {
    const a = domain.getAttachment(id(req));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.type(a.mime).sendFile(a.path);
  });

  r.delete('/attachments/:id', (req, res) => {
    domain.deleteAttachment(id(req));
    res.status(204).end();
  });

  r.put('/test-steps/:id/result', (req, res) => {
    res.json({ result: domain.saveTestResult(id(req), { outcome: req.body?.outcome, note: req.body?.note }) });
  });

  r.post('/test-steps/:id/images', rawImage, (req, res) => {
    res.status(201).json(domain.addReplyImage({ stepId: id(req) }, readImage(req)));
  });

  r.post('/comments/:id/images', rawImage, (req, res) => {
    res.status(201).json(domain.addReplyImage({ commentId: id(req) }, readImage(req)));
  });

  r.get('/reply-images/:id/file', (req, res) => {
    const img = domain.getReplyImage(id(req));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.type(img.mime).sendFile(img.path);
  });

  r.delete('/reply-images/:id', (req, res) => {
    domain.deleteReplyImage(id(req));
    res.status(204).end();
  });

  r.put('/questions/:id/answer', (req, res) => {
    res.json({ answer: domain.saveAnswer(id(req), String(req.body?.text ?? '')) });
  });

  r.post('/tasks/:id/comments', (req, res) => {
    res.status(201).json(domain.addComment(id(req), String(req.body?.body ?? '')));
  });

  r.patch('/comments/:id', (req, res) => {
    res.json(domain.updateComment(id(req), String(req.body?.body ?? '')));
  });

  r.delete('/comments/:id', (req, res) => {
    domain.deleteComment(id(req));
    res.status(204).end();
  });

  r.get('/tasks/:id/preview', (req, res) => {
    res.json(domain.previewMessage(id(req), messageKind(req.query.kind)));
  });

  r.post('/tasks/:id/send', (req, res) => {
    const autoDone = req.body?.auto_done;
    res.json(
      domain.sendMessage(id(req), messageKind(req.body?.kind), String(req.body?.hash ?? ''), {
        autoDone: typeof autoDone === 'boolean' ? autoDone : undefined,
      }),
    );
  });

  r.put('/tasks/:id/auto-done', (req, res) => {
    res.json({ auto_done: domain.setAutoDone(id(req), req.body?.on === true) });
  });

  r.post('/tasks/:id/done', (req, res) => {
    res.json(domain.markDone(id(req)));
  });

  r.get('/tasks/:id/claude-view', (req, res) => {
    res.json(domain.claudeView(id(req)));
  });

  r.get('/helper/models', (_req, res) => {
    res.json({
      models: enabledHelperModels().map(({ key, label, vendor }) => ({ key, label, vendor })),
      default: defaultHelperModel().key,
    });
  });

  r.post('/tasks/:id/helper', async (req, res) => {
    const mode = req.body?.mode as HelperMode;
    if (!['explain', 'suggest', 'ask'].includes(mode)) throw new DomainError('invalid_input', 'mode must be explain, suggest or ask.');
    const history = Array.isArray(req.body?.history) ? req.body.history.slice(-12) : undefined;
    const questionId = req.body?.questionId ? Number(req.body.questionId) : undefined;
    const section = req.body?.section as HelperSection | undefined;
    if (section !== undefined && !HELPER_SECTIONS.includes(section)) {
      throw new DomainError('invalid_input', `section must be ${HELPER_SECTIONS.slice(0, -1).join(', ')} or ${HELPER_SECTIONS.at(-1)}.`);
    }
    const model = resolveHelperModel(req.body?.model);
    const { prompt, images } = buildHelperPrompt(domain, id(req), { mode, questionId, section, message: req.body?.message, history });

    // The browser went away (tab closed, Cancel): stop the upstream call too.
    const ac = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) ac.abort(new Error('The browser closed the request.'));
    };
    res.on('close', onClose);
    try {
      const { text, usage } = await helper({ prompt, images, model, signal: ac.signal });
      if (ac.signal.aborted) return;
      const meta = { model: { key: model.key, label: model.label }, usage: usage ?? null };
      res.json(mode === 'suggest' ? { text, ...parseSuggestion(text), ...meta } : { text, ...meta });
    } catch (e) {
      if (ac.signal.aborted) return;
      const err = e as Error;
      if (e instanceof HelperUnavailableError) {
        problems.record({ level: 'warning', source: 'helper', where: 'helper', message: err.message });
      } else {
        problems.record({ level: 'error', source: 'helper', where: model.label, message: err?.message ?? String(e), stack: err?.stack, context: { mode, model: model.key, task: id(req) } });
      }
      const status = e instanceof HelperUnavailableError ? 503 : 502;
      res.status(status).json({ error: 'helper_failed', message: (e as Error).message });
    } finally {
      res.off('close', onClose);
    }
  });

  // Live updates for the UI.
  r.get('/events', eventStream(domain, problems));

  // ---------- the Problems page ----------
  r.get('/problems', (req, res) => {
    res.json(problems.list((req.query.filter ?? 'open') as ProblemFilter));
  });

  r.get('/problems/summary', (_req, res) => {
    res.json(problems.summary());
  });

  r.post('/problems/resolve-all', (req, res) => {
    res.json({ resolved: problems.resolveAll(req.body?.filter) });
  });

  r.post('/problems/report', (req, res) => {
    const t = Date.now();
    reports = reports.filter((at) => at > t - 60_000);
    if (reports.length >= REPORTS_PER_MINUTE) {
      res.status(429).json({ error: 'too_many', message: 'Too many reports. Try again in a minute.' });
      return;
    }
    const message = cut(req.body?.message, 2000)?.trim();
    if (!message) throw new DomainError('invalid_input', 'A report needs a message.');
    reports.push(t);
    problems.record({
      // A crash is an error. The page may say that something is only a limit of the browser it runs in.
      level: req.body?.level === 'warning' ? 'warning' : 'error',
      source: 'browser',
      where: 'web app',
      message,
      stack: cut(req.body?.stack, 8000),
      context: { page: cut(req.body?.page, 500), browser: cut(req.headers['user-agent'], 300) },
    });
    res.status(204).end();
  });

  r.post('/problems/:id/resolve', (req, res) => {
    res.json(problems.resolve(id(req)));
  });

  r.post('/problems/:id/reopen', (req, res) => {
    res.json(problems.reopen(id(req)));
  });

  // A private draft issue, tagged bug, that the user edits and sends like any other.
  r.post('/problems/:id/task', (req, res) => {
    const p = problems.get(id(req));
    const title = `Problem: ${p.title}`;
    const task = domain.createTask({
      project: String(req.body?.project ?? ''),
      kind: 'issue',
      title: title.length > MAX_TITLE ? `${title.slice(0, MAX_TITLE - 1)}…` : title,
      body: taskBody(p),
      released: false,
      tags: ['bug'],
    });
    problems.linkTask(p.id, task.id);
    res.status(201).json({ task_id: task.id });
  });

  r.use((_req, res) => {
    res.status(404).json({ error: 'not_found', message: 'No such API route.' });
  });

  r.use(errorHandler(problems, { tooLarge: 'Images must be 10 MB or smaller.' }));

  return r;
}
