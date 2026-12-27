// The hand-in gate: the hook that lets `submit_for_review` through only for a branch that is
// committed, up to date, tested and (with pull requests) pushed. Run here the way the CLI runs it:
// a process with the hook's JSON on its standard input.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GATE_MATCHER, type GateArgs } from '../runner/gate.ts';
import { runSettings } from '../runner/runSettings.ts';
import { commit, isolateGit, makeRepoWithRemote, pushFromElsewhere, sh, tmp } from './support/git.ts';
import { alive, until } from './support/runner.ts';

isolateGit();

const GATE = join(import.meta.dirname, '..', 'runner', 'gate.ts');
const BRANCH = 'pm/7-add-the-thing';

/** A task's worktree as the runner makes it, with one commit of the agent's on it. */
function world() {
  const { repo, remote } = makeRepoWithRemote();
  const home = tmp('home');
  const worktree = join(home, 'worktrees', 'work', 'task-7');
  mkdirSync(join(home, 'worktrees', 'work'), { recursive: true });
  sh(repo, 'worktree', 'add', '-q', '--no-track', '-b', BRANCH, worktree, 'origin/main');
  const head = commit(worktree, 'thing.txt', 'the thing\n');
  const args: GateArgs = { home, repo, worktree, branch: BRANCH, base: 'origin/main', deliver: 'branch', handsIn: 'agent', marker: join(home, 'markers', 'run 1.json'), test: null };
  return { repo, remote, home, worktree, head, args };
}

const flags = (a: GateArgs & { testTimeout?: number }) => [
  '--home', a.home, '--repo', a.repo, '--worktree', a.worktree, '--branch', a.branch, '--base', a.base, '--deliver', a.deliver, '--marker', a.marker,
  ...(a.handsIn === 'runner' ? ['--hands-in', 'runner'] : []),
  ...(a.test ? ['--test', a.test] : []),
  ...(a.testTimeout !== undefined ? ['--test-timeout', String(a.testTimeout)] : []),
];

function finish(child: ReturnType<typeof spawn>, input: unknown) {
  let err = '';
  child.stderr!.on('data', (c: Buffer) => (err += c));
  child.stdin!.end(JSON.stringify(input));
  return new Promise<{ code: number | null; err: string }>((done) => child.on('close', (code) => done({ code, err })));
}

const hookInput = (cwd: string, more: Record<string, unknown> = {}) => ({
  session_id: 'abc',
  hook_event_name: 'PreToolUse',
  tool_name: 'mcp__pm__submit_for_review',
  cwd,
  tool_input: { task_id: 7, summary: 'Added the thing.', ...more },
});

/** Runs the gate. `input`: what the call to submit_for_review carries. */
function gate(a: GateArgs & { testTimeout?: number }, input: Record<string, unknown> = {}) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', GATE, ...flags(a)], { cwd: a.worktree, stdio: ['pipe', 'ignore', 'pipe'] });
  return finish(child, hookInput(a.worktree, input));
}

const marker = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;

test('passes and writes the marker', async () => {
  const w = world();
  const before = sh(w.repo, 'for-each-ref');
  const res = await gate(w.args);
  assert.equal(res.code, 0, res.err);
  assert.deepEqual(
    { ...marker(w.args.marker), at: 'then' },
    { at: 'then', task_id: 7, branch: BRANCH, head: w.head, base: 'origin/main', base_head: sh(w.repo, 'rev-parse', 'origin/main'), tests: 'none', test_command: null, deliver: 'branch', pr_url: null },
  );
  assert.match(String(marker(w.args.marker).at), /^\d{4}-\d\d-\d\dT/);

  // With a test command that passes, the marker says they ran.
  const tested = await gate({ ...w.args, marker: join(w.home, 'markers', 'run 2.json'), test: 'test -f thing.txt' });
  assert.equal(tested.code, 0, tested.err);
  assert.equal(marker(join(w.home, 'markers', 'run 2.json')).tests, 'passed');
  assert.equal(marker(join(w.home, 'markers', 'run 2.json')).test_command, 'test -f thing.txt');

  // It checks, and changes nothing.
  assert.equal(sh(w.repo, 'for-each-ref'), before);
  assert.equal(sh(w.worktree, 'status', '--porcelain'), '');
  assert.equal(sh(w.worktree, 'rev-parse', 'HEAD'), w.head);
});

