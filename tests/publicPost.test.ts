// The sender behind web push: a POST that only ever connects to a public address.
import assert from 'node:assert/strict';
import type { LookupAddress } from 'node:dns';
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { isPublicAddress, publicLookup, publicPost, type Resolve } from '../server/publicPost.ts';

/** A name service that answers from a table. */
function names(table: Record<string, string[] | Error>): Resolve {
  return (hostname, _options, callback) => {
    const found = table[hostname] ?? Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' });
    if (found instanceof Error) return callback(found, []);
    callback(null, found.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })));
  };
}

/** What the lookup hands to the connection, as a promise. */
function resolved(lookup: ReturnType<typeof publicLookup>, hostname: string, all: boolean): Promise<string | LookupAddress[]> {
  return new Promise((resolve, reject) => {
    lookup(hostname, { all }, (err, address) => (err ? reject(err) : resolve(address)));
  });
}

/** A server on this machine that records what it is sent. */
async function listen(handle: (req: IncomingMessage, res: ServerResponse, body: Buffer) => void) {
  const got: { method?: string; url?: string; host?: string; type?: string; body: Buffer }[] = [];
  const server: Server = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (c: Buffer) => parts.push(c));
    req.on('end', () => {
      const body = Buffer.concat(parts);
      got.push({ method: req.method, url: req.url, host: req.headers.host, type: req.headers['content-type'], body });
      handle(req, res, body);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  const close = () =>
    new Promise<void>((r) => {
      server.closeAllConnections();
      server.close(() => r());
    });
  return { port, got, close };
}

test('only an address on the public internet counts as public', () => {
  for (const a of ['8.8.8.8', '142.250.74.10', '100.63.255.255', '172.32.0.1', '192.167.1.1', '2607:f8b0:4004:c07::5f', '2a00:1450:4001:81b::200a', '::ffff:8.8.8.8']) {
    assert.equal(isPublicAddress(a), true, a);
  }
  const not = [
    ['this machine', '127.0.0.1', '127.8.9.1', '::1', '0.0.0.0', '::'],
    ['a private network', '10.0.0.5', '172.16.0.1', '172.31.255.255', '192.168.1.1', 'fc00::1', 'fd12:3456::1', 'fec0::1'],
    ['link-local, where cloud metadata lives', '169.254.169.254', 'fe80::1'],
    ['carrier NAT', '100.64.0.1', '100.127.255.255'],
    ['multicast and reserved', '224.0.0.1', '240.0.0.1', '255.255.255.255', 'ff02::1'],
    ['test and documentation ranges', '192.0.2.1', '198.18.0.1', '198.51.100.7', '203.0.113.9', '2001:db8::1'],
    ['an IPv4 address inside an IPv6 one', '::ffff:127.0.0.1', '::ffff:10.0.0.5', '::ffff:7f00:1', '::10.0.0.5', '64:ff9b::a00:5', '2002:a00:5::1'],
    ['not an address', 'push.example.com', '8.8.8', ''],
  ];
  for (const [what, ...addresses] of not) for (const a of addresses) assert.equal(isPublicAddress(a), false, `${a} (${what})`);
});

test('a name that resolves to public addresses is handed on, in the form the connection asked for', async () => {
  const lookup = publicLookup(names({ 'push.example.com': ['142.250.74.10', '2a00:1450:4001:81b::200a'] }));
  assert.deepEqual(await resolved(lookup, 'push.example.com', true), [
    { address: '142.250.74.10', family: 4 },
    { address: '2a00:1450:4001:81b::200a', family: 6 },
  ]);
  assert.equal(await resolved(lookup, 'push.example.com', false), '142.250.74.10');
});

test('a public-looking name that resolves to a private address is refused, without saying where it points', async () => {
  const lookup = publicLookup(names({ 'inside.example.com': ['10.0.0.5'], 'mixed.example.com': ['142.250.74.10', '127.0.0.1'], 'empty.example.com': [] }));
  for (const name of ['inside.example.com', 'mixed.example.com', 'empty.example.com']) {
    await assert.rejects(resolved(lookup, name, true), (e: Error) => {
      assert.match(e.message, /does not resolve to a public address/);
      assert.doesNotMatch(e.message, /10\.0\.0\.5|127\.0\.0\.1/, 'the answer of a private name service stays private');
      return true;
    });
  }
});

test('a name the name service does not know fails the way it always did', async () => {
  const lookup = publicLookup(names({}));
  await assert.rejects(resolved(lookup, 'nowhere.example.com', true), /ENOTFOUND/);
});

test('a post sends the headers and the body and gives back the status and the answer', async () => {
  const server = await listen((_req, res) => {
    res.writeHead(400, { 'content-type': 'text/plain' });
    res.end('the VAPID key does not match');
  });
  try {
    // The address rule is stood in for, so the test can reach a server on this machine.
    const post = publicPost({ request: httpRequest, resolve: names({ 'push.example.com': ['127.0.0.1'] }), isPublic: () => true });
    const res = await post(`http://push.example.com:${server.port}/send/abc?x=1`, {
      headers: { 'Content-Type': 'application/octet-stream', TTL: '60' },
      body: new Uint8Array([1, 2, 3, 250]),
      timeoutMs: 3000,
    });
    assert.deepEqual(res, { status: 400, answer: 'the VAPID key does not match' });
    assert.equal(server.got.length, 1);
    const [got] = server.got;
    assert.equal(got.method, 'POST');
    assert.equal(got.url, '/send/abc?x=1');
    assert.equal(got.host, `push.example.com:${server.port}`);
    assert.equal(got.type, 'application/octet-stream');
    assert.deepEqual([...got.body], [1, 2, 3, 250]);
  } finally {
    await server.close();
  }
});

test('an answer without a body is an empty answer', async () => {
  const server = await listen((_req, res) => {
    res.writeHead(201);
    res.end();
  });
  try {
    const post = publicPost({ request: httpRequest, isPublic: () => true });
    assert.deepEqual(await post(`http://127.0.0.1:${server.port}/x`, { headers: {}, body: new Uint8Array(0), timeoutMs: 3000 }), { status: 201, answer: '' });
  } finally {
    await server.close();
  }
});

test('a name that resolves to this machine is never connected to', async () => {
  const server = await listen((_req, res) => res.end('reached'));
  try {
    const post = publicPost({ request: httpRequest, resolve: names({ 'push.example.com': ['127.0.0.1'] }) });
    await assert.rejects(
      post(`http://push.example.com:${server.port}/send/abc`, { headers: {}, body: new Uint8Array([1]), timeoutMs: 3000 }),
      /push\.example\.com does not resolve to a public address/,
    );
    assert.equal(server.got.length, 0, 'nothing reached the server');
  } finally {
    await server.close();
  }
});

test('a private address written out is refused before any connection', async () => {
  const server = await listen((_req, res) => res.end('reached'));
  try {
    const post = publicPost({ request: httpRequest });
    for (const host of ['127.0.0.1', '[::1]']) {
      await assert.rejects(post(`http://${host}:${server.port}/x`, { headers: {}, body: new Uint8Array([1]), timeoutMs: 3000 }), /is not a public address/);
    }
    assert.equal(server.got.length, 0, 'nothing reached the server');
  } finally {
    await server.close();
  }
});

test('a service that never answers is given up on after the time limit', async () => {
  const server = await listen(() => {});
  try {
    const post = publicPost({ request: httpRequest, isPublic: () => true });
    const started = Date.now();
    await assert.rejects(post(`http://127.0.0.1:${server.port}/slow`, { headers: {}, body: new Uint8Array([1]), timeoutMs: 150 }), /no answer in 0\.15 seconds/i);
    assert.ok(Date.now() - started < 2000, 'given up on in time');
  } finally {
    await server.close();
  }
});

test('a very long answer is cut, not kept whole', async () => {
  const server = await listen((_req, res) => {
    res.writeHead(500);
    res.end('x'.repeat(300_000));
  });
  try {
    const post = publicPost({ request: httpRequest, isPublic: () => true });
    const res = await post(`http://127.0.0.1:${server.port}/big`, { headers: {}, body: new Uint8Array([1]), timeoutMs: 3000 });
    assert.equal(res.status, 500);
    assert.equal(res.answer.length, 2000);
  } finally {
    await server.close();
  }
});
