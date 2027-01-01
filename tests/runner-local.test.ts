// The runner's local API: what the desktop app talks to, over a socket in the runner's folder.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { createChats, type Chat, type ChatView } from '../runner/chat/chats.ts';
import { defaultConfig, loadConfig, saveConfig } from '../runner/config.ts';
import type { Runner } from '../runner/loop.ts';
import { socketPath, startLocalApi, type LocalApi } from '../runner/local/server.ts';
import type { RunnerStatus } from '../runner/status.ts';
import { startServer } from '../server/app.ts';
import { isolateGit, makeRepoWithRemote, tmp } from './support/git.ts';
import { fakeClaudeCommand, until } from './support/runner.ts';
import type { AddressInfo } from 'node:net';

isolateGit();

/** One call over the socket. */
function call(socketPath: string, method: string, path: string, body?: unknown): Promise<{ status: number; type: string; raw: Buffer; data: any }> {
  return new Promise((done, fail) => {
    const req = request({ socketPath, method, path, headers: body === undefined ? {} : { 'content-type': 'application/json' } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        const type = res.headers['content-type'] ?? '';
        done({ status: res.statusCode!, type, raw, data: type.includes('json') ? JSON.parse(raw.toString('utf8')) : null });
      });
    });
    req.on('error', fail);
    req.end(body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body));
  });
}

/** The stream of events, as they come. */
function listen(t: TestContext, socketPath: string): Promise<any[]> {
  return new Promise((done, fail) => {
    const got: any[] = [];
    let rest = '';
    const req = request({ socketPath, path: '/events' }, (res) => {
      res.on('data', (c: Buffer) => {
        const parts = (rest + c.toString('utf8')).split('\n');
        rest = parts.pop()!;
        got.push(...parts.filter(Boolean).map((l) => JSON.parse(l)));
      });
      res.on('error', () => {});
      done(got);
    });
    req.on('error', fail);
    req.end();
    t.after(() => req.destroy());
  });
}

async function local(t: TestContext) {
  const { repo } = makeRepoWithRemote();
  const home = tmp('home');
  const dir = tmp('fake');
  const base = defaultConfig();
  const driver = { ...base.drivers.claude, command: fakeClaudeCommand(dir, 'fake-chat.ts') };
  saveConfig(home, { ...base, default_profile: 'claude', drivers: { claude: driver, claude2: driver }, repos: { alpha: { path: repo } } });
  const asked: string[] = [];
  const status = { version: 1, running: [], paused: false } as unknown as RunnerStatus;
  const runner: Pick<Runner, 'status' | 'stopRun' | 'startRun' | 'stoppedByOwner' | 'lostWork' | 'sync'> = {
    status: () => status,
    stopRun: (id) => (asked.push(`stop ${id}`), id === 3),
    startRun: async (id) => void asked.push(`start ${id}`),
    stoppedByOwner: () => [5, 6],
    lostWork: () => [6],
    sync: async () => void asked.push('sync'),
  };
  let api: LocalApi | null = null;
  const chats = createChats({ home, config: () => loadConfig(home), limits: { until: () => 0, note: () => {} }, closeTasks: async (tasks) => tasks.map((x) => ({ id: x.id, title: `Task ${x.id}`, project: 'alpha', why: x.why, status: x.finished ? 'done' : 'closed', refused: null, waiting: [] })), socket: socketPath(home), onEvent: (e) => api?.publish(e), env: { FAKE_CHAT: JSON.stringify({ dir }) } });
  api = await startLocalApi({ home, runner, chats });
  t.after(async () => {
    await api!.close();
    await chats.stop();
  });
  const at = api.path;
  const get = (path: string) => call(at, 'GET', path);
  const post = (path: string, body: unknown = {}) => call(at, 'POST', path, body);
  const idle = (id: number) =>
    until(async () => {
      const { chat } = (await get(`/chats/${id}`)).data as ChatView;
      return chat.state === 'idle' ? chat : null;
    }, `chat ${id} to be done`);
  return { home, repo, api, at, asked, get, post, idle, chats, runner };
}

