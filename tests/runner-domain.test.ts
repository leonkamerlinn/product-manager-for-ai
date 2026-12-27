// The runner's side of the domain: presence, which tasks are the runner's, the queue with its step
// keys, the runtime the runner reports, and the prompt it passes to the agent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { createDomain, DomainError } from '../server/domain/tasks.ts';
import { renderRunnerPrompt, RUNNER_SERVES_NOTE } from '../server/domain/render.ts';

const RUNNER = 'runner-mini-01';
const HELLO = {
  id: RUNNER,
  host: 'mac-mini',
  version: '0.1.0',
  projects: [{ name: 'demo', deliver: 'pr' }],
  drivers: [{ name: 'claude', ok: true, detail: '2.1.341' }],
  max_active_tasks: 2,
  running: 0,
  paused: false,
};

/** A domain whose clock the test moves, in seconds. */
function setup() {
  let ms = Date.parse('2026-12-11T10:00:00.000Z');
  const d = createDomain(openDb(':memory:'), { uploadsDir: mkdtempSync(join(tmpdir(), 'pm-runner-')), now: () => ms });
  d.registerProject('demo');
  return { d, tick: (seconds: number) => void (ms += seconds * 1000) };
}

type D = ReturnType<typeof setup>['d'];

function failure(fn: () => unknown): { code?: string; message?: string } {
  try {
    fn();
  } catch (e) {
    if (e instanceof DomainError) return { code: e.code, message: e.message };
    throw e;
  }
  return {};
}

const queued = (d: D, title: string, project = 'demo') => d.createTask({ project, kind: 'feature', title, body: '', released: true });

function planned(d: D, title: string) {
  const t = queued(d, title);
  d.claimTask(t.id);
  d.submitPlan(t.id, { plan: 'the plan' });
  return t;
}

function accepted(d: D, title: string) {
  const t = planned(d, title);
  d.sendMessage(t.id, 'accept', d.previewMessage(t.id, 'accept').hash);
  return t;
}

function building(d: D, title: string) {
  const t = accepted(d, title);
  d.startImplementation(t.id);
  return t;
}

function note(d: D, taskId: number, text: string) {
  d.addComment(taskId, text);
  return d.sendMessage(taskId, 'note', d.previewMessage(taskId, 'note').hash);
}

/** A runner ran this task before: that makes it the runner's. */
const ran = (d: D, taskId: number) => d.setRuntime(taskId, { runner_id: RUNNER, state: 'stopped' });

const keys = (d: D) => d.runnerQueue(RUNNER).items.map((i) => `${i.task_id}=${i.key}`);

test('hello registers the runner and its projects; it is connected for 90 seconds', () => {
  const { d, tick } = setup();
  let changes = 0;
  d.events.on('change', () => changes++);
  assert.equal(d.runnerOf('demo'), null, 'no runner yet');

  const r = d.runnerHello({ ...HELLO, projects: [{ name: 'demo', deliver: 'pr' }, { name: 'new-repo', deliver: 'branch' }] });
  assert.deepEqual(r, {
    id: RUNNER,
    host: 'mac-mini',
    version: '0.1.0',
    projects: [{ name: 'demo', deliver: 'pr' }, { name: 'new-repo', deliver: 'branch' }],
    drivers: [{ name: 'claude', ok: true, detail: '2.1.341' }],
    max_active_tasks: 2,
    running: 0,
    paused: false,
    can: [],
    review: null,
    antigravity: null,
    last_seen_at: '2026-12-11T10:00:00.000Z',
    connected: true,
  });
  assert.ok(d.listProjects().some((p) => p.name === 'new-repo'), 'a served project that did not exist is created');
  assert.ok(changes >= 2, 'the pages of the served projects hear about it');

  // The same hello again is a heartbeat: nobody is told.
  changes = 0;
  tick(30);
  d.runnerHello({ ...HELLO, projects: [{ name: 'demo', deliver: 'pr' }, { name: 'new-repo', deliver: 'branch' }] });
  assert.equal(changes, 0);
  d.runnerHello({ ...HELLO, projects: [{ name: 'demo', deliver: 'pr' }, { name: 'new-repo', deliver: 'branch' }], running: 1 });
  assert.equal(changes, 2, 'a hello that says something new is passed on');

  tick(89);
  assert.equal(d.runnerOf('demo')?.connected, true);
  tick(2);
  const gone = d.runnerOf('demo');
  assert.equal(gone?.connected, false, 'quiet for over 90 seconds');
  assert.equal(gone?.last_seen_at, '2026-12-11T10:00:30.000Z');
  assert.equal(d.runnerOf('a-project-nobody-serves'), null);
});

