// A finished build as a record: the runner checks and delivers it, and the task follows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accept, building, failure, handIn, helloOf, itemOf, keyOf, note, RUNNER, runs, says, setup, SHA, STEPS, verified } from './support/domain.ts';

const PR = 'https://github.com/someone/demo/pull/7';
const status = (d: ReturnType<typeof setup>['d'], id: number) => d.getTaskDetail(id).task.status;

test("a runner's build that is handed in waits for the runner, not for the owner", () => {
  const { d } = setup();
  const id = building(d);
  const h = handIn(d, id);
  assert.equal(status(d, id), 'in_progress');
  assert.equal(keyOf(d, id), `verify:${h.id}`);
  assert.deepEqual(
    { number: h.number, next: h.next, builder: h.builder, session_id: h.session_id, summary: h.summary, test_steps: h.test_steps, branch: h.branch, commit_sha: h.commit_sha, tests: h.tests, mark: h.mark },
    { number: 1, next: 'verify', builder: 'claude', session_id: 'session-1', summary: 'Added it.', test_steps: STEPS, branch: `pm/${id}`, commit_sha: null, tests: null, mark: null },
  );
  const item = itemOf(d, id)!;
  assert.equal(item.hands_in, 'runner');
  assert.equal(item.hand_in!.id, h.id);
  assert.deepEqual(d.getTaskDetail(id).tests, [], 'the owner has nothing to test yet');
  assert.deepEqual(d.getTaskDetail(id).progress, []);
});

test('a session by hand, and a runner that cannot deliver, hand in as before', () => {
  const old = setup({ can: undefined });
  const a = building(old.d);
  assert.equal(itemOf(old.d, a)!.hands_in, 'agent');
  old.d.submitForReview(a, 'Added it.', { pr_url: PR }, STEPS);
  assert.equal(status(old.d, a), 'needs_review');
  assert.deepEqual(old.d.getTaskDetail(a).hand_ins, []);

  const { d } = setup();
  const b = building(d);
  // Its last run is over: who hands in now is somebody else.
  runs(d, b, { state: 'stopped' });
  d.submitForReview(b, 'By hand.', undefined, STEPS);
  assert.equal(status(d, b), 'needs_review');
});

test('a runner that went quiet while its agent worked on: the hand-in still waits for it', () => {
  const { d, tick } = setup();
  const id = building(d);
  tick(600);
  const h = handIn(d, id);
  assert.equal(status(d, id), 'in_progress');
  assert.equal(h.next, 'verify');
  d.runnerHello(helloOf());
  assert.equal(keyOf(d, id), `verify:${h.id}`);
});

test('with branches, a checked hand-in goes to the owner at once', () => {
  const { d } = setup({ projects: [{ name: 'demo', deliver: 'branch' }] });
  const id = building(d);
  handIn(d, id);
  const h = verified(d, id, 5, 'none');
  assert.equal(h.next, 'over');
  assert.equal(h.tests, 'none');
  assert.equal(h.commit_sha, SHA(5));
  const t = d.getTaskDetail(id);
  assert.equal(t.task.status, 'needs_review');
  assert.equal(t.git!.commit_sha, SHA(5));
  assert.deepEqual(t.tests.map((s) => s.action), ['Open it']);
  assert.deepEqual(t.progress.map((p) => [p.kind, p.text]), [['review_summary', 'Added it.']]);
  assert.equal(keyOf(d, id), null);
});

test('with pull requests, the owner hears of it when the pull request is there', () => {
  const { d } = setup();
  const id = building(d);
  const h = handIn(d, id);
  verified(d, id);
  assert.equal(status(d, id), 'in_progress');
  assert.equal(keyOf(d, id), `deliver:${h.id}`);
  const over = says(d, id, { result: 'delivered', pr_url: PR, commit: SHA(2), rebased: true, tests: 'passed' });
  assert.equal(over.next, 'over');
  assert.equal(over.rebased, true);
  const t = d.getTaskDetail(id);
  assert.equal(t.task.status, 'needs_review');
  assert.equal(t.git!.pr_url, PR);
  assert.equal(t.git!.commit_sha, SHA(2));
});

