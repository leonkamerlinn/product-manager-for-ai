// The runner's sign-in to a hosted Plan desk: the real server in public mode, the runner's own
// code, and a stand-in for the owner at the browser. A proxy in front of the token endpoint counts
// the refreshes and can lose an answer on the way back.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest, type Server } from 'node:http';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { login, SignInNeeded, tokenSource, type Credentials } from '../runner/auth.ts';
import { createClient } from '../runner/client.ts';
import { defaultConfig } from '../runner/config.ts';
import { createRunner } from '../runner/loop.ts';
import { startServer } from '../server/app.ts';
import { until } from './support/runner.ts';

const PASSWORD = 'correct horse battery staple';
const RUNNER = 'runner-test-0001';
type Started = Awaited<ReturnType<typeof startServer>>;
let server: Started;
let base: string;
let local: Started;
let localBase: string;
let proxy: Server;
let proxyBase: string;
/** Something that is not a Plan desk. */
let stranger: Server;
let strangerBase: string;
/** What the proxy saw and does: the refreshes it passed on, and how many answers it still has to lose. */
const tokens = { asked: 0, lose: 0 };

const tmp = (name: string) => mkdtempSync(join(tmpdir(), `plandesk-auth-${name}-`));
const stop = async (s: Server) => {
  s.closeAllConnections();
  await new Promise((r) => s.close(r));
};

before(async () => {
  const s = createNetServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const { port } = s.address() as AddressInfo;
  await new Promise((r) => s.close(r));
  base = `http://127.0.0.1:${port}`;
  server = await startServer({ dataDir: tmp('data'), port, publicUrl: base, ownerPassword: PASSWORD, helper: async () => ({ text: 'stub' }) });
  local = await startServer({ dataDir: tmp('local'), port: 0, helper: async () => ({ text: 'stub' }) });
  localBase = `http://127.0.0.1:${(local.address() as AddressInfo).port}`;
  stranger = createServer((_req, res) => void res.writeHead(404, { 'content-type': 'text/html' }).end('<h1>Not found</h1>'));
  await new Promise<void>((r) => stranger.listen(0, '127.0.0.1', r));
  strangerBase = `http://127.0.0.1:${(stranger.address() as AddressInfo).port}`;

  // Passes POST /token on to the server. An answer it is told to lose reaches the server's side
  // only: the server has rotated the token, and the runner hears nothing.
  proxy = createServer((req, res) => {
    const body: Buffer[] = [];
    req.on('data', (c: Buffer) => body.push(c));
    req.on('end', () => {
      tokens.asked++;
      const up = httpRequest(`${base}${req.url}`, { method: req.method, headers: { ...req.headers, host: new URL(base).host } }, (answer) => {
        const got: Buffer[] = [];
        answer.on('data', (c: Buffer) => got.push(c));
        answer.on('end', () => {
          if (tokens.lose > 0) {
            tokens.lose--;
            res.destroy();
            return;
          }
          res.writeHead(answer.statusCode!, answer.headers).end(Buffer.concat(got));
        });
      });
      up.end(Buffer.concat(body));
    });
  });
  await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r));
  proxyBase = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
});

after(async () => {
  for (const s of [proxy, stranger, server, local]) await stop(s);
});

const form = (data: Record<string, string>) => ({
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(data).toString(),
  redirect: 'manual' as const,
});

/** The owner at the browser: reads the consent page, gives the password and the answer, and follows the redirect to the runner. */
const owner = (seen: string[], decision: 'allow' | 'deny' = 'allow') => async (url: string) => {
  seen.push(url);
  const page = await fetch(url, { redirect: 'manual' });
  assert.equal(page.status, 200, 'the consent page');
  const request = (await page.text()).match(/name="request" value="([^"]+)"/)![1];
  const answered = await fetch(`${base}/oauth/approve`, form({ request, password: PASSWORD, decision }));
  assert.equal(answered.status, 302);
  const landed = await fetch(answered.headers.get('location')!);
  seen.push(await landed.text());
};

