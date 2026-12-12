// The runner itself, against a real Plan desk in this process, a temporary repository and a
// stand-in for the `claude` CLI that calls Plan desk's MCP tools the way an agent would.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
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
  const logs = readdirSync(join(w.home, 'logs', `task-${id}`)).filter((f) => f.endsWith('.jsonl'));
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
  const w = await world(t, { mode: 'hang', deps: { runTimeoutMs: 400, maxAttempts: 1 } });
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