test('the owner let Claude finish it: done, but only once it is delivered', () => {
  const { d } = setup();
  const id = building(d);
  d.setAutoDone(id, true);
  handIn(d, id, 'All done.', []);
  assert.equal(status(d, id), 'in_progress');
  verified(d, id);
  assert.equal(status(d, id), 'in_progress');
  says(d, id, { result: 'delivered', pr_url: PR, commit: SHA(1), rebased: false, tests: 'passed' });
  assert.equal(status(d, id), 'done');
  assert.ok(d.getTaskDetail(id).auto_done!.used_at);

  const b = building(d, 'Another');
  d.setAutoDone(b, true);
  handIn(d, b, 'All done.', []);
  verified(d, b);
  says(d, b, { result: 'undelivered', reason: 'GitHub did not answer.' });
  assert.equal(status(d, b), 'needs_review', 'nobody can call this done');
});

test('what the runner refuses goes back to the builder, the third time in a row to the orchestrator', () => {
  const { d } = setup();
  const id = building(d);
  const first = handIn(d, id);
  const back = says(d, id, { result: 'refused', reason: 'The tests fail.' });
  assert.equal(back.next, 'fix');
  assert.equal(back.refusal, 'The tests fail.');
  assert.equal(keyOf(d, id), `fix:${first.id}`);
  assert.equal(status(d, id), 'in_progress');

  runs(d, id);
  const second = handIn(d, id, 'Fixed.');
  assert.equal(second.number, 2);
  assert.equal(d.getTaskDetail(id).hand_ins[0].next, 'over');
  says(d, id, { result: 'refused', reason: 'Still failing.' });
  assert.equal(keyOf(d, id), `fix:${second.id}`);

  runs(d, id);
  const third = handIn(d, id, 'Fixed again.');
  says(d, id, { result: 'refused', reason: 'And again.' });
  assert.equal(keyOf(d, id), `finish:${third.id}`);

  // Three refusals of the orchestrator's own work: the owner has it, with the reason.
  for (const reason of ['one', 'two', 'three']) {
    runs(d, id);
    const h = handIn(d, id, 'Finished.');
    assert.equal(h.by_orchestrator, true);
    says(d, id, { result: 'refused', reason });
  }
  const t = d.getTaskDetail(id);
  assert.equal(t.task.status, 'needs_review');
  assert.equal(t.hand_ins.at(-1)!.undelivered, 'three');
  assert.equal(t.hand_ins.at(-1)!.tests, null, 'nothing says that tests passed');
});

test('a checked hand-in starts the count of refusals again', () => {
  const { d } = setup();
  const id = building(d);
  for (const n of [1, 2]) {
    runs(d, id);
    handIn(d, id);
    says(d, id, { result: 'refused', reason: `${n}` });
  }
  runs(d, id);
  const h = handIn(d, id);
  verified(d, id);
  says(d, id, { result: 'conflict', reason: 'src/a.ts' });
  assert.equal(keyOf(d, id), `fix:${h.id}`, 'the first conflict is the builder\'s');
  runs(d, id);
  const next = handIn(d, id);
  says(d, id, { result: 'refused', reason: 'x' });
  assert.equal(keyOf(d, id), `fix:${next.id}`);
});

test('two conflicts in a row: the orchestrator finishes it', () => {
  const { d } = setup();
  const id = building(d);
  let last = 0;
  for (let n = 0; n < 2; n++) {
    runs(d, id);
    last = handIn(d, id).id;
    verified(d, id);
    says(d, id, { result: 'conflict', reason: 'src/a.ts' });
  }
  assert.equal(keyOf(d, id), `finish:${last}`);
});

test('a result that comes too late is refused, and changes nothing', () => {
  const { d } = setup();
  const id = building(d);
  const h = handIn(d, id);
  assert.equal(failure(() => says(d, id, { result: 'delivered', pr_url: PR, commit: SHA(1), rebased: false, tests: 'passed' })).code, 'invalid_state', 'it is not checked yet');
  verified(d, id);
  assert.equal(failure(() => verified(d, id)).code, 'invalid_state');
  note(d, id, 'Wait, use the other name.');
  const before = JSON.stringify(d.getTaskDetail(id));
  assert.equal(failure(() => says(d, id, { result: 'delivered', pr_url: PR, commit: SHA(1), rebased: false, tests: 'passed' }, h.id)).code, 'invalid_state');
  assert.equal(JSON.stringify(d.getTaskDetail(id)), before);
  assert.equal(failure(() => says(d, id, { result: 'refused', reason: 'x' }, 999)).code, 'not_found');
});

