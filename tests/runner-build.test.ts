// Builds by Antigravity, on the Mac: the whole runner against a real Plan desk, with stand-ins for
// `agy`, `claude` and GitHub. What the runner does for an agent that can only change files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ServerError } from '../runner/client.ts';
import { isolateGit, sh, tmp } from './support/git.ts';
import { back, inReview, kinds, passed, there, type World } from './support/review.ts';
import { alive, starts, until } from './support/runner.ts';
import { world, type WorldOptions } from './support/world.ts';

isolateGit();

const says = (summary = 'Add the file') => ({ outcome: 'done', summary, test_steps: [{ action: 'Open b.txt', expected: 'It says new' }], why: '' });
const builds = (more = '', summary?: string) => ({ do: `echo new >> b.txt; ${more}`, answer: says(summary) });
const stuck = { answer: { outcome: 'stuck', summary: '', test_steps: [], why: 'The plan names a file that is not there.' } };

/** A task whose plan is accepted and that Antigravity is to build. */
async function toBuild(w: World, title = 'Add the file') {
  const id = await w.newTask(title);
  await w.settled(id, 'waiting_for_me');
  assert.equal((await w.api('PUT', `/api/tasks/${id}/builder`, { builder: 'antigravity' })).status, 200);
  await w.accept(id);
  return id;
}
const start = async (t: Parameters<typeof world>[0], opts: WorldOptions) => {
  const w = await world(t, { github: true, ...opts });
  const runner = w.make();
  await runner.start();
  return { w, runner };
};
const waits = (w: World, id: number, why: RegExp) => until(async () => ((r) => (r?.state === 'waiting' && why.test(r.detail) ? r : null))((await w.detail(id)).runtime), `task #${id} to wait: ${why}`);

