// Tasks whose builds were handed in and reviewed, one for each way it can go, for pages to show.
import type { Domain } from '../../server/domain/tasks.ts';
import type { HandInResult, ReviewProblem } from '../../server/domain/types.ts';
import { accept, again, building, handIn, helloOf, keyOf, passes, PROBLEM, REVIEWS, RUNNER, runs, says, sendsBack, SHA, verified } from './domain.ts';

const LONG: ReviewProblem = {
  file: 'src/checkout/deliveries/estimates/workingDaysBetweenOrderAndDelivery.ts',
  line: 118,
  what: 'A public holiday counts as a working day, so an order from 24 December promises the 25th.\n\n`addDays(order.date, 1)` is used where `nextWorkingDay` is there for it.',
  fix: 'Use `nextWorkingDay` from `src/calendar.ts`, and add a test for an order on the day before a holiday.',
};

export function reviewedTasks(d: Domain, project: string) {
  d.runnerHello(helloOf({ ...REVIEWS, antigravity: { model: 'gemini-4-carbon-high', models: ['gemini-4-carbon-high', 'gemini-4-neon-low', 'claude-sonnet-5-5-low'] }, projects: [{ name: project, deliver: 'pr' }], drivers: ['claude', 'claude2'].map((name) => ({ name, ok: true, detail: '2.1.341' })) }));
  const delivered = (id: number, n: number, rebased = false): HandInResult => ({ result: 'delivered', pr_url: `https://github.com/someone/${project}/pull/${id}`, commit: SHA(n), rebased, tests: 'passed' });
  const begin = (title: string) => {
    const id = building(d, title, 'the plan', project);
    handIn(d, id);
    return id;
  };

  const passed = begin('Show the delivery date under the total');
  verified(d, passed);
  sendsBack(d, passed, 1, [PROBLEM, LONG]);
  again(d, passed, 2);
  passes(d, passed, 2, 'An order without an address shows no date at all. That is what the plan says, but look at it once.');
  says(d, passed, delivered(passed, 3, true));

  const finished = begin('Send a mail when an order leaves the house');
  verified(d, finished);
  sendsBack(d, finished, 1);
  again(d, finished, 2);
  sendsBack(d, finished, 2, [LONG]);
  again(d, finished, 3);
  says(d, finished, delivered(finished, 3));

  const waiting = begin('Sort the list of customers by name');
  says(d, waiting, { result: 'refused', reason: 'npm test failed:\n\n    not ok 14 - an empty list stays empty\n      expected 0, got 1' });
  again(d, waiting, 2);
  runs(d, waiting, { state: 'waiting', agent_profile: null, session_id: null, attempts: 0, detail: 'Every profile has reached its usage limit. claude is ready again at 16:30.' });

  for (const id of [passed, finished]) runs(d, id, { state: 'stopped', session_id: null });

  const kept = begin('Remember the last search');
  verified(d, kept);
  passes(d, kept);
  says(d, kept, { result: 'undelivered', reason: 'GitHub did not take the branch: the repository is archived, so nothing can be pushed to it.' });
  runs(d, kept, { state: 'stopped', session_id: null });

  const reviewing = begin('Say why a card was refused');
  verified(d, reviewing);
  runs(d, reviewing, { agent_profile: 'claude2' });

  // Antigravity is to build these.
  const plan = (title: string) => {
    const { id } = d.createTask({ project, kind: 'feature', title, body: 'As the other two do it.', released: true });
    runs(d, id);
    d.claimTask(id);
    d.submitPlan(id, { plan: 'One more column in `src/orders/list.ts`, and a test for it.', buildWith: 'antigravity', buildWithWhy: 'It is one more column in a list that has three of them already, with a test for each to go by.' });
    runs(d, id, { state: 'stopped', session_id: null });
    return id;
  };
  const suggested = plan('Show the order number in the list');
  const limited = plan('Show the weight in the list');
  accept(d, limited);
  runs(d, limited, { item_key: keyOf(d, limited), state: 'waiting', agent_profile: 'antigravity', session_id: null, attempts: 0, detail: 'Antigravity has reached its usage limit. It goes on by itself when that is over: 30 December, 08:15 UTC.' });
  const gaveUp = plan('Show the country in the list');
  accept(d, gaveUp);
  const { key } = d.beginBuild(gaveUp, { runner_id: RUNNER, key: keyOf(d, gaveUp), branch: `pm/${gaveUp}-country`, worktree_path: `/w/task-${gaveUp}` });
  runs(d, gaveUp, { item_key: key, agent_profile: 'antigravity', session_id: 'agy-1' });
  d.built(gaveUp, { runner_id: RUNNER, key, session_id: 'agy-1', result: 'stuck', reason: 'The names of the countries come from a package that is not installed here (`i18n-iso-countries`), and I have no network to install it. The column and its test are there and expect it.' });
  runs(d, gaveUp, { item_key: keyOf(d, gaveUp), agent_profile: 'claude2' });
  return { passed, finished, waiting, kept, reviewing, suggested, limited, gaveUp };
}
