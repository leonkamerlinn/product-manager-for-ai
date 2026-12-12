import express, { type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { createServer, type Server } from 'node:http';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  hostHeaderValidation,
  localhostHostValidation,
} from '@modelcontextprotocol/sdk/server/middleware/hostHeaderValidation.js';
import { openDb } from './db.ts';
import { createDomain } from './domain/tasks.ts';
import { apiRouter, errorHandler } from './api.ts';
import { mcpHandler } from './mcp.ts';
import { runnerRouter } from './runnerApi.ts';
import { openRouterHelper, type HelperRunner } from './helper.ts';
import { createAuth } from './auth.ts';
import { createProblems, type Problems } from './problems.ts';
import { createPush, pushRouter, watchNeedsYou } from './push.ts';
import type { Post } from './publicPost.ts';

const ROOT = resolve(fileURLToPath(import.meta.url), '../..');

export interface StartOptions {
  dataDir?: string;
  port?: number;
  host?: string;
  dev?: boolean;
  helper?: HelperRunner;
  /**
   * Public mode: the URL people and MCP clients use (e.g. https://pm.example.com).
   * Turns on the owner login for the UI and OAuth for /mcp. Without it the app is local-only.
   */
  publicUrl?: string;
  /** Required in public mode. */
  ownerPassword?: string;
  /**
   * The contact that goes to a push service with every push, as a mailto: or https: address
   * (PM_PUSH_CONTACT). Without it: the public URL, or a placeholder when the app is local-only.
   */
  pushContact?: string;
  /** For tests: stands in for the push services. */
  pushPost?: Post;
}

/**
 * What a phone fetches without the owner's cookie when it installs the app or wakes its service
 * worker. They are the same for everyone and hold nothing private.
 */
const INSTALL_FILES = ['/manifest.webmanifest', '/sw.js', '/icon-192.png', '/icon-512.png', '/apple-touch-icon.png'];
/** A push service wants a contact with every push. A local-only app has no address of its own to give. */
const NO_CONTACT = 'mailto:owner@plan-desk.invalid';

const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

/** Browsers send Origin on cross-site writes; refuse any that isn't ours. */
function sameOrigin(allowed: string | null) {
  return (req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (req.method !== 'GET' && req.method !== 'HEAD' && origin && origin !== allowed && !LOCAL_ORIGIN.test(origin)) {
      res.status(403).json({ error: 'forbidden', message: 'Cross-origin request refused.' });
      return;
    }
    next();
  };
}

/** A bearer token that failed verification: Claude's call arrived but was refused (sign-in expired). */
function stampRefused(problems: Problems) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (/^Bearer\s+\S/i.test(req.headers.authorization ?? '')) {
      res.on('finish', () => {
        if (res.statusCode === 401) problems.noteRefusedCall();
      });
    }
    next();
  };
}

/** The runner's bodies: 512 KB for the live view's two routes (a batch of the feed, a git snapshot), 256 KB for the rest. */
const runnerBody = { small: express.json({ limit: '256kb' }), big: express.json({ limit: '512kb' }) };
const runnerJson: RequestHandler = (req, res, next) => (/^\/tasks\/\d+\/(activity|git)$/.test(req.path) ? runnerBody.big : runnerBody.small)(req, res, next);

