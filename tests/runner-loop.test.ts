// The runner itself, against a real Plan desk in this process, a temporary repository and a
// stand-in for the `claude` CLI that calls Plan desk's MCP tools the way an agent would.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { configPath, saveConfig } from '../runner/config.ts';
import { startOf } from '../runner/children.ts';
import { readStatus } from '../runner/status.ts';
import { isolateGit, sh } from './support/git.ts';
import { alive, starts, until } from './support/runner.ts';
import { RUNNER, world } from './support/world.ts';

isolateGit();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

test('a queued draft is planned with no session open', async (t) => {
  const w = await world(t);
  // The project is there from the runner's first hello; the task is sent before the runner starts.
  await w.client.hello({ id: RUNNER, host: 'test-mac', version: '0.0.0-test', projects: [{ name: 'alpha', deliver: 'branch' }], drivers: [], max_active_tasks: 2, running: 0, paused: false });
  const id = await w.newTask('Add CSV export');
  const shown = (await w.api('GET', `/api/tasks/${id}/runner-prompt`)).data as { text: string; key: string };
  assert.equal(shown.key, 'claim');

  await w.make().start();
  const d = await w.settled(id, 'waiting_for_me');

  const all = starts(w.record);
  assert.equal(all.length, 1, 'one run did it');
  const [s] = all;
  assert.equal(s.resumed, false);
  assert.match(s.sessionId, UUID);
  assert.equal(s.args[s.args.indexOf('-p') + 1], shown.text, 'the agent got the text the owner can read, unchanged');
  assert.equal(s.cwd, w.worktree(id), "it ran in the task's own folder");
  assert.equal(sh(s.cwd, 'rev-parse', '--abbrev-ref', 'HEAD'), `pm/${id}-add-csv-export`);
  assert.equal(d.revisions.length, 1);
  assert.deepEqual(
    { ...d.runtime, updated_at: '', started_at: '' },
    { runner_id: RUNNER, host: 'test-mac', execution_location: 'local_mac', agent_profile: 'claude', session_id: s.sessionId, cloud_session_url: null, state: 'stopped', item_key: 'claim', attempts: 1, detail: '', started_at: '', updated_at: '' },
  );
  assert.ok(d.runtime!.started_at, 'when the run started is on record');

  // The CLI's output is kept as it came.
  const logs = readdirSync(join(w.home, 'logs', `task-${id}`)).filter((f) => f.endsWith('.jsonl') && !f.endsWith('.feed.jsonl'));
  assert.equal(logs.length, 1);
  assert.match(readFileSync(join(w.home, 'logs', `task-${id}`, logs[0]), 'utf8'), /"subtype":"init"/);

  const status = await until(() => {
    const st = readStatus(w.home);
    return st && st.running.length === 0 && st.connection === 'connected' ? st : null;
  }, 'the status file');
  assert.equal(status.runner_id, RUNNER);
  assert.equal(status.pid, process.pid);
  assert.equal(status.waiting, 0);
  assert.deepEqual(status.profiles, [
    { name: 'claude', ok: true, detail: '9.9.9 (fake Claude Code)', limited_until: null },
    { name: 'claude2', ok: true, detail: '9.9.9 (fake Claude Code)', limited_until: null },
  ]);
  const seen = await w.projectRunner();
  assert.equal(seen.connected, true);
  assert.deepEqual(seen.projects, [{ name: 'alpha', deliver: 'branch' }]);
  assert.deepEqual(seen.drivers, [
    { name: 'claude', ok: true, detail: '9.9.9 (fake Claude Code)' },
    { name: 'claude2', ok: true, detail: '9.9.9 (fake Claude Code)' },
  ]);
});

test('the status says of an account whether it reaches Plan desk, once that is known', async (t) => {
  const w = await world(t);
  const runner = w.make({ desks: { of: (name) => (name === 'claude' ? 'signed-out' : undefined) } });
  await runner.start();
  assert.deepEqual(runner.status().profiles.map((p) => [p.name, p.desk, 'desk' in p]), [['claude', 'signed-out', true], ['claude2', undefined, false]]);
});

