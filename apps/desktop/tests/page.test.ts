// Waiting for the page of an app that starts, and who has its port.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { whoHas } from '../../../runner/ports.ts';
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
  if (who.pid !== null) assert.deepEqual([who.pid, /node/i.test(who.name)], [process.pid, true]);
  const six = await serve(() => {}, 0, '::1').catch(() => null);
  if (six) assert.ok(await whoHas(six));
  assert.equal(await whoHas(await free()), null);
});

test('the port of an address', () => {
  assert.deepEqual(['http://localhost:4200/x', 'http://localhost', 'https://localhost/', 'http://[::1]:5173'].map(portOf), [4200, 80, 443, 5173]);
});