test('hello with stopping: the runner is not connected at once', () => {
  const { d } = setup();
  assert.equal(d.runnerHello(HELLO).connected, true);
  assert.equal(d.runnerHello({ ...HELLO, stopping: true }).connected, false);
  assert.equal(d.runnerOf('demo')?.connected, false);
  assert.equal(d.runnerHello(HELLO).connected, true, 'and it comes back with its next hello');
});

test('hello with starting: what the runner ran before it stopped is no longer running', () => {
  const { d, tick } = setup();
  const SESSION = 'b170c087-08e9-4b2c-92d3-25e07d3e149e';
  d.runnerHello(HELLO);
  d.runnerHello({ ...HELLO, id: 'runner-mini-02', host: 'mac-studio', projects: [{ name: 'other', deliver: 'branch' }] });
  const cut = queued(d, 'Was running when the Mac lost power');
  const given = queued(d, 'Given up on');
  const theirs = queued(d, 'Another runner runs this', 'other');
  d.setRuntime(cut.id, { runner_id: RUNNER, state: 'running', agent_profile: 'claude', session_id: SESSION, item_key: 'claim', attempts: 2, detail: '', started_at: '2026-12-11T10:00:00.000Z' });
  d.setRuntime(given.id, { runner_id: RUNNER, state: 'gave_up', item_key: 'claim', attempts: 3, detail: 'It never did the step.' });
  d.setRuntime(theirs.id, { runner_id: 'runner-mini-02', state: 'running', item_key: 'claim', attempts: 1 });

  // It died without a word, and launchd had it back well inside the 90 seconds: an ordinary hello changes nothing.
  tick(20);
  d.runnerHello(HELLO);
  assert.equal(d.getTaskDetail(cut.id).runtime!.state, 'running');

  const told: number[] = [];
  d.events.on('change', (e: { taskId?: number }) => void (e.taskId && told.push(e.taskId)));
  d.runnerHello({ ...HELLO, starting: true });
  const rt = d.getTaskDetail(cut.id).runtime!;
  assert.deepEqual(
    [rt.state, rt.session_id, rt.item_key, rt.attempts, rt.agent_profile, rt.detail],
    ['stopped', SESSION, 'claim', 2, 'claude', 'The runner stopped unexpectedly while this ran. It is running again.'],
    'the session, the step and its attempts are kept',
  );
  assert.ok(told.includes(cut.id), 'its page is told');
  assert.deepEqual([d.getTaskDetail(given.id).runtime!.state, d.getTaskDetail(given.id).runtime!.detail], ['gave_up', 'It never did the step.']);
  assert.equal(d.getTaskDetail(theirs.id).runtime!.state, 'running', "another runner's run is its own");
  assert.deepEqual(failure(() => d.runnerHello({ ...HELLO, starting: 'yes' })), { code: 'invalid_input', message: 'starting must be true or false.' });
});

test('a runner that goes quiet: the pages are told, without anyone asking', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2026-12-11T10:00:00.000Z') });
  const d = createDomain(openDb(':memory:'), { uploadsDir: mkdtempSync(join(tmpdir(), 'pm-runner-')) });
  d.runnerHello(HELLO);
  let changes = 0;
  d.events.on('change', () => changes++);
  t.mock.timers.tick(60_000);
  d.runnerHello(HELLO);
  t.mock.timers.tick(60_000);
  assert.equal(changes, 0, 'a minute after its last hello it is still connected');
  t.mock.timers.tick(31_000);
  assert.equal(changes, 1, 'over 90 seconds: the project page hears that it is gone');
  assert.equal(d.runnerOf('demo')?.connected, false);
});

