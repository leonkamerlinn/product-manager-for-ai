// What a runner calls: a program on the user's machine that starts agents for tasks. It reads its
// work and reports how each run is going, and closes the tasks that the user asks for in a chat. It
// cannot answer questions or accept plans: those stay with the user (the UI).
import { Router } from 'express';
import { DomainError, type Domain } from './domain/tasks.ts';
import { errorHandler, id } from './api.ts';
import { eventStream } from './events.ts';
import type { Problems } from './problems.ts';

const PROBLEMS_PER_MINUTE = 20;
const cut = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : undefined);

/** What a runner adds to a problem: short values under short names, nothing nested. */
function contextOf(raw: unknown): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw).slice(0, 20)) {
    if (typeof v === 'string') out[k.slice(0, 50)] = v.slice(0, 500);
    else if (typeof v === 'number' && Number.isFinite(v)) out[k.slice(0, 50)] = v;
  }
  return out;
}

export function runnerRouter(domain: Domain, problems: Problems): Router {
  const r = Router();
  let reports: number[] = [];

  r.get('/events', eventStream(domain, problems));

  r.put('/hello', (req, res) => {
    res.json({ runner: domain.runnerHello(req.body) });
  });

  /** The runner's work, and where the tasks it has worktrees for stand (`have`: their ids, comma-separated). */
  r.get('/queue', (req, res) => {
    const runner = typeof req.query.runner === 'string' ? req.query.runner : '';
    if (!runner) throw new DomainError('invalid_input', 'Say which runner asks: /runner/queue?runner=<id>.');
    const have = typeof req.query.have === 'string' ? req.query.have.split(',').map(Number) : [];
    res.json(domain.runnerQueue(runner, have));
  });

  r.put('/tasks/:id/runtime', (req, res) => {
    res.json({ runtime: domain.setRuntime(id(req), req.body) });
  });

  /** What became of a build that an agent of the runner handed in. 409: it no longer waits for that. */
  r.post('/tasks/:id/hand-ins/:handIn', (req, res) => {
    res.json({ hand_in: domain.handInResult(id(req), Number(req.params.handIn), req.body) });
  });

  /** A build by an agent that has no tool of Plan desk begins: what it is told. 409: the task waits for something else. */
  r.post('/tasks/:id/build', (req, res) => {
    res.json(domain.beginBuild(id(req), req.body));
  });

  /** What came of that build: it is handed in, or the agent gave up. */
  r.post('/tasks/:id/built', (req, res) => {
    res.json({ hand_in: domain.built(id(req), req.body) });
  });

  /** One of the user's pictures on the task. */
  r.get('/tasks/:id/pictures/:name', (req, res) => {
    const picture = domain.picturesOf(id(req)).find((p) => p.name === req.params.name);
    if (!picture) throw new DomainError('not_found', 'The task has no such picture.');
    res.sendFile(picture.path, { headers: { 'Content-Type': 'application/octet-stream', 'Content-Security-Policy': "default-src 'none'" } });
  });

  /** What the owner and the task's next agent must know: where the files of an old copy are. */
  r.post('/tasks/:id/notes', (req, res) => {
    res.status(201).json({ note: domain.claudeAddNote(id(req), req.body?.text) });
  });

  /** The user asked an agent in a chat to close these. What became of each. */
  r.post('/close-tasks', (req, res) => {
    res.json({ tasks: domain.closeAsked(req.body?.tasks) });
  });

  r.post('/problems', (req, res) => {
    const t = Date.now();
    reports = reports.filter((at) => at > t - 60_000);
    if (reports.length >= PROBLEMS_PER_MINUTE) {
      res.status(429).json({ error: 'too_many', message: 'Too many reports. Try again in a minute.' });
      return;
    }
    const message = cut(req.body?.message, 2000)?.trim();
    if (!message) throw new DomainError('invalid_input', 'A problem needs a message.');
    reports.push(t);
    problems.record({
      level: req.body?.level === 'error' ? 'error' : 'warning',
      source: 'runner',
      where: cut(req.body?.where, 200) || 'runner',
      message,
      context: contextOf(req.body?.context),
    });
    res.status(204).end();
  });

  r.use((_req, res) => {
    res.status(404).json({ error: 'not_found', message: 'No such runner route.' });
  });

  r.use(errorHandler(problems));

  return r;
}
