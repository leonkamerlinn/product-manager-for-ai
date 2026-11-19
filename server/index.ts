import type { AddressInfo } from 'node:net';
import { startServer } from './app.ts';

const dev = process.argv.includes('--dev');
const port = Number(process.env.PORT ?? 4317);

const server = await startServer({ port, dev, dataDir: process.env.PM_DATA_DIR });
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

console.log(`PM app running${dev ? ' (dev)' : ''}: ${url}`);
console.log(`MCP endpoint: ${url}/mcp`);
console.log(`Connect Claude Code once:  claude mcp add --transport http --scope user pm ${url}/mcp`);
console.log('Then, in a repo:            /pm:work');