test('uncommitted work is refused', async () => {
  const w = world();
  writeFileSync(join(w.worktree, 'thing.txt'), 'changed\n');
  writeFileSync(join(w.worktree, 'new file.txt'), 'new\n');
  const res = await gate(w.args);
  assert.equal(res.code, 2);
  assert.match(res.err, /Not everything is committed/);
  assert.match(res.err, /thing\.txt/);
  assert.match(res.err, /new file\.txt/);
  assert.match(res.err, /call submit_for_review again/);
  assert.equal(existsSync(w.args.marker), false);
});

test('a branch behind the default branch is refused, with the rebase and force-with-lease advice', async () => {
  const w = world();
  // Somebody merged something into main since the task's branch was cut. Only a fetch shows it.
  pushFromElsewhere(w.remote, 'main', 'elsewhere.txt');
  sh(w.worktree, 'push', '-q', 'origin', BRANCH);
  const pr = await gate({ ...w.args, deliver: 'pr' }, { pr_url: 'https://github.com/o/r/pull/1' });
  assert.equal(pr.code, 2);
  assert.match(pr.err, /does not have the newest origin\/main/);
  assert.match(pr.err, /git rebase origin\/main/);
  assert.match(pr.err, /git push --force-with-lease/);
  assert.equal(existsSync(w.args.marker), false);

  // Where nothing is pushed, the advice does not speak of pushing.
  const local = await gate(w.args);
  assert.equal(local.code, 2);
  assert.match(local.err, /git rebase origin\/main/);
  assert.doesNotMatch(local.err, /push/);

  // The agent rebases; then it passes.
  sh(w.worktree, 'rebase', '-q', 'origin/main');
  const after = await gate(w.args);
  assert.equal(after.code, 0, after.err);
});

test('failing tests are refused with their output', async () => {
  const w = world();
  const res = await gate({ ...w.args, test: 'echo "1 test failed: expected 2, got 3"; echo "on standard error" >&2; exit 3' });
  assert.equal(res.code, 2);
  assert.match(res.err, /The tests fail/);
  assert.match(res.err, /exit code 3/);
  assert.match(res.err, /1 test failed: expected 2, got 3/);
  assert.match(res.err, /on standard error/);
  assert.equal(existsSync(w.args.marker), false);

  // Only the end of a long output is passed on.
  const long = await gate({ ...w.args, test: 'i=0; while [ $i -lt 2000 ]; do echo "line $i of the output"; i=$((i+1)); done; echo "the last line"; exit 1' });
  assert.equal(long.code, 2);
  assert.match(long.err, /the last line/);
  assert.doesNotMatch(long.err, /line 10 of the output/);
  assert.ok(long.err.length < 6000, `${long.err.length} characters`);
});

