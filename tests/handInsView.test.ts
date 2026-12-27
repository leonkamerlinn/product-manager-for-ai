// What the task page says of the builds an agent handed in: made from what the server really keeps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Domain } from '../server/domain/tasks.ts';
import { statusInfo } from '../web/src/status.ts';
import { buildChoices, claudeCould, suggestion } from '../web/src/builders.ts';
import { earlierOf, partText, reviewValue, reviewWord, rounds, timelineOf, toReviewChoice } from '../web/src/handIns.ts';
import { accept, again, building, handIn, helloOf, keyOf, note, passes, PROBLEM, REVIEWS, RUNNER, runs, says, sendsBack, setup, SHA, verified } from './support/domain.ts';

const PR = 'https://github.com/o/r/pull/7';
const delivered = (d: Domain, id: number, n = 1, more: object = {}) => says(d, id, { result: 'delivered', pr_url: PR, commit: SHA(n), rebased: false, tests: 'passed', ...more });
const lines = (d: Domain, id: number) => timelineOf(d.getTaskDetail(id)).map((r) => [r.what, r.who, r.said].filter(Boolean).join(' | '));

function build() {
  const s = setup();
  s.d.runnerHello(helloOf(REVIEWS));
  const id = building(s.d);
  return { ...s, id };
}

test('built, sent back, fixed, passed: a line for each', () => {
  const { d, id } = build();
  assert.deepEqual(lines(d, id), []);
  handIn(d, id);
  assert.deepEqual(lines(d, id), ['Built by | claude | being checked']);
  verified(d, id);
  assert.deepEqual(lines(d, id), ['Built by | claude | tests passed', 'Review 1 | Claude, opus | waits its turn']);
  runs(d, id, { agent_profile: 'claude2' });
  assert.deepEqual(lines(d, id).at(-1), 'Review 1 | claude2, opus | now');
  sendsBack(d, id, 1, [PROBLEM, PROBLEM]);
  assert.deepEqual(lines(d, id), ['Built by | claude | tests passed', 'Review 1 | claude, opus | sent back: 2 problems', 'Being fixed by | claude | waits its turn']);
  assert.deepEqual(timelineOf(d.getTaskDetail(id))[1].problems, [PROBLEM, PROBLEM]);
  again(d, id, 2, 'session-1', 'none');
  passes(d, id, 2, 'Look at the empty file too.');
  assert.deepEqual(lines(d, id), [
    'Built by | claude | tests passed',
    'Review 1 | claude, opus | sent back: 2 problems',
    'Fixed by | claude | no tests to run',
    'Review 2 | claude, opus | passed',
    'On its way to GitHub',
  ]);
  delivered(d, id, 3, { rebased: true });
  assert.deepEqual(lines(d, id).slice(-2), ['Review 2 | claude, opus | passed, brought up to date since, tests passed again', 'Ready for you to test']);
  const word = reviewWord(d.getTaskDetail(id))!;
  assert.deepEqual([word.title, word.tone, word.text, word.problems], ['Reviewed by claude, opus', 'ok', 'Look at the empty file too.', []]);
});

test('sent back twice: Claude finishes it, and the page says that nobody else looked', () => {
  const { d, id } = build();
  handIn(d, id);
  verified(d, id);
  sendsBack(d, id);
  again(d, id, 2);
  sendsBack(d, id, 2, [{ ...PROBLEM, what: 'Still there.' }]);
  assert.equal(lines(d, id).at(-1), 'Being finished by | Claude, opus | waits its turn');
  runs(d, id, { agent_profile: 'claude2' });
  assert.equal(lines(d, id).at(-1), 'Being finished by | claude2, opus | now');
  again(d, id, 3);
  delivered(d, id, 3);
  assert.deepEqual(lines(d, id).slice(-3), ['Finished by | claude | tests passed', 'Not independently checked | Claude finished this itself', 'Ready for you to test']);
  const word = reviewWord(d.getTaskDetail(id))!;
  assert.equal(word.title, 'Not independently checked: Claude finished this itself');
  assert.equal(word.tone, 'you');
  assert.deepEqual(word.problems.map((p) => p.what), ['Still there.'], 'what was left at the second review');
});