export async function startServer(opts: StartOptions = {}): Promise<Server & { problems: Problems }> {
  const publicUrl = opts.publicUrl ? new URL(opts.publicUrl) : null;
  if (publicUrl && !opts.ownerPassword) throw new Error('PM_OWNER_PASSWORD is required when PM_PUBLIC_URL is set.');
  const pushContact = opts.pushContact?.trim();
  if (pushContact && !/^(mailto:\S+@\S+|https:\/\/\S+)$/.test(pushContact)) {
    throw new Error('PM_PUSH_CONTACT must be a mailto: or https: address, for example mailto:you@example.com.');
  }

  const dataDir = resolve(opts.dataDir ?? join(ROOT, 'data'));
  const db = openDb(join(dataDir, 'pm.db'));
  const domain = createDomain(db, { uploadsDir: join(dataDir, 'uploads') });
  const problems = createProblems(db);
  const push = createPush(db, {
    subject: pushContact || (publicUrl?.protocol === 'https:' ? publicUrl.origin : NO_CONTACT),
    problems,
    post: opts.pushPost,
  });
  const auth = publicUrl ? createAuth({ db, publicUrl, ownerPassword: opts.ownerPassword!, problems }) : null;

  const app = express();
  app.disable('x-powered-by');
  // No page of this app may be framed (the login and OAuth consent pages above all).
  app.use((_req, res, next) => {
    res.set('X-Frame-Options', 'DENY');
    res.set('Content-Security-Policy', "frame-ancestors 'none'");
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'same-origin');
    next();
  });
  const mcpNotAllowed = (_req: Request, res: Response) => {
    res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null });
  };

  if (auth && publicUrl) {
    // Behind Caddy on a private Docker network: trust its X-Forwarded-For for client IPs.
    app.set('trust proxy', 'loopback, uniquelocal');
    // Our public host, plus localhost for health checks from inside the container.
    app.use(hostHeaderValidation([publicUrl.hostname, 'localhost', '127.0.0.1']));
    app.get('/healthz', (_req, res) => {
      res.type('text').send('ok');
    });
    // OAuth endpoints and the login page. None of them acts on a cookie alone, so no origin check.
    app.use(auth.router);
    // MCP: a bearer token, no cookies, so no origin check.
    // The bearer check comes first, so a body from someone who isn't signed in is never parsed.
    app.post('/mcp', stampRefused(problems), auth.requireBearer, express.json({ limit: '2mb' }), mcpHandler(domain, problems));
    app.get('/mcp', mcpNotAllowed);
    app.delete('/mcp', mcpNotAllowed);
    // A runner: its own kind of bearer token (the `runner` scope), which opens nothing else.
    app.use('/runner', auth.requireRunner, runnerJson, runnerRouter(domain, problems));
    // The source when it is there (dev, tests), the build otherwise (the Docker image has no web/).
    const webPublic = join(ROOT, 'web/public');
    app.get(INSTALL_FILES, express.static(existsSync(webPublic) ? webPublic : join(ROOT, 'dist/web'), { index: false }));
    // Everything else is the owner's: the UI and /api.
    app.use(sameOrigin(publicUrl.origin), auth.requireOwner);
  } else {
    app.use(localhostHostValidation());
    app.use(sameOrigin(null));
    app.get('/healthz', (_req, res) => {
      res.type('text').send('ok');
    });
    app.post('/mcp', express.json({ limit: '2mb' }), mcpHandler(domain, problems));
    app.get('/mcp', mcpNotAllowed);
    app.delete('/mcp', mcpNotAllowed);
    app.use('/runner', runnerJson, runnerRouter(domain, problems));
  }

  const config = {
    publicMode: !!publicUrl,
    mcpUrl: publicUrl ? new URL('/mcp', publicUrl.origin).href : null,
  };
  app.get('/api/config', (_req, res) => {
    res.json(config);
  });
  app.use('/api/push', express.json({ limit: '16kb' }), pushRouter(push));
  app.use('/api', express.json({ limit: '2mb' }), apiRouter(domain, opts.helper ?? openRouterHelper(), problems));

  const server = createServer(app);

  // A task starts to need the user: the browsers that switched on Notify me hear it, open or not.
  const watch = watchNeedsYou(domain, push, {
    onError: (e) => {
      const err = e instanceof Error ? e : new Error(String(e));
      problems.record({ level: 'error', source: 'server', where: 'push', message: err.message, stack: err.stack });
    },
  });
  server.on('close', () => watch.stop());

  if (opts.dev) {
    const { createServer: createVite } = await import('vite');
    const vite = await createVite({
      configFile: join(ROOT, 'vite.config.ts'),
      server: { middlewareMode: true, hmr: { server } },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const dist = join(ROOT, 'dist/web');
    if (existsSync(dist)) {
      app.use(express.static(dist));
    } else {
      app.get('/', (_req, res) => {
        res.type('text').send('The UI is not built yet. Run `npm start` (builds and starts) or `npm run dev`.');
      });
    }
  }

  // Everything that reaches Express without a handler of its own: body parsing, /mcp, the sign-in routes.
  app.use(errorHandler(problems));

  await new Promise<void>((done) => server.listen(opts.port ?? 4317, opts.host ?? '127.0.0.1', done));
  return Object.assign(server, { problems });
}
