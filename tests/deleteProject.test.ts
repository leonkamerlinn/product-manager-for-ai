// Deleting a project for good: everything it has goes and nothing else does, its numbers are not
// given out again, and only the owner can do it.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync } from 'node:fs';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { startServer } from '../server/app.ts';
import { openDb } from '../server/db.ts';
import { createDomain, DomainError } from '../server/domain/tasks.ts';
import { createProblems } from '../server/problems.ts';

const RUNNER = 'runner-mini-01';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const picture = { filename: 'shot.png', mime: 'image/png', data: PNG };
const tmp = () => mkdtempSync(join(tmpdir(), 'pm-delete-'));

const hello = (projects: string[], more: Record<string, unknown> = {}) => ({
  id: RUNNER,
  host: 'mac-mini',
  version: '0.1.0',
  projects: projects.map((name) => ({ name, deliver: 'pr' })),
  drivers: [{ name: 'claude', ok: true, detail: '2.1.341' }],
  max_active_tasks: 2,
  running: 0,
  paused: false,
  ...more,
});

function setup(db: DatabaseSync = openDb(':memory:')) {
  let ms = Date.parse('2026-12-26T10:00:00.000Z');
  const uploads = tmp();
  const d = createDomain(db, { uploadsDir: uploads, now: () => ms });
  d.registerProject('alpha');
  d.registerProject('beta');
  return { d, db, uploads, tick: (seconds: number) => void (ms += seconds * 1000) };
}
type D = ReturnType<typeof setup>['d'];

function refusal(fn: () => unknown): { code?: string; message?: string } {
  try {
    fn();
  } catch (e) {
    if (e instanceof DomainError) return { code: e.code, message: e.message };
    throw e;
  }
  return {};
}

const task = (d: D, project: string, title: string, released = true) => d.createTask({ project, kind: 'issue', title, body: '', released }).id;
const send = (d: D, id: number, kind: Parameters<D['sendMessage']>[1]) => d.sendMessage(id, kind, d.previewMessage(id, kind).hash);
function planned(d: D, project: string, title: string): number {
  const id = task(d, project, title);
  d.claimTask(id);
  d.submitPlan(id, { plan: '1. Do it', questions: [{ text: 'Which one?' }] });
  return id;
}
function accepted(d: D, project: string, title: string): number {
  const id = planned(d, project, title);
  d.saveAnswer(d.getTaskDetail(id).revisions.at(-1)!.questions[0].id, 'This one');
  send(d, id, 'accept');
  return id;
}

/** Tasks of alpha in every status, with all that a task can have. And one of beta that waits for one of them. */
function full(d: D): { beta: number } {
  const draft = task(d, 'alpha', 'A draft', false);
  d.addAttachment(draft, picture);
  d.setTags(draft, ['bug']);
  d.setPriority(draft, 'high');
  const waiting = planned(d, 'alpha', 'A plan to read');
  d.saveAnswer(d.getTaskDetail(waiting).revisions.at(-1)!.questions[0].id, 'Not sent yet');
  d.addReplyImage({ commentId: d.addComment(waiting, 'See this').id }, picture);
  const hold = accepted(d, 'alpha', 'On hold');
  const beta = task(d, 'beta', 'Of another project');
  d.addAttachment(beta, picture);
  d.setHold(hold, { waits_for: [draft] });
  const building = accepted(d, 'alpha', 'Being built');
  d.startImplementation(building, { branch: 'pm/4-x' });
  d.reportProgress(building, 'Half way', { pr_url: 'https://github.com/someone/alpha/pull/1' });
  d.claudeAddNote(building, 'A note');
  const review = accepted(d, 'alpha', 'To look at');
  d.startImplementation(review);
  d.submitForReview(review, 'Done.', undefined, [{ action: 'Open it', expected: 'It opens' }]);
  const step = d.getTaskDetail(review).tests[0];
  d.saveTestResult(step.id, { outcome: 'fail', note: 'No' });
  d.addReplyImage({ stepId: step.id }, picture);
  send(d, review, 'review_changes');
  d.setExecution(review, { model: 'opus' });
  d.runnerHello(hello(['alpha']));
  d.setRuntime(review, { runner_id: RUNNER, state: 'stopped', agent_profile: 'claude', session_id: null, item_key: 'x:1', attempts: 0, detail: '', started_at: null });
  d.runnerHello(hello([]));
  const done = accepted(d, 'alpha', 'Finished');
  d.startImplementation(done);
  d.submitForReview(done, 'Done.');
  d.markDone(done);
  const look = accepted(d, 'alpha', 'Waits for a look');
  d.startImplementation(look);
  d.submitForReview(look, 'Done.');
  d.closeTask(task(d, 'alpha', 'Not wanted'), 'No');
  return { beta };
}

