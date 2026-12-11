// The success scenario from PROMPT, end to end: REST (the UI) + MCP (Claude Code).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startServer } from '../server/app.ts';

let server: Server;
let base: string;
let mcp: Client;

// 1x1 transparent PNG
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

before(async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'pm-flow-'));
  server = await startServer({ dataDir, port: 0, helper: async () => ({ text: 'stub helper reply' }) });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  mcp = new Client({ name: 'flow-test', version: '1.0.0' });
  await mcp.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
});

after(async () => {
  await mcp.close();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});

async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text();
  return { status: res.status, data: data as any };
}

async function tool(name: string, args: Record<string, unknown>) {
  const r = (await mcp.callTool({ name, arguments: args })) as { content: any[]; isError?: boolean };
  const text = r.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  return { text, isError: !!r.isError, content: r.content };
}

function rawRequest(headers: Record<string, string>, method = 'GET', path = '/api/projects'): Promise<number> {
  const url = new URL(base + path);
  return new Promise((resolve, reject) => {
    const req = request({ host: url.hostname, port: url.port, path, method, headers }, (res) => {
      res.resume();
      resolve(res.statusCode!);
    });
    req.on('error', reject);
    req.end();
  });
}

test('the full loop: plan, wait, feedback, revise, accept, implement', async () => {
  // Claude registers the repo.
  assert.equal((await tool('register_project', { name: 'demo' })).isError, false);

  // The user creates two tasks, one with a screenshot.
  const a = (await api('POST', '/api/tasks', { project: 'demo', kind: 'issue', title: 'Login button dead', body: 'Nothing happens on click.', released: true })).data;
  const up = await fetch(`${base}/api/tasks/${a.id}/attachments`, {
    method: 'POST',
    headers: { 'content-type': 'image/png', 'x-filename': encodeURIComponent('login bug.png') },
    body: PNG,
  });
  assert.equal(up.status, 201);
  const b = (await api('POST', '/api/tasks', { project: 'demo', kind: 'feature', title: 'Dark mode', body: '', released: true })).data;

  // Claude sees both as work to do.
  const waited = await tool('wait_for_activity', { project: 'demo', timeout_seconds: 5 });
  assert.match(waited.text, new RegExp(`#${a.id}\\b`));
  assert.match(waited.text, new RegExp(`#${b.id}\\b`));

  // Claude plans A with two questions and waits.
  assert.equal((await tool('claim_task', { task_id: a.id })).isError, false);
  const submitted = await tool('submit_plan', {
    task_id: a.id,
    plan: '1. Reproduce in Safari\n2. Fix the click handler in LoginForm',
    questions: [
      { text: 'Which browsers must work?', options: ['Safari only', 'All evergreen'], recommendation: 'All evergreen' },
      { text: 'Keep the current button style?' },
    ],
  });
  assert.equal(submitted.isError, false, submitted.text);

  // Claude cannot touch the waiting plan or start implementing.
  const sneaky = await tool('submit_plan', { task_id: a.id, plan: 'changed silently', questions: [] });
  assert.equal(sneaky.isError, true);
  assert.match(sneaky.text, /waiting for the user/);
  assert.equal((await tool('start_implementation', { task_id: a.id })).isError, true);

  // While A waits, Claude plans B in the background.
  await tool('claim_task', { task_id: b.id });
  assert.equal((await tool('submit_plan', { task_id: b.id, plan: 'Add a theme toggle', questions: [] })).isError, false);

  // The user answers one question and comments.
  let detail = (await api('GET', `/api/tasks/${a.id}`)).data;
  assert.equal(detail.task.status, 'waiting_for_me');
  const [q1, q2] = detail.revisions[0].questions;
  assert.equal((await api('PUT', `/api/questions/${q1.id}/answer`, { text: 'All evergreen browsers' })).status, 200);
  await api('POST', `/api/tasks/${a.id}/comments`, { body: 'Step 2: also add a regression test.' });

  // Preview, then a stale send is refused.
  const stale = (await api('GET', `/api/tasks/${a.id}/preview?kind=revise`)).data;
  await api('POST', `/api/tasks/${a.id}/comments`, { body: 'And check the keyboard Enter key.' });
  assert.equal((await api('POST', `/api/tasks/${a.id}/send`, { kind: 'revise', hash: stale.hash })).status, 412);
  const preview = (await api('GET', `/api/tasks/${a.id}/preview?kind=revise`)).data;
  assert.deepEqual(preview.blockers, []);
  const sent = await api('POST', `/api/tasks/${a.id}/send`, { kind: 'revise', hash: preview.hash });
  assert.equal(sent.status, 200);

  // Claude reads exactly what the user saw, plus the screenshot.
  const got = await tool('get_task', { task_id: a.id });
  assert.ok(got.text.includes(preview.body), 'Claude receives the previewed text verbatim');
  assert.ok(got.content.some((c) => c.type === 'image' && c.mimeType === 'image/png'));
  assert.match(got.text, /login bug\.png/);

  // Claude revises with one new question.
  const rev2 = await tool('submit_plan', {
    task_id: a.id,
    plan: '1. Reproduce\n2. Fix handler\n3. Regression test incl. Enter key',
    questions: [{ text: 'Run the test in CI too?' }],
    changes: 'Added regression test and Enter key check',
  });
  assert.equal(rev2.isError, false, rev2.text);

  // Accept is blocked until every question is answered.
  detail = (await api('GET', `/api/tasks/${a.id}`)).data;
  const q3 = detail.revisions[1].questions[0];
  const blocked = (await api('GET', `/api/tasks/${a.id}/preview?kind=accept`)).data;
  assert.ok(blocked.blockers.length > 0);
  assert.equal((await api('POST', `/api/tasks/${a.id}/send`, { kind: 'accept', hash: blocked.hash })).status, 409);
  await api('PUT', `/api/questions/${q3.id}/answer`, { text: 'Yes, in CI' });
  const accept = (await api('GET', `/api/tasks/${a.id}/preview?kind=accept`)).data;
  assert.equal((await api('POST', `/api/tasks/${a.id}/send`, { kind: 'accept', hash: accept.hash })).status, 200);

  // Claude pulls the accepted plan and every answer.
  const brief = await tool('start_implementation', { task_id: a.id });
  assert.equal(brief.isError, false, brief.text);
  assert.match(brief.text, /Regression test incl\. Enter key/);
  assert.match(brief.text, /All evergreen browsers/);
  assert.match(brief.text, /Yes, in CI/);
  assert.ok(!brief.text.includes(q2.text + '\n   Answer'), 'unanswered rev-1 question has no answer');

  await tool('report_progress', { task_id: a.id, note: 'Handler fixed' });
  await tool('submit_for_review', { task_id: a.id, summary: 'Fixed; test added' });
  assert.equal((await api('POST', `/api/tasks/${a.id}/done`)).status, 200);
  assert.equal((await api('GET', `/api/tasks/${a.id}`)).data.task.status, 'done');
});

