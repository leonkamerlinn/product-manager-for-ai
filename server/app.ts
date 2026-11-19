import express, { type NextFunction, type Request, type Response } from 'express';
import { createServer, type Server } from 'node:http';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { localhostHostValidation } from '@modelcontextprotocol/sdk/server/middleware/hostHeaderValidation.js';
import { openDb } from './db.ts';
import { createDomain } from './domain/tasks.ts';
import { apiRouter } from './api.ts';
import { mcpHandler } from './mcp.ts';
import { claudeCliHelper, type HelperRunner } from './helper.ts';

const ROOT = resolve(fileURLToPath(import.meta.url), '../..');

export interface StartOptions {
  dataDir?: string;
  port?: number;
  host?: string;
  dev?: boolean;
  helper?: HelperRunner;
}

const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

/** Browsers send Origin on cross-site writes; refuse any that isn't this machine. */
function sameMachineOrigin(req: Request, res: Response, next: NextFunction) {
  const origin = req.headers.origin;
  if (req.method !== 'GET' && req.method !== 'HEAD' && origin && !LOCAL_ORIGIN.test(origin)) {
    res.status(403).json({ error: 'forbidden', message: 'Cross-origin request refused.' });
    return;
  }
  next();
}

export async function startServer(opts: StartOptions = {}): Promise<Server> {
  const dataDir = resolve(opts.dataDir ?? join(ROOT, 'data'));
  const domain = createDomain(openDb(join(dataDir, 'pm.db')), { uploadsDir: join(dataDir, 'uploads') });

  const app = express();
  app.disable('x-powered-by');
  app.use(localhostHostValidation());
  app.use(sameMachineOrigin);
  app.use(express.json({ limit: '2mb' }));

  app.use('/api', apiRouter(domain, opts.helper ?? claudeCliHelper));

  const mcpNotAllowed = (_req: Request, res: Response) => {
    res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null });
  };
  app.post('/mcp', mcpHandler(domain));
  app.get('/mcp', mcpNotAllowed);
  app.delete('/mcp', mcpNotAllowed);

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

  await new Promise<void>((done) => server.listen(opts.port ?? 4317, opts.host ?? '127.0.0.1', done));
  return server;
}