test('pr delivery: an unpushed commit is refused; a missing pr_url is refused', async () => {
  const w = world();
  const args: GateArgs = { ...w.args, deliver: 'pr' };
  const url = 'https://github.com/o/r/pull/12';

  const unpushed = await gate(args, { pr_url: url });
  assert.equal(unpushed.code, 2);
  assert.match(unpushed.err, /is not pushed/);
  assert.match(unpushed.err, new RegExp(`git push -u origin ${BRANCH}`));

  sh(w.worktree, 'push', '-q', 'origin', BRANCH);
  const noUrl = await gate(args);
  assert.equal(noUrl.code, 2);
  assert.match(noUrl.err, /no pr_url/);
  assert.match(noUrl.err, /gh pr create/);
  const blank = await gate(args, { pr_url: '  ' });
  assert.equal(blank.code, 2);

  const ok = await gate(args, { pr_url: url });
  assert.equal(ok.code, 0, ok.err);
  assert.equal(marker(args.marker).pr_url, url);
  assert.equal(marker(args.marker).deliver, 'pr');

  // One more commit after the push: what is on the remote is not what was tested.
  const next = commit(w.worktree, 'more.txt', 'more\n');
  const stale = await gate({ ...args, marker: join(w.home, 'markers', 'run 2.json') }, { pr_url: url });
  assert.equal(stale.code, 2);
  assert.match(stale.err, /is not what is here/);
  assert.match(stale.err, new RegExp(next.slice(0, 7)));
  assert.equal(existsSync(join(w.home, 'markers', 'run 2.json')), false);
});

test('another branch is refused with no advice about pushing', async () => {
  const w = world();
  sh(w.worktree, 'switch', '-q', '-c', 'something-else');
  const res = await gate({ ...w.args, deliver: 'pr' }, { pr_url: 'https://github.com/o/r/pull/12' });
  assert.equal(res.code, 2);
  assert.match(res.err, /is on the branch "something-else"/);
  assert.match(res.err, new RegExp(`git switch ${BRANCH}`));
  assert.doesNotMatch(res.err, /push/i);
  assert.equal(existsSync(w.args.marker), false);

  // No branch at all (a commit checked out by its id) is refused the same way.
  sh(w.worktree, 'checkout', '-q', '--detach', 'HEAD');
  const detached = await gate(w.args);
  assert.equal(detached.code, 2);
  assert.match(detached.err, /is on no branch/);
});

test('a test command that outlives its limit is refused', async () => {
  const w = world();
  const pidFile = join(w.home, 'test.pid');
  const started = Date.now();
  const res = await gate({ ...w.args, test: `echo $$ > '${pidFile}'; echo "started the suite"; sleep 30`, testTimeout: 0.5 });
  assert.equal(res.code, 2);
  assert.ok(Date.now() - started < 10_000, 'it did not wait for the command');
  assert.match(res.err, /did not finish in/);
  assert.match(res.err, /started the suite/);
  assert.equal(existsSync(w.args.marker), false);
  const pid = Number(readFileSync(pidFile, 'utf8'));
  await until(() => !alive(pid), 'the test command to be stopped', 5000);
});

test('what it cannot check, it refuses', async () => {
  const w = world();
  // The remote is gone: no fetch, so nobody knows whether the branch is up to date.
  sh(w.repo, 'remote', 'set-url', 'origin', join(w.home, 'no-such-remote.git'));
  const res = await gate(w.args);
  assert.equal(res.code, 2);
  assert.match(res.err, /could not be done/);
  assert.equal(existsSync(w.args.marker), false);

  const noArgs = await finish(spawn(process.execPath, ['--disable-warning=ExperimentalWarning', GATE, '--home', w.home], { stdio: ['pipe', 'ignore', 'pipe'] }), hookInput(w.worktree));
  assert.equal(noArgs.code, 2);
  assert.match(noArgs.err, /could not be done, so the hand-in is refused: The gate was started without --repo\./);
});

test('the settings of a run refuse merging a pull request, whatever the permission mode', () => {
  const settings = JSON.parse(runSettings({ gate: world().args, allowedServers: null })) as { permissions?: { deny?: string[] } };
  // The prompt says the user merges. This is the stop for an agent that tries anyway: no step ever needs it.
  assert.deepEqual(settings.permissions?.deny, ['Bash(gh pr merge:*)']);
});