test('the UI can preview exactly what Claude sees', async () => {
  const t = (await api('POST', '/api/tasks', { project: 'demo', kind: 'issue', title: 'View check', body: 'x', released: true })).data;
  const view = (await api('GET', `/api/tasks/${t.id}/claude-view`)).data;
  const got = await tool('get_task', { task_id: t.id });
  assert.equal(got.text.split('\n\n')[0], view.text.split('\n\n')[0]);
  assert.ok(got.text.includes(view.text));
});

test('the helper answers but never sends anything to Claude', async () => {
  const t = (await api('POST', '/api/tasks', { project: 'demo', kind: 'issue', title: 'Helper check', body: 'x', released: true })).data;
  await tool('claim_task', { task_id: t.id });
  await tool('submit_plan', { task_id: t.id, plan: 'p', questions: [{ text: 'Q?' }] });
  const q = (await api('GET', `/api/tasks/${t.id}`)).data.revisions[0].questions[0];
  const r = await api('POST', `/api/tasks/${t.id}/helper`, { questionId: q.id, mode: 'explain' });
  assert.equal(r.status, 200);
  assert.equal(r.data.text, 'stub helper reply');
  const d = (await api('GET', `/api/tasks/${t.id}`)).data;
  assert.equal(d.messages.length, 0);
  assert.equal(d.comments.length, 0);
  assert.equal(d.revisions[0].questions[0].answer, null);
});

test('requests from other hosts or origins are refused', async () => {
  assert.equal(await rawRequest({ host: 'evil.example' }), 403);
  assert.equal(await rawRequest({ host: '127.0.0.1', origin: 'http://evil.example' }, 'POST', '/api/tasks'), 403);
});

test('Claude Code gets the rules and the /pm:work prompt', async () => {
  assert.match(mcp.getInstructions() ?? '', /Never implement a task until start_implementation succeeds/);
  const { prompts } = await mcp.listPrompts();
  assert.ok(prompts.some((p) => p.name === 'work'));
  const work = await mcp.getPrompt({ name: 'work', arguments: { project: 'demo' } });
  const body = (work.messages[0].content as { text: string }).text;
  assert.match(body, /"demo"/);
  assert.ok((mcp.getInstructions() ?? '').length < 4096, 'instructions fit Claude Code\'s cap');
});

test('unreleased drafts are invisible to Claude', async () => {
  const t = (await api('POST', '/api/tasks', { project: 'demo', kind: 'issue', title: 'Secret draft', body: '' })).data;
  const list = await tool('list_tasks', { project: 'demo' });
  assert.ok(!list.text.includes('Secret draft'));
  assert.equal((await tool('get_task', { task_id: t.id })).isError, true);
});

test('Claude attaches the branch, commit and pull request over MCP; the UI gets them', async () => {
  const t = (await api('POST', '/api/tasks', { project: 'demo', kind: 'feature', title: 'Git context', body: 'x', released: true })).data;
  await tool('claim_task', { task_id: t.id });
  await tool('submit_plan', { task_id: t.id, plan: 'p', questions: [] });
  const accept = (await api('GET', `/api/tasks/${t.id}/preview?kind=accept`)).data;
  assert.equal((await api('POST', `/api/tasks/${t.id}/send`, { kind: 'accept', hash: accept.hash })).status, 200);

  const brief = await tool('start_implementation', { task_id: t.id, branch: 'feat/git-context', worktree_path: '/work/wt-1' });
  assert.equal(brief.isError, false, brief.text);
  assert.match(brief.text, /- Branch: feat\/git-context/);

  const badUrl = await tool('report_progress', { task_id: t.id, note: 'x', pr_url: 'javascript:alert(1)' });
  assert.equal(badUrl.isError, true);
  assert.match(badUrl.text, /pr_url must be a full http\(s\) URL/);

  assert.equal((await tool('report_progress', { task_id: t.id, note: 'First commit', commit_sha: '0123abc' })).isError, false);
  const done = await tool('submit_for_review', {
    task_id: t.id,
    summary: 'Ready',
    pr_url: 'https://github.com/acme/app/pull/7',
    commit_sha: '0123abcdef',
  });
  assert.equal(done.isError, false, done.text);

  const detail = (await api('GET', `/api/tasks/${t.id}`)).data;
  assert.equal(detail.git.branch, 'feat/git-context');
  assert.equal(detail.git.worktree_path, '/work/wt-1');
  assert.equal(detail.git.pr_url, 'https://github.com/acme/app/pull/7');
  assert.equal(detail.git.commit_sha, '0123abcdef');
  assert.equal(detail.progress.length, 2, 'the refused note was not stored');
  const row = (await api('GET', '/api/projects/demo/tasks')).data.find((r: { id: number }) => r.id === t.id);
  assert.equal(row.branch, 'feat/git-context');
  assert.equal(row.pr_url, 'https://github.com/acme/app/pull/7');

  const { tools } = await mcp.listTools();
  for (const name of ['start_implementation', 'report_progress', 'submit_for_review']) {
    const schema = tools.find((x) => x.name === name)!.inputSchema as { properties: Record<string, unknown>; required?: string[] };
    for (const f of ['branch', 'worktree_path', 'pr_url', 'commit_sha']) assert.ok(f in schema.properties, `${name}.${f}`);
    assert.ok(!schema.required?.some((r) => ['branch', 'worktree_path', 'pr_url', 'commit_sha'].includes(r)), `${name}: git fields are optional`);
  }
});