test('a bad hello is refused', () => {
  const { d } = setup();
  assert.deepEqual(failure(() => d.runnerHello({ ...HELLO, id: 'x' })), {
    code: 'invalid_input',
    message: "A runner's id is 8 to 64 letters, digits, - or _.",
  });
  assert.deepEqual(failure(() => d.runnerHello({ ...HELLO, projects: [{ name: 'demo', deliver: 'merge' }] })), {
    code: 'invalid_input',
    message: 'Each project a runner serves needs a name and deliver: pr or branch.',
  });
  assert.equal(failure(() => d.runnerHello({ ...HELLO, host: '' })).code, 'invalid_input');
  assert.equal(failure(() => d.runnerHello({ ...HELLO, max_active_tasks: 0 })).code, 'invalid_input');
  assert.equal(failure(() => d.runnerHello('hello')).code, 'invalid_input');
  assert.equal(d.runnerOf('demo'), null, 'nothing was stored');
});

test("the queue lists the runner's tasks by stage, priority and id, each with its key", () => {
  const { d } = setup();
  d.runnerHello(HELLO);

  const draft = queued(d, 'A queued draft');
  const claimed = queued(d, 'Claimed, no plan yet');
  d.claimTask(claimed.id);
  ran(d, claimed.id);

  const feedback = planned(d, 'Plan with feedback');
  ran(d, feedback.id);
  d.addComment(feedback.id, 'Change the second step.');
  const revise = d.sendMessage(feedback.id, 'revise', d.previewMessage(feedback.id, 'revise').hash);

  const ready = accepted(d, 'Accepted, ready to start');
  ran(d, ready.id);
  const readyRev = d.getTaskDetail(ready.id).revisions[0].id;

  const inWork = building(d, 'Being built');
  ran(d, inWork.id);
  const workRev = d.getTaskDetail(inWork.id).revisions[0].id;

  const told = building(d, 'Being built, with a message');
  ran(d, told.id);
  const toldNote = note(d, told.id, 'Use the other colour.');

  const held = accepted(d, 'Accepted, on hold, with a message');
  ran(d, held.id);
  d.setHold(held.id, { not_before: '2099-01-01', waits_for: [] });
  const heldNote = note(d, held.id, 'One more thing.');

  const quiet = accepted(d, 'Accepted, on hold, nothing new');
  ran(d, quiet.id);
  d.setHold(quiet.id, { not_before: '2099-01-01', waits_for: [] });

  const waiting = planned(d, 'Waits for the owner');
  ran(d, waiting.id);

  assert.deepEqual(keys(d), [
    // Stage 1: messages to read, by task id.
    `${feedback.id}=msg:${revise.id}`,
    `${told.id}=msg:${toldNote.id}`,
    `${held.id}=msg:${heldNote.id}`,
    // Then accepted plans, work in progress, unfinished plans, queued drafts.
    `${ready.id}=start:${readyRev}`,
    `${inWork.id}=build:${workRev}`,
    `${claimed.id}=plan:0`,
    `${draft.id}=claim`,
  ]);

  // Priority orders within a stage, never across stages.
  d.setPriority(told.id, 'high');
  d.setPriority(draft.id, 'high');
  assert.deepEqual(keys(d).slice(0, 2), [`${told.id}=msg:${toldNote.id}`, `${feedback.id}=msg:${revise.id}`]);
  assert.equal(keys(d).at(-1), `${draft.id}=claim`);

  const item = d.runnerQueue(RUNNER).items.find((i) => i.task_id === ready.id)!;
  assert.equal(item.project, 'demo');
  assert.equal(item.deliver, 'pr');
  assert.equal(item.status, 'plan_accepted');
  assert.deepEqual(item.execution, { agent_profile: null, model: null, effort_level: null });
  assert.equal(item.runtime?.state, 'stopped');
  assert.match(item.next_step, /Call start_implementation/);
});

