// Push end to end: a browser subscribes over the API, Claude submits a plan over MCP, and the push
// service receives a message only that browser can read. And what a phone may fetch before sign-in.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startServer } from '../server/app.ts';
import { browser, claims, service } from './support/webPush.ts';

const PASSWORD = 'correct horse battery staple';
const servers: Awaited<ReturnType<typeof startServer>>[] = [];
const clients: Client[] = [];

after(async () => {
  for (const c of clients) await c.close();
  for (const s of servers) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
});

async function freePort(): Promise<number> {
  const s = createNetServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const { port } = s.address() as AddressInfo;
  await new Promise((r) => s.close(r));
  return port;
}

async function start(opts: Parameters<typeof startServer>[0] = {}) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const server = await startServer({ dataDir: mkdtempSync(join(tmpdir(), 'pm-push-flow-')), port, helper: async () => ({ text: 'stub' }), ...opts });
  servers.push(server);
  const api = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'manual',
    });
    const data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text();
    return { status: res.status, data: data as any, type: res.headers.get('content-type') ?? '' };
  };
  return { base, api };
}

test('a plan from Claude reaches the subscribed browser as a push', async () => {
  const push = service();
  const { base, api } = await start({ pushPost: push.post });
  const mcp = new Client({ name: 'push-flow', version: '1.0.0' });
  await mcp.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
  clients.push(mcp);
  const tool = (name: string, args: Record<string, unknown>) => mcp.callTool({ name, arguments: args });

  // The browser asks for the server's key and subscribes with it.
  const key = await api('GET', '/api/push/key');
  assert.equal(key.status, 200);
  assert.equal(Buffer.from(key.data.key, 'base64url').length, 65);

  const phone = browser('https://push.example.net/send/phone');
  const on = await api('POST', '/api/push/subscribe', { subscription: phone.json, hello: true });
  assert.deepEqual(on, { status: 200, data: { subscribed: true, delivered: true }, type: on.type });
  assert.equal(push.sent.length, 1);
  assert.equal(push.sent[0].url, phone.json.endpoint);
  assert.match(phone.read(push.sent[0].body).body, /Notifications are on/);
  // Local mode has no public address to give the push service as a contact.
  assert.equal(claims(push.sent[0].headers.authorization).sub, 'mailto:owner@plan-desk.invalid');

  // Coming back to the page keeps the subscription in step without another hello.
  const again = await api('POST', '/api/push/subscribe', { subscription: phone.json });
  assert.deepEqual(again.data, { subscribed: true, delivered: null });
  assert.equal(push.sent.length, 1);

  // Claude plans a task: the phone hears about it.
  await tool('register_project', { name: 'shop' });
  const task = await api('POST', '/api/tasks', { project: 'shop', kind: 'issue', title: 'Fix the login button', body: 'It does nothing.', released: true });
  assert.equal(task.status, 201);
  await tool('claim_task', { task_id: task.data.id });
  await tool('submit_plan', { task_id: task.data.id, plan: 'Wire the handler.' });
  await push.arrived(2);
  assert.deepEqual(phone.read(push.sent[1].body), {
    title: 'Plan desk',
    body: `Read the plan: #${task.data.id} Fix the login button (shop)`,
    url: `/#/t/${task.data.id}`,
    tag: 'pm-needs-you',
  });

  // What isn't a subscription is refused.
  const bad = await api('POST', '/api/push/subscribe', { subscription: { endpoint: 'http://127.0.0.1:9/x', keys: phone.json.keys } });
  assert.equal(bad.status, 400);
  assert.equal(bad.data.error, 'invalid_input');

  // Switched off: the next plan is not pushed.
  const off = await api('POST', '/api/push/unsubscribe', { endpoint: phone.json.endpoint });
  assert.deepEqual(off.data, { subscribed: false });
  const second = await api('POST', '/api/tasks', { project: 'shop', kind: 'issue', title: 'Another', body: '', released: true });
  await tool('claim_task', { task_id: second.data.id });
  await tool('submit_plan', { task_id: second.data.id, plan: 'p' });
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(push.sent.length, 2);
});

