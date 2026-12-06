// The home page: every task that needs you, from every project.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askOf, elsewhereLine, inboxGroups, inboxHeading } from '../web/src/inbox.ts';

const task = (id: number, project: string, priority: 'high' | 'normal' | 'low' = 'normal') => ({ id, project, priority });

test('tasks are grouped by project, high priority first and then newest', () => {
  const groups = inboxGroups([task(1, 'shop'), task(2, 'blog'), task(3, 'shop', 'high'), task(4, 'shop'), task(5, 'blog', 'low')]);
  assert.deepEqual(
    groups.map((g) => [g.project, g.tasks.map((t) => t.id)]),
    [
      ['shop', [3, 4, 1]],
      ['blog', [2, 5]],
    ],
  );
});

test('the project with the most urgent task comes first, then by name', () => {
  const names = (ts: ReturnType<typeof task>[]) => inboxGroups(ts).map((g) => g.project);
  assert.deepEqual(names([task(1, 'zeta'), task(2, 'alpha'), task(3, 'mid')]), ['alpha', 'mid', 'zeta']);
  assert.deepEqual(names([task(1, 'alpha', 'low'), task(2, 'zeta'), task(3, 'mid', 'high')]), ['mid', 'zeta', 'alpha']);
  assert.deepEqual(inboxGroups([]), []);
});

test('the heading counts the tasks', () => {
  assert.equal(inboxHeading(0), 'Nothing needs you');
  assert.equal(inboxHeading(1), '1 task needs you');
  assert.equal(inboxHeading(4), '4 tasks need you');
});

test('each row says what the task wants from you', () => {
  const t = { status: 'waiting_for_me' as const, revision_count: 1, test_step_count: 0 };
  assert.equal(askOf(t), 'Read the plan');
  assert.equal(askOf({ ...t, revision_count: 3 }), 'Read plan revision 3');
  assert.equal(askOf({ status: 'needs_review', revision_count: 1, test_step_count: 0 }), 'Review the work');
  assert.equal(askOf({ status: 'needs_review', revision_count: 1, test_step_count: 1 }), 'Test 1 step');
  assert.equal(askOf({ status: 'needs_review', revision_count: 0, test_step_count: 4 }), 'Test 4 steps');
});

test('after a reply, the task page says when other projects need you', () => {
  const projects = [
    { name: 'shop', needs_you: 2 },
    { name: 'blog', needs_you: 1 },
    { name: 'docs', needs_you: 0 },
  ];
  assert.equal(elsewhereLine('docs', projects), '3 tasks need you in other projects');
  assert.equal(elsewhereLine('shop', projects), '1 task needs you in blog');
  assert.equal(elsewhereLine('blog', projects), '2 tasks need you in shop');
  assert.equal(elsewhereLine('shop', [{ name: 'shop', needs_you: 5 }]), null, 'this project does not count');
  assert.equal(elsewhereLine('shop', null), null, 'not known yet');
});