test('a check request is a step of its own', () => {
  const { d } = setup();
  d.runnerHello(HELLO);
  const t = building(d, 'Tested by the owner');
  ran(d, t.id);
  d.submitForReview(t.id, 'done', undefined, [{ action: 'Open the page', expected: 'It loads' }]);
  assert.deepEqual(keys(d), [], 'in review: the owner tests');
  for (const s of d.getTaskDetail(t.id).tests) d.saveTestResult(s.id, { outcome: 'pass' });
  const check = d.sendMessage(t.id, 'check', d.previewMessage(t.id, 'check').hash);
  assert.deepEqual(keys(d), [`${t.id}=check:${check.id}`]);
  d.claudeGetTask(t.id);
  assert.deepEqual(keys(d), [`${t.id}=check:${check.id}`], 'reading the results does not finish the step');
  d.finishCheck(t.id, true, 'Looks right.');
  assert.deepEqual(keys(d), []);
});

test('a queue for a runner that never said hello is refused', () => {
  const { d } = setup();
  assert.deepEqual(failure(() => d.runnerQueue('runner-unknown')), {
    code: 'invalid_state',
    message: 'This runner has not said hello yet (PUT /runner/hello).',
  });
});

test('a task started by hand stays out of the queue until the owner picks a runner profile', () => {
  const { d } = setup();
  d.runnerHello(HELLO);
  // A /pm:work session claimed and planned it before the runner existed: no runner ever ran it.
  const t = accepted(d, 'Started in a terminal');
  assert.deepEqual(keys(d), []);
  assert.deepEqual(d.actionable('demo').map((i) => i.task_id), [t.id], 'so it is still handed to the session');

  d.setExecution(t.id, { agent_profile: 'claude2' });
  assert.equal(keys(d).length, 1);
  assert.deepEqual(d.actionable('demo'), [], 'and no longer to a session by hand');

  d.setExecution(t.id, { agent_profile: 'manual' });
  assert.deepEqual(keys(d), []);
  assert.equal(d.actionable('demo').length, 1);
});

test('manual keeps a queued draft for /pm:work', () => {
  const { d } = setup();
  d.runnerHello(HELLO);
  const mine = queued(d, 'I run this one');
  const theirs = queued(d, 'The runner takes this one');
  d.setExecution(mine.id, { agent_profile: 'manual' });
  assert.deepEqual(keys(d), [`${theirs.id}=claim`]);
  assert.deepEqual(d.actionable('demo').map((i) => i.task_id), [mine.id]);
});

test("actionable leaves the runner's tasks out, and has them back when the runner is gone", () => {
  const { d, tick } = setup();
  const t = queued(d, 'Queued');
  assert.deepEqual(d.actionable('demo').map((i) => i.task_id), [t.id], 'no runner: as before');

  d.runnerHello(HELLO);
  assert.deepEqual(d.actionable('demo'), []);
  // A project the runner does not serve is untouched.
  d.registerProject('other');
  const o = queued(d, 'Elsewhere', 'other');
  assert.deepEqual(d.actionable('other').map((i) => i.task_id), [o.id]);
  assert.ok(!keys(d).some((k) => k.startsWith(`${o.id}=`)));

  d.setRuntime(t.id, { runner_id: RUNNER, state: 'running', agent_profile: 'claude', item_key: 'claim', attempts: 1 });
  assert.equal(d.getTaskDetail(t.id).runtime?.state, 'running');
  assert.equal(d.listTasks('demo')[0].runtime?.state, 'running');

  tick(91);
  assert.deepEqual(d.actionable('demo').map((i) => i.task_id), [t.id], 'the runner went quiet: a session by hand gets the task again');
  assert.equal(d.getTaskDetail(t.id).runtime?.state, 'stopped', 'and its run no longer reads as running');
  assert.equal(d.listTasks('demo')[0].runtime?.state, 'stopped');
  assert.deepEqual(d.runnerQueue(RUNNER).items, [], 'a runner that is not connected has no tasks');
});