test('the socket is for its owner only; a dead one is replaced, and one that answers is not', async (t) => {
  const l = await local(t);
  assert.equal(l.at, join(l.home, 'runner.sock'));
  assert.equal(statSync(l.at).mode & 0o777, 0o600);
  await assert.rejects(startLocalApi({ home: l.home, runner: l.runner, chats: l.chats }), /already/);
  assert.equal((await l.get('/state')).status, 200, 'and it still answers');
  await l.api.close();
  assert.equal(existsSync(l.at), false);

  // Left by a runner that was killed.
  const dead = spawn(process.execPath, ['-e', `require('net').createServer().listen(${JSON.stringify(l.at)}, () => console.log('up'))`], { stdio: ['ignore', 'pipe', 'inherit'] });
  await once(dead.stdout!, 'data');
  dead.kill('SIGKILL');
  await once(dead, 'exit');
  assert.equal(existsSync(l.at), true);
  const again = await startLocalApi({ home: l.home, runner: l.runner, chats: l.chats });
  assert.equal((await l.get('/state')).status, 200);
  await again.close();
});

test('there is no call that accepts a plan, pushes, opens a pull request or merges', async (t) => {
  const l = await local(t);
  const { data: chat } = await l.post('/chats', { project: 'alpha', text: 'say One' });
  await l.idle(chat.id);
  for (const path of ['/', '/accept', '/tasks/1/accept', '/runs/1/accept', '/chats/1/push', '/chats/1/pr', '/chats/1/merge', '/push', '/merge', '/chats/1/..', '/constructor']) {
    const { status, data } = await l.post(path);
    assert.equal(status, 404, path);
    assert.equal(data.error, 'not_found');
    assert.equal(typeof data.message, 'string');
  }
  assert.equal((await l.get('/chats/99')).status, 404);
  assert.equal((await l.post('/chats/99/stop')).status, 404);
  assert.equal((await call(l.at, 'DELETE', '/chats/1')).status, 404);
});

test('a chat from its first message to its end, with what happens as it happens', async (t) => {
  const l = await local(t);
  const events = await listen(t, l.at);
  const made = await l.post('/chats', { project: 'alpha', text: 'write a.txt one\nsay Made it.' });
  assert.equal(made.status, 200);
  const { id } = made.data as Chat;
  await l.idle(id);
  assert.ok(events.some((e) => e.type === 'delta' && e.id === id && e.kind === 'text'));
  assert.ok(events.some((e) => e.type === 'entry' && e.entry.kind === 'edit'));
  assert.deepEqual((await l.get('/state')).data.chats.map((c: Chat) => [c.id, c.state]), [[id, 'idle']]);

  await l.post(`/chats/${id}/messages`, { text: 'run echo hi' });
  const { question } = await until(async () => {
    const view = (await l.get(`/chats/${id}`)).data as ChatView;
    return view.question ? view : null;
  }, 'its question');
  assert.equal((await l.post(`/chats/${id}/keep`)).status, 409, 'not while it works');
  assert.equal((await l.post(`/chats/${id}/answer`, { question: question!.id, allow: true })).status, 200);
  await l.idle(id);
  assert.equal((await l.post(`/chats/${id}/undo`, { n: 2 })).status, 200);
  assert.equal((await l.post(`/chats/${id}/keep`, { paths: ['a.txt'], message: 'Keep a' })).status, 200);
  assert.equal((await l.post(`/chats/${id}/discard`, { paths: null })).status, 409, 'nothing left');

  await l.post(`/chats/${id}/messages`, { text: 'hang' });
  await until(async () => (await l.get(`/chats/${id}`)).data.chat.queued.length === 0);
  await l.post(`/chats/${id}/messages`, { text: 'say Late' });
  const stopped = await l.post(`/chats/${id}/stop`);
  assert.equal(stopped.status, 200);
  assert.ok(stopped.data.back === null || stopped.data.back.text === 'say Late');
  await until(async () => !['working', 'starting'].includes((await l.get(`/chats/${id}`)).data.chat.state));
  assert.equal((await l.post(`/chats/${id}/close`)).status, 200);
  assert.deepEqual((await l.get('/state')).data.chats, []);
});