test('the settings of a run ask for thinking summaries, load every tool server, and guard Bash beside the gate', () => {
  const settings = JSON.parse(runSettings({ gate: world().args, allowedServers: null })) as Record<string, unknown> & {
    hooks: { PreToolUse: { matcher: string; hooks: { command: string; timeout: number; onFailure: string }[] }[] };
  };
  assert.equal(settings.showThinkingSummaries, true);
  assert.equal('allowedMcpServers' in settings, false);
  const [gate, bash] = settings.hooks.PreToolUse;
  assert.equal(gate.matcher, GATE_MATCHER);
  assert.equal(bash.matcher, '^Bash$');
  assert.equal(bash.hooks[0].onFailure, 'block');
  assert.ok(bash.hooks[0].command.endsWith("guard.ts' 'command'"), bash.hooks[0].command);
});

test('the gate hook has the matcher, a timeout and onFailure block', async () => {
  const w = world();
  // A folder with a space and an apostrophe in its name: the command must survive a shell.
  const odd = join(w.home, "it's here");
  mkdirSync(odd);
  const args: GateArgs = { ...w.args, marker: join(odd, 'marker.json'), test: `test "$(cat thing.txt)" = 'the thing'` };
  const settingsOf = (a: GateArgs) => runSettings({ gate: a, allowedServers: null });
  const settings = JSON.parse(settingsOf(args)) as { hooks: { PreToolUse: { matcher: string; hooks: { type: string; command: string; timeout: number; onFailure: string }[] }[] } };
  assert.equal(settings.hooks.PreToolUse.length, 2);
  const [entry] = settings.hooks.PreToolUse;
  assert.equal(entry.matcher, '^mcp__.*__submit_for_review$');
  assert.ok(new RegExp(entry.matcher).test('mcp__pm__submit_for_review'));
  assert.ok(!new RegExp(entry.matcher).test('mcp__pm__submit_plan'));
  assert.equal(entry.hooks.length, 1);
  const [hook] = entry.hooks;
  assert.equal(hook.type, 'command');
  // A hook that fails or times out must block the call: without this the call goes through.
  assert.equal(hook.onFailure, 'block');
  // Longer than the tests may take (20 minutes by default), with room for the fetch.
  assert.ok(hook.timeout >= 20 * 60 + 120, String(hook.timeout));
  assert.ok(settingsOf({ ...args, testTimeout: 60 }).includes('"timeout":360'));
  assert.ok(hook.command.includes(process.execPath));
  assert.ok(hook.command.includes(GATE));

  // The command as the CLI runs it: through a shell, in the worktree, the call on standard input.
  const res = await finish(spawn('sh', ['-c', hook.command], { cwd: w.worktree, stdio: ['pipe', 'ignore', 'pipe'] }), hookInput(w.worktree));
  assert.equal(res.code, 0, res.err);
  assert.equal(marker(args.marker).tests, 'passed');
});

test('where the runner pushes, an unpushed branch passes, and no refusal speaks of pushing', async () => {
  const w = world();
  const args: GateArgs = { ...w.args, deliver: 'pr', handsIn: 'runner' };
  const ok = await gate(args);
  assert.equal(ok.code, 0, ok.err);
  assert.equal(marker(args.marker).head, w.head);
  assert.equal(marker(args.marker).pr_url, null);
  assert.equal(sh(w.remote, 'for-each-ref', '--format=%(refname)', 'refs/heads/pm'), '', 'the gate pushed nothing either');

  pushFromElsewhere(w.remote, 'main', 'elsewhere.txt');
  const behind = await gate(args);
  assert.equal(behind.code, 2);
  assert.match(behind.err, /git rebase origin\/main/);
  assert.doesNotMatch(behind.err, /push/);
});

test('the hook of a run says who pushes', () => {
  const w = world();
  const said = (handsIn: GateArgs['handsIn']) => runSettings({ gate: { ...w.args, handsIn }, allowedServers: null });
  assert.match(said('runner'), /'--hands-in' 'runner'/);
  assert.match(said('agent'), /'--hands-in' 'agent'/);
});