const file = (home: string) => join(home, 'credentials.json');
const stored = (home: string) => JSON.parse(readFileSync(file(home), 'utf8')) as Credentials;
const mode = (home: string) => statSync(file(home)).mode & 0o777;
const queue = (token: string | null) => fetch(`${base}/runner/queue?runner=${RUNNER}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });

/** A home that is signed in. With `throughProxy`, its refreshes go through the proxy. */
async function signedIn(throughProxy = false): Promise<{ home: string; first: Credentials }> {
  const home = tmp('home');
  await login({ server: base, home, open: owner([]), log: () => {} });
  if (throughProxy) writeFileSync(file(home), JSON.stringify({ ...stored(home), token_endpoint: `${proxyBase}/token` }), { mode: 0o600 });
  tokens.asked = 0;
  tokens.lose = 0;
  return { home, first: stored(home) };
}

test('login registers, asks for the runner scope and stores the tokens with mode 0600', async () => {
  const home = tmp('home');
  const seen: string[] = [];
  const said: string[] = [];
  const began = Date.now();
  let atBrowser: Promise<void> = Promise.resolve();
  await login({ server: `${base}/`, home, open: (url) => void (atBrowser = owner(seen)(url)), log: (line: string) => said.push(line) });
  await atBrowser;

  const asked = new URL(seen[0]);
  assert.equal(asked.origin + asked.pathname, `${base}/authorize`);
  assert.equal(asked.searchParams.get('scope'), 'runner');
  assert.equal(asked.searchParams.get('resource'), `${base}/mcp`);
  assert.equal(asked.searchParams.get('response_type'), 'code');
  assert.equal(asked.searchParams.get('code_challenge_method'), 'S256');
  assert.match(asked.searchParams.get('code_challenge')!, /^[A-Za-z0-9_-]{43}$/);
  assert.match(asked.searchParams.get('redirect_uri')!, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
  assert.match(seen[1], /Signed in/, 'what the owner sees in the browser at the end');
  assert.ok(said.some((l) => l.includes(seen[0])), 'the address is printed too, for a Mac with no browser at hand');

  assert.equal(mode(home), 0o600);
  const c = stored(home);
  assert.equal(c.server, base);
  assert.equal(c.token_endpoint, `${base}/token`);
  assert.equal(c.scope, 'runner');
  assert.match(c.client_id, /\S/);
  assert.match(c.access_token, /\S{20,}/);
  assert.match(c.refresh_token, /\S{20,}/);
  assert.ok(c.expires_at > began + 50 * 60_000 && c.expires_at <= Date.now() + 60 * 60_000, 'an hour');

  // The token is the runner's kind: it opens /runner and nothing else.
  const token = await tokenSource(home, base)();
  assert.equal(token, c.access_token);
  assert.equal((await queue(token)).status, 409, 'known, and told to say hello first');
  assert.equal((await queue(null)).status, 401);
  const mcp = await fetch(`${base}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{}' });
  assert.equal(mcp.status, 403);
});

test('a consent that is refused stores nothing', async () => {
  const home = tmp('home');
  await assert.rejects(login({ server: base, home, open: owner([], 'deny'), log: () => {} }), /The sign-in was refused/);
  assert.equal(existsSync(file(home)), false);
});

test('a sign-in nobody finishes ends, and stores nothing', async () => {
  const home = tmp('home');
  await assert.rejects(login({ server: base, home, open: () => {}, log: () => {}, timeoutMs: 300 }), /Nobody finished the sign-in/);
  assert.equal(existsSync(file(home)), false);
});

test('the token is refreshed before it expires and saved before use', async () => {
  const { home, first } = await signedIn(true);
  let now = Date.now();
  const token = tokenSource(home, base, { now: () => now });
  assert.equal(await token(), first.access_token);
  now = first.expires_at - 6 * 60_000;
  assert.equal(await token(), first.access_token, 'six minutes left: not yet');
  assert.equal(tokens.asked, 0);

  now = first.expires_at - 4 * 60_000;
  const fresh = await token();
  assert.notEqual(fresh, first.access_token);
  // On disk by the time anyone has it: a runner that dies now still has a refresh token that works.
  const saved = stored(home);
  assert.equal(saved.access_token, fresh);
  assert.notEqual(saved.refresh_token, first.refresh_token);
  assert.deepEqual([saved.scope, saved.client_id, saved.server, saved.token_endpoint], ['runner', first.client_id, base, first.token_endpoint]);
  assert.equal(saved.expires_at, now + 3600_000);
  assert.equal(mode(home), 0o600);
  assert.equal(tokens.asked, 1);
  assert.equal((await queue(fresh)).status, 409);
  assert.equal(await token(), fresh, 'and then it is simply used');
  assert.equal(tokens.asked, 1);
});

