// Who builds a task: Claude, or Antigravity where the owner has it on. What the server decides, and
// what it hands the runner for an agent that has no tool of Plan desk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Domain } from '../server/domain/tasks.ts';
import { accept, building, failure, handIn, helloOf, itemOf, keyOf, last, note, passes, PROBLEM, REVIEWS, runs, RUNNER, says, sendsBack, setup, SHA, STEPS, verified } from './support/domain.ts';

const ON = { ...REVIEWS, antigravity: { model: 'gemini-4-carbon-high', models: ['gemini-4-carbon-high', 'gemini-4-neon-low'] } };
const by = (d: Domain, id: number) => itemOf(d, id)?.execution.agent_profile ?? null;
const planned = (d: Domain, plan: Record<string, unknown> = {}, title = 'Add the export') => {
  const t = d.createTask({ project: 'demo', kind: 'feature', title, body: 'The body.', released: true });
  runs(d, t.id);
  d.claimTask(t.id);
  d.submitPlan(t.id, { plan: 'the plan', ...plan });
  return t.id;
};
const accepted = (d: Domain, plan: Record<string, unknown> = {}) => {
  const id = planned(d, plan);
  accept(d, id);
  return id;
};
const begin = (d: Domain, id: number, key = keyOf(d, id)!) => d.beginBuild(id, { runner_id: RUNNER, key, branch: `pm/${id}`, worktree_path: `/w/task-${id}` });
/** Antigravity starts the task's step. Gives what it was told. */
function starts(d: Domain, id: number, session = 'agy-1') {
  const told = begin(d, id);
  runs(d, id, { agent_profile: 'antigravity', session_id: session, item_key: told.key });
  return told;
}
const done = (d: Domain, id: number, more: Record<string, unknown> = {}) =>
  d.built(id, { runner_id: RUNNER, key: keyOf(d, id), session_id: 'agy-1', result: 'done', summary: 'Added it.', test_steps: STEPS, branch: `pm/${id}`, commit: SHA(1), ...more });
const stuck = (d: Domain, id: number, reason = 'The plan names a file that is not there.') => d.built(id, { runner_id: RUNNER, key: keyOf(d, id), session_id: 'agy-1', result: 'stuck', reason });

test('who builds: what the owner chose, then what the plan suggests, then Claude', () => {
  const { d } = setup(ON);
  const plain = accepted(d);
  assert.deepEqual([by(d, plain), d.getTaskDetail(plain).builds], [null, { by: 'claude', model: null, because: 'default', off: false }]);
  const id = accepted(d, { buildWith: 'antigravity', buildWithWhy: 'It repeats what the other two exports do.' });
  assert.deepEqual(d.getTaskDetail(id).builds, { by: 'antigravity', model: 'gemini-4-carbon-high', because: 'plan', off: false });
  assert.deepEqual(itemOf(d, id)!.execution, { agent_profile: 'antigravity', model: 'gemini-4-carbon-high', effort_level: null });
  d.setBuilder(id, { builder: 'claude' });
  assert.deepEqual([by(d, id), d.getTaskDetail(id).builds.because], [null, 'owner']);
  d.setBuilder(id, { builder: 'antigravity', model: 'gemini-4-neon-low' });
  assert.deepEqual([by(d, id), itemOf(d, id)!.execution.model], ['antigravity', 'gemini-4-neon-low']);
  assert.deepEqual(d.setBuilder(id, {}), { builder: null, model: null });
  assert.equal(by(d, id), 'antigravity', 'as the plan says again');
  // By hand is by hand.
  d.setExecution(id, { agent_profile: 'manual' });
  assert.equal(itemOf(d, id), null);
  for (const wrong of [{ builder: 'claude2' }, { builder: 'antigravity', model: 'a b; rm' }, { builder: 'antigravity', model: 'x'.repeat(200) }]) assert.equal(failure(() => d.setBuilder(id, wrong)).code, 'invalid_input');
});

test('where it is off, a suggestion counts for nothing and the owner\'s word waits', () => {
  const { d } = setup(REVIEWS);
  const id = accepted(d, { buildWith: 'antigravity', buildWithWhy: 'A pattern.' });
  assert.deepEqual([by(d, id), d.getTaskDetail(id).builds], [null, { by: 'claude', model: null, because: 'default', off: false }]);
  d.setBuilder(id, { builder: 'antigravity' });
  assert.deepEqual([by(d, id), d.getTaskDetail(id).builds], ['antigravity', { by: 'antigravity', model: null, because: 'owner', off: true }]);
});