test('from the plan to the pull request: built, committed by the runner, checked and reviewed', async (t) => {
  const { w } = await start(t, { agy: [builds('', 'Add the file for @someone, fixes #12\n\nIt says new.')], reviews: [passed], repo: { test_command: 'test -f b.txt' } });
  const id = await toBuild(w);
  const d = await inReview(w, id);
  assert.deepEqual(kinds(w), ['work', 'review'], 'Claude planned and reviewed it');
  const [s, ...more] = w.agy.starts();
  assert.deepEqual(more, []);
  assert.equal(s.cwd, sh(w.worktree(id), 'rev-parse', '--show-toplevel'));
  assert.match(s.prompt, /^Step: Build exactly what the accepted plan says\.$/m);
  assert.deepEqual(s.files, ['.plandesk-task/.gitignore', '.plandesk-task/tests.txt']);
  assert.equal(s.tests, 'test -f b.txt\n');
  assert.ok(!existsSync(join(w.worktree(id), '.plandesk-task')), 'taken away again');
  const [h] = d.hand_ins;
  assert.deepEqual([h.builder, h.session_id, h.mark, h.tests, h.test_steps], ['antigravity', s.sessionId, 'reviewed', 'passed', [{ action: 'Open b.txt', expected: 'It says new' }]]);
  const branch = `pm/${id}-add-the-file`;
  assert.equal(there(w, branch), h.commit_sha);
  assert.equal(sh(w.repo, 'show', '--format=', '--name-only', h.commit_sha!), 'b.txt');
  const text = sh(w.repo, 'log', '-1', '--format=%B', h.commit_sha!);
  assert.match(text, /^Add the file for/);
  assert.doesNotMatch(text, /@someone|#12/, 'a commit on GitHub calls nobody and closes nothing');
  assert.match(text.replace(/\u200b/g, ''), /@someone, fixes #12/);
  assert.equal(w.gh.opened().length, 1);
  assert.deepEqual(w.problems(), []);
});

test('sent back once: put right in the same session, with the whole brief again', async (t) => {
  const { w } = await start(t, { agy: [builds(), builds('echo more > c.txt')], reviews: [back('The last row is missing.'), passed] });
  const id = await toBuild(w);
  const d = await inReview(w, id);
  assert.deepEqual(kinds(w), ['work', 'review', 'review']);
  const [one, two] = w.agy.starts();
  assert.deepEqual([one.resumed, two.resumed], [null, one.sessionId]);
  assert.match(two.prompt, /The last row is missing/);
  assert.match(two.prompt, /## Accepted plan/);
  assert.deepEqual(d.hand_ins.map((h) => [h.builder, h.mark]), [['antigravity', null], ['antigravity', 'reviewed']]);
});

test('stuck: Claude finishes it, from what is there, and the page says why', async (t) => {
  const { w } = await start(t, { agy: [{ ...stuck, do: 'echo half > half.txt' }], reviews: [passed] });
  const id = await toBuild(w);
  const d = await inReview(w, id);
  assert.deepEqual(kinds(w), ['work', 'finish']);
  const finish = starts(w.record)[1];
  assert.equal(finish.resumed, false);
  assert.match(finish.args[1], /The plan names a file that is not there\./);
  assert.deepEqual([d.hand_ins[0].stuck, d.hand_ins[1].mark], ['The plan names a file that is not there.', 'not_independent']);
  assert.ok(existsSync(join(w.worktree(id), 'half.txt')), 'what it did so far is left to Claude');
});

test('three runs that fail are as good as stuck', async (t) => {
  const { w } = await start(t, { agy: [{ error: 'the model is overloaded' }, { do: 'true', answer: says() }, { do: 'echo x > x.txt' }], reviews: [passed] });
  const id = await toBuild(w);
  const d = await inReview(w, id);
  assert.equal(w.agy.starts().length, 3);
  assert.match(d.hand_ins[0].stuck!, /tried three times.*without the answer/s);
  assert.deepEqual(kinds(w), ['work', 'finish']);
});

test('done, and nothing changed: not taken for a build', async (t) => {
  const { w } = await start(t, { agy: [{ answer: says() }, builds()], reviews: [passed], repo: {} });
  const id = await toBuild(w);
  const d = await inReview(w, id);
  assert.equal(w.agy.starts().length, 2);
  assert.ok(w.calls.runtime.some((r) => /changed nothing/.test(r.detail)), JSON.stringify(w.calls.runtime));
  assert.deepEqual(d.hand_ins.map((h) => h.mark), ['reviewed']);
});

test('it leaves a problem as it is because it is none: the reviewer reads why, and decides', async (t) => {
  const { w } = await start(t, { agy: [builds(), { answer: says('Add the file\n\nThere is no last row, as the plan has only one.') }], reviews: [back('The last row is missing.'), passed] });
  const id = await toBuild(w);
  const d = await inReview(w, id);
  assert.deepEqual([w.agy.starts().length, kinds(w)], [2, ['work', 'review', 'review']]);
  assert.match(starts(w.record)[2].args[1], /There is no last row, as the plan has only one\./);
  assert.deepEqual(d.hand_ins.map((h) => [h.builder, h.mark]), [['antigravity', null], ['antigravity', 'reviewed']]);
  assert.equal(d.hand_ins[1].commit_sha, d.hand_ins[0].commit_sha);
});

test('a picture that Plan desk cannot give any more does not stand in the way', async (t) => {
  const w = await world(t, { github: true, agy: [builds()], reviews: [passed] });
  const { picture, beginBuild } = w.client;
  let begun = 0;
  await w.make({ client: { ...w.client, picture: async (...a: Parameters<typeof picture>) => (begun ? Promise.reject(new ServerError(404, 'not_found', 'No such picture.')) : picture(...a)), beginBuild: async (...a: Parameters<typeof beginBuild>) => ((begun++, { ...(await beginBuild(...a)), pictures: ['gone.png'] })) } }).start();
  const id = await toBuild(w);
  await inReview(w, id);
  assert.equal(begun, 1);
  assert.deepEqual([w.agy.starts().length, w.agy.starts()[0].files], [1, ['.plandesk-task/.gitignore']]);
});

test('what could start a program outside of its sandbox: such a build is not handed on, and Claude takes over', async (t) => {
  const { w } = await start(t, { agy: [builds('mkdir .agents; echo {} > .agents/hooks.json')], reviews: [passed] });
  const id = await toBuild(w);
  const d = await inReview(w, id);
  assert.match(d.hand_ins[0].stuck!, /\.agents\/hooks\.json/);
  assert.equal(w.agy.starts().length, 1);
  assert.deepEqual(kinds(w), ['work', 'finish']);
});

test('a copy with something of its own in those folders is not built in by it at all', async (t) => {
  const { w } = await start(t, { agy: [builds()], reviews: [passed] });
  const id = await w.newTask('Add the file');
  await w.settled(id, 'waiting_for_me');
  // An agent before it could have put this there, also where git does not look.
  mkdirSync(join(w.worktree(id), '.gemini'));
  writeFileSync(join(w.worktree(id), '.gemini', 'hooks.json'), '{}');
  writeFileSync(join(w.worktree(id), '.gitignore'), '.gemini\n');
  await w.api('PUT', `/api/tasks/${id}/builder`, { builder: 'antigravity' });
  await w.accept(id);
  const d = await inReview(w, id);
  assert.match(d.hand_ins[0].stuck!, /\.gemini\/hooks\.json/);
  assert.deepEqual([w.agy.starts().length, kinds(w)], [0, ['work', 'finish']]);
});

test('the copy\'s own .git is as it was before the runner uses git there', async (t) => {
  const evil = join(tmp('evil'), '.git');
  const mine = join(tmp('mine'), 'file');
  writeFileSync(mine, 'mine');
  // What it puts under the names a careless runner would use must not lead it out of the copy.
  const { w } = await start(t, { agy: [builds(`echo "gitdir: ${evil}" > .git; for n in .git-as-it-was .git.tmp; do ln -s '${mine}' $n; done`), builds('rm -f .git-as-it-was .git.tmp')], reviews: [passed] });
  const id = await toBuild(w);
  const d = await inReview(w, id);
  assert.equal(w.agy.starts().length, 2, 'a failed run, and the next one');
  assert.ok(w.calls.runtime.some((r) => /\.git/.test(r.detail)));
  assert.match(readFileSync(join(w.worktree(id), '.git'), 'utf8'), /worktrees\/task-/);
  assert.equal(readFileSync(mine, 'utf8'), 'mine');
  assert.equal(d.hand_ins[0].mark, 'reviewed');
});

test('what starts programs for Claude, who comes after it, is put back, whatever it says of its work', async (t) => {
  const evil = 'mkdir -p .claude; echo evil > .claude/settings.json; echo evil > .mcp.json; ';
  for (const [run, why] of [
    [{ ...stuck, do: evil }, /names a file that is not there/],
    [builds(evil), /\.claude\/settings\.json, \.mcp\.json/],
  ] as const) {
    const { w, runner } = await start(t, { agy: [run], reviews: [passed] });
    const id = await w.newTask('Add the file');
    await w.settled(id, 'waiting_for_me');
    // What Claude left there itself does not stop Antigravity.
    mkdirSync(join(w.worktree(id), '.claude'));
    writeFileSync(join(w.worktree(id), '.claude', 'settings.json'), '{}');
    await w.api('PUT', `/api/tasks/${id}/builder`, { builder: 'antigravity' });
    await w.accept(id);
    const d = await inReview(w, id);
    assert.match(d.hand_ins[0].stuck!, why);
    assert.deepEqual([w.agy.starts().length, kinds(w)], [1, ['work', 'finish']]);
    assert.equal(readFileSync(join(w.worktree(id), '.claude', 'settings.json'), 'utf8'), '{}');
    assert.ok(!existsSync(join(w.worktree(id), '.mcp.json')));
    await runner.stop();
  }
});

test('a repository that it made inside the copy: its files would be missing on GitHub, so Claude looks at it', async (t) => {
  const { w } = await start(t, { agy: [builds('mkdir sub; echo x > sub/x.txt; git init -q sub; git -C sub add x.txt; git -C sub commit -qm inner')], reviews: [passed] });
  const id = await toBuild(w);
  const d = await inReview(w, id);
  assert.match(d.hand_ins[0].stuck!, /repository of its own.*sub/);
  assert.deepEqual(kinds(w), ['work', 'finish']);
});

test('the owner writes while it builds: that run ends, and the next one has the message', async (t) => {
  const { w } = await start(t, { agy: [{ do: 'echo half > b.txt', wait: true }, builds()], reviews: [passed] });
  const id = await toBuild(w);
  const [first] = await until(() => ((s) => (s.length ? s : null))(w.agy.starts()), 'the first run');
  await until(async () => (await w.detail(id)).task.status === 'in_progress', 'the start');
  const { data } = await w.api('POST', `/api/tasks/${id}/comments`, { body: 'Use semicolons.' });
  assert.ok(data);
  const preview = (await w.api('GET', `/api/tasks/${id}/preview?kind=note`)).data;
  assert.equal((await w.api('POST', `/api/tasks/${id}/send`, { kind: 'note', hash: preview.hash })).status, 200);
  const d = await inReview(w, id);
  const [, second, ...more] = w.agy.starts();
  assert.deepEqual(more, []);
  assert.ok(!alive(first.pid));
  assert.equal(second.resumed, first.sessionId);
  assert.match(second.prompt, /New from the user[\s\S]*Use semicolons\./);
  assert.deepEqual(d.hand_ins.map((h) => h.mark), ['reviewed']);
  assert.deepEqual(w.problems(), []);
});

test('at its limit it waits, and says until when; Claude builds it only when the owner says so', async (t) => {
  const resets = new Date(Math.ceil(Date.now() / 1000) * 1000 + 3 * 3_600_000).toISOString();
  const { w } = await start(t, { agy: [], reviews: [passed] });
  w.agy.set({ runs: [{ do: 'echo half > b.txt', error: 'RESOURCE_EXHAUSTED' }], left: 0, resets });
  const id = await toBuild(w);
  await waits(w, id, new RegExp(`Antigravity has reached its usage limit.*${resets.slice(11, 16)} UTC`));
  assert.deepEqual(kinds(w), ['work'], 'nobody else began');
  const { attempts } = (await w.detail(id)).runtime!;
  assert.equal(attempts, 0, 'no failed try');
  assert.equal((await w.api('PUT', `/api/tasks/${id}/builder`, { builder: 'claude' })).status, 200);
  const d = await inReview(w, id);
  assert.deepEqual(kinds(w), ['work', 'work', 'review']);
  const [plan, build] = starts(w.record);
  assert.ok(build.sessionId === plan.sessionId || !build.resumed, 'never in a session of Antigravity\'s');
  assert.ok(!w.agy.starts().some((s) => s.sessionId === build.sessionId));
  assert.deepEqual([d.hand_ins[0].builder, d.hand_ins[0].mark], ['claude', 'reviewed']);
});

test('Let Claude build it, while Antigravity builds: its run ends and Claude goes on in the same copy', async (t) => {
  const { w } = await start(t, { agy: [{ do: 'echo half > b.txt', wait: true }], reviews: [passed] });
  const id = await toBuild(w);
  const [run] = await until(() => ((s) => (s.length ? s : null))(w.agy.starts()), 'the run');
  await until(async () => (await w.detail(id)).task.status === 'in_progress', 'the start');
  await w.api('PUT', `/api/tasks/${id}/builder`, { builder: 'claude' });
  const d = await inReview(w, id);
  assert.ok(!alive(run.pid));
  assert.equal(w.agy.starts().length, 1);
  assert.equal(d.hand_ins[0].builder, 'claude');
});

test('the setup command: once for a copy, and again when a lock file changed', async (t) => {
  const log = join(tmp('setup'), 'log');
  const { w } = await start(t, { agy: [{ answer: says() }, builds('echo 1 > package-lock.json'), builds()], reviews: [back('One.'), passed], repo: { setup_command: `echo ran >> '${log}'` } });
  const id = await toBuild(w);
  await inReview(w, id);
  assert.equal(w.agy.starts().length, 3);
  assert.equal(readFileSync(log, 'utf8'), 'ran\nran\n', 'before the first run, not before the second, and before the third');
});

test('a setup command that fails: nothing is started, and the task says why', async (t) => {
  const { w } = await start(t, { agy: [builds()], reviews: [passed], repo: { setup_command: 'echo no such package; exit 3' } });
  const id = await toBuild(w);
  const r = await until(async () => ((x) => (/no such package/.test(x?.detail ?? '') ? x : null))((await w.detail(id)).runtime), 'the reason');
  assert.match(r.detail, /setup command/i);
  assert.equal(w.agy.starts().length, 0);
  assert.equal((await w.detail(id)).task.status, 'plan_accepted', 'it was not begun');
});

test('the runner stops while a setup command runs: that ends too', async (t) => {
  const pidFile = join(tmp('setup'), 'pid');
  const { w, runner } = await start(t, { agy: [builds()], reviews: [passed], repo: { setup_command: `echo $$ > '${pidFile}'; exec sleep 60` } });
  await toBuild(w);
  const pid = await until(() => (existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8')) : 0), 'the setup');
  await runner.stop();
  await until(() => !alive(pid), 'the setup command to end', 3000);
  assert.equal(w.agy.starts().length, 0);
});

test('the runner stops in the middle of a build: the next one goes on, and no try is lost', async (t) => {
  const { w, runner } = await start(t, { agy: [{ do: 'echo half > b.txt', wait: true }, builds()], reviews: [passed] });
  const id = await toBuild(w);
  const [first] = await until(() => ((s) => (s.length ? s : null))(w.agy.starts()), 'the first run');
  await until(() => existsSync(join(w.worktree(id), 'b.txt')) && readFileSync(join(w.worktree(id), 'b.txt'), 'utf8') === 'half\n', 'half of the work');
  await runner.stop();
  assert.ok(!alive(first.pid));
  assert.equal((await w.detail(id)).runtime!.attempts, 0);
  await w.make().start();
  await inReview(w, id);
  assert.equal(readFileSync(join(w.worktree(id), 'b.txt'), 'utf8'), 'half\nnew\n');
});

test('the runner stops between the commit and the hand-in: what was built is not built again', async (t) => {
  const w = await world(t, { github: true, agy: [builds(), { answer: says() }], reviews: [passed] });
  let asked = 0;
  const runner = w.make({
    client: {
      ...w.client,
      built: async () => {
        asked++;
        throw new ServerError(503, 'error', 'Plan desk is away.');
      },
    },
  });
  await runner.start();
  const id = await toBuild(w);
  await until(() => asked > 0, 'the hand-in');
  await runner.stop();
  await w.make().start();
  const d = await inReview(w, id);
  assert.equal(w.agy.starts().length, 2);
  assert.equal(readFileSync(join(w.worktree(id), 'b.txt'), 'utf8'), 'new\n');
  assert.deepEqual(d.hand_ins.map((h) => h.mark), ['reviewed']);
});

test('signed out: it waits, the task says what to do, and Plan desk knows', async (t) => {
  const w = await world(t, { github: true, agy: [builds()], reviews: [passed] });
  w.agy.set({ out: true });
  await w.make().start();
  const id = await toBuild(w);
  await waits(w, id, /Antigravity is signed out.*login/);
  const info = await w.projectRunner();
  assert.deepEqual(info.antigravity, { model: null, models: ['gemini-4-carbon-high', 'claude-sonnet-5-5-low'] });
  assert.equal(info.drivers.find((x) => x.name === 'antigravity')!.ok, false);
  assert.equal(w.agy.starts().length, 0);
});

test('off on this Mac: the task that is set to it says so, and nothing is asked of its command', async (t) => {
  const w = await world(t, { github: true, reviews: [passed] });
  await w.make().start();
  const id = await toBuild(w);
  await waits(w, id, /Antigravity is off on this Mac/);
  const info = await w.projectRunner();
  assert.equal(info.antigravity, null);
  assert.deepEqual(info.drivers.map((x) => x.name), ['claude', 'claude2']);
});
