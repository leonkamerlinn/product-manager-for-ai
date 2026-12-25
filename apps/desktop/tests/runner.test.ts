// The app's line to the runner: calls over its socket, its events, and its own commands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runnerLink, type RunnerLink } from '../src/main/runner.ts';

// A socket's path has 104 characters at most: the folder stays short.
const folder = () => realpathSync(mkdtempSync(join(tmpdir(), 'pd-')));

async function serve(home: string) {
  const streams: ServerResponse[] = [];
  const asked: string[] = [];
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    if (req.url === '/events') {
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      res.write('\n');
      streams.push(res);
      return;
    }
    asked.push(`${req.method} ${req.url} ${Buffer.concat(chunks)}`);
    const refused = req.url === '/chats/1/undo';
    res.writeHead(refused ? 409 : 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(refused ? { error: 'refused', message: 'The agent is still working.' } : { ok: true }));
  });
  await new Promise<void>((done) => server.listen(join(home, 'runner.sock'), done));
  return {
    asked,
    say: (text: string) => streams.at(-1)!.write(text),
    stop: () =>
      new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}

const until = async (what: () => boolean) => {
  for (let i = 0; i < 400 && !what(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(what());
};

async function withLink(run: (o: { home: string; link: RunnerLink; events: unknown[]; states: string[] }) => Promise<void>, more: Partial<Parameters<typeof runnerLink>[0]> = {}) {
  const home = folder();
  const events: unknown[] = [];
  const states: string[] = [];
  const link = runnerLink({ home, program: null, retryMs: 20, onEvent: (e) => events.push(e), onLink: (l) => states.push(l), ...more });
  try {
    await run({ home, link, events, states });
  } finally {
    link.close();
    rmSync(home, { recursive: true, force: true });
  }
}

test('a call gives its answer, and a refusal is an error in the runner’s words', () =>
  withLink(async ({ home, link }) => {
    const server = await serve(home);
    assert.deepEqual(await link.call('POST', '/chats', { text: 'ž' }), { ok: true });
    assert.deepEqual(server.asked, ['POST /chats {"text":"ž"}']);
    await assert.rejects(link.call('POST', '/chats/1/undo', { n: 1 }), { message: 'The agent is still working.' });
    await server.stop();
  }));

test('events come one by one, however the socket cuts them, and again after the runner restarts', () =>
  withLink(async ({ home, link, events, states }) => {
    link.follow();
    await until(() => states.length === 1);
    assert.deepEqual(states, ['down']);
    let server = await serve(home);
    await until(() => states.at(-1) === 'up');
    server.say('{"type":"state"}\n\n{"type":"cha');
    server.say('t","id":3}\n');
    await until(() => events.length === 2);
    assert.deepEqual(events, [{ type: 'state' }, { type: 'chat', id: 3 }]);
    await server.stop();
    await until(() => states.at(-1) === 'down');
    server = await serve(home);
    await until(() => states.at(-1) === 'up');
    server.say('{"type":"state"}\n');
    await until(() => events.length === 3);
    await server.stop();
  }));

test('a runner that runs and has no socket is one from before this app', () =>
  withLink(async ({ home, link }) => {
    await assert.rejects(link.call('GET', '/state'), /The runner is not running/);
    assert.equal(link.state(), 'down');
    writeFileSync(join(home, 'status.json'), JSON.stringify({ version: 1, updated_at: new Date().toISOString() }));
    assert.equal(link.state(), 'old');
    await assert.rejects(link.call('GET', '/state'), /older than this app/);
  }));

test('the runner’s own commands: what they print, or what went wrong', async () => {
  const home = folder();
  const script = join(home, 'index.ts');
  writeFileSync(script, `const [c, ...a] = process.argv.slice(2);
if (c === 'bad') { console.error('That folder is no repository.'); process.exit(1); }
console.log(JSON.stringify({ c, a, home: process.env.PLANDESK_HOME, path: process.env.PATH }));`);
  await withLink(
    async ({ home, link }) => {
      const [line] = await link.command(['add', '/a b']);
      assert.deepEqual(JSON.parse(line), { c: 'add', a: ['/a b'], home, path: '/bin:/x' });
      await assert.rejects(link.command(['bad']), { message: 'That folder is no repository.' });
    },
    { program: { node: process.execPath, script, path: '/bin:/x' } },
  );
  await withLink(async ({ link }) => void (await assert.rejects(link.command(['add']), /does not know where the runner is/)));
  rmSync(home, { recursive: true, force: true });
});
