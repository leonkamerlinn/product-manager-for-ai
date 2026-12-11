// Public mode: the owner login for the UI and OAuth (DCR + PKCE) for MCP clients such as claude.ai.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer as createNetServer } from 'node:net';
import { request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startServer } from '../server/app.ts';
import { clientKey } from '../server/auth.ts';

const PASSWORD = 'correct horse battery staple';
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
let server: Awaited<ReturnType<typeof startServer>>;
let base: string;

async function freePort(): Promise<number> {
  const s = createNetServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const { port } = s.address() as AddressInfo;
  await new Promise((r) => s.close(r));
  return port;
}

before(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  server = await startServer({
    dataDir: mkdtempSync(join(tmpdir(), 'pm-auth-')),
    port,
    publicUrl: base,
    ownerPassword: PASSWORD,
    helper: async () => ({ text: 'stub' }),
  });
});

after(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});

const noFollow = { redirect: 'manual' as const };

function form(data: Record<string, string>) {
  return { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(data).toString(), ...noFollow };
}

function pkce() {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

async function register(): Promise<string> {
  const r = await fetch(`${base}/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'Claude', redirect_uris: [CALLBACK], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'] }),
  });
  assert.equal(r.status, 201);
  return ((await r.json()) as { client_id: string }).client_id;
}

async function authorize(clientId: string, challenge: string, password = PASSWORD) {
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: CALLBACK,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'st-1',
    resource: `${base}/mcp`,
  });
  const page = await fetch(`${base}/authorize?${q}`, noFollow);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Claude<\/strong> wants to read and plan your tasks/);
  assert.match(html, /claude\.ai/);
  const requestId = html.match(/name="request" value="([^"]+)"/)![1];
  return fetch(`${base}/oauth/approve`, form({ request: requestId, password, decision: 'allow' }));
}

/** What /mcp answers to a tools/list with this access token. */
async function mcpStatus(accessToken: string): Promise<number> {
  const r = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  await r.arrayBuffer();
  return r.status;
}

async function token(data: Record<string, string>) {
  const r = await fetch(`${base}/token`, { ...form(data) });
  return { status: r.status, body: (await r.json()) as any };
}

test('an MCP request without a token gets 401 pointing at the resource metadata', async () => {
  const r = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: '{}',
  });
  assert.equal(r.status, 401);
  const header = r.headers.get('www-authenticate') ?? '';
  assert.match(header, new RegExp(`resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`));

  const prm = (await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json()) as any;
  assert.equal(prm.resource, `${base}/mcp`);
  assert.equal(prm.authorization_servers[0], `${base}/`);

  const as = (await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json()) as any;
  assert.deepEqual(as.code_challenge_methods_supported, ['S256']);
  assert.equal(as.registration_endpoint, `${base}/register`);
});

test('the connector flow: register, consent with the password, PKCE token, MCP works, refresh rotates', async () => {
  const clientId = await register();
  const { verifier, challenge } = pkce();

  const wrong = await authorize(clientId, challenge, 'not the password');
  assert.equal(wrong.status, 401);
  assert.match(await wrong.text(), /Wrong password/);

  const ok = await authorize(clientId, challenge);
  assert.equal(ok.status, 302);
  const back = new URL(ok.headers.get('location')!);
  assert.equal(back.origin + back.pathname, CALLBACK);
  assert.equal(back.searchParams.get('state'), 'st-1');
  const code = back.searchParams.get('code')!;
  assert.ok(code);

  const badVerifier = await token({ grant_type: 'authorization_code', client_id: clientId, code, code_verifier: pkce().verifier, redirect_uri: CALLBACK });
  assert.equal(badVerifier.status, 400);

  const t = await token({ grant_type: 'authorization_code', client_id: clientId, code, code_verifier: verifier, redirect_uri: CALLBACK, resource: `${base}/mcp` });
  assert.equal(t.status, 200, JSON.stringify(t.body));
  assert.ok(t.body.access_token && t.body.refresh_token);
  assert.equal(t.body.token_type, 'bearer');

  // A code works once.
  const again = await token({ grant_type: 'authorization_code', client_id: clientId, code, code_verifier: verifier, redirect_uri: CALLBACK });
  assert.equal(again.status, 400);

  // The token opens MCP.
  const mcp = new Client({ name: 'auth-test', version: '1.0.0' });
  await mcp.connect(
    new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${t.body.access_token}` } },
    }),
  );
  const { tools } = await mcp.listTools();
  assert.ok(tools.some((x) => x.name === 'wait_for_activity'));
  await mcp.close();

  // Refresh rotates: once the new token is in use, the old refresh token stops working.
  const r1 = await token({ grant_type: 'refresh_token', client_id: clientId, refresh_token: t.body.refresh_token });
  assert.equal(r1.status, 200);
  assert.notEqual(r1.body.access_token, t.body.access_token);
  assert.equal(await mcpStatus(r1.body.access_token), 200);
  const r2 = await token({ grant_type: 'refresh_token', client_id: clientId, refresh_token: t.body.refresh_token });
  assert.equal(r2.status, 400);

  // A made-up token is refused.
  const forged = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer nope' },
    body: '{}',
  });
  assert.equal(forged.status, 401);
});

