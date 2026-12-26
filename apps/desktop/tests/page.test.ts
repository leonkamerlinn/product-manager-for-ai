// Waiting for the page of an app that starts, and who has its port.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer, type RequestListener, type Server } from 'node:http';
import { createServer as createSecure } from 'node:https';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { whoHas } from '../../../runner/ports.ts';
import { tmp } from '../../../tests/support/git.ts';
import { portOf, waitForPage } from '../src/main/page.ts';

const open: Server[] = [];
after(() => open.forEach((s) => (s.closeAllConnections(), s.close())));
const serve = (answer: RequestListener, port = 0, host = '127.0.0.1') =>
  new Promise<number>((done) => {
    const s = createServer(answer).listen(port, host, () => done((s.address() as AddressInfo).port));
    open.push(s);
  });
/** A port that nobody has. */
const free = async () => {
  const port = await serve(() => {});
  await new Promise((r) => open.pop()!.close(r));
  return port;
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const FAST = { every: 20, silent: 300, most: 2000, poor: 200 };
const waited = (port: number, o: { heard?: () => number; signal?: AbortSignal; ms?: object } = {}) => {
  const since = Date.now();
  return waitForPage({ address: `http://localhost:${port}/`, heard: o.heard ?? (() => since), signal: o.signal ?? new AbortController().signal, ms: { ...FAST, ...o.ms } });
};

test('a page that comes late is there when it answers', async () => {
  const port = await free();
  setTimeout(() => void serve((_req, res) => res.end('shop'), port), 150);
  assert.deepEqual(await waited(port), { there: true, status: null });
  // A sign-in page somewhere else is an answer too, and is not gone to.
  const moved = await serve((_req, res) => res.writeHead(302, { location: 'https://example.com/' }).end());
  assert.deepEqual(await waited(moved), { there: true, status: null });
});

test('an error counts only when it stays', async () => {
  const from = Date.now();
  const late = await serve((_req, res) => res.writeHead(Date.now() - from < 120 ? 503 : 200).end());
  assert.deepEqual(await waited(late), { there: true, status: null });
  const broken = await serve((_req, res) => res.writeHead(500).end('no'));
  assert.deepEqual(await waited(broken), { there: true, status: 500 });
  // Silence in between begins it anew: that server started once more.
  const since = Date.now();
  const again = await serve((req, res) => (Date.now() - since < 60 ? res.writeHead(503).end() : Date.now() - since < 300 ? req.socket.destroy() : res.writeHead(Date.now() - since < 400 ? 503 : 200).end()));
  assert.deepEqual(await waited(again, { ms: { silent: 2000 } }), { there: true, status: null });
});

test('silence is a failure, what is printed puts it off, and not for ever', async () => {
  const port = await free();
  const at = Date.now();
  assert.deepEqual(await waited(port, { ms: { silent: 200 } }), { there: false, why: `Nothing answered at http://localhost:${port}/, and it printed nothing for 1 second.` });
  assert.ok(Date.now() - at < 1000);
  let heard = Date.now();
  const talks = setInterval(() => (heard = Date.now()), 20);
  const from = Date.now();
  assert.deepEqual(await waited(port, { heard: () => heard, ms: { silent: 200, most: 700 } }), { there: false, why: `Nothing answered at http://localhost:${port}/ in 1 second.` });
  clearInterval(talks);
  assert.ok(Date.now() - from >= 700);
  // One that takes the call and says nothing.
  const mute = await serve(() => {});
  assert.equal((await waited(mute, { ms: { silent: 200 } })).there, false);
});

test('a page with a certificate that this Mac made itself is there', async (t) => {
  const dir = tmp('cert');
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost', '-keyout', join(dir, 'k'), '-out', join(dir, 'c')], { stdio: 'ignore' });
  } catch {
    return t.skip('no openssl here');
  }
  const s = createSecure({ key: readFileSync(join(dir, 'k')), cert: readFileSync(join(dir, 'c')) }, (_req, res) => res.end('shop')).listen(0, '127.0.0.1');
  open.push(s);
  await new Promise((r) => s.once('listening', r));
  const address = `https://localhost:${(s.address() as AddressInfo).port}/`;
  const since = Date.now();
  assert.deepEqual(await waitForPage({ address, heard: () => since, signal: new AbortController().signal, ms: FAST }), { there: true, status: null });
});

test('it ends when it is told to', async () => {
  const stop = new AbortController();
  const ended = waited(await free(), { signal: stop.signal, ms: { silent: 60_000 } });
  await wait(50);
  stop.abort();
  assert.deepEqual(await ended, { there: false, why: '' });
});

test('who has a port is named', async () => {
  const mine = await serve(() => {});
  const who = await whoHas(mine);
  assert.ok(who);
  // Where lsof is not there, only that somebody has it.
  if (who.pid !== null) assert.equal(who.pid, process.pid);
  // On Linux node calls its own process after its thread, `MainThread`. Preview is for the Mac.
  if (process.platform === 'darwin') assert.match(who.name, /node/i);
  const six = await serve(() => {}, 0, '::1').catch(() => null);
  if (six) assert.ok(await whoHas(six));
  assert.equal(await whoHas(await free()), null);
});

test('the port of an address', () => {
  assert.deepEqual(['http://localhost:4200/x', 'http://localhost', 'https://localhost/', 'http://[::1]:5173'].map(portOf), [4200, 80, 443, 5173]);
});