test('a task that a session by hand began is the runner\'s once Antigravity is to build it', () => {
  const { d } = setup(ON);
  const t = d.createTask({ project: 'demo', kind: 'feature', title: 'By hand', body: '', released: true });
  d.claimTask(t.id);
  d.submitPlan(t.id, { plan: 'the plan' });
  accept(d, t.id);
  assert.equal(itemOf(d, t.id), null);
  d.setBuilder(t.id, { builder: 'antigravity' });
  assert.equal(by(d, t.id), 'antigravity');
});

test('it only builds: plans, checks, reviews and finishing stay with Claude', () => {
  const { d } = setup(ON);
  const t = d.createTask({ project: 'demo', kind: 'feature', title: 'All of it', body: '', released: true });
  d.setBuilder(t.id, { builder: 'antigravity' });
  assert.deepEqual([keyOf(d, t.id), by(d, t.id)], ['claim', null]);
  runs(d, t.id);
  d.claimTask(t.id);
  assert.equal(by(d, t.id), null, 'the plan');
  d.submitPlan(t.id, { plan: 'the plan' });
  accept(d, t.id);
  assert.equal(by(d, t.id), 'antigravity', 'the start');
  starts(d, t.id);
  assert.match(keyOf(d, t.id)!, /^build:/);
  assert.equal(by(d, t.id), 'antigravity');
  note(d, t.id, 'Also the header.');
  assert.match(keyOf(d, t.id)!, /^msg:/);
  assert.equal(by(d, t.id), 'antigravity', 'a message while it builds');
  starts(d, t.id);
  done(d, t.id);
  verified(d, t.id);
  assert.match(keyOf(d, t.id)!, /^review:/);
  assert.equal(by(d, t.id), null, 'the review');
  sendsBack(d, t.id);
  assert.match(keyOf(d, t.id)!, /^fix:/);
  assert.equal(by(d, t.id), 'antigravity', 'the fix');
  starts(d, t.id);
  done(d, t.id, { commit: SHA(2) });
  verified(d, t.id, 2);
  sendsBack(d, t.id, 2);
  assert.match(keyOf(d, t.id)!, /^finish:/);
  assert.deepEqual([by(d, t.id), itemOf(d, t.id)!.execution.model], [null, 'opus']);
  // The orchestrator changes the plan: what comes of it is its own work.
  runs(d, t.id);
  d.submitPlan(t.id, { plan: 'another', changes: 'All.' });
  accept(d, t.id);
  assert.match(keyOf(d, t.id)!, /^start:/);
  assert.equal(by(d, t.id), null);
});

test('the start: Plan desk says what to do, whole, and the task is being built', () => {
  const { d } = setup(ON);
  const id = planned(d, { questions: [{ text: 'Which separator?', options: ['comma', 'semicolon'] }] });
  d.saveAnswer(d.getTaskDetail(id).revisions[0].questions[0].id, 'Semicolon.');
  d.addComment(id, 'Keep the old name too.');
  accept(d, id);
  d.setBuilder(id, { builder: 'antigravity' });
  const page = d.runnerPrompt(id);
  const { key, prompt, pictures } = begin(d, id);
  assert.equal(page.text, prompt, 'the page shows exactly this');
  assert.match(key, /^build:/);
  assert.deepEqual(pictures, []);
  assert.equal(d.getTaskDetail(id).task.status, 'in_progress');
  assert.equal(d.getTaskDetail(id).git!.branch, `pm/${id}`);
  for (const part of [/The body\./, /the plan/, /Which separator\?[\s\S]*Semicolon\./, /Keep the old name too\./, /CLAUDE\.md/, /`outcome`/, /\.plandesk-task/, /Do not commit/, /no network is no reason to stop/, /Write only in this folder/]) assert.match(prompt, part);
  const ours = prompt.replace(/BEGIN MESSAGE FROM USER[\s\S]*?END MESSAGE FROM USER/g, '');
  assert.match(ours, /You have none and need none/);
  assert.doesNotMatch(ours, /get_task|submit_for_review|submit_plan|start_implementation|report_progress/, 'it has none of these');
  assert.equal(d.getTaskDetail(id).messages.every((m) => m.delivered_at), true);
  // Not twice, and not for a step that is over.
  assert.equal(failure(() => begin(d, id, 'start:1')).code, 'invalid_state');
  // Claude's steps are not started this way.
  const other = building(d, 'Another');
  assert.equal(failure(() => begin(d, other)).code, 'invalid_state');
});