test("an accepted plan is built in the task's worktree", async (t) => {
  const w = await world(t);
  await w.make().start();
  const id = await w.newTask('Add CSV export');
  await w.settled(id, 'waiting_for_me');
  await w.accept(id);
  const d = await w.settled(id, 'needs_review');

  const all = starts(w.record);
  assert.equal(all.length, 2);
  assert.equal(all[1].resumed, true, 'the build goes on in the session that planned');
  assert.equal(all[1].sessionId, all[0].sessionId);
  assert.equal(all[1].cwd, w.worktree(id));
  assert.match(all[1].args[all[1].args.indexOf('-p') + 1], /Step: Plan revision 1 was accepted\./);

  const tree = w.worktree(id);
  const branch = `pm/${id}-add-csv-export`;
  assert.equal(sh(tree, 'rev-parse', '--abbrev-ref', 'HEAD'), branch);
  assert.equal(readFileSync(join(tree, `task-${id}.txt`), 'utf8'), 'built by the fake agent\n');
  assert.equal(sh(tree, 'status', '--porcelain'), '');
  assert.deepEqual({ branch: d.git!.branch, worktree_path: d.git!.worktree_path, commit_sha: d.git!.commit_sha }, { branch, worktree_path: tree, commit_sha: sh(tree, 'rev-parse', 'HEAD') });
  assert.equal(d.runtime!.item_key, `start:${d.revisions[0].id}`);
  assert.equal(d.runtime!.attempts, 1, 'a new step starts its count again');
  assert.equal(d.runtime!.session_id, all[0].sessionId);

  // The owner's own checkout is as it was.
  assert.equal(sh(w.repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
  assert.equal(sh(w.repo, 'status', '--porcelain'), '');
  assert.equal(existsSync(join(w.repo, `task-${id}.txt`)), false);
});

test("a run's feed is written beside its log", async (t) => {
  const w = await world(t);
  await w.client.hello({ id: RUNNER, host: 'test-mac', version: '0.0.0-test', projects: [{ name: 'alpha', deliver: 'branch' }], drivers: [], max_active_tasks: 2, running: 0, paused: false });
  const id = await w.newTask('Add CSV export');
  await w.make().start();
  await w.settled(id, 'waiting_for_me');
  const folder = join(w.home, 'logs', `task-${id}`);
  type E = { kind: string; data: Record<string, unknown> };
  const entries = await until(() => {
    const feed = readdirSync(folder).find((f) => f.endsWith('.feed.jsonl'));
    if (!feed) return null;
    const lines = readFileSync(join(folder, feed), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as E);
    return lines.some((e) => e.kind === 'run' && e.data.phase === 'end') ? lines : null;
  }, 'the end of the run in its feed file');
  assert.equal(entries[0].data.phase, 'start');
  assert.equal(entries[0].data.step, 'claim');
  assert.equal(entries[0].data.task_id, id);
  assert.ok(entries.some((e) => e.kind === 'thinking' && e.data.text === 'Reading the task.'));
  assert.ok(entries.some((e) => e.kind === 'tool' && e.data.summary === 'echo hi'));
  assert.equal(entries.at(-1)!.data.outcome, 'ok');
});

test('a run that does nothing is tried three times, then the runner gives up with a Problem', async (t) => {
  const w = await world(t, { mode: 'nothing' });
  const runner = w.make();
  await runner.start();
  const id = await w.newTask('Nobody does this');
  const d = await w.settled(id, 'draft', 'gave_up');

  const all = starts(w.record);
  assert.equal(all.length, 3);
  assert.deepEqual(all.map((s) => s.resumed), [false, true, true], 'the second and third attempt go on in the first one\'s session');
  assert.equal(new Set(all.map((s) => s.sessionId)).size, 1);
  assert.equal(d.runtime!.attempts, 3);
  assert.equal(d.runtime!.item_key, 'claim');
  assert.equal(d.runtime!.detail, 'The agent ended its reply without doing the step.');

  const problems = w.server.problems.list('open').filter((p) => p.source === 'runner');
  assert.equal(problems.length, 1);
  assert.equal(problems[0].level, 'error');
  assert.equal(problems[0].title, `The runner stopped trying task #${id} "Nobody does this" after 3 attempts: The agent ended its reply without doing the step.`);
  assert.equal(problems[0].where, `task #${id} (alpha)`);
  assert.match(problems[0].detail, /step: claim/);
  assert.match(problems[0].detail, /profile: claude/);
  assert.match(problems[0].detail, new RegExp(`log: ${join(w.home, 'logs', `task-${id}`)}`));

  // It stays given up: more looks at the queue start nothing.
  await runner.sync();
  await runner.sync();
  assert.equal(starts(w.record).length, 3);
  const status = readStatus(w.home)!;
  assert.deepEqual(status.skipped, [{ task_id: id, reason: 'The runner gave up on this step. Press Try again on the task.' }]);
  assert.equal(status.waiting, 1);
  assert.match(status.last_problem!.message, /stopped trying task/);
});

test('Try again starts it once more', async (t) => {
  const w = await world(t, { mode: 'nothing' });
  await w.make().start();
  const id = await w.newTask('Second chance');
  await w.settled(id, 'draft', 'gave_up');
  assert.equal(starts(w.record).length, 3);

  // This time the agent does its work.
  writeFileSync(w.modeFile, 'work');
  assert.equal((await w.api('POST', `/api/tasks/${id}/runtime/retry`)).status, 200);
  const d = await w.settled(id, 'waiting_for_me');
  const all = starts(w.record);
  assert.equal(all.length, 4);
  assert.equal(all[3].resumed, true);
  assert.equal(all[3].sessionId, all[0].sessionId);
  assert.equal(d.runtime!.attempts, 1, 'the count started over');
  assert.equal(d.runtime!.detail, '');
});

test('a CLI that ends before its session starts: a Problem says so, and no session is left to resume', async (t) => {
  const w = await world(t, { mode: 'crash' });
  await w.make().start();
  const id = await w.newTask('The CLI is broken');
  const d = await w.settled(id, 'draft', 'gave_up');

  const all = starts(w.record);
  assert.equal(all.length, 3);
  assert.deepEqual(all.map((s) => s.resumed), [false, false, false], 'there was never a session to go on in');
  assert.equal(new Set(all.map((s) => s.sessionId)).size, 3);
  assert.equal(d.runtime!.session_id, null);
  assert.match(d.runtime!.detail, /^The claude CLI ended before its session started \(exit code 1\): error: unknown option '--permission-prompts'/);

  const problems = w.server.problems.list('open').filter((p) => p.source === 'runner');
  const early = problems.find((p) => p.level === 'warning')!;
  assert.match(early.title, /^The claude CLI ended before its session started \(exit code 1\)/);
  assert.equal(early.count, 3);
  assert.equal(problems.filter((p) => p.level === 'error').length, 1, 'and the give-up');
});

test('fifty change events cause one sync in flight and one waiting', async (t) => {
  const w = await world(t);
  const runner = w.make();
  await runner.start();
  await runner.idle();
  const before = w.calls.queue;
  const open = w.hold();

  // Fifty changes while the first look at the queue is still on its way.
  for (let i = 0; i < 50; i++) await w.newTask(`Not sent yet ${i}`, false);
  await until(() => runner.stats().events >= 50, 'fifty events to arrive');
  for (let last = -1; last !== runner.stats().events; ) {
    last = runner.stats().events;
    await new Promise((r) => setTimeout(r, 150));
  }
  assert.equal(w.calls.queue, before + 1, 'one look at the queue is in flight; every later event waits as one');

  open();
  await runner.idle();
  assert.equal(w.calls.queue, before + 2, 'one more look, for all of them');
  assert.equal(starts(w.record).length, 0);
});

test('a clean stop stops the child and says hello with stopping', async (t) => {
  const w = await world(t, { mode: 'hang' });
  const runner = w.make();
  await runner.start();
  const id = await w.newTask('Long work');
  const [s] = await until(() => (starts(w.record).length ? starts(w.record) : null), 'the agent to start');
  await until(async () => (await w.detail(id)).runtime?.state === 'running', 'the run to be reported');
  const status = await until(() => (readStatus(w.home)?.running[0]?.pid ? readStatus(w.home) : null), 'the status to show the run');
  assert.deepEqual(
    status.running.map((r) => [r.task_id, r.title, r.project, r.profile, r.step, r.attempt]),
    [[id, 'Long work', 'alpha', 'claude', 'claim', 1]],
  );
  await until(async () => (await w.projectRunner()).running === 1, 'the hello to say one is running');
  assert.equal(alive(s.pid), true);

  await runner.stop();
  await until(() => !alive(s.pid), 'the agent to be gone');
  const d = await w.detail(id);
  assert.equal(d.task.status, 'draft');
  assert.equal(d.runtime!.state, 'stopped');
  assert.equal(d.runtime!.attempts, 0, 'a run the runner cut short is not a failed attempt');
  assert.equal(d.runtime!.session_id, s.sessionId);
  assert.equal(d.runtime!.detail, 'The runner was stopped while this ran. It goes on when the runner is back.');
  const seen = await w.projectRunner();
  assert.equal(seen.connected, false, 'it said it is stopping: not connected at once, not after 90 seconds');
  assert.equal(seen.running, 0);
  assert.equal(readStatus(w.home), null, 'no status file: not running');
  await runner.stop();

  // The runner is started again: the step goes on in the session it had.
  writeFileSync(w.modeFile, 'work');
  await w.make().start();
  const after = await w.settled(id, 'waiting_for_me');
  const all = starts(w.record);
  assert.equal(all.length, 2);
  assert.equal(all[1].resumed, true);
  assert.equal(all[1].sessionId, s.sessionId);
  assert.equal(after.runtime!.attempts, 1);
});

test('a broken config file: the runner goes on with the last good one and its status says what is wrong', async (t) => {
  const w = await world(t, { watchConfig: true });
  const runner = w.make();
  await runner.start();

  // Half a file, as when an editor is in the middle of saving.
  writeFileSync(configPath(w.home), '{ "server": "http://127.0.0.1:1", "repos": ');
  const broken = await until(() => (readStatus(w.home)?.config_error ? readStatus(w.home) : null), 'the status to say what is wrong');
  assert.match(broken.config_error!, /config\.json is not valid JSON/);
  const id = await w.newTask('Still works');
  await w.settled(id, 'waiting_for_me');
  assert.equal(starts(w.record).length, 1);

  // A whole file with a wrong value is refused the same way.
  writeFileSync(configPath(w.home), JSON.stringify({ ...w.config, max_active_tasks: 0 }));
  await until(() => /max_active_tasks/.test(readStatus(w.home)?.config_error ?? ''), 'the status to name the field');

  // The file is right again, and says to pause.
  saveConfig(w.home, { ...w.config, paused: true });
  await until(() => {
    const st = readStatus(w.home);
    return st && st.config_error === null && st.paused;
  }, 'the status to follow the file');
  await until(async () => (await w.projectRunner()).paused, 'the hello to say paused');
  const second = await w.newTask('Not while paused');
  await runner.sync();
  assert.equal(starts(w.record).length, 1);
  assert.deepEqual(readStatus(w.home)!.skipped, [{ task_id: second, reason: 'The runner is paused.' }]);
});

test('a config saved while the runner was starting is followed', async (t) => {
  const w = await world(t, { watchConfig: true });
  const runner = w.make(); // holds the config as it was loaded
  saveConfig(w.home, { ...w.config, paused: true });
  await runner.start();
  await until(() => readStatus(w.home)?.paused === true, 'the status to follow the file');
  await until(async () => (await w.projectRunner()).paused, 'the hello to say paused');
});

// ---------- usage limits, lost sessions, runs that take too long ----------

test('a rate-limited run hands the same session to the other profile and does not count as an attempt', async (t) => {
  const resetsAt = Math.floor(Date.now() / 1000) + 3600;
  // The default profile is at its limit; the second one works.
  const w = await world(t, { spec: { byConfigDir: { '': 'limit' }, resetsAt } });
  const runner = w.make();
  await runner.start();
  const id = await w.newTask('Under a limit');
  const d = await w.settled(id, 'waiting_for_me');

  const runs = starts(w.record);
  assert.equal(runs.length, 2);
  assert.deepEqual([runs[0].configDir, runs[0].resumed], [null, false]);
  assert.deepEqual([runs[1].configDir, runs[1].resumed, runs[1].sessionId], [join(w.bin, 'profile2'), true, runs[0].sessionId], 'the same session, under the other profile');
  assert.equal(d.runtime!.attempts, 1, 'the run the limit cut short is not an attempt');
  assert.equal(d.runtime!.agent_profile, 'claude2');
  assert.equal(d.runtime!.session_id, runs[0].sessionId);
  assert.deepEqual(w.problems(), [], 'a limit is not a problem');
  // What the task page showed in between.
  const cut = w.calls.runtime.find((r) => r.task === id && /usage limit/.test(r.detail));
  assert.ok(cut, JSON.stringify(w.calls.runtime));
  assert.equal(cut.state, 'stopped');
  assert.match(cut.detail, /The claude profile reached its usage limit/);

  const status = runner.status();
  assert.deepEqual(status.profiles.map((p) => [p.name, p.limited_until]), [['claude', new Date(resetsAt * 1000).toISOString()], ['claude2', null]]);

  // While the limit lasts, the next task goes to the second profile at once.
  const next = await w.newTask('The next one');
  await w.settled(next, 'waiting_for_me');
  assert.deepEqual(starts(w.record).slice(2).map((r) => r.configDir), [join(w.bin, 'profile2')]);
});

test('with every profile at its limit a task waits, and its attempts stay', async (t) => {
  const resetsAt = Math.floor(Date.now() / 1000) + 3600;
  const w = await world(t, { mode: 'limit', spec: { resetsAt } });
  const runner = w.make();
  await runner.start();
  const id = await w.newTask('Nobody can');
  await until(() => starts(w.record).length === 2, 'both profiles to be tried');
  // A start is on record as soon as its session is open: wait for the second run to end as well.
  await until(() => runner.status().running.length === 0, 'both runs to end');
  await runner.idle();
  await runner.sync();
  const d = await w.detail(id);
  assert.equal(d.task.status, 'draft');
  assert.deepEqual([d.runtime!.state, d.runtime!.attempts], ['stopped', 0]);
  assert.equal(starts(w.record).length, 2, 'nothing is started while both are limited');
  assert.match(runner.status().skipped[0].reason, /Every profile has reached its usage limit/);
  assert.deepEqual(w.problems(), []);
});

test('a resume that finds no session starts a new one', async (t) => {
  const w = await world(t, { mode: 'gone' });
  const lost = '11111111-2222-4333-8444-555555555555';
  await w.client.hello({ id: RUNNER, host: 'test-mac', version: '0.0.0-test', projects: [{ name: 'alpha', deliver: 'branch' }], drivers: [], max_active_tasks: 2, running: 0, paused: false });
  const id = await w.newTask('Its session is gone');
  // An earlier run left a session behind; since then the CLI's session store lost it.
  await w.client.setRuntime(id, { runner_id: RUNNER, state: 'stopped', agent_profile: 'claude', session_id: lost, item_key: 'claim', attempts: 1, detail: 'The agent ended its reply without doing the step.' });

  await w.make().start();
  const d = await w.settled(id, 'waiting_for_me');
  const runs = starts(w.record);
  assert.deepEqual(runs.map((r) => [r.resumed, r.sessionId === lost]), [[true, true], [false, false]]);
  assert.match(runs[1].sessionId, UUID);
  assert.equal(d.runtime!.session_id, runs[1].sessionId);
  assert.equal(d.runtime!.attempts, 2, 'the resume that found nothing is not an attempt');
  assert.deepEqual(w.problems(), [], 'a session that is gone is expected after 30 days: not a problem');
});

test('a run past run_timeout_minutes is stopped and counts as an attempt', async (t) => {
  const w = await world(t, { mode: 'hang', deps: { runTimeoutMs: 1500, maxAttempts: 1 } });
  await w.make().start();
  const id = await w.newTask('Never ends');
  const d = await w.settled(id, 'draft', 'gave_up');
  assert.equal(d.runtime!.attempts, 1);
  assert.match(d.runtime!.detail, /^The run took longer than \d+ (seconds|minutes) and was stopped\.$/);
  const [run] = starts(w.record);
  await until(() => !alive(run.pid), 'the agent to be stopped');
  assert.equal(w.problems().length, 1);
  assert.match(w.problems()[0].title, /stopped trying task #\d+ "Never ends" after 1 attempts: The run took longer than/);
});

test('a start stops the agents a crashed runner left behind', async (t) => {
  const w = await world(t, { mode: 'hang' });
  const first = w.make();
  await first.start();
  const id = await w.newTask('Outlives its runner');
  const [run] = await until(() => (starts(w.record).length ? starts(w.record) : null), 'the agent to start');
  const file = join(w.home, 'children.json');
  const children = () => (existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { pid: number; started: string; task_id: number }[]) : []);
  // While it runs, the agent is on record: its process id and when that process started.
  await until(() => children().length === 1, 'the agent to be on record');
  assert.deepEqual(children().map((c) => [c.pid, c.task_id]), [[run.pid, id]]);
  assert.equal(children()[0].started, await startOf(run.pid));
  await first.stop();
  assert.deepEqual(children(), [], 'a clean stop leaves nobody on record');

  // A runner that died without a word left two on record: an agent that still runs, and one whose
  // process id belongs to another program by now (the id is alive, its start is not the one on record).
  const idle = () => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
    t.after(() => {
      if (alive(child.pid!)) process.kill(child.pid!, 'SIGKILL');
    });
    return child.pid!;
  };
  const leftover = idle();
  const stranger = idle();
  await until(async () => (await startOf(leftover)) !== null && (await startOf(stranger)) !== null, 'both to be up');
  writeFileSync(
    file,
    JSON.stringify([
      { pid: leftover, started: await startOf(leftover), task_id: id },
      { pid: stranger, started: 'Thu Jan  1 00:00:00 1970', task_id: id },
    ]),
  );

  await w.make().start();
  await until(() => !alive(leftover), 'the leftover agent to be stopped');
  assert.equal(alive(stranger), true, 'a process that only has the same id is left alone');
  assert.ok(w.lines.some((l) => /Stopped 1 agent that an earlier runner left running/.test(l)), w.lines.join('\n'));
});

const fromRunner = (w: { problems(): { source: string; level: string; title: string }[] }) => w.problems().filter((p) => p.source === 'runner');

test('a profile that is signed out of Claude is set aside: no task is given up, and no attempt is used', async (t) => {
  let skew = 0;
  const w = await world(t, { mode: 'auth', deps: { now: () => Date.now() + skew } });
  const runner = w.make();
  await runner.start();
  const ids = [await w.newTask('One'), await w.newTask('Two'), await w.newTask('Three')];
  const first = await w.settled(ids[0], 'draft');
  await until(() => runner.status().running.length === 0, 'the runs to end');
  await runner.idle();
  await runner.sync();
  await runner.sync();

  const tried = starts(w.record);
  assert.ok(tried.length >= 1 && tried.length <= 2, `${tried.length} starts: only the runs that began before the first one ended`);
  assert.ok(tried.every((s) => s.configDir === null), 'the other account is not used in its place');
  for (const id of ids) {
    const d = await w.detail(id);
    assert.equal(d.task.status, 'draft');
    if (d.runtime) assert.deepEqual([d.runtime.state, d.runtime.attempts], ['stopped', 0], 'not an attempt of the task');
  }
  assert.match(first.runtime!.detail, /^The claude profile is signed out of Claude\. Sign it in on this Mac \(env -u CLAUDE_CONFIG_DIR \S+ auth login\); its steps go on by themselves after that\.$/);
  const status = runner.status();
  assert.deepEqual(status.profiles.map((p) => [p.name, p.ok]), [['claude', false], ['claude2', true]]);
  assert.equal(status.profiles[0].detail, first.runtime!.detail);
  assert.deepEqual(status.skipped.map((s) => s.reason), ids.map(() => `The "claude" profile cannot run: ${first.runtime!.detail}`));
  assert.deepEqual(fromRunner(w).map((p) => p.level), ['warning'], 'said once, and not as an error');
  assert.match(fromRunner(w)[0].title, /^The claude profile is signed out of Claude\. Sign it in on this Mac/);
  await until(async () => (await w.projectRunner()).drivers[0].ok === false, 'the project page to know');

  // Signed in again. After a while the profile is tried, and the tasks go on.
  writeFileSync(w.modeFile, 'work');
  skew += 6 * 60_000;
  await runner.sync();
  for (const id of ids) await w.settled(id, 'waiting_for_me');
  assert.equal((await w.detail(ids[0])).runtime!.attempts, 1);
  await until(() => runner.status().profiles[0].ok, 'the profile to be fine again');
  assert.equal(fromRunner(w).length, 1);
});

test("a profile without Plan desk's connection is set aside, and the task says why", async (t) => {
  let skew = 0;
  const w = await world(t, { mode: 'nomcp', deps: { now: () => Date.now() + skew } });
  const runner = w.make();
  await runner.start();
  const id = await w.newTask('Nobody can reach Plan desk');
  const d = await w.settled(id, 'draft');
  await runner.idle();
  await runner.sync();
  assert.equal(starts(w.record).length, 1);
  assert.deepEqual([d.runtime!.state, d.runtime!.attempts], ['stopped', 0]);
  assert.match(d.runtime!.detail, /^The claude profile has no connection to Plan desk: its MCP server "pm" is not connected\. Check it on this Mac \(env -u CLAUDE_CONFIG_DIR \S+ mcp list\); its steps go on by themselves after that\.$/);
  assert.deepEqual(fromRunner(w).map((p) => p.level), ['warning']);
  assert.deepEqual(runner.status().profiles.map((p) => [p.name, p.ok]), [['claude', false], ['claude2', true]]);

  // Each try is a run that costs something, so a profile that stays like this is tried less and less often.
  const tryAfter = async (minutes: number) => {
    skew += minutes * 60_000;
    await runner.sync();
    await new Promise((r) => setTimeout(r, 150));
    await until(() => runner.status().running.length === 0, 'the run to end');
    await runner.idle();
    return starts(w.record).length;
  };
  assert.equal(await tryAfter(4), 1, 'not yet');
  assert.equal(await tryAfter(2), 2, 'after five minutes');
  assert.equal(await tryAfter(6), 2, 'then ten');
  assert.equal(await tryAfter(5), 3);
  assert.equal(await tryAfter(19), 3, 'then twenty');
  assert.equal(await tryAfter(2), 4);
  assert.equal((await w.detail(id)).runtime!.attempts, 0);
  assert.equal(fromRunner(w).length, 1, 'said once');
});

test('a remote that cannot be reached is waited out: no attempt is used, and nothing is given up', async (t) => {
  let skew = 0;
  const w = await world(t, { deps: { now: () => Date.now() + skew } });
  renameSync(w.remote, `${w.remote}.gone`);
  const runner = w.make();
  await runner.start();
  const id = await w.newTask('Sent during an outage');
  const d = await w.settled(id, 'draft');
  await runner.idle();
  await runner.sync();
  await runner.sync();
  assert.deepEqual([d.runtime!.state, d.runtime!.attempts], ['stopped', 0], 'no agent started: not an attempt');
  assert.match(d.runtime!.detail, /^The task's worktree could not be made: [^]+ The runner tries again in 5 minutes\.$/);
  assert.equal(starts(w.record).length, 0);
  assert.equal(w.calls.runtime.filter((r) => r.task === id && r.state === 'running').length, 1, 'and not tried again at every look at the queue');
  assert.deepEqual(fromRunner(w).map((p) => p.level), ['warning'], 'the owner is told, once');
  assert.deepEqual(runner.status().skipped, [{ task_id: id, reason: 'Waits a moment before its next attempt.' }]);

  // The remote is back.
  renameSync(`${w.remote}.gone`, w.remote);
  skew += 6 * 60_000;
  await runner.sync();
  const after = await w.settled(id, 'waiting_for_me');
  assert.equal(after.runtime!.attempts, 1);
  assert.equal(fromRunner(w).length, 1);
});

test('a runner that starts again says so: what it ran before is no longer shown as running', async (t) => {
  const SESSION = 'b170c087-08e9-4b2c-92d3-25e07d3e149e';
  const w = await world(t, { mode: 'hang', deps: { helloMs: 40 } });
  // What the runner that died had told Plan desk: hello, and "running" for a task.
  await w.client.hello({ id: RUNNER, host: 'test-mac', version: '0.0.0-test', projects: [{ name: 'alpha', deliver: 'branch' }], drivers: [], max_active_tasks: 2, running: 1, paused: false });
  const stale = await w.newTask('Was running when the Mac lost power');
  await w.client.setRuntime(stale, { runner_id: RUNNER, state: 'running', agent_profile: 'claude', session_id: SESSION, item_key: 'claim', attempts: 1, detail: '', started_at: new Date().toISOString() });
  // Meanwhile the owner set it to run by hand, so the runner that comes back does not start it.
  assert.equal((await w.api('PUT', `/api/tasks/${stale}/execution`, { agent_profile: 'manual', model: null, effort_level: null })).status, 200);
  assert.equal((await w.detail(stale)).runtime!.state, 'running', 'back inside 90 seconds, its word still stands');

  const runner = w.make();
  await runner.start();
  const rt = (await w.detail(stale)).runtime!;
  assert.deepEqual([rt.state, rt.session_id, rt.attempts, rt.detail], ['stopped', SESSION, 1, 'The runner stopped unexpectedly while this ran. It is running again.']);
  assert.equal(starts(w.record).length, 0);

  // Only its first hello says so: a run it starts stays running through the hellos after it.
  const id = await w.newTask('Runs now');
  await until(() => starts(w.record).length === 1, 'the agent to start');
  await runner.idle();
  await new Promise((r) => setTimeout(r, 200));
  assert.equal((await w.detail(id)).runtime!.state, 'running');
});

test('a run the owner stops is no failed attempt, stays stopped over a restart, and goes on when they say so', async (t) => {
  const w = await world(t, { mode: 'hang' });
  let changes = 0;
  const first = w.make({ onStatus: () => void changes++ });
  await first.start();
  const id = await w.newTask('Stop me');
  const [run] = await until(() => (starts(w.record).length ? starts(w.record) : null), 'the agent to start');
  await until(() => first.status().running[0]?.pid, 'the run to be shown');
  assert.ok(changes > 0, 'a window that is open hears of it');
  assert.equal(first.stopRun(999), false);
  assert.equal(first.stopRun(id), true);
  await until(() => !alive(run.pid), 'the agent to be stopped');
  const said = await until(async () => {
    const { runtime } = await w.detail(id);
    return runtime?.state === 'waiting' ? runtime : null;
  }, 'the task to say that it waits');
  assert.match(said.detail, /You stopped it/);
  assert.equal(said.attempts, 0);
  assert.deepEqual(first.stoppedByOwner(), [id]);
  await first.sync();
  assert.equal(starts(w.record).length, 1);
  await first.stop();

  const second = w.make();
  await second.start();
  await second.sync();
  assert.equal(starts(w.record).length, 1, 'still stopped');
  writeFileSync(w.modeFile, 'work');
  await second.startRun(id);
  const [, again] = await until(() => (starts(w.record).length === 2 ? starts(w.record) : null), 'it to go on');
  assert.equal(again.resumed, true, 'in the same session');
  await w.settled(id, 'waiting_for_me');
  assert.deepEqual(second.stoppedByOwner(), []);
});

test('a run stopped in its first moments is nobody’s fault, and a session it went on in is kept', async (t) => {
  const w = await world(t, { mode: 'hang' });
  const runner = w.make();
  await runner.start();
  const id = await w.newTask('Stop me');
  await until(() => starts(w.record).length === 1, 'the agent to start');
  runner.stopRun(id);
  await until(() => runner.status().running.length === 0, 'it to stop');
  await runner.idle();
  writeFileSync(w.modeFile, 'silent');
  await runner.startRun(id);
  await until(() => starts(w.record).length === 2 && runner.status().running[0]?.pid, 'it to go on');
  runner.stopRun(id);
  await until(() => runner.status().running.length === 0, 'it to stop again');
  await runner.idle();
  assert.deepEqual(w.problems().filter((p) => p.source === 'runner'), []);
  assert.equal((await w.detail(id)).runtime!.session_id, starts(w.record)[0].sessionId);
});

test("a stopped task's next step is not held: the owner has answered since", async (t) => {
  const w = await world(t, { mode: 'hang' });
  const runner = w.make();
  await runner.start();
  const id = await w.newTask('Stop me');
  await until(() => runner.status().running[0]?.pid, 'the run to be shown');
  runner.stopRun(id);
  await until(() => runner.status().running.length === 0, 'it to stop');
  await runner.idle();
  writeFileSync(w.modeFile, 'work');
  // Closed and opened again: what waits for an agent is another step, or none.
  writeFileSync(join(w.home, 'stopped.json'), JSON.stringify({ [id]: 'some-other-step', 7777: 'gone' }));
  await runner.stop();
  const next = w.make();
  await next.start();
  await w.settled(id, 'waiting_for_me');
  assert.deepEqual(next.stoppedByOwner(), []);
});

test('chats and tasks share what is known of the usage limits', async (t) => {
  const w = await world(t, { mode: 'nothing' });
  const runner = w.make();
  assert.equal(runner.limits.until('claude'), 0);
  const until1 = Date.now() + 3_600_000;
  runner.limits.note('claude', until1);
  assert.equal(runner.limits.until('claude'), until1);
  assert.equal(runner.status().profiles.find((p) => p.name === 'claude')!.limited_until, new Date(until1).toISOString());
  await runner.start();
  await w.newTask('Plan me');
  const [run] = await until(() => (starts(w.record).length ? starts(w.record) : null), 'the agent to start');
  assert.equal(run.configDir, join(w.bin, 'profile2'), 'the other account took it');
});
