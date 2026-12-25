// The page asks `app://plandesk/api/…`; the main process asks Plan desk with the owner's cookie.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { forward } from '../src/main/plandesk.ts';

const SERVER = 'https://desk.example';

/** What went out, and what comes back. */
function stub(answer: () => Response) {
  const asked: { url: string; init: RequestInit }[] = [];
  let signedOut = 0;
  const to = {
    server: () => SERVER,
    fetch: async (url: string, init: RequestInit) => {
      asked.push({ url, init });
      return answer();
    },
    onSignedOut: () => void signedOut++,
  };
  return { to, asked, out: () => signedOut };
}

test('what the page says of itself stays here, and so does the cookie', async () => {
  const s = stub(() => new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json', 'set-cookie': 'pm=1', 'content-encoding': 'gzip', 'cache-control': 'no-store' } }));
  const answer = await forward(
    new Request('app://plandesk/api/projects/a%20b/tasks?x=1', {
      headers: { accept: 'application/json', 'x-filename': 'a.png', 'x-other': 'no', authorization: 'Bearer x' },
    }),
    s.to,
  );
  assert.equal(s.asked[0].url, 'https://desk.example/api/projects/a%20b/tasks?x=1');
  assert.deepEqual([...new Headers(s.asked[0].init.headers).keys()], ['accept', 'x-filename']);
  assert.equal(s.asked[0].init.redirect, 'error');
  assert.equal(answer.status, 200);
  assert.deepEqual([...answer.headers.keys()], ['cache-control', 'content-type']);
  assert.deepEqual(await answer.json(), { ok: true });
});

test('a body goes along whole', async () => {
  const s = stub(() => new Response(null, { status: 204 }));
  const bytes = new Uint8Array([0, 255, 1, 2]);
  const answer = await forward(new Request('app://plandesk/api/tasks/1/attachments', { method: 'POST', body: bytes, headers: { 'content-type': 'image/png' } }), s.to);
  assert.equal(answer.status, 204);
  assert.deepEqual(new Uint8Array(s.asked[0].init.body as ArrayBuffer), bytes);
  assert.equal(s.asked[0].init.method, 'POST');
});

test('nothing but /api/ on Plan desk itself can be asked for', async () => {
  const s = stub(() => new Response('no'));
  for (const url of ['app://plandesk/login', 'app://plandesk/api/../login', 'app://plandesk/api/%2e%2e/logout', 'app://plandesk//evil.example/api/x', 'app://other/api/projects']) {
    assert.equal((await forward(new Request(url), s.to)).status, 404, url);
  }
  assert.equal(s.asked.length, 0);
});

test('a session that ended is told, and the page gets its 401', async () => {
  const s = stub(() => new Response('{}', { status: 401 }));
  assert.equal((await forward(new Request('app://plandesk/api/projects'), s.to)).status, 401);
  assert.equal(s.out(), 1);
});

test('Plan desk out of reach is a failed request, as in a browser', async () => {
  const s = stub(() => {
    throw new TypeError('net::ERR_INTERNET_DISCONNECTED');
  });
  assert.equal((await forward(new Request('app://plandesk/api/projects'), s.to)).type, 'error');
});

test('live events come through as they are sent, and end when the page is gone', async () => {
  let closed: () => void;
  const gone = new Promise<void>((done) => (closed = done));
  const seen: IncomingMessage[] = [];
  const server = createServer((req, res) => {
    seen.push(req);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: one\n\n');
    res.on('close', () => closed());
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const page = new AbortController();
    const answer = await forward(new Request('app://plandesk/api/events', { signal: page.signal }), {
      server: () => `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      fetch: (url, init) => fetch(url, init),
      onSignedOut: () => {},
    });
    const reader = answer.body!.getReader();
    assert.equal(new TextDecoder().decode((await reader.read()).value), 'data: one\n\n');
    page.abort();
    await gone;
    assert.equal(seen[0].headers.origin, undefined);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

/** An answer that goes on, as the live stream does. */
function streaming() {
  const signals: AbortSignal[] = [];
  const to = {
    server: () => SERVER,
    fetch: async (_url: string, init: RequestInit) => {
      signals.push(init.signal!);
      return new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode('data: 1\n\n')) }), { headers: { 'content-type': 'text/event-stream' } });
    },
    onSignedOut: () => {},
  };
  return { to, signals };
}

test('a stream the page lets go of is let go of at Plan desk too', async () => {
  const { to, signals } = streaming();
  const answer = await forward(new Request('app://plandesk/api/events'), to);
  const reader = answer.body!.getReader();
  assert.equal(new TextDecoder().decode((await reader.read()).value), 'data: 1\n\n');
  assert.equal(signals[0].aborted, false);
  await reader.cancel();
  assert.equal(signals[0].aborted, true);
});

test('when the page goes, everything it asked for ends', async () => {
  const { to, signals } = streaming();
  const open = new Set<AbortController>();
  await forward(new Request('app://plandesk/api/events'), to, open);
  await forward(new Request('app://plandesk/api/events'), to, open);
  assert.equal(open.size, 2);
  open.forEach((c) => c.abort());
  assert.deepEqual(signals.map((s) => s.aborted), [true, true]);
  // One that was answered whole is not kept in mind.
  const s = stub(() => new Response('{}'));
  const ended = new Set<AbortController>();
  await (await forward(new Request('app://plandesk/api/projects'), s.to, ended)).text();
  assert.equal(ended.size, 0);
});