test('done: handed in under its name and its session, and checked like any other', () => {
  const { d } = setup(ON);
  const id = accepted(d);
  d.setBuilder(id, { builder: 'antigravity' });
  starts(d, id);
  done(d, id);
  const h = last(d, id);
  assert.deepEqual([h.builder, h.session_id, h.summary, h.next, h.branch, h.stuck], ['antigravity', 'agy-1', 'Added it.', 'verify', `pm/${id}`, null]);
  verified(d, id);
  sendsBack(d, id);
  const item = itemOf(d, id)!;
  assert.deepEqual([item.runtime!.session_id, item.runtime!.agent_profile], ['agy-1', 'antigravity'], 'it goes on in its session');
  assert.match(item.prompt, new RegExp(PROBLEM.what.replace(/\./g, '\\.')));
  assert.match(item.prompt, /as if you handed it in for the first time/);
  assert.match(item.prompt, /the plan/, 'and has the whole brief again');
  starts(d, id);
  done(d, id, { summary: 'Added all of it.', commit: SHA(2) });
  verified(d, id, 2);
  passes(d, id, 2);
  assert.equal(last(d, id).mark, 'reviewed');
  assert.equal(failure(() => done(d, id, { key: `build:1` })).code, 'invalid_state', 'too late');
  for (const wrong of [{ summary: ' ' }, { commit: 'main' }, { result: 'maybe' }]) {
    const x = accepted(d);
    d.setBuilder(x, { builder: 'antigravity' });
    starts(d, x);
    assert.equal(failure(() => done(d, x, wrong)).code, 'invalid_input', JSON.stringify(wrong));
  }
});

test('stuck: the orchestrator finishes it, and is told why', () => {
  const { d } = setup(ON);
  const id = accepted(d);
  d.setBuilder(id, { builder: 'antigravity' });
  starts(d, id);
  stuck(d, id);
  const h = last(d, id);
  assert.deepEqual([h.next, h.stuck, h.builder], ['finish', 'The plan names a file that is not there.', 'antigravity']);
  const item = itemOf(d, id)!;
  assert.match(item.key, /^finish:/);
  assert.deepEqual([item.execution.agent_profile, item.runtime!.session_id], [null, null], 'in a session of its own');
  assert.match(item.prompt, /The plan names a file that is not there\./);
  assert.match(item.prompt, /committed or not/);
  assert.match(d.claudeGetTask(id).text, /The plan names a file that is not there\./);
  runs(d, id);
  handIn(d, id);
  verified(d, id);
  assert.equal(last(d, id).mark, 'not_independent');
});

test('refused three times by the runner: the orchestrator finishes it', () => {
  const { d } = setup(ON);
  const id = accepted(d);
  d.setBuilder(id, { builder: 'antigravity' });
  for (const n of [1, 2, 3]) {
    const { prompt } = starts(d, id);
    if (n > 1) assert.match(prompt, /The tests fail/);
    done(d, id, { commit: SHA(n) });
    says(d, id, { result: 'refused', reason: 'The tests fail.' });
  }
  assert.match(keyOf(d, id)!, /^finish:/);
});

test('Claude takes over: never in a session of Antigravity\'s, nor the other way round', () => {
  const { d } = setup(ON);
  const id = accepted(d);
  d.setBuilder(id, { builder: 'antigravity' });
  starts(d, id);
  assert.equal(itemOf(d, id)!.runtime!.session_id, 'agy-1');
  d.setBuilder(id, { builder: 'claude' });
  assert.deepEqual([by(d, id), itemOf(d, id)!.runtime!.session_id], [null, null]);
  assert.match(itemOf(d, id)!.prompt, /get_task/);
  runs(d, id, { session_id: 'claude-1' });
  handIn(d, id);
  verified(d, id);
  sendsBack(d, id);
  assert.deepEqual([by(d, id), itemOf(d, id)!.runtime!.session_id], ['claude', 'claude-1']);
  d.setBuilder(id, { builder: 'antigravity' });
  assert.deepEqual([by(d, id), itemOf(d, id)!.runtime!.session_id], ['antigravity', null]);
  // What Antigravity built is not put right by "antigravity" once Claude is to build.
  starts(d, id);
  done(d, id, { commit: SHA(2) });
  says(d, id, { result: 'refused', reason: 'The tests fail.' });
  d.setBuilder(id, { builder: 'claude' });
  assert.equal(by(d, id), null);
});

