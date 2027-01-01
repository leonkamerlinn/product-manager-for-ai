// The runner's local API: HTTP over a Unix socket in the runner's folder, for the desktop app. Only
// the Mac user it belongs to can open the socket, and no web page can reach one.
//
// Agents run as the same user. So nothing here accepts a plan, pushes, opens a pull request or
// merges: those are buttons of the app, which do not come through here. Tasks are closed only while
// the agent of a chat is at work, and the owner can undo it.
import { chmodSync, mkdirSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { connect } from 'node:net';
import { join } from 'node:path';
import { z } from 'zod';
import type { ChatEvent, Chats } from '../chat/chats.ts';
import { closeInput } from '../chat/close.ts';
import { configPath, loadConfig, saveConfig } from '../config.ts';
import type { Runner } from '../loop.ts';
import { change, shownSettings } from '../settings.ts';

export type LocalEvent = ChatEvent | { type: 'state' };

export interface LocalApi {
  /** The socket. */
  path: string;
  /** Tells every window that is open. */
  publish(event: LocalEvent): void;
  close(): Promise<void>;
}

export const socketPath = (home: string) => join(home, 'runner.sock');

/** Ten pictures of 5 MB, as base64, and the words. */
const BODY_MAX = 80 * 1024 * 1024;
/** A line now and then, so a window whose runner is gone notices. */
const BEAT_MS = 15_000;

class NotFound extends Error {}
class BadRequest extends Error {}

const image = z.object({ media_type: z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp']), data: z.string() });
const setup = { account: z.string().optional(), model: z.string().nullable().optional(), effort: z.string().nullable().optional() };
const paths = z.array(z.string()).nullable().default(null);
const shapes = {
  create: z.object({ project: z.string(), text: z.string(), images: z.array(image).optional(), ...setup }),
  message: z.object({ text: z.string(), images: z.array(image).optional(), now: z.boolean().optional(), ...setup }),
  answer: z.object({ question: z.string(), allow: z.boolean(), message: z.string().optional(), answers: z.record(z.string(), z.string()).optional() }),
  undo: z.object({ n: z.number().int() }),
  keep: z.object({ paths, message: z.string().nullable().default(null) }),
  discard: z.object({ paths }),
  close: z.object(closeInput),
  reopened: z.object({ tasks: z.array(z.number().int().positive()).min(1) }),
};

async function bodyOf(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > BODY_MAX) throw new BadRequest('The message is too large.');
    chunks.push(chunk);
  }
  if (!size) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new BadRequest('The call is not valid JSON.');
  }
}

/** Does something answer on the socket? */
const answers = (path: string) =>
  new Promise<boolean>((done) => {
    const socket = connect(path);
    socket.on('connect', () => {
      socket.destroy();
      done(true);
    });
    socket.on('error', () => done(false));
  });

/** Is there a runner of this folder that answers? */
export const runnerAnswers = (home: string) => answers(socketPath(home));