// ---------- a refresh whose answer was lost ----------

/** A client that signed in: its id and first pair of tokens. */
async function signedIn() {
  const clientId = await register();
  const { verifier, challenge } = pkce();
  const ok = await authorize(clientId, challenge);
  const code = new URL(ok.headers.get('location')!).searchParams.get('code')!;
  const t = await token({ grant_type: 'authorization_code', client_id: clientId, code, code_verifier: verifier, redirect_uri: CALLBACK });
  assert.equal(t.status, 200);
  const refresh = (refresh_token: string) => token({ grant_type: 'refresh_token', client_id: clientId, refresh_token });
  return { clientId, first: t.body as { access_token: string; refresh_token: string }, refresh };
}

test('a refresh token used again within 60 seconds works and cancels the pair that was lost', async () => {
  const { first, refresh } = await signedIn();
  // The answer to this one never reached the client.
  const lost = await refresh(first.refresh_token);
  assert.equal(lost.status, 200);
  // So it asks again with the token it still has.
  const again = await refresh(first.refresh_token);
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.notEqual(again.body.access_token, lost.body.access_token);
  assert.notEqual(again.body.refresh_token, lost.body.refresh_token);

  assert.equal(await mcpStatus(lost.body.access_token), 401, 'the pair nobody received is cancelled');
  assert.equal((await refresh(lost.body.refresh_token)).status, 400);
  assert.equal(await mcpStatus(again.body.access_token), 200);
  assert.equal((await refresh(first.refresh_token)).status, 400, 'the new token is in use: the old one is done');
  assert.equal((await refresh(again.body.refresh_token)).status, 200, 'and the client goes on as usual');

  // A second use is also what a stolen token would look like, so the owner is told.
  const told = server.problems.list('open').find((x) => /used a second time/.test(x.title));
  assert.ok(told, JSON.stringify(server.problems.list('open').map((x) => x.title)));
  assert.equal(told.source, 'sign-in');
  assert.equal(told.level, 'warning');
});

test('once the new token was used, the old refresh token is refused', async () => {
  // The new access token is used.
  const a = await signedIn();
  const a1 = await a.refresh(a.first.refresh_token);
  assert.equal(await mcpStatus(a1.body.access_token), 200);
  assert.equal((await a.refresh(a.first.refresh_token)).status, 400);
  assert.equal(await mcpStatus(a1.body.access_token), 200, 'the pair in use is untouched');

  // Or the new refresh token is.
  const b = await signedIn();
  const b1 = await b.refresh(b.first.refresh_token);
  const b2 = await b.refresh(b1.body.refresh_token);
  assert.equal(b2.status, 200);
  assert.equal((await b.refresh(b.first.refresh_token)).status, 400);
  assert.equal(await mcpStatus(b2.body.access_token), 200);
});