test('what a result must have', () => {
  const { d } = setup();
  const id = building(d);
  const h = handIn(d, id);
  const bad = (raw: Record<string, unknown>) => failure(() => d.handInResult(id, h.id, { runner_id: RUNNER, ...raw })).code;
  assert.equal(bad({}), 'invalid_input');
  assert.equal(bad({ result: 'fine' }), 'invalid_input');
  assert.equal(bad({ result: 'verified', commit: 'main', branch: 'b', tests: 'passed' }), 'invalid_input');
  assert.equal(bad({ result: 'verified', commit: SHA(1), branch: 'b', tests: 'yes' }), 'invalid_input');
  assert.equal(bad({ result: 'refused', reason: ' ' }), 'invalid_input');
  assert.equal(failure(() => d.handInResult(id, h.id, { runner_id: 'runner-other-1', result: 'refused', reason: 'x' })).code, 'invalid_state', 'a runner nobody knows');
  verified(d, id);
  assert.equal(bad({ result: 'delivered', pr_url: 'javascript:alert(1)', commit: SHA(1), rebased: false, tests: 'passed' }), 'invalid_input');
});

test('the owner writes while the runner checks: the agent reads it, and what it hands in then counts', () => {
  const { d } = setup();
  const id = building(d);
  handIn(d, id);
  const m = note(d, id, 'Use the other name.');
  assert.equal(keyOf(d, id), `msg:${m.id}`);
  assert.equal(d.getTaskDetail(id).hand_ins[0].next, 'over');
  d.claudeGetTask(id);
  assert.match(keyOf(d, id)!, /^build:/);
  runs(d, id);
  const h = handIn(d, id, 'With the other name.');
  assert.equal(keyOf(d, id), `verify:${h.id}`);
});

test('the owner writes while the builder fixes: it goes on fixing after it read that', () => {
  const { d } = setup();
  const id = building(d);
  const h = handIn(d, id);
  says(d, id, { result: 'refused', reason: 'The tests fail.' });
  const m = note(d, id, 'And use the other name.');
  assert.equal(keyOf(d, id), `msg:${m.id}`);
  d.claudeGetTask(id);
  assert.equal(keyOf(d, id), `fix:${h.id}`);
});

test('closing ends a hand-in, and a reopened task is built on', () => {
  const { d } = setup();
  const id = building(d);
  handIn(d, id);
  d.closeTask(id);
  assert.equal(d.getTaskDetail(id).hand_ins[0].next, 'over');
  assert.equal(keyOf(d, id), null);
  d.reopenTask(id);
  assert.match(keyOf(d, id)!, /^build:/);
});

test('a changed plan ends a hand-in: the new plan is built from its start', () => {
  const { d } = setup();
  const id = building(d);
  handIn(d, id);
  says(d, id, { result: 'refused', reason: 'x' });
  d.submitPlan(id, { plan: 'another plan', changes: 'It cannot work the old way.' });
  assert.equal(d.getTaskDetail(id).hand_ins[0].next, 'over');
  accept(d, id);
  assert.match(keyOf(d, id)!, /^start:/);
  runs(d, id);
  d.startImplementation(id);
  assert.match(keyOf(d, id)!, /^build:/);
});

test('"Me by hand": what was handed in goes to the owner, what is being fixed to their session', () => {
  const { d } = setup();
  const a = building(d);
  handIn(d, a);
  d.setExecution(a, { agent_profile: 'manual' });
  let t = d.getTaskDetail(a);
  assert.equal(t.task.status, 'needs_review');
  assert.equal(t.hand_ins[0].next, 'over');
  assert.match(t.hand_ins[0].undelivered!, /by hand/);

  const b = building(d, 'Another');
  handIn(d, b);
  says(d, b, { result: 'refused', reason: 'x' });
  d.setExecution(b, { agent_profile: 'manual' });
  t = d.getTaskDetail(b);
  assert.equal(t.task.status, 'in_progress');
  assert.equal(t.hand_ins[0].next, 'over');
  assert.deepEqual(d.actionable('demo').map((i) => i.task_id), [b]);
});

test('a session by hand never gets the steps that only the runner can do', () => {
  const { d, tick } = setup();
  const id = building(d);
  handIn(d, id);
  tick(600);
  assert.deepEqual(d.actionable('demo'), [], 'the runner is away: the task waits for it');
  d.runnerHello(helloOf());
  says(d, id, { result: 'refused', reason: 'x' });
  tick(600);
  assert.deepEqual(d.actionable('demo'), [], 'and so does what its builder has to fix');
});

test('a runner that cannot deliver any more is not handed steps it does not know', () => {
  const { d } = setup();
  const id = building(d);
  handIn(d, id);
  d.runnerHello(helloOf({ can: undefined }));
  assert.equal(keyOf(d, id), null);
});