test('Claude files a task over MCP; the UI shows it as a draft by Claude', async () => {
  assert.match(mcp.getInstructions() ?? '', /create_task/);
  const r = await tool('create_task', { project: 'demo', kind: 'issue', title: 'Filed by Claude', body: 'What and why.' });
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /waits for the user/);
  const id = Number(/task #(\d+)/.exec(r.text)![1]);
  const row = (await api('GET', '/api/projects/demo/tasks')).data.find((t: any) => t.id === id);
  assert.equal(row.by_claude, 1);
  assert.equal(row.released, 0);
  assert.equal((await api('GET', `/api/tasks/${id}`)).data.by_claude, true);
  assert.match((await tool('list_tasks', { project: 'demo' })).text, /Filed by Claude/);
  assert.equal((await tool('claim_task', { task_id: id })).isError, true);
  assert.equal((await tool('create_task', { project: 'nope', kind: 'issue', title: 'x' })).isError, true);
});

test('Claude changes the priority of a task it can see over MCP', async () => {
  assert.match(mcp.getInstructions() ?? '', /set_priority/);
  const t = (await api('POST', '/api/tasks', { project: 'demo', kind: 'issue', title: 'Priority from Claude', body: 'x', released: true })).data;
  const set = await tool('set_priority', { task_id: t.id, priority: 'high' });
  assert.equal(set.isError, false, set.text);
  assert.match(set.text, new RegExp(`#${t.id}\\b.*high`));
  assert.equal((await api('GET', `/api/tasks/${t.id}`)).data.priority, 'high');
  assert.match((await tool('list_tasks', { project: 'demo' })).text, new RegExp(`#${t.id} \\[issue\\] Priority from Claude \\(status: \\w+, priority: high\\)`));
  const back = await tool('set_priority', { task_id: t.id, priority: 'normal' });
  assert.equal(back.isError, false, back.text);
  assert.equal((await api('GET', `/api/tasks/${t.id}`)).data.priority, 'normal');

  // The user's unsent draft stays out of Claude's reach.
  const mine = (await api('POST', '/api/tasks', { project: 'demo', kind: 'issue', title: 'Mine, low', body: '', priority: 'low' })).data;
  assert.equal((await tool('set_priority', { task_id: mine.id, priority: 'high' })).isError, true);
  assert.equal((await api('GET', `/api/tasks/${mine.id}`)).data.priority, 'low');
});