test('refused, not reviewed, not pushed: each with its reason', () => {
  const { d, id } = build();
  handIn(d, id);
  says(d, id, { result: 'refused', reason: 'Two tests fail.' });
  const [row] = timelineOf(d.getTaskDetail(id));
  assert.deepEqual([row.said, row.text, row.tone], ['sent back by the runner', 'Two tests fail.', 'back']);
  assert.equal(reviewWord(d.getTaskDetail(id)), null, 'while it is worked on there is no word yet');
  again(d, id, 2);
  d.showNow(id);
  says(d, id, { result: 'undelivered', reason: 'GitHub did not answer.' });
  const rows = timelineOf(d.getTaskDetail(id));
  assert.deepEqual(rows.slice(1).map((r) => [r.what, r.text]), [
    ['Fixed by', ''],
    ['Not reviewed', 'You had it shown to you before it was reviewed.'],
    ['Not on GitHub', 'GitHub did not answer.'],
    ['Ready for you to test', ''],
  ]);
  assert.equal(rows.at(-2)!.again, true);
  assert.deepEqual([reviewWord(d.getTaskDetail(id))!.title, reviewWord(d.getTaskDetail(id))!.text], ['Not reviewed', 'You had it shown to you before it was reviewed.']);
});

test('a review that passed and a conflict after it are two lines', () => {
  const { d, id } = build();
  handIn(d, id);
  verified(d, id);
  passes(d, id);
  says(d, id, { result: 'conflict', reason: 'src/export.ts was changed there too.' });
  assert.deepEqual(lines(d, id), ['Built by | claude | tests passed', 'Review 1 | claude, opus | passed', 'Runner | could not bring it up to date', 'Being fixed by | claude | waits its turn']);
});

test('what a review waits for is said, and a new plan begins new rounds', () => {
  const { d, id } = build();
  handIn(d, id);
  verified(d, id);
  runs(d, id, { state: 'waiting', agent_profile: null, session_id: null, attempts: 0, detail: 'Every profile has reached its usage limit until 16:30.' });
  const row = timelineOf(d.getTaskDetail(id)).at(-1)!;
  assert.deepEqual([row.said, row.text], ['waits', 'Every profile has reached its usage limit until 16:30.']);
  note(d, id, 'Another thing.');
  assert.deepEqual(lines(d, id), ['Built by | claude | tests passed'], 'the owner wrote: that review is off');
  const hand_ins = d.getTaskDetail(id).hand_ins;
  assert.deepEqual(rounds([...hand_ins, { ...hand_ins[0], id: 99, revision_id: 77 }]).map((r) => r.length), [1, 1]);
  assert.deepEqual(rounds([]), []);
});

test('the lists say which part of the work it is', () => {
  const { d, id } = build();
  const part = () => {
    const t = d.listTasks('demo').find((x) => x.id === id)!;
    return statusInfo(t.status, true, false, false, t.part).label;
  };
  assert.equal(part(), 'Building');
  handIn(d, id);
  assert.equal(part(), 'Being checked');
  verified(d, id);
  assert.equal(part(), 'In review');
  assert.match(partText(d.getTaskDetail(id))!, /^The build is finished\. Claude reviews it before it comes to you\.$/);
  sendsBack(d, id);
  assert.equal(part(), 'Being fixed');
  assert.match(partText(d.getTaskDetail(id))!, /The review sent the build back/);
  again(d, id, 2);
  sendsBack(d, id, 2);
  assert.equal(part(), 'Being finished');
  again(d, id, 3);
  assert.equal(part(), 'Going to GitHub');
  delivered(d, id, 3);
  assert.equal(part(), 'Needs review', 'without the steps, which the list knows');
  assert.equal(partText(d.getTaskDetail(id)), null);
  assert.equal(statusInfo('in_progress', true).label, 'In progress', 'where the part is not known');
});

test('the choice of a review, as one list', () => {
  for (const v of ['', 'on', 'off', 'claude', 'claude2']) assert.equal(reviewValue(toReviewChoice(v)), v);
  assert.deepEqual(toReviewChoice('claude2'), { on: true, profile: 'claude2' });
  assert.deepEqual(toReviewChoice('off'), { on: false, profile: null });
  assert.equal(reviewValue({ on: null, profile: 'claude' }), 'claude');
});

test('without its runner, a build says that it waits for it, at every step', () => {
  const { d, id } = build();
  const said = () => timelineOf(d.getTaskDetail(id), false).at(-1)!.said;
  const WAITS = 'waits for the runner on your Mac';
  handIn(d, id);
  assert.equal(said(), WAITS);
  verified(d, id);
  runs(d, id, { state: 'waiting', agent_profile: null, session_id: null, attempts: 0, detail: 'Every profile has reached its usage limit until 16:30.' });
  assert.equal(said(), WAITS, 'what it said before it went is out of date');
  assert.equal(timelineOf(d.getTaskDetail(id), false).at(-1)!.text, '');
  passes(d, id);
  assert.equal(said(), WAITS);
  delivered(d, id);
  assert.equal(said(), '', 'over is over');
});

