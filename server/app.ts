import express, { type NextFunction, type Request, type Response } from 'express';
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
import { apiRouter } from './api.ts';
import { mcpHandler } from './mcp.ts';
import { openRouterHelper, type HelperRunner } from './helper.ts';
import { createAuth } from './auth.ts';
import { createProblems, type Problems } from './problems.ts';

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
}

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

/** Every failure that reaches Express without a handler of its own: body parsing, /mcp, static files. */
function lastResort(problems: Problems) {
  return (err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const e = err as { type?: string; status?: number; message?: string; stack?: string };
    const where = `${req.method} ${req.path.replace(/\/\d+(?=\/|$)/g, '/:id')}`;
    const source = req.path === '/mcp' ? 'claude' : 'server';
    // The body itself is never recorded: parse errors can quote it.
    if (e?.type === 'entity.parse.failed') {
      problems.record({ level: 'warning', source, where, message: 'The request body is not valid JSON.' });
      if (!res.headersSent) res.status(400).json({ error: 'invalid_input', message: 'The request body is not valid JSON.' });
      return;
    }
    if (e?.type === 'entity.too.large') {
      problems.record({ level: 'warning', source, where, message: 'A request body over the size limit was refused.' });
      if (!res.headersSent) res.status(413).json({ error: 'too_large', message: 'The request is too large.' });
      return;
    }
    problems.record({ level: 'error', source, where, message: e?.message ?? String(err), stack: e?.stack, context: { status: e?.status } });
    if (!res.headersSent) res.status(500).json({ error: 'server_error', message: 'Unexpected error.' });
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

export async function startServer(opts: StartOptions = {}): Promise<Server & { problems: Problems }> {
  const dataDir = resolve(opts.dataDir ?? join(ROOT, 'data'));
  const db = openDb(join(dataDir, 'pm.db'));
  const domain = createDomain(db, { uploadsDir: join(dataDir, 'uploads') });
  const problems = createProblems(db);

  const publicUrl = opts.publicUrl ? new URL(opts.publicUrl) : null;
  if (publicUrl && !opts.ownerPassword) throw new Error('PM_OWNER_PASSWORD is required when PM_PUBLIC_URL is set.');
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
    app.post('/mcp', stampRefused(problems), express.json({ limit: '2mb' }), auth.requireBearer, mcpHandler(domain, problems));
    app.get('/mcp', mcpNotAllowed);
    app.delete('/mcp', mcpNotAllowed);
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
  }

  const config = {
    publicMode: !!publicUrl,
    mcpUrl: publicUrl ? new URL('/mcp', publicUrl.origin).href : null,
  };
  app.get('/api/config', (_req, res) => {
    res.json(config);
  });
  app.use('/api', express.json({ limit: '2mb' }), apiRouter(domain, opts.helper ?? openRouterHelper(), problems));

  const server = createServer(app);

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

  app.use(lastResort(problems));

  await new Promise<void>((done) => server.listen(opts.port ?? 4317, opts.host ?? '127.0.0.1', done));
  return Object.assign(server, { problems });
}