test('tags from Claude and the user show up on both sides', async () => {
  assert.match(mcp.getInstructions() ?? '', /tags/);
  const r = await tool('create_task', { project: 'demo', kind: 'issue', title: 'Strategy: S/R zones', tags: ['question'] });
  assert.equal(r.isError, false, r.text);
  const id = Number(/task #(\d+)/.exec(r.text)![1]);
  assert.deepEqual((await api('GET', `/api/tasks/${id}`)).data.tags, ['question']);
  assert.match((await tool('list_tasks', { project: 'demo' })).text, new RegExp(`#${id} \\[issue\\] \\[question\\] Strategy: S/R zones`));

  // The user adds a tag in the UI; Claude retags over MCP.
  assert.deepEqual((await api('PUT', `/api/tasks/${id}/tags`, { tags: ['question', 'ops'] })).data, { tags: ['question', 'ops'] });
  assert.equal((await api('PUT', `/api/tasks/${id}/tags`, { tags: ['urgent'] })).status, 400);
  const tagged = await tool('tag_task', { task_id: id, tags: ['bug'] });
  assert.equal(tagged.isError, false, tagged.text);
  const row = (await api('GET', '/api/projects/demo/tasks')).data.find((t: any) => t.id === id);
  assert.deepEqual(row.tags, ['bug']);

  // The user's own draft, created with tags, stays out of Claude's reach.
  const mine = (await api('POST', '/api/tasks', { project: 'demo', kind: 'issue', title: 'Mine', body: '', tags: ['manual'] })).data;
  assert.deepEqual((await api('GET', `/api/tasks/${mine.id}`)).data.tags, ['manual']);
  assert.equal((await tool('tag_task', { task_id: mine.id, tags: ['bug'] })).isError, true);
});

test('the user sends all drafts and closes a task; Claude is told to stop', async () => {
  await tool('register_project', { name: 'bulk' });
  const ids: number[] = [];
  for (const title of ['One', 'Two', 'Three']) {
    ids.push((await api('POST', '/api/tasks', { project: 'bulk', kind: 'issue', title, body: '' })).data.id);
  }
  assert.deepEqual((await api('POST', '/api/tasks/release', { ids })).data, { released: 3 });
  assert.equal((await api('POST', '/api/tasks/release', { ids: 'x' })).status, 400);
  assert.match((await tool('wait_for_activity', { project: 'bulk', timeout_seconds: 1 })).text, /3 task\(s\) need you/);

  const [first] = ids;
  await tool('claim_task', { task_id: first });
  const closed = await api('POST', `/api/tasks/${first}/close`, { reason: 'Not needed' });
  assert.equal(closed.status, 200);
  assert.equal(closed.data.status, 'closed');
  assert.equal((await api('POST', `/api/tasks/${first}/close`, {})).status, 409);
  const refused = await tool('submit_plan', { task_id: first, plan: 'p' });
  assert.equal(refused.isError, true);
  assert.match(refused.text, /The user closed task \d+ \(Not needed\)\. Stop working on it/);
  assert.equal((await api('GET', `/api/tasks/${first}`)).data.closed.reason, 'Not needed');
});

test('the user reopens a closed task and a done one; Claude may work again', async () => {
  await tool('register_project', { name: 'again' });
  const id = (await api('POST', '/api/tasks', { project: 'again', kind: 'issue', title: 'Back again', body: '', released: true })).data.id;
  await tool('claim_task', { task_id: id });
  assert.equal((await api('POST', `/api/tasks/${id}/reopen`)).status, 409, 'an open task has nothing to reopen');
  await api('POST', `/api/tasks/${id}/close`, { reason: 'Later' });
  assert.equal((await tool('submit_plan', { task_id: id, plan: 'p' })).isError, true);

  const reopened = await api('POST', `/api/tasks/${id}/reopen`);
  assert.equal(reopened.status, 200);
  assert.equal(reopened.data.status, 'planning');
  const detail = (await api('GET', `/api/tasks/${id}`)).data;
  assert.equal(detail.closed, null);
  assert.equal(detail.reopened.from, 'closed');
  assert.match((await tool('get_task', { task_id: id })).text, /The user reopened this task \(it was closed\)/);
  assert.match((await tool('wait_for_activity', { project: 'again', timeout_seconds: 1 })).text, /Back again/, 'it is in Claude\'s work again');

  // Through to done, then "it broke again".
  assert.equal((await tool('submit_plan', { task_id: id, plan: 'p' })).isError, false);
  const preview = (await api('GET', `/api/tasks/${id}/preview?kind=accept`)).data;
  await api('POST', `/api/tasks/${id}/send`, { kind: 'accept', hash: preview.hash });
  await tool('start_implementation', { task_id: id });
  await tool('submit_for_review', { task_id: id, summary: 'Done.' });
  assert.equal((await api('POST', `/api/tasks/${id}/done`)).data.status, 'done');
  assert.equal((await api('POST', `/api/tasks/${id}/reopen`)).data.status, 'needs_review');
  assert.equal((await api('GET', `/api/tasks/${id}`)).data.reopened.from, 'done');
  assert.equal((await api('POST', '/api/tasks/99999/reopen')).status, 404);
});

test('the inbox lists what needs the user across projects', async () => {
  const before = (await api('GET', '/api/needs-you')).data.length;
  await tool('register_project', { name: 'inbox-a' });
  await tool('register_project', { name: 'inbox-b' });
  const make = async (project: string, title: string) => {
    const id = (await api('POST', '/api/tasks', { project, kind: 'issue', title, body: '', released: true })).data.id;
    await tool('claim_task', { task_id: id });
    await tool('submit_plan', { task_id: id, plan: 'p' });
    return id;
  };
  const a = await make('inbox-a', 'Plan in A');
  const b = await make('inbox-b', 'Plan in B');
  const inbox = await api('GET', '/api/needs-you');
  assert.equal(inbox.status, 200);
  assert.equal(inbox.data.length, before + 2);
  assert.deepEqual(
    inbox.data.slice(0, 2).map((t: { id: number; project: string; title: string }) => [t.id, t.project, t.title]),
    [
      [b, 'inbox-b', 'Plan in B'],
      [a, 'inbox-a', 'Plan in A'],
    ],
  );
  const preview = (await api('GET', `/api/tasks/${a}/preview?kind=accept`)).data;
  await api('POST', `/api/tasks/${a}/send`, { kind: 'accept', hash: preview.hash });
  assert.equal((await api('GET', '/api/needs-you')).data.some((t: { id: number }) => t.id === a), false, 'answered: it left the inbox');
});

test('Claude asks the user to test; failed steps come back with notes and the screenshot inline', async () => {
  assert.match(mcp.getInstructions() ?? '', /test_steps/);
  await tool('register_project', { name: 'qa' });
  const r = await tool('create_task', {
    project: 'qa',
    kind: 'issue',
    title: 'iPhone: Safari checks',
    test_steps: [
      { action: 'Open the app in Safari on your iPhone', expected: 'The chart loads' },
      { action: 'Tap Replay', expected: 'Candles move one per second' },
    ],
  });
  assert.equal(r.isError, false, r.text);
  assert.match(r.text, /straight to the user/);
  const id = Number(/#(\d+)/.exec(r.text)![1]);
  const detail = (await api('GET', `/api/tasks/${id}`)).data;
  assert.equal(detail.task.status, 'needs_review');
  assert.deepEqual(detail.tags, ['qa']);
  const [s1, s2] = detail.tests;

  assert.equal((await api('PUT', `/api/test-steps/${s1.id}/result`, { outcome: 'pass' })).status, 200);
  const saved = await api('PUT', `/api/test-steps/${s2.id}/result`, { outcome: 'fail', note: 'Nothing moves' });
  assert.equal(saved.data.result.outcome, 'fail');
  assert.equal((await api('PUT', `/api/test-steps/${s2.id}/result`, { outcome: 'maybe' })).status, 400);

  const upload = (path: string) =>
    fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'image/png', 'x-filename': encodeURIComponent('IMG 1.png') }, body: PNG });
  const up = await upload(`/api/test-steps/${s2.id}/images`);
  assert.equal(up.status, 201);
  const img = await up.json();
  assert.equal(img.filename, 'IMG 1.png');
  const file = await fetch(`${base}/api/reply-images/${img.id}/file`);
  assert.equal(file.status, 200);
  assert.equal(file.headers.get('content-type'), 'image/png');
  assert.equal(file.headers.get('x-content-type-options'), 'nosniff');

  const c = (await api('POST', `/api/tasks/${id}/comments`, { body: 'Also slow to open' })).data;
  const cu = await upload(`/api/comments/${c.id}/images`);
  assert.equal(cu.status, 201);
  assert.equal((await api('DELETE', `/api/reply-images/${(await cu.json()).id}`)).status, 204);

  const p = (await api('GET', `/api/tasks/${id}/preview?kind=review_changes`)).data;
  assert.match(p.body, /2\. FAILED: Tap Replay/);
  assert.equal((await api('POST', `/api/tasks/${id}/send`, { kind: 'review_changes', hash: p.hash })).status, 200);
  assert.equal((await api('DELETE', `/api/reply-images/${img.id}`)).status, 409, 'sent screenshots stay');

  const got = await tool('get_task', { task_id: id });
  assert.match(got.text, /Note: Nothing moves/);
  const at = got.content.findIndex((x) => x.type === 'image' && x.mimeType === 'image/png');
  assert.ok(at > 0, 'the screenshot is inline');
  assert.match(got.content[at - 1].text, new RegExp(`^Screenshot image ${img.id}: IMG 1\\.png, step 2 of test round 1$`), 'a label names it');

  const { tools } = await mcp.listTools();
  for (const name of ['create_task', 'submit_for_review']) {
    const schema = tools.find((x) => x.name === name)!.inputSchema as { properties: Record<string, unknown>; required?: string[] };
    assert.ok('test_steps' in schema.properties, name);
    assert.ok(!schema.required?.includes('test_steps'), `${name}: test_steps is optional`);
  }
});