test('refresh is one request at a time', async () => {
  const { home, first } = await signedIn(true);
  const now = () => first.expires_at - 60_000;
  // Two sources stand for two processes (the runner, and a `retry` typed meanwhile): they share only the files.
  const a = tokenSource(home, base, { now });
  const b = tokenSource(home, base, { now });
  const got = await Promise.all([a(), a(), a(), b(), b(), a()]);
  assert.equal(new Set(got).size, 1, 'everyone has the same new token');
  assert.notEqual(got[0], first.access_token);
  assert.equal(tokens.asked, 1, 'asked for once');
  assert.equal(stored(home).access_token, got[0]);
  assert.equal((await queue(got[0])).status, 409);
});

test('a lost refresh answer is asked again and works', async () => {
  const { home, first } = await signedIn(true);
  tokens.lose = 1;
  const token = tokenSource(home, base, { now: () => first.expires_at - 60_000, retryMs: 20 });
  const fresh = await token();
  assert.equal(tokens.asked, 2, 'the same refresh token, a second time');
  assert.notEqual(fresh, first.access_token);
  assert.equal(stored(home).access_token, fresh);
  assert.equal((await queue(fresh)).status, 409, 'the runner is still signed in');
  // The server noticed the second use (its minute of grace), and says so to the owner.
  assert.ok(server.problems.list('open').some((p) => /refresh token was used a second time within a minute/.test(p.title)));
});

test('a Plan desk that cannot be reached is not a lost sign-in', async () => {
  const { home, first } = await signedIn(true);
  tokens.lose = 100;
  let now = first.expires_at - 2 * 60_000;
  const token = tokenSource(home, base, { now: () => now, retryMs: 20 });
  assert.equal(await token(), first.access_token, 'two minutes left: what is left of the token is used');
  assert.equal(tokens.asked, 2);
  // Not asked again at every call: Plan desk counts the requests to its token endpoint.
  assert.equal(await token(), first.access_token);
  assert.equal(tokens.asked, 2);

  now = first.expires_at - 10_000;
  await assert.rejects(token(), (e: Error) => !(e instanceof SignInNeeded) && /could not be renewed/.test(e.message));
  assert.equal(stored(home).refresh_token, first.refresh_token, 'the file is as it was');

  tokens.lose = 0;
  now += 30_000;
  const fresh = await token();
  assert.notEqual(fresh, first.access_token, 'tried again after a while, and it works');
  assert.equal((await queue(fresh)).status, 409);
});

test('a refused refresh token means sign-in is needed, and the status says so', async (t) => {
  const { home, first } = await signedIn();
  // Ninety days offline, or the owner removed the client: the refresh token is not known any more.
  writeFileSync(file(home), JSON.stringify({ ...first, refresh_token: 'not-a-token-the-server-knows' }), { mode: 0o600 });
  const token = tokenSource(home, base, { now: () => first.expires_at - 60_000 });
  await assert.rejects(token(), (e: Error) => e instanceof SignInNeeded && /Sign in again: npm run runner -- login/.test(e.message));

  // Neither profile is the real CLI: a runner in a test never starts one.
  const config = defaultConfig();
  config.server = base;
  for (const name of Object.keys(config.drivers)) config.drivers[name].command = join(home, 'no-such-cli');
  const runner = createRunner({ home, config, client: createClient({ server: base, token }), runnerId: RUNNER, host: 'test-mac', version: '0.0.0-test', watchConfig: false, log: () => {} });
  t.after(() => runner.stop());
  await runner.start();
  await until(() => runner.status().connection === 'sign_in_needed', 'the status to say so');
  assert.match(runner.status().connection_detail ?? '', /Sign in again/);

  // Signed in again (by the menu bar app, or at a terminal) while it runs: it goes on by itself.
  await login({ server: base, home, open: owner([]), log: () => {} });
  await runner.sync();
  await until(() => runner.status().connection === 'connected', 'the runner to be connected again');
});