const tables = (db: DatabaseSync) => (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name);
const columns = (db: DatabaseSync, table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
const count = (db: DatabaseSync, sql: string) => Number((db.prepare(sql).get() as { c: number }).c);

test('a project goes with its tasks in every status, their pictures and all that hangs on them; another project stays as it was', () => {
  const { d, db, uploads } = setup();
  const { beta } = full(d);
  const statuses = d.listTasks('alpha').map((t) => t.status);
  assert.deepEqual([...new Set(statuses)].sort(), ['closed', 'done', 'draft', 'in_progress', 'needs_review', 'plan_accepted', 'planning', 'waiting_for_me']);
  assert.equal(readdirSync(uploads).length, 4);
  const before = JSON.stringify(d.getTaskDetail(beta));
  const events: { taskId: number | null; projectId?: number }[] = [];
  d.events.on('change', (e) => events.push(e));

  assert.deepEqual(d.deleteProject('alpha', statuses.length), { deleted: statuses.length });

  assert.deepEqual(d.listProjects().map((p) => p.name), ['beta']);
  assert.equal(JSON.stringify(d.getTaskDetail(beta)), before);
  for (const t of tables(db)) {
    if (columns(db, t).includes('task_id')) assert.equal(count(db, `SELECT COUNT(*) AS c FROM ${t} WHERE task_id IS NOT NULL AND task_id <> ${beta}`), 0, t);
  }
  for (const t of ['revisions', 'questions', 'answers', 'messages', 'test_steps', 'test_results', 'check_answers']) assert.equal(count(db, `SELECT COUNT(*) AS c FROM ${t}`), 0, t);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(readdirSync(uploads).length, 1, "only the other project's picture is left");
  assert.equal(events.length, 1, 'open pages hear of it');
  assert.equal(refusal(() => d.listTasks('alpha')).code, 'not_found');
});

test('a problem that was filed as one of its tasks stays on the Problems page', () => {
  const { d, db } = setup();
  const problems = createProblems(db);
  problems.record({ level: 'error', source: 'server', where: 'x', message: 'Broken' });
  problems.linkTask(problems.list('open')[0].id, task(d, 'alpha', 'Fix it'));
  d.deleteProject('alpha', 1);
  assert.equal(problems.list('open')[0].task_id, null);
});

test('a number of tasks that is not the one there deletes nothing', () => {
  const { d } = setup();
  task(d, 'alpha', 'One');
  task(d, 'alpha', 'Two');
  const { code, message } = refusal(() => d.deleteProject('alpha', 1));
  assert.equal(code, 'invalid_state');
  assert.match(message!, /2 tasks/);
  assert.equal(d.listTasks('alpha').length, 2);
  assert.equal(refusal(() => d.deleteProject('gamma', 0)).code, 'not_found');
});

test('a project that a connected runner serves is not deleted, and the refusal names the Mac', () => {
  const { d, tick } = setup();
  d.runnerHello(hello(['alpha', 'beta']));
  assert.equal(d.projectDeletion('alpha').served_by, 'mac-mini');
  const { code, message } = refusal(() => d.deleteProject('alpha', 0));
  assert.equal(code, 'invalid_state');
  assert.match(message!, /mac-mini/);
  d.runnerHello(hello(['beta']));
  assert.equal(d.projectDeletion('alpha').served_by, null);
  d.deleteProject('alpha', 0);
  tick(100);
  d.deleteProject('beta', 0);
  assert.deepEqual(d.listProjects(), [], 'one that has been silent for longer than 90 seconds is gone');
});

test('what a deletion would take is known before', () => {
  const { d } = setup();
  task(d, 'alpha', 'One');
  task(d, 'alpha', 'Two', false);
  d.closeTask(task(d, 'alpha', 'Three'));
  assert.deepEqual(d.projectDeletion('alpha'), { exists: true, tasks: 3, unfinished: 2, served_by: null });
  assert.deepEqual(d.projectDeletion('gamma'), { exists: false, tasks: 0, unfinished: 0, served_by: null });
});

test('the number of a deleted task is not given out again', () => {
  const file = join(tmp(), 'pm.db');
  const { d, db } = setup(openDb(file));
  for (const title of ['One', 'Two', 'Three']) task(d, 'alpha', title);
  d.deleteProject('alpha', 3);
  assert.equal(task(d, 'beta', 'The next'), 4);
  const draft = task(d, 'beta', 'A draft', false);
  d.deleteTask(draft);
  assert.equal(task(d, 'beta', 'After a deleted draft'), draft + 1);
  d.deleteProject('beta', 2);
  db.close();
  const again = setup(openDb(file)).d;
  assert.equal(again.claudeCreateTask({ project: 'alpha', kind: 'issue', title: 'By an agent' }).id, draft + 2, 'also after a restart, and for a task an agent files');
});

test('somebody who works on it again gets a new, empty project', () => {
  const { d } = setup();
  task(d, 'alpha', 'One');
  d.deleteProject('alpha', 1);
  d.registerProject('alpha');
  assert.deepEqual(d.listTasks('alpha'), []);
});

async function hosted(t: TestContext) {
  const s = createNetServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const { port } = s.address() as AddressInfo;
  await new Promise((r) => s.close(r));
  const base = `http://127.0.0.1:${port}`;
  const dataDir = tmp();
  const server = await startServer({ dataDir, port, publicUrl: base, ownerPassword: 'correct horse battery staple', helper: async () => ({ text: 'stub' }) });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });
  return { base, dataDir };
}