const AGY = { model: 'gemini-4-neon-low', models: ['gemini-4-neon-low', 'gemini-4-neon-high'] };

/** A task whose plan was accepted, on a runner that lets Antigravity build. `off`: that one does not. */
function forAntigravity(o: { off?: boolean; plan?: boolean } = {}) {
  const s = setup();
  const runner = s.d.runnerHello(helloOf({ ...REVIEWS, antigravity: o.off ? null : AGY }));
  const task = s.d.createTask({ project: 'demo', kind: 'feature', title: 'Sort by date', body: 'x', released: true });
  runs(s.d, task.id);
  s.d.claimTask(task.id);
  s.d.submitPlan(task.id, { plan: 'the plan', ...(o.plan && { buildWith: 'antigravity', buildWithWhy: 'It is one more column, as there are three already.' }) });
  return { ...s, id: task.id, runner };
}
const step = (d: Domain, id: number) => keyOf(d, id)!;
const wait = (d: Domain, id: number, detail: string) => runs(d, id, { item_key: step(d, id), state: 'waiting', agent_profile: 'antigravity', session_id: null, attempts: 0, detail });

test('who builds can be chosen only where there is a choice, or one was made', () => {
  const { d, id, runner } = forAntigravity({ plan: true });
  assert.deepEqual(buildChoices(d.getTaskDetail(id), null), null, 'no runner');
  assert.deepEqual(buildChoices(d.getTaskDetail(id), { ...runner, antigravity: null }), null, 'it is off');
  const of = () => buildChoices(d.getTaskDetail(id), runner)!;
  assert.deepEqual(of(), {
    who: [['', 'As the plan says (Antigravity)'], ['claude', 'Claude'], ['antigravity', 'Antigravity']],
    models: [['', 'Default (gemini-4-neon-low)'], ['gemini-4-neon-low', 'gemini-4-neon-low'], ['gemini-4-neon-high', 'gemini-4-neon-high']],
  });
  d.setBuilder(id, { builder: 'claude', model: null });
  assert.equal(of().models, null, "Claude's model is chosen beside it");
  d.setBuilder(id, { builder: 'antigravity', model: 'an-older-one' });
  assert.deepEqual(of().models!.at(-1), ['an-older-one', 'an-older-one'], 'what is set can be seen, also when it is not offered any more');
  const off = buildChoices(d.getTaskDetail(id), { ...runner, antigravity: null })!;
  assert.deepEqual([off.who[2], off.models!.map((m) => m[0])], [['antigravity', 'Antigravity (off on your Mac)'], ['', 'an-older-one']]);
  d.setExecution(id, { agent_profile: 'manual', model: null, effort_level: null });
  assert.equal(buildChoices(d.getTaskDetail(id), runner), null, 'you do it by hand');
  const plain = forAntigravity();
  assert.equal(buildChoices(plain.d.getTaskDetail(plain.id), plain.runner)!.who[0][1], 'As the plan says (Claude)');
});

test("the plan's suggestion stands above Accept, with its reason and with what you chose instead", () => {
  const { d, id, runner } = forAntigravity({ plan: true });
  const why = 'It is one more column, as there are three already.';
  assert.deepEqual(suggestion(d.getTaskDetail(id), runner), { title: 'Antigravity will build this', why });
  d.setBuilder(id, { builder: 'claude', model: null });
  assert.deepEqual(suggestion(d.getTaskDetail(id), runner), { title: 'Claude will build this. The plan suggests Antigravity', why });
  accept(d, id);
  assert.equal(suggestion(d.getTaskDetail(id), runner), null, 'only while you decide');
  const off = forAntigravity({ plan: true, off: true });
  assert.equal(suggestion(off.d.getTaskDetail(off.id), off.runner), null, 'nobody can choose it');
  const plain = forAntigravity();
  assert.equal(suggestion(plain.d.getTaskDetail(plain.id), plain.runner), null);
});

