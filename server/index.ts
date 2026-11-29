import type { AddressInfo } from 'node:net';
import { startServer } from './app.ts';

const dev = process.argv.includes('--dev');
const port = Number(process.env.PORT ?? 4317);
const publicUrl = process.env.PM_PUBLIC_URL?.trim() || undefined;

const server = await startServer({
  port,
  dev,
  dataDir: process.env.PM_DATA_DIR,
  host: process.env.PM_HOST || undefined,
  publicUrl,
  ownerPassword: process.env.PM_OWNER_PASSWORD,
});
const addr = server.address() as AddressInfo;
const url = publicUrl ? publicUrl.replace(/\/$/, '') : `http://127.0.0.1:${addr.port}`;

console.log(`PM app running${dev ? ' (dev)' : ''}: ${url}${publicUrl ? ` (listening on ${addr.address}:${addr.port})` : ''}`);
console.log(`MCP endpoint: ${url}/mcp${publicUrl ? ' (OAuth: sign in with the owner password)' : ''}`);
console.log(`Connect Claude Code once:  claude mcp add --transport http --scope user pm ${url}/mcp`);
console.log('Then, in a repo:            /pm:work');
if (!process.env.OPENROUTER_API_KEY) console.log('Helper: OPENROUTER_API_KEY is not set; the helper will say so when asked.');

// docker stop sends SIGTERM: finish open requests, then exit.
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    server.close(() => process.exit(0));
    server.closeIdleConnections();
    setTimeout(() => process.exit(0), 10_000).unref();
  });
}
