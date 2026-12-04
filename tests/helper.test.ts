// The in-app helper through OpenRouter, with `fetch` stubbed: no real model is called.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  HelperUnavailableError,
  MAX_HELPER_IMAGES,
  imageParts,
  openRouterHelper,
  parseSuggestion,
  type HelperCall,
  type HelperRunner,
} from '../server/helper.ts';
import { HELPER_MODELS, defaultHelperModel, resolveHelperModel } from '../server/helperModels.ts';
import { startServer } from '../server/app.ts';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);
const haiku = HELPER_MODELS.find((m) => m.key === 'claude-haiku-5.5')!;
const dir = mkdtempSync(join(tmpdir(), 'pm-helper-test-'));
const pngPath = join(dir, 'shot.png');
writeFileSync(pngPath, PNG);

function completion(text: string, cost?: number): Response {
  return new Response(
    JSON.stringify({
      id: 'gen-1',
      model: haiku.openRouterId,
      provider: 'Anthropic',
      choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1000, completion_tokens: 200, total_tokens: 1200, ...(cost === undefined ? {} : { cost }) },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

function call(over: Partial<HelperCall> = {}): HelperCall {
  return { prompt: 'Explain Q1', images: [], model: haiku, signal: new AbortController().signal, ...over };
}

test('parseSuggestion splits ANSWER and WHY', () => {
  assert.deepEqual(parseSuggestion('ANSWER:\nUse Postgres.\n\nWHY:\nIt is already there.'), {
    answer: 'Use Postgres.',
    why: 'It is already there.',
  });
  assert.deepEqual(parseSuggestion('ANSWER:\nOnly an answer'), { answer: 'Only an answer', why: null });
  assert.deepEqual(parseSuggestion('No format at all'), { answer: null, why: null });
});

test('the model registry resolves keys and falls back to the default', () => {
  assert.equal(defaultHelperModel(undefined).key, 'claude-haiku-5.5');
  assert.equal(defaultHelperModel('gpt-6.1-sol').key, 'gpt-6.1-sol');
  assert.equal(defaultHelperModel('no-such-model').key, 'claude-haiku-5.5');
  assert.equal(resolveHelperModel('claude-opus-5.5').key, 'claude-opus-5.5');
  assert.equal(resolveHelperModel('retired-or-unknown').key, defaultHelperModel().key);
  assert.equal(resolveHelperModel(undefined).key, defaultHelperModel().key);
});

test('images are capped by count and size, and missing files are skipped', () => {
  const many = Array.from({ length: MAX_HELPER_IMAGES + 3 }, () => ({ mime: 'image/png', path: pngPath }));
  assert.equal(imageParts(many).length, MAX_HELPER_IMAGES);
  assert.equal(imageParts([{ mime: 'image/png', path: join(dir, 'gone.png') }]).length, 0);
  const big = join(dir, 'big.png');
  writeFileSync(big, Buffer.alloc(4 * 1024 * 1024 + 1));
  assert.equal(imageParts([{ mime: 'image/png', path: big }]).length, 0);
});

test('a call sends the model, prompt, system prompt, images and usage.include, and returns the cost', async () => {
  let sent: any;
  let auth = '';
  const helper = openRouterHelper({
    apiKey: () => 'sk-or-test',
    fetch: (async (_url: string, init: RequestInit) => {
      sent = JSON.parse(String(init.body));
      auth = new Headers(init.headers).get('authorization') ?? '';
      return completion('Plain explanation.', 0.0012);
    }) as typeof fetch,
  });
  const r = await helper(call({ images: [{ mime: 'image/png', path: pngPath }] }));

  assert.equal(r.text, 'Plain explanation.');
  assert.deepEqual(r.usage, { inputTokens: 1000, outputTokens: 200, costUsd: 0.0012, costEstimated: false });
  assert.equal(auth, 'Bearer sk-or-test');
  assert.equal(sent.model, 'anthropic/claude-haiku-5.5');
  assert.deepEqual(sent.usage, { include: true });
  assert.equal(sent.messages[0].role, 'system');
  assert.match(JSON.stringify(sent.messages[0].content), /You cannot send anything to Claude Code/);
  const parts = sent.messages[1].content;
  assert.deepEqual(parts[0], { type: 'text', text: 'Explain Q1' });
  assert.equal(parts[1].type, 'image_url');
  assert.match(parts[1].image_url.url, /^data:image\/png;base64,/);
});

test('without a reported cost, the list price is the estimate', async () => {
  const helper = openRouterHelper({ apiKey: () => 'k', fetch: (async () => completion('ok')) as typeof fetch });
  const r = await helper(call());
  assert.equal(r.usage?.costEstimated, true);
  assert.ok(Math.abs(r.usage!.costUsd - (1000 * 0.5 + 200 * 2.5) / 1e6) < 1e-12);
});

test('a missing key fails with a clear message and never calls OpenRouter', async () => {
  let called = false;
  const helper = openRouterHelper({
    apiKey: () => undefined,
    fetch: (async () => {
      called = true;
      return completion('x');
    }) as typeof fetch,
  });
  await assert.rejects(helper(call()), (e: Error) => e instanceof HelperUnavailableError && /OPENROUTER_API_KEY/.test(e.message));
  assert.equal(called, false);
});

test('aborting cancels the upstream request without an unhandled rejection', async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (e: unknown) => unhandled.push(e);
  process.on('unhandledRejection', onUnhandled);
  try {
    let upstreamAborted = false;
    const helper = openRouterHelper({
      apiKey: () => 'k',
      fetch: ((_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            upstreamAborted = true;
            reject(init.signal!.reason ?? new DOMException('Aborted', 'AbortError'));
          });
        })) as typeof fetch,
    });
    const ac = new AbortController();
    const pending = helper(call({ signal: ac.signal }));
    setTimeout(() => ac.abort(new Error('closed')), 20);
    await assert.rejects(pending);
    assert.equal(upstreamAborted, true);
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

// ---------- the HTTP route ----------

let server: Server;
let base: string;
let mcp: Client;
let lastCall: HelperCall | null = null;
let runner: HelperRunner = async (c) => {
  lastCall = c;
  return { text: 'ANSWER:\nYes.\n\nWHY:\nBecause.', usage: { inputTokens: 1, outputTokens: 2, costUsd: 0.5, costEstimated: false } };
};

before(async () => {
  server = await startServer({ dataDir: mkdtempSync(join(tmpdir(), 'pm-helper-route-')), port: 0, helper: (c) => runner(c) });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  mcp = new Client({ name: 'helper-test', version: '1.0.0' });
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
  return { status: res.status, data: (await res.json()) as any };
}

async function taskWithQuestion() {
  await mcp.callTool({ name: 'register_project', arguments: { name: 'helper-demo' } });
  const t = (await api('POST', '/api/tasks', { project: 'helper-demo', kind: 'issue', title: 'H', body: 'x', released: true })).data;
  await mcp.callTool({ name: 'claim_task', arguments: { task_id: t.id } });
  await mcp.callTool({ name: 'submit_plan', arguments: { task_id: t.id, plan: 'p', questions: [{ text: 'Q?' }] } });
  const q = (await api('GET', `/api/tasks/${t.id}`)).data.revisions[0].questions[0];
  return { taskId: t.id as number, questionId: q.id as number };
}

async function taskWithPlan() {
  await mcp.callTool({ name: 'register_project', arguments: { name: 'helper-demo' } });
  const t = (await api('POST', '/api/tasks', { project: 'helper-demo', kind: 'feature', title: 'P', body: 'x', released: true })).data;
  await mcp.callTool({ name: 'claim_task', arguments: { task_id: t.id } });
  await mcp.callTool({ name: 'submit_plan', arguments: { task_id: t.id, plan: 'Add a cache to the list' } });
  return t.id as number;
}

test('explaining a plan without questions asks for a plan walkthrough', async () => {
  const taskId = await taskWithPlan();
  const r = await api('POST', `/api/tasks/${taskId}/helper`, { mode: 'explain' });
  assert.equal(r.status, 200);
  assert.match(lastCall!.prompt, /plan revision 1/);
  assert.match(lastCall!.prompt, /what Claude will change/i);
  assert.match(lastCall!.prompt, /Add a cache to the list/);
  assert.doesNotMatch(lastCall!.prompt, /what each option means/);
});

test('asking about the plan sends the user\'s question', async () => {
  const taskId = await taskWithPlan();
  const r = await api('POST', `/api/tasks/${taskId}/helper`, { mode: 'ask', message: 'Why a cache?' });
  assert.equal(r.status, 200);
  assert.match(lastCall!.prompt, /The user asks about plan revision 1:\nWhy a cache\?/);
});

test('the helper points to the buttons the page shows in the task\'s status', async () => {
  const taskId = await taskWithPlan();
  await api('POST', `/api/tasks/${taskId}/helper`, { mode: 'explain' });
  assert.match(lastCall!.prompt, /before accepting/);
  assert.match(lastCall!.prompt, /press Request changes/);

  const p = (await api('GET', `/api/tasks/${taskId}/preview?kind=accept`)).data;
  assert.equal((await api('POST', `/api/tasks/${taskId}/send`, { kind: 'accept', hash: p.hash })).status, 200);
  await api('POST', `/api/tasks/${taskId}/helper`, { mode: 'explain' });
  assert.doesNotMatch(lastCall!.prompt, /before accepting/);
  assert.doesNotMatch(lastCall!.prompt, /Request changes/);
  assert.match(lastCall!.prompt, /Message Claude, press Add to message, then Send to Claude/);
});

test('suggest needs a question and never reaches the model', async () => {
  const taskId = await taskWithPlan();
  lastCall = null;
  const r = await api('POST', `/api/tasks/${taskId}/helper`, { mode: 'suggest' });
  assert.equal(r.status, 400);
  assert.equal(r.data.message, 'Suggest an answer needs a question.');
  assert.equal(lastCall, null);
});

test('a task with no plan yet is refused before the model is called', async () => {
  await mcp.callTool({ name: 'register_project', arguments: { name: 'helper-demo' } });
  const t = (await api('POST', '/api/tasks', { project: 'helper-demo', kind: 'issue', title: 'N', body: 'x', released: true })).data;
  lastCall = null;
  for (const body of [{ mode: 'explain' }, { mode: 'ask', message: 'What?' }]) {
    const r = await api('POST', `/api/tasks/${t.id}/helper`, body);
    assert.equal(r.status, 400);
    assert.equal(r.data.message, 'There is no plan yet.');
  }
  assert.equal(lastCall, null);
});

/** A task Claude built and handed in with one test step; the user passed it and asked Claude to check. */
async function taskThroughCheck() {
  const taskId = await taskWithPlan();
  const p = (await api('GET', `/api/tasks/${taskId}/preview?kind=accept`)).data;
  await api('POST', `/api/tasks/${taskId}/send`, { kind: 'accept', hash: p.hash });
  await mcp.callTool({ name: 'start_implementation', arguments: { task_id: taskId } });
  await mcp.callTool({ name: 'report_progress', arguments: { task_id: taskId, note: 'Cache added; pm-app runs with 0 restarts' } });
  await mcp.callTool({
    name: 'submit_for_review',
    arguments: { task_id: taskId, summary: 'Done', test_steps: [{ action: 'Open the list twice', expected: 'The second load is instant' }] },
  });
  const [step] = (await api('GET', `/api/tasks/${taskId}`)).data.tests;
  await api('PUT', `/api/test-steps/${step.id}/result`, { outcome: 'pass' });
  const c = (await api('GET', `/api/tasks/${taskId}/preview?kind=check`)).data;
  await api('POST', `/api/tasks/${taskId}/send`, { kind: 'check', hash: c.hash });
  await mcp.callTool({ name: 'get_task', arguments: { task_id: taskId } });
  await mcp.callTool({ name: 'finish_check', arguments: { task_id: taskId, ok: true, note: 'The second load is instant.' } });
  return taskId;
}

test('each section gets its own walkthrough', async () => {
  const taskId = await taskThroughCheck();
  const explain = async (section: string) => {
    lastCall = null;
    const r = await api('POST', `/api/tasks/${taskId}/helper`, { mode: 'explain', section });
    assert.equal(r.status, 200, `${section}: ${JSON.stringify(r.data)}`);
    return lastCall!.prompt;
  };
  const progress = await explain('progress');
  assert.match(progress, /Explain Claude's progress reports/);
  assert.match(progress, /still open/);
  assert.match(progress, /pm-app runs with 0 restarts/, 'the progress is in the context');
  assert.match(await explain('tests'), /Explain the test steps \(round 1\)/);
  assert.match(await explain('check'), /Explain Claude's check of the user's results/);
  assert.match(await explain('description'), /Explain the task description/);
  assert.match(await explain('plan'), /Explain plan revision 1/);

  // A draft with no plan can still be explained from its description.
  const draft = (await api('POST', '/api/tasks', { project: 'helper-demo', kind: 'issue', title: 'D', body: 'Disk nearly full', released: true })).data;
  const r = await api('POST', `/api/tasks/${draft.id}/helper`, { mode: 'explain', section: 'description' });
  assert.equal(r.status, 200);
  assert.match(lastCall!.prompt, /Disk nearly full/);
});

test('asking about a section names it', async () => {
  const taskId = await taskThroughCheck();
  const r = await api('POST', `/api/tasks/${taskId}/helper`, { mode: 'ask', section: 'progress', message: 'What is pm-app?' });
  assert.equal(r.status, 200);
  assert.match(lastCall!.prompt, /The user asks about Claude's progress reports:\nWhat is pm-app\?/);
});

test('a section with nothing in it yet is refused before the model', async () => {
  const taskId = await taskWithPlan();
  lastCall = null;
  const expected: Record<string, string> = {
    progress: "Claude hasn't reported any progress yet.",
    tests: 'There are no test steps yet.',
    check: "Claude hasn't checked your results yet.",
  };
  for (const [section, message] of Object.entries(expected)) {
    for (const body of [{ mode: 'explain', section }, { mode: 'ask', section, message: 'What?' }]) {
      const r = await api('POST', `/api/tasks/${taskId}/helper`, body);
      assert.equal(r.status, 400, section);
      assert.equal(r.data.message, message);
    }
  }
  const bad = await api('POST', `/api/tasks/${taskId}/helper`, { mode: 'explain', section: 'sent' });
  assert.equal(bad.status, 400);
  assert.equal(bad.data.message, 'section must be description, plan, progress, tests or check.');
  const suggest = await api('POST', `/api/tasks/${taskId}/helper`, { mode: 'suggest', section: 'progress' });
  assert.equal(suggest.status, 400);
  assert.equal(lastCall, null);
});

test("a draft is explained as a draft, not as a finished task", async () => {
  await mcp.callTool({ name: 'register_project', arguments: { name: 'helper-demo' } });
  const own = (await api('POST', '/api/tasks', { project: 'helper-demo', kind: 'issue', title: 'Mine', body: 'Disk nearly full' })).data;
  assert.equal((await api('POST', `/api/tasks/${own.id}/helper`, { mode: 'explain', section: 'description' })).status, 200);
  assert.doesNotMatch(lastCall!.prompt, /finished/);
  assert.doesNotMatch(lastCall!.prompt, /exactly as Claude Code sees it/, 'Claude cannot see an unsent draft');
  assert.match(lastCall!.prompt, /press Send to Claude/);

  const queued = (await api('POST', '/api/tasks', { project: 'helper-demo', kind: 'issue', title: 'Queued', body: 'x', released: true })).data;
  await api('POST', `/api/tasks/${queued.id}/helper`, { mode: 'explain', section: 'description' });
  assert.doesNotMatch(lastCall!.prompt, /finished/);
  assert.match(lastCall!.prompt, /Claude reads it when it picks the task up/);
});

test("the helper sees the test results the user marked but hasn't sent", async () => {
  const taskId = await taskWithPlan();
  const p = (await api('GET', `/api/tasks/${taskId}/preview?kind=accept`)).data;
  await api('POST', `/api/tasks/${taskId}/send`, { kind: 'accept', hash: p.hash });
  await mcp.callTool({ name: 'start_implementation', arguments: { task_id: taskId } });
  await mcp.callTool({
    name: 'submit_for_review',
    arguments: { task_id: taskId, summary: 'Done', test_steps: [{ action: 'Open the list twice', expected: 'The second load is instant' }] },
  });
  const [step] = (await api('GET', `/api/tasks/${taskId}`)).data.tests;
  await api('PUT', `/api/test-steps/${step.id}/result`, { outcome: 'fail', note: 'The second load took 3 seconds' });
  await api('POST', `/api/tasks/${taskId}/helper`, { mode: 'ask', section: 'tests', message: 'Is my note enough?' });
  assert.match(lastCall!.prompt, /Draft test results[\s\S]*Step 1 \(Open the list twice\): doesn't work\. Note: The second load took 3 seconds/);
});

test('the models route lists the offered models and the default', async () => {
  const r = await api('GET', '/api/helper/models');
  assert.equal(r.status, 200);
  assert.equal(r.data.default, defaultHelperModel().key);
  assert.ok(r.data.models.some((m: any) => m.key === 'gpt-6.1-sol' && m.label === 'GPT-6.1 Sol'));
  assert.ok(!('openRouterId' in r.data.models[0]), 'only what the picker needs');
});

test('the route passes the chosen model and returns the answer with model and cost', async () => {
  const { taskId, questionId } = await taskWithQuestion();
  const r = await api('POST', `/api/tasks/${taskId}/helper`, { mode: 'suggest', questionId, model: 'gemini-4-argon' });
  assert.equal(r.status, 200);
  assert.equal(lastCall?.model.key, 'gemini-4-argon');
  assert.equal(r.data.answer, 'Yes.');
  assert.equal(r.data.why, 'Because.');
  assert.deepEqual(r.data.model, { key: 'gemini-4-argon', label: 'Gemini 4 Argon' });
  assert.equal(r.data.usage.costUsd, 0.5);
});

test('the route says when the helper is not set up', async () => {
  const { taskId, questionId } = await taskWithQuestion();
  const saved = runner;
  runner = openRouterHelper({ apiKey: () => '' });
  try {
    const r = await api('POST', `/api/tasks/${taskId}/helper`, { mode: 'explain', questionId });
    assert.equal(r.status, 503);
    assert.match(r.data.message, /OPENROUTER_API_KEY is missing/);
  } finally {
    runner = saved;
  }
});

test('closing the browser request aborts the helper call', async () => {
  const { taskId, questionId } = await taskWithQuestion();
  const saved = runner;
  let seen = null as AbortSignal | null;
  const aborted = new Promise<void>((resolve) => {
    runner = (c) => {
      seen = c.signal;
      return new Promise((_r, reject) => {
        c.signal.addEventListener('abort', () => {
          resolve();
          reject(c.signal.reason);
        });
      });
    };
  });
  try {
    const url = new URL(`${base}/api/tasks/${taskId}/helper`);
    const body = JSON.stringify({ mode: 'explain', questionId });
    const req = request({
      host: url.hostname,
      port: url.port,
      path: url.pathname,
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
    });
    req.on('error', () => {});
    req.end(body);
    while (!seen) await new Promise((r) => setTimeout(r, 5));
    req.destroy();
    await aborted;
    assert.equal(seen!.aborted, true);
  } finally {
    runner = saved;
  }
});
