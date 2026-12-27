// The runner's small parts around the loop: the calls to Plan desk, the event stream with its
// reconnects, and the status file for the menu bar app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startServer } from '../server/app.ts';
import { ServerError, createClient } from '../runner/client.ts';
import { backoffMs, followEvents } from '../runner/events.ts';
import { STATUS_FRESH_MS, clearStatus, isFresh, readStatus, statusPath, writeStatus, type RunnerStatus } from '../runner/status.ts';
import { tmp } from './support/git.ts';
import { until } from './support/runner.ts';

const RUNNER = 'runner-test-0001';
const hello = (more: Record<string, unknown> = {}) => ({
  id: RUNNER,
  host: 'test-mac',
  version: '0.1.0',
  projects: [{ name: 'alpha', deliver: 'branch' as const }],
  drivers: [{ name: 'claude', ok: true, detail: '2.1.341' }],
  max_active_tasks: 2,
  running: 0,
  paused: false,
  ...more,
});

/** A small HTTP server for one test; `handle` gets each request with its number, from 1. */
async function tiny(handle: (req: IncomingMessage, res: ServerResponse, n: number) => void) {
  let n = 0;
  const server = createServer((req, res) => handle(req, res, ++n));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    count: () => n,
    close: async () => {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    },
  };
}

const sse = (res: ServerResponse) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.write(': connected\n\n');
};

