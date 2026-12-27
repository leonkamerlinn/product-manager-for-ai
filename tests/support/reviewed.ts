// Tasks whose builds were handed in and reviewed, one for each way it can go, for pages to show.
import type { Domain } from '../../server/domain/tasks.ts';
import type { HandInResult, ReviewProblem } from '../../server/domain/types.ts';
import { again, building, handIn, helloOf, passes, PROBLEM, REVIEWS, runs, says, sendsBack, SHA, verified } from './domain.ts';

const LONG: ReviewProblem = {
  file: 'src/checkout/deliveries/estimates/workingDaysBetweenOrderAndDelivery.ts',
  line: 118,
  what: 'A public holiday counts as a working day, so an order from 24 December promises the 25th.\n\n`addDays(order.date, 1)` is used where `nextWorkingDay` is there for it.',
  fix: 'Use `nextWorkingDay` from `src/calendar.ts`, and add a test for an order on the day before a holiday.',
};

export function reviewedTasks(d: Domain, project: string) {
  d.runnerHello(helloOf({ ...REVIEWS, projects: [{ name: project, deliver: 'pr' }], drivers: ['claude', 'claude2'].map((name) => ({ name, ok: true, detail: '2.1.341' })) }));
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
  return { passed, finished, waiting, kept, reviewing };
}