test('the user messages claude mid-build: report_progress carries it once', async () => {
  await tool('register_project', { name: 'notes' });
  const t = (await api('POST', '/api/tasks', { project: 'notes', kind: 'issue', title: 'This Mac: disk nearly full', body: '', released: true })).data;
  await tool('claim_task', { task_id: t.id });
  await tool('submit_plan', { task_id: t.id, plan: 'Clear caches' });
  const accept = (await api('GET', `/api/tasks/${t.id}/preview?kind=accept`)).data;
  assert.equal((await api('POST', `/api/tasks/${t.id}/send`, { kind: 'accept', hash: accept.hash })).status, 200);
  assert.equal((await tool('start_implementation', { task_id: t.id })).isError, false);

  assert.equal((await api('POST', `/api/tasks/${t.id}/comments`, { body: 'Keep the Xcode simulators.' })).status, 201);
  const note = (await api('GET', `/api/tasks/${t.id}/preview?kind=note`)).data;
  assert.deepEqual(note.blockers, []);
  const sent = await api('POST', `/api/tasks/${t.id}/send`, { kind: 'note', hash: note.hash });
  assert.equal(sent.status, 200);
  assert.equal((await api('GET', `/api/tasks/${t.id}`)).data.task.status, 'in_progress');

  const first = await tool('report_progress', { task_id: t.id, note: 'Caches cleared' });
  assert.equal(first.isError, false);
  assert.match(first.text, /The user sent you a message on this task/);
  assert.match(first.text, /BEGIN MESSAGE FROM USER[\s\S]*Keep the Xcode simulators\.[\s\S]*END MESSAGE FROM USER/);
  const second = await tool('report_progress', { task_id: t.id, note: 'Old downloads removed' });
  assert.equal(second.text, 'Noted.', 'with nothing unread the reply is as before');
  assert.ok((await api('GET', `/api/tasks/${t.id}`)).data.messages.every((m: any) => m.delivered_at));
  assert.equal((await tool('submit_for_review', { task_id: t.id, summary: 'Freed 40 GB' })).isError, false);
});

