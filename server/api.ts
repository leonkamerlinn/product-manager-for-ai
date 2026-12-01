// REST API for the web UI.
import express, { Router, type Request, type Response, type NextFunction } from 'express';
import { DomainError, IMAGE_TYPES, MAX_IMAGE_BYTES, type ChangeEvent, type Domain } from './domain/tasks.ts';
import type { MessageKind } from './domain/types.ts';
import { buildHelperPrompt, HelperUnavailableError, parseSuggestion, type HelperMode, type HelperRunner } from './helper.ts';
import { defaultHelperModel, enabledHelperModels, resolveHelperModel } from './helperModels.ts';

const HTTP_STATUS: Record<string, number> = {
  not_found: 404,
  invalid_input: 400,
  invalid_state: 409,
  conflict: 412,
};

function id(req: Request, name = 'id'): number {
  const n = Number(req.params[name]);
  if (!Number.isInteger(n) || n <= 0) throw new DomainError('invalid_input', `Invalid ${name}.`);
  return n;
}

function messageKind(value: unknown): MessageKind {
  if (value === 'revise' || value === 'accept' || value === 'review_changes') return value;
  throw new DomainError('invalid_input', 'kind must be revise, accept or review_changes.');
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

export function apiRouter(domain: Domain, helper: HelperRunner): Router {
  const r = Router();

  r.get('/projects', (_req, res) => {
    res.json(domain.listProjects());
  });

  r.get('/projects/:name/tasks', (req, res) => {
    res.json(domain.listTasks(String(req.params.name)));
  });

  r.post('/tasks', (req, res) => {
    const { project, kind, title, body, released, tags } = req.body ?? {};
    res.status(201).json(domain.createTask({ project, kind, title, body, released: !!released, tags }));
  });

  // Several drafts at once ("Send all"); ids that are no longer unsent drafts are skipped.
  r.post('/tasks/release', (req, res) => {
    res.json({ released: domain.releaseMany(req.body?.ids) });
  });

  r.get('/tasks/:id', (req, res) => {
    res.json(domain.getTaskDetail(id(req)));
  });

  r.patch('/tasks/:id', (req, res) => {
    const { title, body, kind } = req.body ?? {};
    res.json(domain.updateTask(id(req), { title, body, kind }));
  });

  r.post('/tasks/:id/release', (req, res) => {
    res.json(domain.setReleased(id(req), req.body?.released !== false));
  });

  r.put('/tasks/:id/tags', (req, res) => {
    res.json({ tags: domain.setTags(id(req), req.body?.tags) });
  });

  r.post('/tasks/:id/close', (req, res) => {
    res.json(domain.closeTask(id(req), req.body?.reason === undefined ? undefined : String(req.body.reason)));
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
    res.json(domain.sendMessage(id(req), messageKind(req.body?.kind), String(req.body?.hash ?? '')));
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
    const model = resolveHelperModel(req.body?.model);
    const { prompt, images } = buildHelperPrompt(domain, id(req), { mode, questionId, message: req.body?.message, history });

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
      const status = e instanceof HelperUnavailableError ? 503 : 502;
      res.status(status).json({ error: 'helper_failed', message: (e as Error).message });
    } finally {
      res.off('close', onClose);
    }
  });

  // Live updates for the UI.
  r.get('/events', (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.write(': connected\n\n');
    const onChange = (e: ChangeEvent) => res.write(`data: ${JSON.stringify(e)}\n\n`);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    domain.events.on('change', onChange);
    req.on('close', () => {
      clearInterval(ping);
      domain.events.off('change', onChange);
    });
  });

  r.use((_req, res) => {
    res.status(404).json({ error: 'not_found', message: 'No such API route.' });
  });

  r.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof DomainError) {
      res.status(HTTP_STATUS[err.code] ?? 400).json({ error: err.code, message: err.message });
      return;
    }
    const e = err as { type?: string; status?: number; message?: string };
    if (e?.type === 'entity.too.large') {
      res.status(413).json({ error: 'too_large', message: 'Images must be 10 MB or smaller.' });
      return;
    }
    console.error(err);
    res.status(e?.status ?? 500).json({ error: 'server_error', message: e?.message ?? 'Unexpected error.' });
  });

  return r;
}