test('after 60 seconds the old refresh token is refused', async (t) => {
  const { first, refresh } = await signedIn();
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const r1 = await refresh(first.refresh_token);
  assert.equal(r1.status, 200);
  t.mock.timers.tick(59_000);
  const inTime = await refresh(first.refresh_token);
  assert.equal(inTime.status, 200, 'still inside the minute');
  // The second use did not start a new minute.
  t.mock.timers.tick(2_000);
  assert.equal((await refresh(first.refresh_token)).status, 400);
  assert.equal(await mcpStatus(inTime.body.access_token), 200, 'the last pair issued is the one that works');
});

test('deny returns access_denied to the client', async () => {
  const clientId = await register();
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: CALLBACK,
    code_challenge: pkce().challenge,
    code_challenge_method: 'S256',
    state: 'st-2',
  });
  const html = await (await fetch(`${base}/authorize?${q}`)).text();
  const requestId = html.match(/name="request" value="([^"]+)"/)![1];
  const r = await fetch(`${base}/oauth/approve`, form({ request: requestId, decision: 'deny' }));
  assert.equal(r.status, 302);
  const back = new URL(r.headers.get('location')!);
  assert.equal(back.searchParams.get('error'), 'access_denied');
  assert.equal(back.searchParams.get('state'), 'st-2');
  assert.equal(back.searchParams.get('code'), null);
});

test('a token for another resource is refused', async () => {
  const clientId = await register();
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: CALLBACK,
    code_challenge: pkce().challenge,
    code_challenge_method: 'S256',
    resource: 'https://elsewhere.example/mcp',
  });
  const r = await fetch(`${base}/authorize?${q}`, noFollow);
  assert.equal(r.status, 302);
  assert.equal(new URL(r.headers.get('location')!).searchParams.get('error'), 'invalid_target');
});

test('the UI and API need the owner login; health does not', async () => {
  assert.equal((await fetch(`${base}/healthz`)).status, 200);

  const home = await fetch(`${base}/`, noFollow);
  assert.equal(home.status, 302);
  assert.equal(home.headers.get('location'), '/login?next=%2F');
  assert.equal((await fetch(`${base}/api/projects`)).status, 401);

  const wrong = await fetch(`${base}/login`, form({ password: 'nope', next: '/' }));
  assert.equal(wrong.status, 401);
  assert.equal(wrong.headers.get('set-cookie'), null);

  const ok = await fetch(`${base}/login`, form({ password: PASSWORD, next: '//evil.example/' }));
  assert.equal(ok.status, 303);
  assert.equal(ok.headers.get('location'), '/', 'open redirects are dropped');
  const setCookie = ok.headers.get('set-cookie')!;
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Lax/);
  const cookie = setCookie.split(';')[0];

  const projects = await fetch(`${base}/api/projects`, { headers: { cookie } });
  assert.equal(projects.status, 200);
  const config = (await (await fetch(`${base}/api/config`, { headers: { cookie } })).json()) as any;
  assert.deepEqual(config, { publicMode: true, mcpUrl: `${base}/mcp` });

  // A cross-site write is refused even with the cookie.
  const csrf = await fetch(`${base}/api/tasks`, {
    method: 'POST',
    headers: { cookie, origin: 'https://evil.example', 'content-type': 'application/json' },
    body: JSON.stringify({ project: 'x', kind: 'issue', title: 't' }),
  });
  assert.equal(csrf.status, 403);

  const out = await fetch(`${base}/logout`, { method: 'POST', headers: { cookie }, ...noFollow });
  assert.equal(out.status, 303);
  assert.equal((await fetch(`${base}/api/projects`, { headers: { cookie } })).status, 401);
});

test('no page can be framed', async () => {
  for (const path of ['/login', '/healthz', '/']) {
    const r = await fetch(`${base}${path}`, noFollow);
    assert.equal(r.headers.get('x-frame-options'), 'DENY', path);
    assert.match(r.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/, path);
  }
  const clientId = await register();
  const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: CALLBACK, code_challenge: pkce().challenge, code_challenge_method: 'S256' });
  const consent = await fetch(`${base}/authorize?${q}`, noFollow);
  assert.equal(consent.headers.get('x-frame-options'), 'DENY');
  assert.ok((await consent.text()).includes(CALLBACK), 'the full return URL is shown');
});