test('what Antigravity waits for, and that Claude could build it instead', () => {
  const { d, id } = forAntigravity({ plan: true });
  assert.equal(claudeCould(d.getTaskDetail(id)), false, 'no plan yet');
  accept(d, id);
  assert.equal(claudeCould(d.getTaskDetail(id)), false, 'it is about to start');
  wait(d, id, 'Antigravity has reached its usage limit.');
  assert.equal(claudeCould(d.getTaskDetail(id)), true);
  runs(d, id, { item_key: step(d, id), agent_profile: 'antigravity' });
  assert.equal(claudeCould(d.getTaskDetail(id)), false, 'it works');
  wait(d, id, 'Antigravity has reached its usage limit.');
  d.setBuilder(id, { builder: 'claude', model: null });
  assert.equal(claudeCould(d.getTaskDetail(id)), false, 'Claude does');
});

test('built by Antigravity: the page calls it by its name, and says when it could not finish', () => {
  const { d, id } = forAntigravity({ plan: true });
  accept(d, id);
  const begin = () => {
    const now = d.beginBuild(id, { runner_id: RUNNER, key: step(d, id), branch: `pm/${id}`, worktree_path: '/w/1' }).key;
    runs(d, id, { item_key: now, agent_profile: 'antigravity', session_id: 'agy-1' });
    return now;
  };
  let now = begin();
  assert.equal(partText(d.getTaskDetail(id)), 'Antigravity is building the accepted plan.');
  d.built(id, { runner_id: RUNNER, key: now, session_id: 'agy-1', result: 'done', summary: 'Built.', test_steps: [], branch: `pm/${id}`, commit: SHA(1) });
  verified(d, id);
  sendsBack(d, id);
  assert.deepEqual(lines(d, id), ['Built by | Antigravity | tests passed', 'Review 1 | claude, opus | sent back: 1 problem', 'Being fixed by | Antigravity | waits its turn']);
  now = begin();
  d.built(id, { runner_id: RUNNER, key: now, session_id: 'agy-1', result: 'stuck', reason: 'The plan needs a package that is not there.' });
  const rows = timelineOf(d.getTaskDetail(id));
  assert.deepEqual(rows.slice(-2).map((r) => [r.what, r.who, r.said, r.text, r.tone]), [
    ['Fixed by', 'Antigravity', 'could not finish it', 'The plan needs a package that is not there.', 'back'],
    ['Being finished by', 'Claude, opus', 'waits its turn', '', 'now'],
  ]);
  assert.equal(partText(d.getTaskDetail(id)), 'Antigravity could not finish it. Claude finishes it itself.');
});

test('the owner took it from Antigravity, or it has a conflict: the fix is not called its', () => {
  for (const how of ['taken', 'conflict'] as const) {
    const { d, id } = forAntigravity({ plan: true });
    accept(d, id);
    const now = d.beginBuild(id, { runner_id: RUNNER, key: step(d, id), branch: `pm/${id}`, worktree_path: '/w/1' }).key;
    runs(d, id, { item_key: now, agent_profile: 'antigravity', session_id: 'agy-1' });
    d.built(id, { runner_id: RUNNER, key: now, session_id: 'agy-1', result: 'done', summary: 'Built.', test_steps: [], branch: `pm/${id}`, commit: SHA(1) });
    if (how === 'conflict') says(d, id, { result: 'conflict', reason: 'src/list.ts was changed there too.' });
    else {
      verified(d, id);
      sendsBack(d, id);
      d.setBuilder(id, { builder: 'claude', model: null });
    }
    assert.equal(lines(d, id).at(-1), 'Being fixed by | Claude | waits its turn', how);
  }
});

test('the builds of earlier plans keep all of their lines, and nothing to press', () => {
  const { d, id } = build();
  handIn(d, id);
  verified(d, id);
  passes(d, id);
  says(d, id, { result: 'undelivered', reason: 'GitHub did not answer.' });
  d.addComment(id, 'Another way, please.');
  d.sendMessage(id, 'review_changes', d.previewMessage(id, 'review_changes').hash);
  d.claudeGetTask(id);
  d.submitPlan(id, { plan: 'new', changes: 'c' });
  accept(d, id);
  runs(d, id);
  d.startImplementation(id, { branch: `pm/${id}`, worktree_path: `/w/${id}` });
  handIn(d, id);
  const was = () => earlierOf(d.getTaskDetail(id)).map((r) => [r.what, !!r.again]);
  const all = [['Built by', false], ['Review 1', false], ['Not on GitHub', false]];
  assert.deepEqual(was(), all, 'while the next one is checked');
  verified(d, id, 2);
  passes(d, id, 2);
  delivered(d, id, 2);
  assert.deepEqual(was(), all, 'when the owner has it');
  d.markDone(id);
  assert.deepEqual(was(), all, 'when it is done');
});
