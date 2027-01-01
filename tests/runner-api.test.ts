// The runner's HTTP side: /runner in local mode (no auth) and in public mode (the `runner` scope),
// and the owner's routes for a task's run.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer as createNetServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startServer } from '../server/app.ts';
import { RUNNER_SERVES_NOTE } from '../server/domain/render.ts';

type Started = Awaited<ReturnType<typeof startServer>>;

const RUNNER = 'runner-mini-01';
const hello = (projects: { name: string; deliver: string }[], more: Record<string, unknown> = {}) => ({
  id: RUNNER,
  host: 'mac-mini',
  version: '0.1.0',
  projects,
  drivers: [{ name: 'claude', ok: true, detail: '2.1.341' }],
  max_active_tasks: 2,
  running: 0,
  paused: false,
  ...more,
});

async function stop(server: Started) {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
}

function caller(base: () => string) {
  return async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(base() + path, {
      method,
      headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      redirect: 'manual',
    });
    const data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text();
    return { status: res.status, data: data as any, headers: res.headers };
  };
}

describe('local mode', () => {
  let server: Started;
  let base: string;
  let mcp: Client;
  const api = caller(() => base);

  before(async () => {
    server = await startServer({ dataDir: mkdtempSync(join(tmpdir(), 'pm-runner-api-')), port: 0, helper: async () => ({ text: 'stub' }) });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    mcp = new Client({ name: 'runner-api-test', version: '1.0.0' });
    await mcp.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
  });

  after(async () => {
    await mcp.close();
    await stop(server);
  });

  const newTask = async (project: string, title: string) =>
    (await api('POST', '/api/tasks', { project, kind: 'feature', title, body: '', released: true })).data as { id: number };

  async function tool(name: string, args: Record<string, unknown>) {
    const r = (await mcp.callTool({ name, arguments: args })) as { content: any[]; isError?: boolean };
    return { text: r.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n'), isError: !!r.isError };
  }

  test('hello, queue and runtime over /runner', async () => {
    const said = await api('PUT', '/runner/hello', hello([{ name: 'alpha', deliver: 'pr' }]));
    assert.equal(said.status, 200, JSON.stringify(said.data));
    assert.equal(said.data.runner.connected, true);
    assert.equal(said.data.runner.host, 'mac-mini');

    const projects = (await api('GET', '/api/projects')).data as any[];
    const alpha = projects.find((p) => p.name === 'alpha');
    assert.ok(alpha, 'the served project was created');
    assert.equal(alpha.runner.id, RUNNER);
    assert.equal(alpha.runner.connected, true);

    const t = await newTask('alpha', 'Add a multiply function');
    const q = await api('GET', `/runner/queue?runner=${RUNNER}&have=${t.id},999,abc`);
    assert.equal(q.status, 200, JSON.stringify(q.data));
    assert.equal(q.data.items.length, 1);
    assert.equal(q.data.items[0].task_id, t.id);
    assert.equal(q.data.items[0].key, 'claim');
    assert.equal(q.data.items[0].project, 'alpha');
    assert.ok(q.data.items[0].prompt.includes(`Task: #${t.id} Add a multiply function`));
    assert.deepEqual(q.data.tasks, [{ id: t.id, status: 'draft', pr_url: null, undelivered: false, by_hand: false }]);

    assert.equal((await api('GET', '/runner/queue')).status, 400, 'a queue is asked for by runner id');
    assert.equal((await api('GET', '/runner/queue?runner=runner-unknown')).status, 409);
    assert.equal((await api('PUT', '/runner/hello', { id: 'x' })).status, 400);

    const rt = await api('PUT', `/runner/tasks/${t.id}/runtime`, { runner_id: RUNNER, state: 'running', agent_profile: 'claude', item_key: 'claim', attempts: 1 });
    assert.equal(rt.status, 200, JSON.stringify(rt.data));
    assert.equal(rt.data.runtime.state, 'running');
    const detail = (await api('GET', `/api/tasks/${t.id}`)).data;
    assert.equal(detail.runtime.state, 'running');
    assert.equal(detail.runtime.host, 'mac-mini');
    assert.equal((await api('GET', '/api/projects/alpha/tasks')).data[0].runtime.state, 'running');

    assert.equal((await api('PUT', `/runner/tasks/${t.id}/runtime`, { runner_id: RUNNER, state: 'asleep' })).status, 400);
    assert.equal((await api('PUT', '/runner/tasks/99999/runtime', { runner_id: RUNNER, state: 'running' })).status, 404);
    assert.equal((await api('GET', '/runner/nothing-here')).status, 404);
  });

  test('a build by Antigravity over /runner: started with all it needs, its pictures, and what came of it', async () => {
    const on = { can: ['deliver', 'review'], review: { on: true, profile: null, model: 'opus', effort: 'high' }, antigravity: { model: null, models: ['gemini-4-neon-low'] } };
    await api('PUT', '/runner/hello', hello([{ name: 'gamma', deliver: 'branch' }], on));
    const t = await newTask('gamma', 'Add an export');
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    assert.equal((await fetch(`${base}/api/tasks/${t.id}/attachments`, { method: 'POST', headers: { 'content-type': 'image/png', 'x-filename': 'the%20list.png' }, body: png })).status, 201);
    await api('PUT', `/runner/tasks/${t.id}/runtime`, { runner_id: RUNNER, state: 'running', agent_profile: 'claude', item_key: 'claim', attempts: 1 });
    await tool('claim_task', { task_id: t.id });
    assert.equal((await tool('submit_plan', { task_id: t.id, plan: 'p', build_with: 'antigravity' })).isError, true);
    assert.equal((await tool('submit_plan', { task_id: t.id, plan: 'the plan', build_with: 'antigravity', build_with_why: 'A pattern.' })).isError, false);
    const { hash } = (await api('GET', `/api/tasks/${t.id}/preview?kind=accept`)).data;
    assert.equal((await api('POST', `/api/tasks/${t.id}/send`, { kind: 'accept', hash })).status, 200);
    const queued = async () => (await api('GET', `/runner/queue?runner=${RUNNER}`)).data.items.find((i: any) => i.task_id === t.id);
    const { key, execution, prompt } = await queued();
    assert.deepEqual(execution, { agent_profile: 'antigravity', model: null, effort_level: null });
    assert.equal((await api('POST', `/runner/tasks/${t.id}/build`, { runner_id: RUNNER, key: 'build:9' })).status, 409);
    const told = await api('POST', `/runner/tasks/${t.id}/build`, { runner_id: RUNNER, key, branch: 'pm/1', worktree_path: '/w/1' });
    assert.equal(told.status, 200, JSON.stringify(told.data));
    assert.equal(told.data.prompt, prompt);
    const [name] = told.data.pictures as string[];
    assert.ok(prompt.includes(`pictures/${name}`), prompt);
    assert.match(prompt, /the list\.png/);
    const got = await fetch(`${base}/runner/tasks/${t.id}/pictures/${name}`);
    assert.deepEqual([got.status, Buffer.from(await got.arrayBuffer()).equals(png)], [200, true]);
    for (const wrong of ['nothing.png', '..%2F..%2Fpm.db']) assert.equal((await fetch(`${base}/runner/tasks/${t.id}/pictures/${wrong}`)).status, 404);
    await api('PUT', `/runner/tasks/${t.id}/runtime`, { runner_id: RUNNER, state: 'running', agent_profile: 'antigravity', item_key: told.data.key, attempts: 1 });
    const over = await api('POST', `/runner/tasks/${t.id}/built`, { runner_id: RUNNER, key: told.data.key, session_id: 's', result: 'stuck', reason: 'It needs a library.' });
    assert.deepEqual([over.status, over.data.hand_in.next, over.data.hand_in.stuck], [200, 'finish', 'It needs a library.']);
    const set = await api('PUT', `/api/tasks/${t.id}/builder`, { builder: 'claude' });
    assert.deepEqual(set.data, { builder: { builder: 'claude', model: null } });
    await api('PUT', '/runner/hello', hello([{ name: 'alpha', deliver: 'pr' }]));
  });

  test('a runner leaves a note on a task, for the owner and for the next agent', async () => {
    const t = await newTask('alpha', 'Add a divide function');
    const said = await api('POST', `/runner/tasks/${t.id}/notes`, { text: ' The old copy is in /set-aside. ' });
    assert.equal(said.status, 201, JSON.stringify(said.data));
    const detail = (await api('GET', `/api/tasks/${t.id}`)).data;
    assert.deepEqual(detail.progress.map((p: any) => [p.kind, p.text]), [['task_note', 'The old copy is in /set-aside.']]);
    assert.equal(detail.task.status, 'draft');
    assert.equal((await api('POST', `/runner/tasks/${t.id}/notes`, { text: ' ' })).status, 400);
    assert.equal((await api('POST', '/runner/tasks/99999/notes', { text: 'x' })).status, 404);
  });

  test('a runner closes the tasks that the owner asked for in a chat', async () => {
    const t = await newTask('alpha', 'An old idea');
    const said = await api('POST', '/runner/close-tasks', { tasks: [{ id: t.id, finished: false, why: 'It is gone.' }, { id: 99999, finished: true, why: 'x' }] });
    assert.equal(said.status, 200, JSON.stringify(said.data));
    assert.deepEqual(said.data.tasks.map((x: any) => [x.id, x.status, !!x.refused]), [[t.id, 'closed', false], [99999, null, true]]);
    assert.equal((await api('GET', `/api/tasks/${t.id}`)).data.task.status, 'closed');
    assert.equal((await api('POST', '/runner/close-tasks', {})).status, 400);
  });

  test('a runner problem is recorded with source runner and limited per minute', async () => {
    const sent = await api('POST', '/runner/problems', {
      level: 'error',
      where: 'claude driver',
      message: 'The profile claude is not signed in.',
      context: { profile: 'claude', runner: RUNNER, nested: { no: 1 } },
    });
    assert.equal(sent.status, 204);
    const listed = (await api('GET', '/api/problems')).data as any[];
    const p = listed.find((x) => x.title.includes('The profile claude is not signed in.'));
    assert.ok(p, JSON.stringify(listed));
    assert.equal(p.source, 'runner');
    assert.equal(p.level, 'error');
    assert.equal(p.where, 'claude driver');
    assert.match(p.detail, /profile/);

    assert.equal((await api('POST', '/runner/problems', { level: 'warning', message: '  ' })).status, 400, 'a problem needs a message');
    assert.equal((await api('POST', '/runner/problems', { message: 'No level given.' })).status, 204);
    const warning = ((await api('GET', '/api/problems')).data as any[]).find((x) => x.title.includes('No level given.'));
    assert.equal(warning.level, 'warning', 'a warning unless it says error');

    let refused = 0;
    for (let i = 0; i < 25; i++) {
      const r = await api('POST', '/runner/problems', { level: 'warning', message: `Repeated problem ${i}` });
      if (r.status === 429) refused++;
    }
    assert.equal(refused, 7, '20 a minute: 2 were sent above, 18 more go through');
  });

  test('/runner/events sends a change', async () => {
    const stream = new AbortController();
    const res = await fetch(`${base}/runner/events`, { signal: stream.signal });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/);
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let seen = '';
    const readUntil = async (pattern: RegExp) => {
      while (!pattern.test(seen)) {
        const { value, done } = await reader.read();
        if (done) break;
        seen += decoder.decode(value, { stream: true });
      }
    };
    await readUntil(/: connected/);
    const t = await newTask('alpha', 'Seen on the stream');
    await readUntil(new RegExp(`"taskId":${t.id}\\b`));
    assert.match(seen, new RegExp(`data: \\{"taskId":${t.id},"projectId":\\d+`));
    stream.abort();
  });

  test('wait_for_activity says a runner serves the project and lists only tasks by hand', async () => {
    await api('PUT', '/runner/hello', hello([{ name: 'alpha', deliver: 'pr' }, { name: 'beta', deliver: 'branch' }]));
    await newTask('beta', 'The runner takes this');
    const nothing = await tool('wait_for_activity', { project: 'beta', timeout_seconds: 1 });
    assert.match(nothing.text, /^Nothing to do yet/);
    assert.ok(nothing.text.includes(RUNNER_SERVES_NOTE), nothing.text);

    const mine = await newTask('beta', 'I run this by hand');
    const set = await api('PUT', `/api/tasks/${mine.id}/execution`, { agent_profile: 'manual' });
    assert.equal(set.status, 200);
    const some = await tool('wait_for_activity', { project: 'beta', timeout_seconds: 1 });
    assert.match(some.text, /^1 task\(s\) need you/);
    assert.ok(some.text.includes('I run this by hand'));
    assert.ok(!some.text.includes('The runner takes this'), some.text);
    assert.ok(some.text.includes(RUNNER_SERVES_NOTE), some.text);

    // No runner on the project: not a word about one.
    await tool('register_project', { name: 'gamma' });
    const plain = await tool('wait_for_activity', { project: 'gamma', timeout_seconds: 1 });
    assert.ok(!plain.text.includes('runner'), plain.text);
  });

  test("the server's instructions keep a runner's session on its one task", () => {
    const text = mcp.getInstructions() ?? '';
    assert.match(text, /\n13\. A session that the Plan desk runner started works only on the task its prompt names, and never calls wait_for_activity\./);
  });

  test('the owner reads the prompt and lets the runner try again', async () => {
    await api('PUT', '/runner/hello', hello([{ name: 'delta', deliver: 'pr' }]));
    const t = await newTask('delta', 'Fails three times');

    const prompt = await api('GET', `/api/tasks/${t.id}/runner-prompt`);
    assert.equal(prompt.status, 200);
    assert.equal(prompt.data.key, 'claim');
    const queued = (await api('GET', `/runner/queue?runner=${RUNNER}`)).data.items.find((i: any) => i.task_id === t.id);
    assert.equal(prompt.data.text, queued.prompt, 'exactly the text the agent gets');

    const early = await api('POST', `/api/tasks/${t.id}/runtime/retry`);
    assert.equal(early.status, 409);
    assert.equal(early.data.message, 'The runner has not given up on this task.');

    await api('PUT', `/runner/tasks/${t.id}/runtime`, { runner_id: RUNNER, state: 'gave_up', item_key: 'claim', attempts: 3, detail: 'Exit 1: not signed in.' });
    assert.equal((await api('GET', `/api/tasks/${t.id}`)).data.runtime.detail, 'Exit 1: not signed in.');
    const again = await api('POST', `/api/tasks/${t.id}/runtime/retry`);
    assert.equal(again.status, 200, JSON.stringify(again.data));
    assert.equal(again.data.runtime.state, 'stopped');
    assert.equal(again.data.runtime.attempts, 0);

    await api('PUT', `/api/tasks/${t.id}/execution`, { agent_profile: 'manual' });
    assert.deepEqual((await api('GET', `/api/tasks/${t.id}/runner-prompt`)).data, { text: null, reason: 'This task is set to run by hand.' });
    assert.equal((await api('GET', '/api/tasks/99999/runner-prompt')).status, 404);
  });
});