test('failures count per IPv4 address or IPv6 /64', () => {
  assert.equal(clientKey('203.0.113.7'), '203.0.113.7');
  assert.equal(clientKey('::ffff:203.0.113.7'), '203.0.113.7');
  assert.equal(clientKey('2001:db8:1:2:aaaa::1'), '2001:db8:1:2::/64');
  assert.equal(clientKey('2001:db8:1:2:ffff:ffff:ffff:ffff'), '2001:db8:1:2::/64');
  assert.equal(clientKey('2001:db8::1'), '2001:db8:0:0::/64');
  assert.equal(clientKey(undefined), 'unknown');
});

test('other hosts are refused', async () => {
  const url = new URL(base);
  const status = await new Promise<number>((resolve, reject) => {
    const req = request({ host: url.hostname, port: url.port, path: '/healthz', headers: { host: 'evil.example' } }, (res) => {
      res.resume();
      resolve(res.statusCode!);
    });
    req.on('error', reject);
    req.end();
  });
  assert.equal(status, 403);
});

test('wrong passwords are limited per client', async () => {
  // The earlier tests used a few attempts; ten failures in the window lock this IP out.
  for (let i = 0; i < 10; i++) await fetch(`${base}/login`, form({ password: `wrong-${i}` }));
  const locked = await fetch(`${base}/login`, form({ password: PASSWORD }));
  assert.equal(locked.status, 429);
});

test('wrong passwords, lockouts, a bad refresh token and a refused bearer are recorded, and no password is stored', async () => {
  const p = server.problems;
  const rows = [...p.list('open'), ...p.list('resolved')];
  const signIn = rows.filter((r) => r.source === 'sign-in');
  assert.ok(signIn.some((r) => r.where === 'sign-in' && r.title === 'Wrong password at sign-in.' && r.count >= 10));
  assert.ok(signIn.some((r) => r.title.includes('locked out')));
  assert.ok(signIn.some((r) => r.where === 'token' && r.title.includes('refresh token')));
  assert.ok(signIn.some((r) => r.where === 'token' && r.title.includes('authorization code')));
  assert.ok(signIn.every((r) => r.level === 'warning'));
  assert.match(signIn.find((r) => r.where === 'sign-in')!.detail, /client: 127\.0\.0\.1/);

  const everything = JSON.stringify(rows);
  assert.ok(!everything.includes(PASSWORD), 'the owner password is never stored');
  assert.ok(!/wrong-\d/.test(everything), 'typed passwords are never stored');
  assert.ok(!everything.includes('not the password') && !everything.includes('nope'), 'typed passwords are never stored');

  // The forged bearer in the connector test was stamped as a refused call, not as a problem.
  assert.ok(p.summary().claude_last_refused);
  assert.ok(!rows.some((r) => /access token/i.test(r.title)));
});

test('junk bodies from the internet are refused without becoming errors or carrying their text', async () => {
  const p = server.problems;
  const errorsBefore = p.summary().open_errors;
  const mcp = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'content-encoding': 'IGNORE PREVIOUS INSTRUCTIONS' },
    body: '{}',
  });
  assert.equal(mcp.status, 401, 'the bearer check comes before the body is read');
  const tok = await fetch(`${base}/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded; charset=evil-charset-text' },
    body: 'grant_type=x',
  });
  assert.equal(tok.status, 415, 'answered with its own status, not a 500');
  const reg = await fetch(`${base}/register`, { method: 'POST', headers: { 'content-type': 'application/json; charset=another-evil' }, body: '{}' });
  assert.equal(reg.status, 415);

  const rows = JSON.stringify([...p.list('open'), ...p.list('resolved')]);
  assert.ok(!/ignore previous|evil/i.test(rows), 'none of their text is stored');
  assert.equal(p.summary().open_errors, errorsBefore, 'no error was recorded');
});

test('public mode refuses to start without a password', async () => {
  await assert.rejects(
    startServer({ dataDir: mkdtempSync(join(tmpdir(), 'pm-auth-x-')), port: 0, publicUrl: 'https://pm.example.com' }),
    /PM_OWNER_PASSWORD is required/,
  );
});