test('closed on its way to GitHub, and opened again: it can be tried again', () => {
  const { d } = setup();
  const id = building(d);
  const h = handIn(d, id);
  verified(d, id);
  d.showNow(id);
  assert.equal(keyOf(d, id), `deliver:${h.id}`);
  d.closeTask(id);
  assert.equal(d.getTaskDetail(id).hand_ins[0].undelivered, null, 'nothing is missing while it is closed');
  d.reopenTask(id);
  const t = d.getTaskDetail(id);
  assert.deepEqual([t.task.status, keyOf(d, id)], ['needs_review', null]);
  assert.match(t.hand_ins[0].undelivered!, /closed before/);
  d.deliverAgain(id);
  assert.equal(keyOf(d, id), `deliver:${h.id}`);
});

test("what the runner made of a checked commit counts as checked", () => {
  const { d } = setup();
  const id = building(d);
  handIn(d, id);
  verified(d, id);
  says(d, id, { result: 'undelivered', reason: 'GitHub did not answer.', commit: SHA(9) });
  const t = d.getTaskDetail(id);
  assert.deepEqual([t.hand_ins[0].commit_sha, t.hand_ins[0].rebased, t.git!.commit_sha], [SHA(9), true, SHA(9)]);
});

test('what could not be delivered is with the owner, with the reason, and can be tried again', () => {
  const { d } = setup();
  const id = building(d);
  const h = handIn(d, id);
  verified(d, id);
  says(d, id, { result: 'undelivered', reason: 'gh is not signed in to GitHub.' });
  let t = d.getTaskDetail(id);
  assert.equal(t.task.status, 'needs_review');
  assert.equal(t.hand_ins[0].undelivered, 'gh is not signed in to GitHub.');
  assert.equal(t.hand_ins[0].next, 'over');
  assert.equal(keyOf(d, id), null);

  // A task that waits for this one does not start on work that is nowhere.
  const other = d.createTask({ project: 'demo', kind: 'feature', title: 'On top of it', body: '', released: true });
  d.claimTask(other.id);
  d.submitPlan(other.id, { plan: 'p' });
  d.setHold(other.id, { waits_for: [id] });
  accept(d, other.id);
  runs(d, other.id, { state: 'stopped' });
  d.markDone(id);
  assert.deepEqual(itemOf(d, other.id)!.undelivered_waits, [id]);

  d.deliverAgain(id);
  assert.equal(keyOf(d, id), `deliver:${h.id}`, 'also of a task that is done');
  assert.deepEqual(itemOf(d, other.id)!.undelivered_waits, [id]);
  says(d, id, { result: 'delivered', pr_url: PR, commit: SHA(1), rebased: false, tests: 'passed' });
  t = d.getTaskDetail(id);
  assert.equal(t.task.status, 'done');
  assert.equal(t.git!.pr_url, PR);
  assert.equal(t.hand_ins[0].undelivered, null);
  assert.deepEqual(t.progress.filter((p) => p.kind === 'review_summary').length, 1, 'the owner is not given it twice');
  assert.deepEqual(itemOf(d, other.id)!.undelivered_waits, []);
  assert.equal(failure(() => d.deliverAgain(id)).code, 'invalid_state');
});

test('the queue says of a task it has a worktree for that its work is still to be delivered', () => {
  const { d } = setup();
  const id = building(d);
  handIn(d, id);
  verified(d, id);
  says(d, id, { result: 'undelivered', reason: 'x' });
  d.markDone(id);
  const row = () => d.runnerQueue(RUNNER, [id]).tasks.find((x) => x.id === id)!;
  assert.equal(row().undelivered, true);
  d.deliverAgain(id);
  assert.equal(row().undelivered, true);
  says(d, id, { result: 'delivered', pr_url: PR, commit: SHA(1), rebased: false, tests: 'passed' });
  assert.equal(row().undelivered, false);
});

test('while a hand-in is open, nobody hands the task in past the check', () => {
  for (const next of ['verify', 'fix', 'deliver']) {
    const { d } = setup();
    const id = building(d);
    d.setAutoDone(id, true);
    handIn(d, id, 'First.', []);
    if (next === 'fix') says(d, id, { result: 'refused', reason: 'x' });
    if (next === 'deliver') verified(d, id);
    // No run of a runner is on record as going on: a session in a terminal, or a run that was cut.
    runs(d, id, { state: 'stopped' });
    const h = handIn(d, id, 'Past it.', []);
    assert.equal(status(d, id), 'in_progress', next);
    assert.equal(h.next, 'verify', next);
    assert.equal(h.number, 2, next);
  }
});