describe('public mode', () => {
  const PASSWORD = 'correct horse battery staple';
  const CALLBACK = 'http://127.0.0.1:53999/callback';
  let server: Started;
  let base: string;
  const api = caller(() => base);

  before(async () => {
    const s = createNetServer();
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    const { port } = s.address() as AddressInfo;
    await new Promise((r) => s.close(r));
    base = `http://127.0.0.1:${port}`;
    server = await startServer({
      dataDir: mkdtempSync(join(tmpdir(), 'pm-runner-auth-')),
      port,
      publicUrl: base,
      ownerPassword: PASSWORD,
      helper: async () => ({ text: 'stub' }),
    });
  });

  after(() => stop(server));

  const form = (data: Record<string, string>) => ({
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(data).toString(),
    redirect: 'manual' as const,
  });

  async function register(): Promise<string> {
    const r = await api('POST', '/register', {
      client_name: 'Plan desk runner (mac-mini)',
      redirect_uris: [CALLBACK],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
    });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    return r.data.client_id;
  }

  /** The consent page for a request that asks for `scope` (none when undefined). */
  async function consent(clientId: string, challenge: string, scope?: string) {
    const q = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: CALLBACK,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 'st-runner',
      resource: `${base}/mcp`,
      ...(scope !== undefined ? { scope } : {}),
    });
    const page = await fetch(`${base}/authorize?${q}`, { redirect: 'manual' });
    assert.equal(page.status, 200);
    const html = await page.text();
    return { html, requestId: html.match(/name="request" value="([^"]+)"/)![1] };
  }

  /** The whole sign-in, as the runner does it; answers the token response. */
  async function signIn(scope?: string) {
    const clientId = await register();
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const { requestId } = await consent(clientId, challenge, scope);
    const approved = await fetch(`${base}/oauth/approve`, form({ request: requestId, password: PASSWORD, decision: 'allow' }));
    assert.equal(approved.status, 302);
    const code = new URL(approved.headers.get('location')!).searchParams.get('code')!;
    const r = await fetch(`${base}/token`, form({ grant_type: 'authorization_code', client_id: clientId, code, code_verifier: verifier, redirect_uri: CALLBACK }));
    assert.equal(r.status, 200);
    return { clientId, ...((await r.json()) as { access_token: string; refresh_token: string; scope?: string }) };
  }

  async function ownerCookie(): Promise<string> {
    const r = await fetch(`${base}/login`, form({ password: PASSWORD, next: '/' }));
    assert.equal(r.status, 303);
    return r.headers.get('set-cookie')!.split(';')[0];
  }

  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
  const mcpCall = (token: string) =>
    fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...bearer(token) },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });

  test('/runner needs the runner scope', async () => {
    const body = hello([{ name: 'alpha', deliver: 'pr' }]);
    const none = await api('PUT', '/runner/hello', body);
    assert.equal(none.status, 401);
    assert.match(none.headers.get('www-authenticate') ?? '', /Bearer/);

    const plain = await signIn();
    assert.equal(plain.scope, undefined);
    const wrong = await api('PUT', '/runner/hello', body, bearer(plain.access_token));
    assert.equal(wrong.status, 403);
    assert.equal(wrong.data.error, 'insufficient_scope');

    const runner = await signIn('runner');
    assert.equal(runner.scope, 'runner');
    const ok = await api('PUT', '/runner/hello', body, bearer(runner.access_token));
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    assert.equal(ok.data.runner.connected, true);
    assert.equal((await api('GET', `/runner/queue?runner=${RUNNER}`, undefined, bearer(runner.access_token))).status, 200);

    const cookie = await ownerCookie();
    assert.equal((await api('PUT', '/runner/hello', body, { cookie })).status, 401, "the owner's browser session is not a runner");
    assert.equal((await api('GET', '/api/projects', undefined, { cookie })).status, 200);
  });

  test('a runner token is refused on /mcp and on /api', async () => {
    const runner = await signIn('runner');
    const onMcp = await mcpCall(runner.access_token);
    assert.equal(onMcp.status, 403);
    assert.equal(((await onMcp.json()) as any).error, 'insufficient_scope');
    assert.equal((await api('GET', '/api/projects', undefined, bearer(runner.access_token))).status, 401);

    const plain = await signIn();
    assert.equal((await mcpCall(plain.access_token)).status, 200, 'a token without the scope still opens /mcp');
  });

  test('a refresh cannot change what a token may do', async () => {
    const refresh = async (clientId: string, refresh_token: string, scope?: string) => {
      const r = await fetch(`${base}/token`, form({ grant_type: 'refresh_token', client_id: clientId, refresh_token, ...(scope !== undefined ? { scope } : {}) }));
      return { status: r.status, body: (await r.json()) as any };
    };
    const body = hello([{ name: 'alpha', deliver: 'pr' }]);

    // A runner's token asked to "narrow" to another scope would be left with none, and a token
    // with no scope opens /mcp. So fewer scopes would be more access: refused.
    const runner = await signIn('runner');
    const dropped = await refresh(runner.clientId, runner.refresh_token, 'tasks');
    assert.equal(dropped.status, 400, JSON.stringify(dropped.body));
    assert.equal(dropped.body.error, 'invalid_scope');
    assert.equal(dropped.body.access_token, undefined);
    // The refusal did not use the refresh token up, and the scope survives a refresh.
    const kept = await refresh(runner.clientId, runner.refresh_token, 'runner');
    assert.equal(kept.status, 200, JSON.stringify(kept.body));
    assert.equal(kept.body.scope, 'runner');
    assert.equal((await mcpCall(kept.body.access_token)).status, 403);
    assert.equal((await api('PUT', '/runner/hello', body, bearer(kept.body.access_token))).status, 200);
    const again = await refresh(runner.clientId, kept.body.refresh_token);
    assert.equal(again.body.scope, 'runner', 'with no scope asked for, it keeps what it has');

    // And a session's token cannot pick the runner scope up by a refresh.
    const plain = await signIn();
    const widened = await refresh(plain.clientId, plain.refresh_token, 'runner');
    assert.equal(widened.status, 400);
    assert.equal(widened.body.error, 'invalid_scope');
    const same = await refresh(plain.clientId, plain.refresh_token);
    assert.equal(same.status, 200);
    assert.equal(same.body.scope, undefined);
    assert.equal((await api('PUT', '/runner/hello', body, bearer(same.body.access_token))).status, 403);
    assert.equal((await mcpCall(same.body.access_token)).status, 200);
  });

  test('the metadata does not list the runner scope', async () => {
    for (const path of ['/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource/mcp']) {
      const meta = (await api('GET', path)).data;
      assert.ok(!JSON.stringify(meta).includes('runner'), `${path}: ${JSON.stringify(meta)}`);
    }
  });

  test('the consent page says what a runner may do', async () => {
    const clientId = await register();
    const challenge = createHash('sha256').update('v').digest('base64url');
    const asRunner = (await consent(clientId, challenge, 'runner')).html;
    assert.match(
      asRunner,
      /Plan desk runner \(mac-mini\)<\/strong> wants to run agents for your tasks\. It can read the work queue, report run status, and close tasks when you ask for that in a chat\. It cannot answer questions or accept plans\./,
    );
    assert.doesNotMatch(asRunner, /wants to read and plan your tasks/);
    const asSession = (await consent(clientId, challenge)).html;
    assert.match(asSession, /wants to read and plan your tasks/);
    assert.doesNotMatch(asSession, /run agents/);
  });

  test('a scope other than runner is dropped at approval', async () => {
    const mixed = await signIn('admin runner tasks:write');
    assert.equal(mixed.scope, 'runner');
    const other = await signIn('admin');
    assert.equal(other.scope, undefined);
    assert.equal((await api('PUT', '/runner/hello', hello([]), bearer(other.access_token))).status, 403);
    assert.equal((await mcpCall(other.access_token)).status, 200);
  });
});
