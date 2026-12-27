// What the task page says of the builds an agent handed in: made from what the server really keeps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Domain } from '../server/domain/tasks.ts';
import { statusInfo } from '../web/src/status.ts';
import { partText, reviewValue, reviewWord, rounds, timelineOf, toReviewChoice } from '../web/src/handIns.ts';
import { again, building, handIn, helloOf, note, passes, PROBLEM, REVIEWS, runs, says, sendsBack, setup, SHA, verified } from './support/domain.ts';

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