test('public mode: a phone can fetch what it needs to install the app, and nothing else, before sign-in', async () => {
  const push = service();
  // The server believes it is at its public address; the test reaches it on this machine.
  const port = await freePort();
  const publicUrl = 'https://pm.example.com';
  const here = `http://127.0.0.1:${port}`;
  const server = await startServer({
    dataDir: mkdtempSync(join(tmpdir(), 'pm-push-public-')),
    port,
    publicUrl,
    ownerPassword: PASSWORD,
    helper: async () => ({ text: 'stub' }),
    pushPost: push.post,
  });
  servers.push(server);
  const get = (path: string, headers: Record<string, string> = {}) => fetch(here + path, { headers, redirect: 'manual' });

  const manifest = await get('/manifest.webmanifest');
  assert.equal(manifest.status, 200);
  assert.match(manifest.headers.get('content-type') ?? '', /manifest\+json/);
  const m = (await manifest.json()) as { name: string; display: string; start_url: string; icons: { src: string; sizes: string; purpose?: string }[] };
  assert.equal(m.name, 'Plan desk');
  assert.equal(m.display, 'standalone');
  assert.equal(m.start_url, '/');
  assert.ok(m.icons.some((i) => i.purpose === 'maskable'), 'Android crops the icon to its own shape');
  for (const icon of m.icons) {
    const res = await get(icon.src);
    assert.equal(res.status, 200, icon.src);
    assert.equal(res.headers.get('content-type'), 'image/png');
    // A PNG's size is in its header: the file is the size the manifest says.
    const png = Buffer.from(await res.arrayBuffer());
    assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, icon.sizes, icon.src);
  }
  const touch = await get('/apple-touch-icon.png');
  assert.equal(touch.status, 200);
  assert.equal(Buffer.from(await touch.arrayBuffer()).readUInt32BE(16), 180);
  const worker = await get('/sw.js');
  assert.equal(worker.status, 200);
  assert.match(worker.headers.get('content-type') ?? '', /javascript/);

  // Everything else still needs the owner.
  assert.equal((await get('/')).status, 302);
  assert.equal((await get('/api/push/key')).status, 401);
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(here + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), redirect: 'manual' });
  const phone = browser();
  assert.equal((await post('/api/push/subscribe', { subscription: phone.json, hello: true })).status, 401);
  assert.equal(push.sent.length, 0);

  // Signed in, the browser subscribes; the push service is told the app's own address as the contact.
  const login = await fetch(`${here}/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ password: PASSWORD, next: '/' }).toString(),
    redirect: 'manual',
  });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const on = await post('/api/push/subscribe', { subscription: phone.json, hello: true }, { cookie });
  assert.deepEqual(await on.json(), { subscribed: true, delivered: true });
  assert.equal(claims(push.sent[0].headers.authorization).sub, publicUrl);
  // A subscription from another site's page is refused even with the cookie.
  const csrf = await post('/api/push/subscribe', { subscription: browser().json }, { cookie, origin: 'https://evil.example' });
  assert.equal(csrf.status, 403);
});

test('the contact given to push services can be set, and must be a mailto: or https: address', async () => {
  const push = service();
  const { api } = await start({ pushPost: push.post, pushContact: 'mailto:ops@example.org' });
  await api('POST', '/api/push/subscribe', { subscription: browser().json, hello: true });
  assert.equal(claims(push.sent[0].headers.authorization).sub, 'mailto:ops@example.org');

  for (const contact of ['ops@example.org', 'http://example.org', 'mailto:', 'https://']) {
    await assert.rejects(
      startServer({ dataDir: mkdtempSync(join(tmpdir(), 'pm-push-contact-')), port: 0, pushContact: contact }),
      /PM_PUSH_CONTACT/,
      contact,
    );
  }
});

test('a push service that refuses the hello is reported to the page, and the subscription is kept', async () => {
  const push = service(() => 403);
  const { api } = await start({ pushPost: push.post });
  const warn = console.warn;
  console.warn = () => {};
  try {
    const on = await api('POST', '/api/push/subscribe', { subscription: browser().json, hello: true });
    assert.deepEqual(on.data, { subscribed: true, delivered: false });
  } finally {
    console.warn = warn;
  }
  const problems = await api('GET', '/api/problems?filter=warnings');
  assert.match(JSON.stringify(problems.data), /push service answered 403/i);
});