test('the user asks claude to check and lets it mark done; claude answers over MCP', async () => {
  assert.match(mcp.getInstructions() ?? '', /finish_check/);
  await tool('register_project', { name: 'checks' });
  const r = await tool('create_task', {
    project: 'checks',
    kind: 'issue',
    title: 'Site-down alert: test it',
    test_steps: [{ action: 'Open your mailbox', expected: 'A test alert e-mail' }],
  });
  const id = Number(/#(\d+)/.exec(r.text)![1]);
  const [s1] = (await api('GET', `/api/tasks/${id}`)).data.tests;
  await api('PUT', `/api/test-steps/${s1.id}/result`, { outcome: 'pass' });
  const up = await fetch(`${base}/api/test-steps/${s1.id}/images`, {
    method: 'POST',
    headers: { 'content-type': 'image/png', 'x-filename': 'mail.png' },
    body: PNG,
  });
  assert.equal(up.status, 201);

  const p = (await api('GET', `/api/tasks/${id}/preview?kind=check_done`)).data;
  assert.deepEqual(p.blockers, []);
  assert.match(p.body, /allows you to mark the task done/);
  assert.equal((await api('POST', `/api/tasks/${id}/send`, { kind: 'check_done', hash: p.hash })).status, 200);
  const listed = (await api('GET', '/api/projects/checks/tasks')).data.find((t: { id: number }) => t.id === id);
  assert.equal(listed.checking, true);

  const waited = await tool('wait_for_activity', { project: 'checks', timeout_seconds: 1 });
  assert.match(waited.text, new RegExp(`#${id} .*\\n  Next: The user asks you to check their test results`));
  const early = await tool('finish_check', { task_id: id, ok: true, note: 'Looks right' });
  assert.equal(early.isError, true);
  assert.match(early.text, /get_task/);

  const got = await tool('get_task', { task_id: id });
  assert.ok(got.content.some((x) => x.type === 'image'), 'the screenshot is inline');
  const done = await tool('finish_check', { task_id: id, ok: true, note: 'The alert e-mail is there.' });
  assert.equal(done.isError, false, done.text);
  assert.match(done.text, /is done/);

  const after = (await api('GET', `/api/tasks/${id}`)).data;
  assert.equal(after.task.status, 'done');
  assert.equal(after.checks[0].marked_done, 1);
  assert.equal(after.checks[0].note, 'The alert e-mail is there.');
});

test('the user accepts with "Claude may mark it done"; claude finishes it over MCP', async () => {
  // Rule 6 must not tell Claude to always give test_steps: with them, the setting never applies.
  const rules = mcp.getInstructions() ?? '';
  assert.match(rules, /If the user allowed you to finish the task yourself \(the brief says so\), leave test_steps out unless only the user can check something/);
  assert.match(rules, /finish_check marks it done only when their check request allows it/);
  await tool('register_project', { name: 'auto' });
  const t = (await api('POST', '/api/tasks', { project: 'auto', kind: 'issue', title: 'Clear old logs', body: '', released: true })).data;
  await tool('claim_task', { task_id: t.id });
  await tool('submit_plan', { task_id: t.id, plan: 'Delete logs older than 30 days' });
  const accept = (await api('GET', `/api/tasks/${t.id}/preview?kind=accept`)).data;
  assert.equal((await api('POST', `/api/tasks/${t.id}/send`, { kind: 'accept', hash: accept.hash, auto_done: true })).status, 200);
  assert.ok((await api('GET', `/api/tasks/${t.id}`)).data.auto_done);

  // The task page can untick and tick it again while Claude works.
  assert.equal((await api('PUT', `/api/tasks/${t.id}/auto-done`, { on: false })).data.auto_done, null);
  assert.ok((await api('PUT', `/api/tasks/${t.id}/auto-done`, { on: true })).data.auto_done);

  const brief = await tool('start_implementation', { task_id: t.id });
  assert.match(brief.text, /submit_for_review without test_steps marks it done/);
  const done = await tool('submit_for_review', { task_id: t.id, summary: 'Removed 3 GB of logs' });
  assert.equal(done.isError, false, done.text);
  assert.match(done.text, /is done/);
  const after = (await api('GET', `/api/tasks/${t.id}`)).data;
  assert.equal(after.task.status, 'done');
  assert.ok(after.auto_done.used_at);

  const late = await api('PUT', `/api/tasks/${t.id}/auto-done`, { on: false });
  assert.equal(late.status, 409);
});

test('priority: Claude suggests one when filing, the user changes it, Claude sees it', async () => {
  assert.match(mcp.getInstructions() ?? '', /higher priority first/);
  await tool('register_project', { name: 'prio' });
  const filed = await tool('create_task', { project: 'prio', kind: 'issue', title: 'Chart: crash on load', priority: 'high' });
  assert.equal(filed.isError, false, filed.text);
  const id = Number(/#(\d+)/.exec(filed.text)![1]);
  assert.equal((await api('GET', `/api/tasks/${id}`)).data.priority, 'high');

  const mine = (await api('POST', '/api/tasks', { project: 'prio', kind: 'feature', title: 'Later', priority: 'low', released: true })).data;
  assert.equal((await api('GET', `/api/tasks/${mine.id}`)).data.priority, 'low');
  assert.equal((await api('PUT', `/api/tasks/${mine.id}/priority`, { priority: 'urgent' })).status, 400);
  assert.equal((await api('PUT', `/api/tasks/${mine.id}/priority`, { priority: 'high' })).data.priority, 'high');

  const listed = await tool('list_tasks', { project: 'prio' });
  assert.match(listed.text, new RegExp(`#${mine.id} \\[feature\\] Later \\(status: draft, priority: high\\)`));
  assert.match((await tool('get_task', { task_id: mine.id })).text, /Priority: high/);
});

test('only the task page asks for related tasks', async () => {
  await tool('register_project', { name: 'rel' });
  const a = (await api('POST', '/api/tasks', { project: 'rel', kind: 'issue', title: 'A', body: '' })).data;
  const b = (await api('POST', '/api/tasks', { project: 'rel', kind: 'issue', title: 'B', body: `After #${a.id}` })).data;
  assert.equal('related' in (await api('GET', `/api/tasks/${a.id}?related=0`)).data, false, 'the edit form and Mark done skip the scan');
  // Without the parameter it is the task page, so a page loaded before this change keeps working.
  const page = (await api('GET', `/api/tasks/${a.id}`)).data;
  assert.deepEqual(page.related.map((r: { id: number }) => r.id), [b.id]);
});

test('Claude adds a note to a waiting task over MCP; its row is marked until the user has seen it', async () => {
  assert.match(mcp.getInstructions() ?? '', /add_note/);
  await tool('register_project', { name: 'notes' });
  const t = (await api('POST', '/api/tasks', { project: 'notes', kind: 'issue', title: 'Waiting plan', body: 'x', released: true })).data;
  await tool('claim_task', { task_id: t.id });
  await tool('submit_plan', { task_id: t.id, plan: 'Do it before E2.' });

  const noted = await tool('add_note', { task_id: t.id, note: 'E2 is done, so this can start.' });
  assert.equal(noted.isError, false, noted.text);
  assert.match(noted.text, new RegExp(`#${t.id}\\b`));
  const page = (await api('GET', `/api/tasks/${t.id}`)).data;
  assert.equal(page.task.status, 'waiting_for_me');
  assert.deepEqual(page.progress.map((p: { kind: string; text: string }) => [p.kind, p.text]), [['task_note', 'E2 is done, so this can start.']]);
  assert.equal(page.notes_seen_id, 0);

  const row = async () => (await api('GET', '/api/needs-you')).data.find((r: { id: number }) => r.id === t.id);
  assert.equal((await row()).new_note, true);
  assert.equal((await api('POST', `/api/tasks/${t.id}/notes/seen`, { note_id: page.progress[0].id })).status, 204);
  assert.equal((await row()).new_note, false);
  assert.equal((await api('POST', `/api/tasks/${t.id}/notes/seen`, {})).status, 400);
  assert.match((await tool('get_task', { task_id: t.id })).text, /### Your note on the task, /);

  // The user's unsent draft stays out of Claude's reach.
  const mine = (await api('POST', '/api/tasks', { project: 'notes', kind: 'issue', title: 'Mine', body: '' })).data;
  assert.equal((await tool('add_note', { task_id: mine.id, note: 'x' })).isError, true);
  assert.deepEqual((await api('GET', `/api/tasks/${mine.id}`)).data.progress, []);
});

test('a hold set over MCP stops start_implementation until the user clears it', async () => {
  assert.match(mcp.getInstructions() ?? '', /set_hold/);
  await tool('register_project', { name: 'holds' });
  const file = async (title: string, released = true) =>
    (await api('POST', '/api/tasks', { project: 'holds', kind: 'feature', title, body: 'x', released })).data;
  const other = await file('Other');
  const held = await file('Held');
  const mine = await file('Mine', false);
  // The other task goes to the user with a plan, so nothing but the held task is left for Claude.
  await tool('claim_task', { task_id: other.id });
  await tool('submit_plan', { task_id: other.id, plan: 'p' });

  const set = await tool('set_hold', { task_id: held.id, not_before: '2999-01-01', waits_for: [other.id] });
  assert.equal(set.isError, false, set.text);
  const reason = `not before 2999-01-01; waits for #${other.id} (waiting_for_me)`;
  assert.ok(set.text.includes(`Task #${held.id} is on hold: ${reason}.`), set.text);
  const page = (await api('GET', `/api/tasks/${held.id}`)).data;
  assert.equal(page.hold.active, true);
  assert.equal(page.hold.not_before, '2999-01-01');
  assert.deepEqual((await api('GET', `/api/tasks/${other.id}`)).data.blocks.map((b: { id: number }) => b.id), [held.id]);
  const rows = (await api('GET', '/api/projects/holds/tasks')).data;
  assert.deepEqual(rows.find((r: { id: number }) => r.id === held.id).hold, { not_before: '2999-01-01', waits_for: [other.id] });

  // Never with the user's unsent draft, and a refused call leaves the hold as it was.
  assert.equal((await tool('set_hold', { task_id: held.id, not_before: null, waits_for: [mine.id] })).isError, true);
  assert.equal((await tool('set_hold', { task_id: mine.id, not_before: '2999-01-01', waits_for: [] })).isError, true);
  assert.equal((await api('GET', `/api/tasks/${held.id}`)).data.hold.not_before, '2999-01-01');
  // Both fields are required: a call that leaves one out, or misspells it, changes nothing.
  const heldRow = async () => (await api('GET', '/api/projects/holds/tasks')).data.find((r: { id: number }) => r.id === held.id);
  for (const args of [{ task_id: held.id, not_before: '2999-02-02' }, { task_id: held.id, waits_for: [] }, { task_id: held.id, notBefore: null, waitsFor: [] }, { task_id: held.id }]) {
    const refused = await mcp.callTool({ name: 'set_hold', arguments: args }).then((r) => !!r.isError, () => true);
    assert.equal(refused, true, JSON.stringify(args));
  }
  assert.deepEqual((await heldRow()).hold, { not_before: '2999-01-01', waits_for: [other.id] });
  // A call that takes something out of the hold says what; one that puts it back says nothing of the kind.
  const less = await tool('set_hold', { task_id: held.id, not_before: '2999-01-01', waits_for: [] });
  assert.ok(less.text.includes(`This call removed from the hold: waits for #${other.id}.`), less.text);
  const back = await tool('set_hold', { task_id: held.id, not_before: '2999-01-01', waits_for: [other.id] });
  assert.equal(back.isError, false, back.text);
  assert.doesNotMatch(back.text, /removed/);
  // The app's route takes only the two fields as well.
  assert.equal((await api('PUT', `/api/tasks/${held.id}/hold`, { notBefore: '2999-03-03' })).status, 400);
  assert.deepEqual((await heldRow()).hold, { not_before: '2999-01-01', waits_for: [other.id] });

  // Planning goes on; the accepted plan may not start.
  await tool('claim_task', { task_id: held.id });
  await tool('submit_plan', { task_id: held.id, plan: 'Build it.' });
  const accept = (await api('GET', `/api/tasks/${held.id}/preview?kind=accept`)).data;
  assert.equal((await api('POST', `/api/tasks/${held.id}/send`, { kind: 'accept', hash: accept.hash })).status, 200);
  const start = await tool('start_implementation', { task_id: held.id });
  assert.equal(start.isError, true);
  assert.ok(start.text.includes(`Task ${held.id} is on hold: ${reason}.`), start.text);
  const list = (await tool('list_tasks', { project: 'holds' })).text;
  assert.ok(list.includes(`Held (status: plan_accepted, on hold: ${reason})`), list);
  const idle = (await tool('wait_for_activity', { project: 'holds', timeout_seconds: 1 })).text;
  assert.ok(idle.includes(`1 task(s) are with the user. On hold: #${held.id} (${reason}).`), idle);
  assert.match((await tool('get_task', { task_id: held.id })).text, /\nOn hold: not before 2999-01-01/);

  // The user changes it in the app, then clears it: now Claude may start.
  const changed = await api('PUT', `/api/tasks/${held.id}/hold`, { not_before: null, waits_for: [other.id] });
  assert.equal(changed.status, 200);
  assert.equal(changed.data.hold.not_before, null);
  assert.equal(changed.data.hold.active, true);
  assert.equal((await api('PUT', `/api/tasks/${held.id}/hold`, { not_before: 'soon' })).status, 400);
  assert.equal((await api('PUT', `/api/tasks/${held.id}/hold`, { waits_for: [held.id] })).status, 400);
  assert.deepEqual((await api('PUT', `/api/tasks/${held.id}/hold`, {})).data, { hold: null });
  assert.match((await tool('wait_for_activity', { project: 'holds', timeout_seconds: 1 })).text, /1 task\(s\) need you/);
  assert.equal((await tool('start_implementation', { task_id: held.id })).isError, false);
  // Clearing over MCP says so.
  assert.match((await tool('set_hold', { task_id: other.id, not_before: null, waits_for: [] })).text, new RegExp(`Task #${other.id} has no hold`));
  assert.match(mcp.getInstructions() ?? '', /Change or clear a hold only when the user asks/);
});

test('peek_tasks shows tasks in short over MCP and leaves the user\'s reply unread', async () => {
  await tool('register_project', { name: 'peek' });
  const t = (await api('POST', '/api/tasks', { project: 'peek', kind: 'issue', title: 'Waiting plan', body: 'Fix the footer.', released: true })).data;
  await tool('claim_task', { task_id: t.id });
  await tool('submit_plan', { task_id: t.id, plan: 'Move the footer.', questions: [{ text: 'Sticky or not?' }] });

  const all = await tool('peek_tasks', { project: 'peek' });
  assert.equal(all.isError, false, all.text);
  for (const part of [`## #${t.id} [issue] Waiting plan`, 'Status: waiting_for_me for ', 'Description: Fix the footer.', 'Move the footer.', 'Q1. Sticky or not?']) {
    assert.ok(all.text.includes(part), `${part}\n--- in ---\n${all.text}`);
  }

  // The user asks for changes: the reply is unread before and after a look.
  await api('POST', `/api/tasks/${t.id}/comments`, { body: 'Make it sticky.' });
  const preview = (await api('GET', `/api/tasks/${t.id}/preview?kind=revise`)).data;
  assert.equal((await api('POST', `/api/tasks/${t.id}/send`, { kind: 'revise', hash: preview.hash })).status, 200);
  const one = await tool('peek_tasks', { project: 'peek', task_ids: [t.id, 999999], status: 'planning' });
  assert.ok(one.text.includes("Messages from the user you haven't read: 1"), one.text);
  assert.ok(one.text.includes('- #999999: no such task.'), one.text);
  assert.ok(!one.text.includes('Make it sticky.'), 'the message itself is for get_task');
  assert.equal((await api('GET', `/api/tasks/${t.id}`)).data.messages.at(-1).delivered_at, null);
  assert.equal((await tool('peek_tasks', { project: 'peek', status: 'done' })).text, 'No tasks.');
  assert.equal((await tool('peek_tasks', { project: 'no-such-project' })).isError, true);

  const tools = (await mcp.listTools()).tools;
  assert.equal(tools.find((x) => x.name === 'peek_tasks')?.annotations?.readOnlyHint, true);
  assert.match(tools.find((x) => x.name === 'get_task')?.description ?? '', /peek_tasks/);
});

test('register_project names every tool of the server, so an old connection shows', async () => {
  const r = await tool('register_project', { name: 'tools' });
  assert.equal(r.isError, false, r.text);
  assert.ok(r.text.startsWith('Project "tools" is registered. Use this name for list_tasks and wait_for_activity.'), r.text);
  const listed = (await mcp.listTools()).tools.map((t) => t.name);
  const m = r.text.match(/\n\nThis server's tools \((\d+)\): ([a-z_, ]+)\. If one is missing from your own tool list, your connection is older than the server: tell the user to reconnect this MCP server \(in Claude Code: \/mcp\)\.$/);
  assert.ok(m, r.text);
  assert.equal(Number(m[1]), listed.length);
  assert.deepEqual(m[2].split(', ').sort(), [...listed].sort());
  for (const name of ['add_note', 'set_hold', 'peek_tasks', 'register_project']) assert.ok(listed.includes(name), name);
  // A project that exists gets the same list.
  assert.equal((await tool('register_project', { name: 'tools' })).text, r.text);
});

test('the owner sets who runs a task over REST', async () => {
  await tool('register_project', { name: 'exec' });
  const t = (await api('POST', '/api/tasks', { project: 'exec', kind: 'issue', title: 'Run by', body: '' })).data;
  assert.deepEqual((await api('GET', `/api/tasks/${t.id}`)).data.execution, { agent_profile: null, model: null, effort_level: null });

  const set = await api('PUT', `/api/tasks/${t.id}/execution`, { agent_profile: 'claude2', model: 'sonnet', effort_level: 'high' });
  assert.equal(set.status, 200);
  assert.deepEqual(set.data, { execution: { agent_profile: 'claude2', model: 'sonnet', effort_level: 'high' } });
  assert.deepEqual((await api('GET', `/api/tasks/${t.id}`)).data.execution, set.data.execution);
  const row = (await api('GET', '/api/projects/exec/tasks')).data.find((x: any) => x.id === t.id);
  assert.deepEqual(row.execution, set.data.execution);

  const bad = await api('PUT', `/api/tasks/${t.id}/execution`, { agent_profile: 'codex' });
  assert.equal(bad.status, 400);
  assert.equal(bad.data.message, 'Run by must be claude, claude2 or manual.');
  assert.equal((await api('PUT', '/api/tasks/999999/execution', { model: 'opus' })).status, 404);
});