test('how the work is delivered is decided at the hand-in, not when it is checked', () => {
  const { d } = setup();
  const id = building(d);
  d.setAutoDone(id, true);
  const h = handIn(d, id, 'Done.', []);
  assert.equal(h.deliver, 'pr');
  // The runner does not serve the project any more, or says something else of it now.
  d.runnerHello(helloOf({ projects: [{ name: 'other', deliver: 'branch' }] }));
  verified(d, id);
  assert.equal(status(d, id), 'in_progress');
  assert.equal(d.getTaskDetail(id).hand_ins[0].next, 'deliver');
});

test('a hand-in of which nobody knows how it is delivered is not taken for delivered', () => {
  const { d } = setup();
  const id = building(d);
  d.setAutoDone(id, true);
  d.runnerHello(helloOf({ projects: [] }));
  const h = handIn(d, id, 'Done.', []);
  assert.equal(h.deliver, null);
  verified(d, id);
  const t = d.getTaskDetail(id);
  assert.equal(t.task.status, 'needs_review', 'not done');
  assert.match(t.hand_ins[0].undelivered!, /does not serve/);
});

test('a build with no commits is delivered without a pull request', () => {
  const { d } = setup();
  const id = building(d);
  d.setAutoDone(id, true);
  handIn(d, id, 'Moved the old files to the archive.', []);
  verified(d, id);
  says(d, id, { result: 'delivered', pr_url: null, commit: SHA(1), rebased: false, tests: 'none' });
  assert.equal(status(d, id), 'done');
  assert.equal(d.getTaskDetail(id).git?.pr_url ?? null, null);
});

// ---------- what agents are told ----------
test('an agent of a runner that delivers is told to commit and hand in, and nothing about pushing it', () => {
  for (const deliver of ['pr', 'branch']) {
    const { d } = setup({ projects: [{ name: 'demo', deliver }] });
    const id = building(d);
    const { prompt } = itemOf(d, id)!;
    assert.match(prompt, /call submit_for_review/);
    assert.doesNotMatch(prompt, /git push|gh pr create|pr_url|force-with-lease/);
    assert.match(prompt, /[Dd]o not push/);
    assert.equal(prompt.includes('opens the pull request'), deliver === 'pr');
    const shown = d.runnerPrompt(id);
    assert.equal(shown.text, prompt, 'the page shows the same text');
    assert.doesNotMatch(d.startImplementation(id), /pr_url/);
  }
});

test("an older runner's agent is told what it always was", () => {
  const { d } = setup({ can: undefined });
  const id = building(d);
  const { prompt } = itemOf(d, id)!;
  assert.match(prompt, /push the branch, and open a pull request against the default branch \(`gh pr create`\)/);
  assert.match(prompt, /git push --force-with-lease/);
  assert.match(d.startImplementation(id), /`pr_url` once they exist/);
});

test('the builder reads why its work came back, and the orchestrator what it takes over', () => {
  const { d } = setup();
  const id = building(d);
  handIn(d, id);
  says(d, id, { result: 'refused', reason: 'The tests fail (npm test, exit code 1).\n  not ok 3 - adds' });
  let { prompt } = itemOf(d, id)!;
  assert.match(prompt, /^Step: Your work came back\./m);
  assert.match(prompt, /not ok 3 - adds/);
  assert.match(prompt, /call submit_for_review/);
  assert.match(d.claudeGetTask(id).text, /not ok 3 - adds/, 'get_task has it too');
  for (let n = 0; n < 2; n++) {
    runs(d, id);
    handIn(d, id);
    says(d, id, { result: 'refused', reason: `Reason ${n}` });
  }
  ({ prompt } = itemOf(d, id)!);
  assert.match(prompt, /^Step: Finish this task yourself\./m);
  assert.match(prompt, /Reason 1/);
});

test('while the runner checks and delivers, there is nothing for an agent to do', () => {
  const { d } = setup();
  const id = building(d);
  handIn(d, id);
  assert.match(itemOf(d, id)!.next_step, /The runner has it now/);
  assert.equal(itemOf(d, id)!.prompt, '', 'no agent is started');
  assert.deepEqual(d.runnerPrompt(id), { text: null, reason: 'The runner checks what was handed in. It starts no agent for that.' });
  verified(d, id);
  assert.deepEqual(d.runnerPrompt(id), { text: null, reason: 'The runner pushes the work and opens the pull request. It starts no agent for that.' });
});
