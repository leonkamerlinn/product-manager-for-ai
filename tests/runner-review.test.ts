// The review of a finished build, on the Mac: a run of its own that reads and changes nothing, and
// what follows from what it says. The whole runner against a real Plan desk; GitHub is a stand-in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isolateGit, sh } from './support/git.ts';
import { back, inReview, kinds, passed, there, toBuild } from './support/review.ts';
import { starts, until } from './support/runner.ts';
import { world } from './support/world.ts';

isolateGit();

test('a build that passes: reviewed in a new session, that can read and run, and nothing more', async (t) => {
  const w = await world(t, { github: true, reviews: [passed] });
  await w.make().start();
  const id = await toBuild(w, 'Add the file');
  const d = await inReview(w, id);
  assert.deepEqual(kinds(w), ['work', 'work', 'review']);
  const [, build, review] = starts(w.record);
  const arg = (name: string) => review.args[review.args.indexOf(name) + 1];
  assert.notEqual(review.sessionId, build.sessionId);
  assert.equal(review.resumed, false);
  assert.equal(review.cwd, build.cwd);
  assert.deepEqual([arg('--model'), arg('--effort'), arg('--disallowedTools'), arg('--mcp-config')], ['opus', 'high', 'Edit,Write,NotebookEdit', '{"mcpServers":{}}']);
  assert.ok(review.args.includes('--strict-mcp-config'));
  assert.ok(!review.args.includes('--allowedTools'), 'none of the tools of Plan desk');
  assert.deepEqual(JSON.parse(arg('--json-schema')).required, ['ok', 'note', 'problems']);
  const { hooks } = JSON.parse(readFileSync(arg('--settings'), 'utf8'));
  assert.deepEqual(hooks.PreToolUse.map((h: { matcher: string }) => h.matcher), ['^Bash$'], 'the guard is there; there is no hand-in to check');
  const [h] = d.hand_ins;
  assert.deepEqual([h.mark, h.review!.verdict, h.review!.note, h.review!.profile, h.review!.model, h.review!.effort], ['reviewed', 'passed', 'Look at the empty list too.', 'claude', 'opus', 'high']);
  assert.equal(h.session_id, build.sessionId);
  assert.match(w.gh.opened()[0].body, /Reviewed by a second agent/);
  assert.doesNotMatch(w.gh.opened()[0].body, /empty list/, 'what the review said stays in Plan desk');
  assert.deepEqual((await w.projectRunner()).drivers.map((p) => p.ok), [true, true], 'no tool server is no broken account here');
  assert.deepEqual(w.problems(), []);
});

test('sent back once: the builder goes on in its session, and that is reviewed anew', async (t) => {
  const w = await world(t, { github: true, reviews: [back('The last row is missing.'), passed] });
  await w.make().start();
  const id = await toBuild(w, 'Export');
  const d = await inReview(w, id);
  assert.deepEqual(kinds(w), ['work', 'work', 'review', 'fix', 'review']);
  const s = starts(w.record);
  assert.equal(s[3].sessionId, s[1].sessionId);
  assert.ok(s[3].resumed);
  assert.match(s[3].args[1], /The last row is missing/);
  assert.notEqual(s[4].sessionId, s[2].sessionId);
  assert.deepEqual(d.hand_ins.map((h) => h.mark), [null, 'reviewed']);
  assert.equal(there(w, `pm/${id}-export`), d.hand_ins[1].commit_sha);
});

test('sent back twice: the reviewer finishes it in a new session, and nobody is told that it was checked', async (t) => {
  const w = await world(t, { github: true, reviews: [back('One.'), back('Two.')], orchestrator: { profile: 'claude2' } });
  await w.make().start();
  const id = await toBuild(w, 'Hard one');
  const d = await inReview(w, id);
  assert.deepEqual(kinds(w), ['work', 'work', 'review', 'fix', 'review', 'finish']);
  const s = starts(w.record);
  assert.deepEqual(s.map((r) => (r.configDir ? 2 : 1)), [1, 1, 2, 1, 2, 2]);
  assert.equal(new Set([s[1], s[2], s[4], s[5]].map((r) => r.sessionId)).size, 4);
  assert.ok(!s[5].args.includes('--disallowedTools'), 'this one may write');
  assert.equal(d.hand_ins.at(-1)!.mark, 'not_independent');
  assert.match(w.gh.opened()[0].body, /Not independently checked/);
});

test('what a reviewer changed all the same is put away, and what was handed in is delivered', async (t) => {
  const w = await world(t, { github: true, reviews: [{ ...passed, do: 'echo better > a.txt; git add a.txt; git commit -qm "my way"; echo more >> README.md; echo new > new.txt; git switch -qc elsewhere' }] });
  await w.make().start();
  const id = await toBuild(w, 'Hands off');
  const d = await inReview(w, id);
  const { commit_sha } = d.hand_ins[0];
  const tree = w.worktree(id);
  assert.equal(there(w, `pm/${id}-hands-off`), commit_sha);
  assert.deepEqual([sh(tree, 'rev-parse', 'HEAD'), sh(tree, 'symbolic-ref', '--short', 'HEAD'), sh(tree, 'status', '--porcelain')], [commit_sha, `pm/${id}-hands-off`, '']);
  const [kept] = sh(w.repo, 'for-each-ref', '--format=%(refname)', 'refs/plandesk/review').split('\n');
  assert.equal(sh(w.repo, 'show', `${kept}:a.txt`), 'better');
  assert.equal(sh(w.repo, 'show', `${kept}:new.txt`), 'new');
  const told = await until(async () => (await w.detail(id)).progress.find((p) => p.kind === 'task_note'), 'a word on the task');
  assert.ok(told.text.includes(kept), told.text);
});

test('no verdict three times: the owner has it, with the reason', async (t) => {
  const w = await world(t, { github: true, reviews: [{}, { verdict: { ok: false, note: '', problems: [] } }, {}] });
  await w.make().start();
  const id = await toBuild(w, 'No answer');
  const d = await inReview(w, id);
  assert.deepEqual(kinds(w), ['work', 'work', 'review', 'review', 'review']);
  assert.equal(d.hand_ins[0].mark, 'not_reviewed');
  assert.match(d.hand_ins[0].mark_reason!, /three times[\s\S]*verdict/);
  assert.equal(there(w, `pm/${id}-no-answer`), d.hand_ins[0].commit_sha, 'it is delivered all the same');
  assert.deepEqual(w.problems(), [], 'the task says it');
});

test('the reviewer at its limit, or signed out: the other account reviews', async (t) => {
  for (const mode of ['limit', 'auth']) {
    const w = await world(t, { github: true, reviews: [passed], orchestrator: { profile: 'claude2' } });
    const runner = w.make({ driverEnv: { FAKE_CLAUDE: JSON.stringify({ server: w.base, record: w.record, reviews: join(w.bin, 'reviews.json'), byConfigDir: { '': 'work', [join(w.bin, 'profile2')]: mode } }) } });
    await runner.start();
    const id = await toBuild(w, 'Taken over');
    const d = await inReview(w, id);
    assert.equal(d.hand_ins[0].review!.profile, 'claude', mode);
    assert.deepEqual(kinds(w), ['work', 'work', 'review', 'review'], mode);
    assert.equal(d.hand_ins.length, 1);
  }
});