test('the five calls, and what the server says when it refuses', async () => {
  const server = await startServer({ dataDir: tmp('data'), port: 0, helper: async () => ({ text: 'stub' }) });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const client = createClient({ server: `${base}/` });
    assert.equal(client.eventsUrl, `${base}/runner/events`);
    assert.deepEqual(await client.headers(), {}, 'local mode: no token');

    // Before a hello the server refuses, in its own words.
    await assert.rejects(client.queue(RUNNER, []), (e: unknown) => {
      assert.ok(e instanceof ServerError);
      assert.equal(e.status, 409);
      assert.match(e.message, /has not said hello yet/);
      return true;
    });

    const runner = await client.hello(hello());
    assert.equal(runner.connected, true);
    assert.equal(runner.host, 'test-mac');

    const made = await fetch(`${base}/api/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ project: 'alpha', kind: 'feature', title: 'Add CSV export', body: '', released: true }),
    });
    const task = (await made.json()) as { id: number };

    const queue = await client.queue(RUNNER, [task.id, 999]);
    assert.deepEqual(queue.items.map((i) => [i.task_id, i.key, i.project, i.deliver]), [[task.id, 'claim', 'alpha', 'branch']]);
    assert.deepEqual(queue.tasks, [{ id: task.id, status: 'draft', pr_url: null, undelivered: false, by_hand: false }]);

    const runtime = await client.setRuntime(task.id, { runner_id: RUNNER, state: 'running', agent_profile: 'claude', session_id: 'abc', item_key: 'claim', attempts: 1 });
    assert.equal(runtime.state, 'running');
    assert.equal(runtime.host, 'test-mac');

    await client.reportProblem({ level: 'error', where: 'task #1', message: 'The agent could not start.', context: { task_id: task.id } });
    const [problem] = server.problems.list('open');
    assert.equal(problem.source, 'runner');
    assert.equal(problem.title, 'The agent could not start.');
    assert.equal(problem.where, 'task #1');
    assert.match(problem.detail, new RegExp(`task_id: ${task.id}`));
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});

test('the token goes with each call, and a server that is not there is said in words', async () => {
  const seen: (string | undefined)[] = [];
  const srv = await tiny((req, res) => {
    seen.push(req.headers.authorization);
    if (req.url === '/runner/hello' && seen.length === 1) return void res.writeHead(401, { 'Content-Type': 'application/json', 'WWW-Authenticate': 'Bearer error="invalid_token", error_description="Token expired"' }).end('{"error":"invalid_token","error_description":"Token expired"}');
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ runner: { id: RUNNER }, items: [], tasks: [] }));
  });
  let token = 'first';
  const client = createClient({ server: srv.url, token: async () => token });
  assert.deepEqual(await client.headers(), { Authorization: 'Bearer first' });
  await assert.rejects(client.hello(hello()), (e: unknown) => e instanceof ServerError && e.status === 401 && /Token expired/.test(e.message));
  token = 'second';
  await client.queue(RUNNER, [3, 4]);
  assert.deepEqual(seen, ['Bearer first', 'Bearer second']);
  await srv.close();

  await assert.rejects(client.queue(RUNNER, []), (e: unknown) => {
    assert.ok(e instanceof Error && !(e instanceof ServerError));
    assert.match(e.message, new RegExp(`Plan desk at ${srv.url} does not answer`));
    return true;
  });
});

test('reconnect waits grow from 1 s to 60 s, with jitter', () => {
  assert.equal(backoffMs(1, 0), 1000);
  assert.equal(backoffMs(1, 0.999), 1000);
  assert.equal(backoffMs(2, 0), 1000);
  assert.equal(backoffMs(2, 1), 2000);
  assert.equal(backoffMs(3, 0), 2000);
  assert.equal(backoffMs(3, 0.5), 3000);
  assert.equal(backoffMs(6, 1), 32_000);
  assert.equal(backoffMs(7, 0), 30_000);
  assert.equal(backoffMs(7, 1), 60_000);
  for (const attempt of [0, -3, 8, 50, 5000, Number.NaN]) {
    for (const random of [0, 0.3, 1]) {
      const ms = backoffMs(attempt, random);
      assert.ok(ms >= 1000 && ms <= 60_000, `${attempt}/${random}: ${ms}`);
    }
  }
});

test('the event stream gives each event, and opens again after the server drops it', async () => {
  const srv = await tiny((_req, res, n) => {
    if (n === 2) return void res.writeHead(503).end('down for a moment');
    sse(res);
    if (n === 1) {
      // An event cut in two, a comment, two events in one piece, then the line is dropped.
      res.write('data: {"type":"task","id":1,"proj');
      setTimeout(() => {
        res.write('ectId":7}\n\n: ping\n\ndata: {"type":"problems"}\n\ndata: {"type":"task","id":2,"projectId":7}\n\n');
        setTimeout(() => res.destroy(), 20);
      }, 20);
    } else {
      res.write('data: not json\n\ndata: {"type":"task","id":3,"projectId":7}\n\n');
    }
  });
  const stop = new AbortController();
  const events: unknown[] = [];
  const log: string[] = [];
  const waits: number[] = [];
  let headersAsked = 0;
  const following = followEvents({
    url: `${srv.url}/runner/events`,
    headers: async () => ({ 'x-n': String(++headersAsked) }),
    onOpen: () => log.push('open'),
    onEvent: (e) => events.push(e),
    onDown: (why) => log.push(`down: ${why.status ?? ''} ${why.message}`),
    signal: stop.signal,
    backoff: (attempt) => (waits.push(attempt), 5),
  });
  await until(() => events.length === 4, 'four events');
  assert.deepEqual(events, [{ type: 'task', id: 1, projectId: 7 }, { type: 'problems' }, { type: 'task', id: 2, projectId: 7 }, { type: 'task', id: 3, projectId: 7 }]);
  assert.equal(log[0], 'open');
  assert.match(log[1], /^down:  The connection to Plan desk was lost/);
  assert.match(log[2], /^down: 503 Plan desk answered 503/);
  assert.equal(log[3], 'open');
  assert.deepEqual(waits, [1, 2], 'the second failure in a row waits longer; an open stream starts the count again');
  assert.equal(headersAsked, 3, 'the headers are asked for at each try');

  stop.abort();
  await following;
  assert.equal(log.length, 4, 'stopping is not a lost connection');
  await srv.close();
});

test('a 401 that is not from Plan desk\'s runner side is not a lost sign-in', async () => {
  // A Plan desk from before the runner: its web app asks the owner to sign in. Signing the runner in again changes nothing there.
  const srv = await tiny((_req, res) => void res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Sign in first.'));
  const client = createClient({ server: srv.url, token: async () => 'a token' });
  const refused = await client.hello(hello()).then(
    () => null,
    (e: unknown) => e as Error,
  );
  await srv.close();
  assert.ok(refused instanceof Error && !(refused instanceof ServerError), 'not a refusal of the token');
  assert.equal(refused.message, `${srv.url} answered 401 to PUT /runner/hello, but not the way Plan desk's runner side does. Is the Plan desk there older than this runner, or is the address wrong?`);
});

test('an address that answers with a web page is not the stream: it never counts as open, and is asked less and less often', async () => {
  // What a Plan desk older than the runner does (its web app answers every path it does not know), and any wrong address.
  const srv = await tiny((_req, res) => void res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end('<!doctype html><title>Plan desk</title>'));
  const stop = new AbortController();
  const log: string[] = [];
  const waits: number[] = [];
  const following = followEvents({
    url: `${srv.url}/runner/events`,
    headers: async () => ({}),
    onOpen: () => log.push('open'),
    onEvent: () => log.push('event'),
    onDown: (why) => log.push(why.message),
    signal: stop.signal,
    backoff: (attempt) => (waits.push(attempt), 5),
  });
  await until(() => waits.length >= 4, 'four tries');
  stop.abort();
  await following;
  await srv.close();
  assert.deepEqual(waits.slice(0, 4), [1, 2, 3, 4], 'each wait is longer than the one before');
  assert.ok(!log.includes('open') && !log.includes('event'), log.join(' | '));
  assert.equal(log[0], `${srv.url} answered, but not with Plan desk's event stream (it sent text/html). Is the Plan desk there older than this runner, or is the address wrong?`);
});

test('a stream that is cut just after it opens is opened less and less often; one that stayed up starts the count again', async () => {
  const srv = await tiny((_req, res, n) => {
    sse(res);
    // The second one stays up for a while; every other one is cut at once.
    setTimeout(() => res.destroy(), n === 2 ? 600 : 10);
  });
  const stop = new AbortController();
  const waits: number[] = [];
  const following = followEvents({
    url: `${srv.url}/runner/events`,
    headers: async () => ({}),
    onOpen: () => {},
    onEvent: () => {},
    onDown: () => {},
    signal: stop.signal,
    backoff: (attempt) => (waits.push(attempt), 5),
    steadyMs: 150,
  });
  await until(() => waits.length >= 4, 'four lost streams');
  stop.abort();
  await following;
  await srv.close();
  assert.deepEqual(waits.slice(0, 4), [1, 1, 2, 3]);
});

test('a stream that says nothing for too long is opened again', async () => {
  const srv = await tiny((_req, res) => sse(res));
  const stop = new AbortController();
  const log: string[] = [];
  const following = followEvents({
    url: `${srv.url}/runner/events`,
    headers: async () => ({}),
    onOpen: () => log.push('open'),
    onEvent: () => {},
    onDown: (why) => log.push(why.message),
    signal: stop.signal,
    backoff: () => 5,
    quietMs: 80,
  });
  await until(() => log.length >= 3, 'a second open');
  assert.deepEqual(log.slice(0, 3), ['open', 'Plan desk said nothing for a while.', 'open']);
  stop.abort();
  await following;
  await srv.close();
});

const STATUS: RunnerStatus = {
  version: 1,
  pid: 4242,
  runner_id: RUNNER,
  host: 'test-mac',
  runner_version: '0.1.0',
  server: 'http://127.0.0.1:4317',
  updated_at: '2026-12-11T10:00:00.000Z',
  connection: 'connected',
  connection_detail: '',
  paused: false,
  max_active_tasks: 2,
  running: [{ task_id: 12, title: 'Add CSV export', project: 'alpha', profile: 'claude', step: 'claim', attempt: 1, started_at: '2026-12-11T09:59:00.000Z', pid: 4250 }],
  waiting: 1,
  skipped: [{ task_id: 13, reason: 'Waits for a free place: 1 tasks run at once.' }],
  profiles: [
    { name: 'claude', ok: true, detail: '2.1.341 (Claude Code)', limited_until: null },
    { name: 'claude2', ok: false, detail: 'claude is not installed or not on the PATH.', limited_until: '2026-12-11T14:30:00.000Z' },
  ],
  config_error: null,
  last_problem: { at: '2026-12-11T09:00:00.000Z', message: 'The runner stopped trying task #9.' },
};

test('the status file is written whole and read back', () => {
  const home = tmp('home');
  assert.equal(readStatus(home), null, 'no file: no status');
  writeStatus(home, STATUS);
  assert.equal(statusPath(home), join(home, 'status.json'));
  assert.deepEqual(readStatus(home), STATUS);
  assert.deepEqual(JSON.parse(readFileSync(statusPath(home), 'utf8')), STATUS);
  const first = statSync(statusPath(home)).ino;
  writeStatus(home, { ...STATUS, waiting: 0 });
  assert.notEqual(statSync(statusPath(home)).ino, first, 'replaced by a rename, never written in place');
  assert.deepEqual(readdirSync(home), ['status.json'], 'no temporary file is left');

  writeFileSync(statusPath(home), '{"version":1,"pid":');
  assert.equal(readStatus(home), null, 'half a file is no status');
  clearStatus(home);
  assert.equal(existsSync(statusPath(home)), false);
  clearStatus(home);
});

test('a status older than 90 seconds reads as not running', () => {
  const at = Date.parse(STATUS.updated_at);
  assert.equal(STATUS_FRESH_MS, 90_000);
  assert.equal(isFresh(STATUS, at + 89_000), true);
  assert.equal(isFresh(STATUS, at + 91_000), false);
  assert.equal(isFresh(null, at), false);
});

test("the menu bar app's fixture is this status, as the runner writes it", () => {
  // The Swift tests decode this file. A field added to the status changes STATUS above, and then
  // this fails until the fixture is that file again, which is when the app's model gets the field.
  const home = tmp('home');
  writeStatus(home, STATUS);
  const fixture = join(import.meta.dirname, '..', 'apps', 'macos', 'Tests', 'PlanDeskCoreTests', 'Fixtures', 'status.json');
  assert.equal(readFileSync(fixture, 'utf8'), readFileSync(statusPath(home), 'utf8'));
});