export async function startLocalApi(o: {
  home: string;
  runner: Pick<Runner, 'status' | 'stopRun' | 'startRun' | 'stoppedByOwner' | 'lostWork' | 'sync'>;
  chats: Chats;
  log?: (line: string) => void;
}): Promise<LocalApi> {
  const { home, runner, chats } = o;
  const path = socketPath(home);
  const streams = new Set<ServerResponse>();

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://runner');
    const [area, id, what, name, ...rest] = url.pathname.split('/').slice(1);
    const json = (data: unknown) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    const read = async <T>(shape: z.ZodType<T>): Promise<T> => shape.parse(await bodyOf(req));
    const call = `${req.method} ${area}`;
    if (rest.length) throw new NotFound();

    if (call === 'GET state' && id === undefined) return json({ runner: runner.status(), chats: chats.list(), stopped: runner.stoppedByOwner(), lost: runner.lostWork() });
    if (call === 'GET events' && id === undefined) {
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      res.write('\n');
      streams.add(res);
      res.on('close', () => streams.delete(res));
      return;
    }
    if (call === 'POST sync' && id === undefined) {
      await runner.sync();
      return json({ ok: true });
    }
    if (call === 'GET settings' && id === undefined) return json(await shownSettings(home));
    if (call === 'PATCH settings' && id === undefined) {
      // First the call, whole: nothing else changes the file between reading it and writing it.
      const patch = await bodyOf(req);
      const { config, changed } = change(loadConfig(home), patch, configPath(home));
      if (changed.length) saveConfig(home, config);
      return json(await shownSettings(home));
    }
    if (call === 'POST runs' && /^\d+$/.test(id ?? '') && name === undefined) {
      if (what === 'stop') {
        if (!runner.stopRun(Number(id))) throw new Error(`Task #${id} is not running.`);
        return json({ ok: true });
      }
      if (what === 'start') {
        await runner.startRun(Number(id));
        return json({ ok: true });
      }
    }
    if (call === 'POST chats' && id === undefined) return json(chats.create(await read(shapes.create)));

    if (area !== 'chats' || !/^\d+$/.test(id ?? '')) throw new NotFound();
    const chat = Number(id);
    const there = () => chats.list().find((c) => c.id === chat);
    if (!there()) throw new NotFound(`There is no chat ${chat}.`);
    if (req.method === 'GET') {
      if (what === undefined) return json(chats.view(chat));
      if (what === 'images' && name) {
        const picture = chats.image(chat, name);
        if (!picture) throw new NotFound();
        const type = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }[name.slice(name.lastIndexOf('.') + 1)];
        res.writeHead(200, { 'content-type': type ?? 'application/octet-stream' });
        res.end(picture);
        return;
      }
      throw new NotFound();
    }
    if (req.method !== 'POST' || name !== undefined) throw new NotFound();
    switch (what) {
      case 'messages':
        return json(chats.send(chat, await read(shapes.message)));
      case 'stop':
        return json({ back: await chats.halt(chat), chat: there() });
      case 'answer':
        chats.answer(chat, await read(shapes.answer));
        return json(there());
      case 'undo':
        await chats.undo(chat, (await read(shapes.undo)).n);
        return json(there());
      case 'keep': {
        const kept = await read(shapes.keep);
        await chats.keep(chat, kept.paths, kept.message);
        return json(there());
      }
      case 'discard':
        await chats.discard(chat, (await read(shapes.discard)).paths);
        return json(there());
      // The chat's own tool, for its agent.
      case 'close-tasks':
        return json({ tasks: await chats.closeTasks(chat, (await read(shapes.close)).tasks) });
      // The app reopened them, with the owner's sign-in. Here it is only written down.
      case 'reopened':
        chats.reopened(chat, (await read(shapes.reopened)).tasks);
        return json(there());
      case 'close':
        await chats.close(chat);
        return json({ ok: true });
      default:
        throw new NotFound();
    }
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((e: Error) => {
      const [status, error, message] =
        e instanceof NotFound
          ? [404, 'not_found', e.message || 'The runner has no such call.']
          : e instanceof z.ZodError
            ? [400, 'bad_request', e.issues.map((i) => `${i.path.join('.') || 'The call'}: ${i.message}`).join(' ')]
            : e instanceof BadRequest
              ? [400, 'bad_request', e.message]
              : [409, 'refused', e.message];
      if (res.headersSent) return res.destroy();
      res.writeHead(status as number, { 'content-type': 'application/json', connection: 'close' });
      res.end(JSON.stringify({ error, message }));
    });
  });

  if (await answers(path)) throw new Error(`A runner already answers on ${path}.`);
  // Left by a runner that was killed.
  rmSync(path, { force: true });
  mkdirSync(home, { recursive: true });
  await new Promise<void>((done, fail) => {
    server.once('error', fail);
    // Made for its owner only from the first moment on.
    const before = process.umask(0o177);
    try {
      server.listen(path, () => done());
    } finally {
      process.umask(before);
    }
  });
  chmodSync(path, 0o600);
  const beat = setInterval(() => {
    for (const s of streams) s.write('\n');
  }, BEAT_MS);
  beat.unref();

  let closed: Promise<void> | null = null;
  return {
    path,
    publish(event) {
      const line = `${JSON.stringify(event)}\n`;
      for (const s of streams) s.write(line);
    },
    close() {
      closed ??= new Promise<void>((done) => {
        clearInterval(beat);
        for (const s of streams) s.end();
        server.close(() => done());
        server.closeAllConnections();
        // Node takes the socket's file away as it closes.
      });
      return closed;
    },
  };
}