test('runtime: set and read with the host; a bad one is refused', () => {
  const { d } = setup();
  d.runnerHello(HELLO);
  const t = queued(d, 'Runs');
  assert.equal(d.getTaskDetail(t.id).runtime, null);
  let changes = 0;
  d.events.on('change', () => changes++);

  const rt = d.setRuntime(t.id, {
    runner_id: RUNNER,
    state: 'running',
    agent_profile: 'claude2',
    session_id: 'b170c087-08e9-4b2c-92d3-25e07d3e149e',
    item_key: 'claim',
    attempts: 1,
    detail: '',
    started_at: '2026-12-11T10:00:00.000Z',
  });
  assert.deepEqual(rt, {
    runner_id: RUNNER,
    host: 'mac-mini',
    execution_location: 'local_mac',
    agent_profile: 'claude2',
    session_id: 'b170c087-08e9-4b2c-92d3-25e07d3e149e',
    cloud_session_url: null,
    state: 'running',
    item_key: 'claim',
    attempts: 1,
    detail: '',
    started_at: '2026-12-11T10:00:00.000Z',
    updated_at: '2026-12-11T10:00:00.000Z',
  });
  assert.equal(changes, 1);
  assert.deepEqual(d.getTaskDetail(t.id).runtime, rt);

  const waiting = d.setRuntime(t.id, { runner_id: RUNNER, state: 'waiting', detail: 'Waits for the pull request of #3 to be merged.' });
  assert.equal(waiting.state, 'waiting');
  assert.equal(waiting.session_id, null, 'the call states the whole runtime');

  assert.deepEqual(failure(() => d.setRuntime(t.id, { runner_id: RUNNER, state: 'sleeping' })), {
    code: 'invalid_input',
    message: 'state must be running, stopped, waiting or gave_up.',
  });
  assert.equal(failure(() => d.setRuntime(t.id, { runner_id: 'runner-unknown', state: 'running' })).code, 'invalid_state', 'a runner says hello first');
  assert.equal(failure(() => d.setRuntime(t.id, { runner_id: RUNNER, state: 'running', attempts: -1 })).code, 'invalid_input');
  assert.equal(failure(() => d.setRuntime(999, { runner_id: RUNNER, state: 'running' })).code, 'not_found');
});

test('retry clears gave_up and the attempts; refused when the runner did not give up', () => {
  const { d } = setup();
  d.runnerHello(HELLO);
  const t = queued(d, 'Fails');
  assert.deepEqual(failure(() => d.retryRuntime(t.id)), { code: 'invalid_state', message: 'The runner has not given up on this task.' });
  d.setRuntime(t.id, { runner_id: RUNNER, state: 'running', item_key: 'claim', attempts: 3 });
  assert.equal(failure(() => d.retryRuntime(t.id)).code, 'invalid_state');

  d.setRuntime(t.id, { runner_id: RUNNER, state: 'gave_up', item_key: 'claim', attempts: 3, detail: 'Exit 1: not signed in.', session_id: 's-1' });
  let changes = 0;
  d.events.on('change', () => changes++);
  const rt = d.retryRuntime(t.id);
  assert.equal(rt.state, 'stopped');
  assert.equal(rt.attempts, 0);
  assert.equal(rt.detail, '');
  assert.equal(rt.session_id, 's-1', 'the session is kept: the next run resumes it');
  assert.equal(changes, 1);
});

test('the queue answers status and pr_url for the worktrees the runner has', () => {
  const { d } = setup();
  d.runnerHello(HELLO);
  const done = building(d, 'Finished');
  ran(d, done.id);
  d.submitForReview(done.id, 'ok', { pr_url: 'https://github.com/o/r/pull/7' });
  d.markDone(done.id);
  const open = queued(d, 'Still open');
  d.registerProject('other');
  const elsewhere = queued(d, 'Not served', 'other');

  assert.deepEqual(d.runnerQueue(RUNNER).tasks, [], 'asked about nothing');
  assert.deepEqual(d.runnerQueue(RUNNER, [done.id, open.id, elsewhere.id, 9999]).tasks, [
    { id: done.id, status: 'done', pr_url: 'https://github.com/o/r/pull/7', undelivered: false, by_hand: false },
    { id: open.id, status: 'draft', pr_url: null, undelivered: false, by_hand: false },
  ], 'only tasks of the projects it serves; a task that is gone is left out');
});

