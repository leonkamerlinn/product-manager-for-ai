// The live stream of changes. The web UI (/api/events) and a runner (/runner/events) listen to the
// same one: a line for each change to a task or project, and one when the Problems page changed.
import type { RequestHandler } from 'express';
import type { ChangeEvent, Domain } from './domain/tasks.ts';
import type { Problems } from './problems.ts';

/** `agent`: also the live view's events, `{"type":"agent","taskId":N,"part":"feed"|"git"}` (the browser's stream; a runner has no use for them). */
export function eventStream(domain: Domain, problems: Problems, opts: { agent?: boolean } = {}): RequestHandler {
  return (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.write(': connected\n\n');
    const onChange = (e: ChangeEvent) => res.write(`data: ${JSON.stringify(e)}\n\n`);
    // Problems are their own event type: only the header count and the Problems page reload on them.
    const onProblems = () => res.write('data: {"type":"problems"}\n\n');
    const onAgent = (e: { taskId: number; part: 'feed' | 'git' }) => res.write(`data: ${JSON.stringify({ type: 'agent', taskId: e.taskId, part: e.part })}\n\n`);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    domain.events.on('change', onChange);
    problems.events.on('problems', onProblems);
    if (opts.agent) domain.agentEvents.on('agent', onAgent);
    req.on('close', () => {
      clearInterval(ping);
      domain.events.off('change', onChange);
      problems.events.off('problems', onProblems);
      domain.agentEvents.off('agent', onAgent);
    });
  };
}