test('what is wrong with a call is said, and nothing is done', async (t) => {
  const l = await local(t);
  for (const body of [{}, { project: 'alpha' }, { project: 'alpha', text: 7 }, { project: 'alpha', text: 'x', images: [{ media_type: 'text/html', data: 'AAAA' }] }, '{broken', '[]']) {
    const { status, data } = await l.post('/chats', body);
    assert.equal(status, 400, JSON.stringify(body));
    assert.equal(data.error, 'bad_request');
  }
  const refused = await l.post('/chats', { project: 'beta', text: 'x' });
  assert.deepEqual([refused.status, refused.data.error], [409, 'refused']);
  assert.match(refused.data.message, /No repository for project "beta"/);
  assert.deepEqual((await l.get('/state')).data.chats, []);
});

test("the chat's own tool closes tasks through the socket, and what the owner reopens is written down", async (t) => {
  const l = await local(t);
  const { id } = (await l.post('/chats', { project: 'alpha', text: 'close 26 done It is live. | 14 drop Nobody needs it.\nsay Closed.' })).data as Chat;
  await l.idle(id);
  const { feed } = (await l.get(`/chats/${id}`)).data as ChatView;
  assert.deepEqual(feed.map((e) => e.kind), ['you', 'tool', 'closed', 'result', 'text', 'turn']);
  assert.deepEqual(feed[2].data.tasks, [
    { id: 26, title: 'Task 26', project: 'alpha', why: 'It is live.', status: 'done', refused: null, waiting: [] },
    { id: 14, title: 'Task 14', project: 'alpha', why: 'Nobody needs it.', status: 'closed', refused: null, waiting: [] },
  ]);
  assert.match(String(feed[3].data.text), /^#26 is marked done\.\n#14 is closed\./);

  const late = await l.post(`/chats/${id}/close-tasks`, { tasks: [{ id: 26, finished: true, why: 'x' }] });
  assert.deepEqual([late.status, late.data.message], [409, 'The agent of this chat is not at work.']);
  assert.equal((await l.post(`/chats/${id}/reopened`, { tasks: [26] })).status, 200);
  assert.equal(((await l.get(`/chats/${id}`)).data as ChatView).feed.at(-1)!.data.text, 'You reopened #26.');
  for (const bad of [{}, { tasks: [] }, { tasks: [0] }, { tasks: ['26'] }]) assert.equal((await l.post(`/chats/${id}/reopened`, bad)).status, 400, JSON.stringify(bad));
  assert.equal((await l.post(`/chats/${id}/close-tasks`, { tasks: [{ id: 26 }] })).status, 400);
});

test('pictures go in with a message and come out as they were', async (t) => {
  const l = await local(t);
  const png = Buffer.from([137, 80, 78, 71, 1, 2, 3, 0, 255]);
  const { data: chat } = await l.post('/chats', { project: 'alpha', text: 'say Seen', images: [{ media_type: 'image/png', data: png.toString('base64') }] });
  await l.idle(chat.id);
  const view = (await l.get(`/chats/${chat.id}`)).data as ChatView;
  const [name] = view.feed.find((e) => e.kind === 'you')!.data.images as string[];
  const got = await l.get(`/chats/${chat.id}/images/${name}`);
  assert.equal(got.type, 'image/png');
  assert.deepEqual(got.raw, png);
  assert.equal((await l.get(`/chats/${chat.id}/images/..%2Fchat.json`)).status, 404);
});

test("the tasks' runs, and a look at the queue", async (t) => {
  const l = await local(t);
  const events = await listen(t, l.at);
  assert.deepEqual((await l.get('/state')).data.stopped, [5, 6]);
  assert.deepEqual((await l.get('/state')).data.lost, [6]);
  assert.deepEqual((await l.post('/runs/3/stop')).data, { ok: true });
  assert.equal((await l.post('/runs/4/stop')).status, 409, 'it does not run');
  assert.deepEqual((await l.post('/runs/3/start')).data, { ok: true });
  assert.deepEqual((await l.post('/sync')).data, { ok: true });
  assert.deepEqual(l.asked, ['stop 3', 'stop 4', 'start 3', 'sync']);
  l.api.publish({ type: 'state' });
  await until(() => events.some((e) => e.type === 'state'));
});

test('the settings are shown, and changed by the rules of "set"', async (t) => {
  const l = await local(t);
  const before = (await l.get('/settings')).data;
  assert.equal(before.config.repos.alpha.path, l.repo);
  assert.equal(before.remote_delivers.alpha, 'branch');
  const after = await call(l.at, 'PATCH', '/settings', { max_active_tasks: 3, repos: { alpha: { dev_command: 'npm run dev' } } });
  assert.equal(after.status, 200);
  assert.equal(after.data.config.max_active_tasks, 3);
  assert.equal(loadConfig(l.home).repos.alpha.dev_command, 'npm run dev');
  const wrong = await call(l.at, 'PATCH', '/settings', { repos: { alpha: { path: '/elsewhere' } } });
  assert.equal(wrong.status, 409);
  assert.match(wrong.data.message, /path/);
  writeFileSync(join(l.home, 'config.json'), '{broken');
  assert.equal((await l.get('/settings')).status, 409);
});

test('the runner as it is started: the socket is there while it runs, and its chats go on over a restart', async (t) => {
  const server = await startServer({ dataDir: tmp('data'), port: 0, helper: async () => ({ text: 'stub' }) });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });
  const { repo } = makeRepoWithRemote();
  const home = tmp('home');
  const dir = tmp('fake');
  const driver = { ...defaultConfig().drivers.claude, command: fakeClaudeCommand(dir, 'fake-chat.ts') };
  saveConfig(home, { ...defaultConfig(), server: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, default_profile: 'claude', drivers: { claude: driver, claude2: driver }, repos: { alpha: { path: repo } } });
  const at = join(home, 'runner.sock');
  const run = async () => {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(import.meta.dirname, '../runner/index.ts'), 'run'], {
      env: { ...process.env, PLANDESK_HOME: home, PLANDESK_CAFFEINATE: '0', FAKE_CHAT: JSON.stringify({ dir }) },
      stdio: 'ignore',
    });
    t.after(() => child.kill('SIGKILL'));
    await until(async () => (await call(at, 'GET', '/state').catch(() => null))?.data?.runner?.connection === 'connected', 'the runner to be up');
    return async () => {
      child.kill('SIGTERM');
      await once(child, 'exit');
    };
  };
  const stop = await run();
  const { data: chat } = await call(at, 'POST', '/chats', { project: 'alpha', text: 'say One\nhang' });
  await until(async () => ((await call(at, 'GET', `/chats/${chat.id}`)).data as ChatView).feed.some((e) => e.kind === 'text'));
  await stop();
  assert.equal(existsSync(at), false);

  await run();
  const view = (await call(at, 'GET', `/chats/${chat.id}`)).data as ChatView;
  assert.equal(view.chat.state, 'stopped');
  await call(at, 'POST', `/chats/${chat.id}/messages`, { text: 'recall' });
  await until(async () => ((await call(at, 'GET', `/chats/${chat.id}`)).data as ChatView).feed.some((e) => e.data.text === 'say One\nhang | recall'), 'it to go on');
});
