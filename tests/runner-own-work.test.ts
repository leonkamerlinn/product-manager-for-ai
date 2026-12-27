// What is in a task's copy and no agent's work: files that a project's tests leave behind, a rebase
// that the owner is in the middle of, and the commit that the runner itself made of a checked one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isolateGit, pushFromElsewhere, sh } from './support/git.ts';
import { inReview, kinds, passed, there, toBuild, type World } from './support/review.ts';
import { until } from './support/runner.ts';
import { world } from './support/world.ts';

isolateGit();

/** GitHub is away from the moment the review is told, and whatever `also` does happens then too. */
function awayAfterReview(w: World, also: () => void = () => {}): void {
  const { handInResult } = w.client;
  let first = true;
  w.client.handInResult = async (taskId, handInId, body) => {
    if (body.result === 'reviewed' && first) {
      first = false;
      also();
      w.gh.offline(true);
    }
    return handInResult(taskId, handInId, body);
  };
}

for (const [what, command, ignoreSettings] of [
  ['a new file, other each time', 'date +%s%N > report.txt', false],
  ['a changed file', 'date +%s%N >> README.md', false],
  ['a new file, when the runner itself runs them', 'date +%s%N > report.txt', true],
] as const) {
  test(`what the tests leave behind is not the agent's to commit: ${what}`, async (t) => {
    const w = await world(t, { github: true, reviews: [passed], spec: { ignoreSettings }, repo: { test_command: command } });
    await w.make().start();
    const id = await toBuild(w, 'Leaves');
    const d = await inReview(w, id);
    assert.deepEqual(kinds(w), ['work', 'work', 'review'], 'nobody was sent back for it');
    const [h] = d.hand_ins;
    assert.deepEqual([d.hand_ins.length, h.tests, h.mark, h.undelivered], [1, 'passed', 'reviewed', null]);
    assert.equal(there(w, `pm/${id}-leaves`), h.commit_sha);
    assert.equal(sh(w.worktree(id), 'status', '--porcelain'), '');
    assert.ok(sh(w.repo, 'for-each-ref', '--format=%(refname)', 'refs/plandesk/tests'), 'it is kept, and in nobody\'s way');
    assert.deepEqual(d.progress.filter((p) => /changed while/.test(p.text)), [], 'the review is not said to have changed it');
  });
}

test('"Try again" in the middle of the owner\'s own rebase leaves it as it is, and says so', async (t) => {
  const w = await world(t, { github: true, reviews: [passed] });
  awayAfterReview(w);
  await w.make().start();
  const id = await toBuild(w, 'Mine');
  await inReview(w, id);
  w.gh.offline(false);
  const tree = w.worktree(id);
  const file = `task-${id}.txt`;
  pushFromElsewhere(w.remote, 'main', file);
  sh(tree, 'fetch', '-q', 'origin');
  assert.throws(() => sh(tree, 'rebase', '-q', 'origin/main'));
  writeFileSync(join(tree, file), "the owner's hour\n");
  sh(tree, 'add', '.');
  const again = async () => {
    assert.equal((await w.api('POST', `/api/tasks/${id}/deliver-again`, {})).status, 200);
    return until(async () => ((h) => (h.next === 'over' ? h : null))((await w.detail(id)).hand_ins.at(-1)!), 'the step to end');
  };
  assert.match((await again()).undelivered!, /rebase.*not finished[\s\S]*git rebase --continue/);
  assert.equal(readFileSync(join(tree, file), 'utf8'), "the owner's hour\n");
  assert.equal(existsSync(resolve(tree, sh(tree, 'rev-parse', '--git-path', 'rebase-merge'))), true, 'and still open');
  // Finished: now it goes.
  sh(tree, '-c', 'core.editor=true', 'rebase', '--continue');
  const h = await again();
  assert.equal(h.undelivered, null);
  assert.equal(there(w, `pm/${id}-mine`), sh(tree, 'rev-parse', 'HEAD'));
});

test("the runner's own rebase is no change after the review, also when GitHub was away", async (t) => {
  const w = await world(t, { github: true, reviews: [passed], repo: { test_command: 'test -f README.md' } });
  awayAfterReview(w, () => pushFromElsewhere(w.remote, 'main', 'elsewhere.txt'));
  await w.make().start();
  const id = await toBuild(w, 'Behind');
  const d = await inReview(w, id);
  const head = sh(w.worktree(id), 'rev-parse', 'HEAD');
  assert.ok(d.hand_ins[0].undelivered);
  assert.deepEqual([d.hand_ins[0].commit_sha, d.hand_ins[0].rebased], [head, true]);
  w.gh.offline(false);
  await w.api('POST', `/api/tasks/${id}/deliver-again`, {});
  const [h] = await until(async () => ((all) => (all[0].undelivered === null && all[0].next === 'over' ? all : null))((await w.detail(id)).hand_ins), 'delivery');
  assert.deepEqual([h.mark, h.commit_sha], ['reviewed', head]);
  assert.match(w.gh.opened()[0].body, /Reviewed by a second agent/);
  assert.equal(kinds(w).filter((k) => k === 'review').length, 1);
});