test('a refused refresh token is asked with once, until this Mac is signed in again', async () => {
  const { home, first } = await signedIn(true);
  writeFileSync(file(home), JSON.stringify({ ...first, refresh_token: 'not-a-token-the-server-knows' }), { mode: 0o600 });
  const token = tokenSource(home, base, { now: () => first.expires_at - 60_000 });
  // A runner asks at every hello, look at the queue and reconnect of its event stream.
  for (let i = 0; i < 6; i++) await assert.rejects(token(), (e: Error) => e instanceof SignInNeeded && /Sign in again: npm run runner -- login/.test(e.message));
  assert.equal(tokens.asked, 1, 'Plan desk counts the requests to its token endpoint: a refusal is not asked for again');

  // Signed in again: the file holds another refresh token, and that one is used at once.
  writeFileSync(file(home), JSON.stringify(first), { mode: 0o600 });
  const fresh = await token();
  assert.equal(tokens.asked, 2);
  assert.notEqual(fresh, first.access_token);
  assert.notEqual((await queue(fresh)).status, 401, 'signed in');
});

test('a hosted Plan desk with no sign-in on this Mac: the calls go without a token and are refused', async () => {
  const home = tmp('home');
  assert.equal(await tokenSource(home, base)(), null);
  // Credentials of another Plan desk are never sent to this one.
  const other = await signedIn();
  assert.equal(await tokenSource(other.home, 'https://plandesk.example')(), null);
});

test('login at a Plan desk from before the runner opens no browser and stores nothing', async () => {
  // What the hosted Plan desk did before it had a runner side: it signs in whoever asks, for any scope
  // (its token opens the tasks themselves), and its web app answers the runner's addresses.
  const older = createServer((req, res) => {
    if (req.url?.startsWith('/runner/')) {
      if (req.method === 'GET') return void res.writeHead(302, { location: '/' }).end();
      return void res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' }).end('Sign in first.');
    }
    void fetch(`${base}${req.url}`).then(async (answer) => res.writeHead(answer.status, { 'content-type': answer.headers.get('content-type') ?? 'text/plain' }).end(await answer.text()));
  });
  await new Promise<void>((r) => older.listen(0, '127.0.0.1', r));
  const olderBase = `http://127.0.0.1:${(older.address() as AddressInfo).port}`;
  const home = tmp('home');
  const seen: string[] = [];
  const outcome = await login({ server: olderBase, home, open: async (url: string) => void seen.push(url), log: () => {}, timeoutMs: 1500 }).then(
    () => 'signed in',
    (e: Error) => e.message,
  );
  await stop(older);
  assert.equal(outcome, `Plan desk at ${olderBase} is older than this runner: it has no runner side to sign in to. Update that Plan desk, then sign in again. Nothing was stored.`);
  assert.deepEqual(seen, [], 'no browser');
  assert.equal(existsSync(file(home)), false);
});

test('local mode needs no sign-in', async () => {
  const home = tmp('home');
  const said: string[] = [];
  let opened = 0;
  await login({ server: localBase, home, open: () => void opened++, log: (line: string) => said.push(line) });
  assert.equal(opened, 0, 'no browser');
  assert.equal(existsSync(file(home)), false);
  assert.match(said.join('\n'), /needs no sign-in/);
  assert.equal(await tokenSource(home, localBase)(), null);
  assert.deepEqual(local.problems.list('open'), [], 'asking left no trace on that Plan desk');
  // And the runner's calls work as they are.
  const client = createClient({ server: localBase, token: tokenSource(home, localBase) });
  assert.deepEqual(await client.headers(), {});
  // An address where no Plan desk answers is said to be that, not "local mode".
  await assert.rejects(login({ server: strangerBase, home, open: () => {}, log: () => {} }), /No Plan desk answers at/);
});