test('over the web only the owner deletes: not somebody without a sign-in, not an agent, not a runner', async (t) => {
  const { base, dataDir } = await hosted(t);
  const db = openDb(join(dataDir, 'pm.db'));
  db.prepare("INSERT INTO projects (name, created_at) VALUES ('alpha one', '2026-12-26')").run();
  const later = Math.floor(Date.now() / 1000) + 3600;
  const token = (name: string, scopes: string) => {
    db.prepare("INSERT INTO oauth_tokens (token_hash, kind, client_id, scopes, expires_at) VALUES (?, 'access', 'c', ?, ?)").run(createHash('sha256').update(name).digest('hex'), scopes, later);
    return { authorization: `Bearer ${name}` };
  };
  const [agent, runner] = [token('an-agent', ''), token('a-runner', 'runner')];
  // Both tokens work, for what they are for.
  assert.equal((await fetch(`${base}/runner/hello`, { method: 'PUT', headers: { ...runner, 'content-type': 'application/json' }, body: JSON.stringify(hello([])) })).status, 200);
  const tools = await fetch(`${base}/mcp`, { method: 'POST', headers: { ...agent, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
  assert.equal(tools.status, 200);
  assert.doesNotMatch(await tools.text(), /delete/i);

  const at = `${base}/api/projects/${encodeURIComponent('alpha one')}`;
  for (const headers of [{}, agent, runner] as Record<string, string>[]) {
    assert.equal((await fetch(`${at}?tasks=0`, { method: 'DELETE', headers })).status, 401);
    assert.equal((await fetch(`${at}/deletion`, { headers })).status, 401);
    assert.notEqual((await fetch(`${base}/runner/projects/alpha%20one?tasks=0`, { method: 'DELETE', headers })).status, 200);
  }
  const signIn = await fetch(`${base}/login`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ password: 'correct horse battery staple', next: '/' }).toString() });
  const cookie = { cookie: signIn.headers.get('set-cookie')!.split(';')[0] };
  assert.deepEqual(await (await fetch(`${at}/deletion`, { headers: cookie })).json(), { exists: true, tasks: 0, unfinished: 0, served_by: null });
  assert.equal((await fetch(`${at}?tasks=0`, { method: 'DELETE', headers: { ...cookie, origin: 'https://elsewhere.example' } })).status, 403);
  for (const wrong of ['', '?tasks=', '?tasks=many', '?tasks=-1']) assert.equal((await fetch(at + wrong, { method: 'DELETE', headers: cookie })).status, 400, wrong);
  const gone = await fetch(`${at}?tasks=0`, { method: 'DELETE', headers: cookie });
  assert.deepEqual([gone.status, await gone.json()], [200, { deleted: 0 }]);
  assert.equal((await fetch(`${at}?tasks=0`, { method: 'DELETE', headers: cookie })).status, 404);
});