test('waits_for_prs names the pull requests of the tasks it waits for', () => {
  const { d } = setup();
  d.runnerHello(HELLO);
  const first = building(d, 'First');
  d.submitForReview(first.id, 'ok', { pr_url: 'https://github.com/o/r/pull/11' });
  const noPr = building(d, 'No pull request');
  d.submitForReview(noPr.id, 'ok');
  const second = planned(d, 'Second');
  ran(d, second.id);
  d.setHold(second.id, { not_before: null, waits_for: [first.id, noPr.id] });
  d.sendMessage(second.id, 'accept', d.previewMessage(second.id, 'accept').hash);
  assert.deepEqual(keys(d), [], 'on hold while the others are not done');

  d.markDone(first.id);
  d.markDone(noPr.id);
  const item = d.runnerQueue(RUNNER).items.find((i) => i.task_id === second.id)!;
  assert.match(item.key, /^start:\d+$/);
  assert.deepEqual(item.waits_for_prs, [{ task_id: first.id, pr_url: 'https://github.com/o/r/pull/11' }], 'done in Plan desk, but is it merged? The runner asks GitHub');
});

test("the runner's prompt: project, task, next step, and how to hand in", () => {
  const { d } = setup();
  d.runnerHello(HELLO);
  const t = queued(d, 'Add a multiply function');
  const item = d.runnerQueue(RUNNER).items[0];

  assert.equal(
    item.prompt,
    renderRunnerPrompt({ project: 'demo', taskId: t.id, title: 'Add a multiply function', status: 'draft', nextStep: item.next_step, deliver: 'pr', handsIn: 'agent', handIn: null }),
  );
  assert.ok(item.prompt.startsWith('The Plan desk runner started this session to do one step of one task.'), item.prompt);
  assert.ok(item.prompt.includes('Project: demo'));
  assert.ok(item.prompt.includes(`Task: #${t.id} Add a multiply function`));
  assert.ok(item.prompt.includes(`Step: ${item.next_step}`));
  assert.ok(item.prompt.includes('Do not call wait_for_activity.'));
  assert.ok(!item.prompt.includes('pull request'), 'nothing about handing in while it is only planned');
  assert.deepEqual(d.runnerPrompt(t.id), { text: item.prompt, key: 'claim' }, 'the owner reads the same text');

  // Once the plan is accepted, the prompt says how to hand in, by the project's delivery.
  const built = accepted(d, 'Build me');
  ran(d, built.id);
  const byPr = d.runnerQueue(RUNNER).items.find((i) => i.task_id === built.id)!.prompt;
  assert.ok(byPr.includes('open a pull request'), byPr);
  assert.ok(byPr.includes('as `pr_url`'));
  assert.ok(byPr.includes('Never merge the pull request'));
  assert.ok(byPr.includes('git push --force-with-lease'));
  assert.ok(byPr.includes('Never force-push any other branch.'));

  d.runnerHello({ ...HELLO, projects: [{ name: 'demo', deliver: 'branch' }] });
  const byBranch = d.runnerQueue(RUNNER).items.find((i) => i.task_id === built.id)!.prompt;
  assert.ok(byBranch.includes('Nothing is pushed for this project'), byBranch);
  assert.ok(!byBranch.includes('gh pr create'));
  assert.ok(!byBranch.includes('force-with-lease'));
});

test('runnerPrompt says why there is no prompt', () => {
  const { d, tick } = setup();
  const t = queued(d, 'Queued');
  assert.deepEqual(d.runnerPrompt(t.id), { text: null, reason: 'No runner is connected for this project.' });
  d.runnerHello(HELLO);
  d.setExecution(t.id, { agent_profile: 'manual' });
  assert.deepEqual(d.runnerPrompt(t.id), { text: null, reason: 'This task is set to run by hand.' });

  const byHand = accepted(d, 'Started in a terminal');
  assert.deepEqual(d.runnerPrompt(byHand.id), {
    text: null,
    reason: 'A session by hand started this task. Set "Run by" to a runner profile to hand it to the runner.',
  });

  const waits = planned(d, 'With the owner');
  ran(d, waits.id);
  assert.deepEqual(d.runnerPrompt(waits.id), { text: null, reason: 'The runner starts no agent for this task now: nothing in it waits for Claude.' });
  tick(91);
  assert.equal(d.runnerPrompt(waits.id).text, null);
  assert.equal(failure(() => d.runnerPrompt(999)).code, 'not_found');
});

test('the sentence a session by hand gets when a runner serves the project', () => {
  assert.equal(RUNNER_SERVES_NOTE, 'A runner starts agents for this project by itself; only tasks set to run by hand are listed here.');
});