test('a branch that has to be rebased by hand is Claude\'s to put right: the rest is Antigravity\'s again', () => {
  const { d } = setup(ON);
  const id = accepted(d);
  d.setBuilder(id, { builder: 'antigravity' });
  starts(d, id);
  done(d, id);
  says(d, id, { result: 'conflict', reason: 'origin/main has moved on, and this branch changes the same lines.' });
  assert.match(keyOf(d, id)!, /^fix:/);
  assert.deepEqual([by(d, id), itemOf(d, id)!.runtime!.session_id], [null, null], 'it cannot write to git');
  assert.match(itemOf(d, id)!.prompt, /get_task/);
  assert.equal(failure(() => begin(d, id)).code, 'invalid_state');
  runs(d, id, { session_id: 'claude-1' });
  handIn(d, id);
  verified(d, id);
  sendsBack(d, id);
  assert.equal(by(d, id), 'antigravity');
});

test('who takes over begins to count anew, and tries what the other one gave up on', () => {
  const { d } = setup(ON);
  const id = accepted(d);
  const key = keyOf(d, id)!;
  runs(d, id, { state: 'gave_up', session_id: 'claude-1', item_key: key, attempts: 3, detail: 'It failed.' });
  assert.deepEqual([itemOf(d, id)!.runtime!.state, itemOf(d, id)!.runtime!.attempts], ['gave_up', 3]);
  d.setBuilder(id, { builder: 'antigravity' });
  const { state, attempts, session_id } = itemOf(d, id)!.runtime!;
  assert.deepEqual([state, attempts, session_id], ['stopped', 0, null]);
  assert.equal(d.getTaskDetail(id).runtime!.state, 'gave_up', 'the page says how it was until it runs again');
});

test('a message ends the step it was at, and is what the next one begins with', () => {
  const { d } = setup(ON);
  const id = accepted(d);
  d.setBuilder(id, { builder: 'antigravity' });
  const { key } = starts(d, id);
  note(d, id, 'Use semicolons.');
  assert.notEqual(keyOf(d, id), key);
  assert.equal(failure(() => d.built(id, { runner_id: RUNNER, key, session_id: 'agy-1', result: 'done', summary: 'x', test_steps: [], branch: 'b', commit: SHA(1) })).code, 'invalid_state');
  const told = starts(d, id);
  assert.match(told.prompt, /New from the user[\s\S]*Use semicolons\./);
  assert.equal(told.key, key, 'the same step as before');
  assert.doesNotMatch(itemOf(d, id)!.prompt, /New from the user/, 'read once');
  assert.match(itemOf(d, id)!.prompt, /Use semicolons\./, 'and still there');
});

test('the plan says who should build, when it is asked', () => {
  const { d } = setup(ON);
  const t = d.createTask({ project: 'demo', kind: 'feature', title: 'Plan me', body: '', released: true });
  const asks = /`build_with`/;
  assert.match(itemOf(d, t.id)!.prompt, asks);
  runs(d, t.id);
  d.claimTask(t.id);
  assert.match(itemOf(d, t.id)!.prompt, asks);
  assert.equal(failure(() => d.submitPlan(t.id, { plan: 'p', buildWith: 'antigravity' })).code, 'invalid_input', 'without a reason');
  assert.equal(failure(() => d.submitPlan(t.id, { plan: 'p', buildWith: 'gemini' as never, buildWithWhy: 'x' })).code, 'invalid_input');
  d.submitPlan(t.id, { plan: 'p', buildWith: 'antigravity', buildWithWhy: ' A known pattern. ' });
  assert.deepEqual(d.getTaskDetail(t.id).revisions[0].build_with, { builder: 'antigravity', why: 'A known pattern.' });
  assert.equal(d.getTaskDetail(t.id).builds.because, 'plan', 'before it is accepted: the owner sees it and can say otherwise');
  accept(d, t.id);
  assert.doesNotMatch(itemOf(d, building(d, 'By Claude'))!.prompt, asks, 'building');

  const off = setup(REVIEWS).d;
  const u = off.createTask({ project: 'demo', kind: 'feature', title: 'Plan me', body: '', released: true });
  const without = itemOf(off, u.id)!.prompt;
  assert.doesNotMatch(without, asks);
  off.runnerHello(helloOf(ON));
  assert.ok(itemOf(off, u.id)!.prompt.length > without.length);
});

test('a hello that says it wrongly is refused', () => {
  const { d } = setup(ON);
  assert.deepEqual(d.runnerOf('demo')!.antigravity, ON.antigravity);
  d.runnerHello(helloOf(REVIEWS));
  assert.equal(d.runnerOf('demo')!.antigravity, null);
  for (const antigravity of [true, { models: 'x', model: null }, { models: [], model: 5 }]) assert.equal(failure(() => d.runnerHello(helloOf({ antigravity }))).code, 'invalid_input');
});
