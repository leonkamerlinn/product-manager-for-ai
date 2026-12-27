// The runner's commands, each run as the process a person (or launchd) would start.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { startServer } from '../server/app.ts';
import type { RunnerInfo, TaskDetail } from '../server/domain/types.ts';
import { noteServers } from '../runner/servers.ts';
import { createClient } from '../runner/client.ts';
import { loadConfig, saveConfig, type RunnerConfig } from '../runner/config.ts';
import { readStatus, writeStatus, type RunnerStatus } from '../runner/status.ts';
import { isolateGit, makeRepo, makeRepoWithRemote, sh, tmp } from './support/git.ts';
import { fakeClaudeCommand, until } from './support/runner.ts';

isolateGit();

const INDEX = join(import.meta.dirname, '..', 'runner', 'index.ts');

/** Starts a command of the runner. `done` gives how it ended; `out` is what it printed so far. */
function start(home: string, ...args: string[]) {
  return startWith({}, home, ...args);
}
function startWith(env: Record<string, string>, home: string, ...args: string[]) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', INDEX, ...args], {
    // A test's runner does not keep this Mac awake.
    env: { ...process.env, PLANDESK_HOME: home, PLANDESK_CAFFEINATE: '0', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const got = { out: '', err: '' };
  child.stdout.on('data', (c: Buffer) => (got.out += c));
  child.stderr.on('data', (c: Buffer) => (got.err += c));
  const done = new Promise<{ code: number | null; out: string; err: string }>((resolve) => child.on('close', (code) => resolve({ code, ...got })));
  return { child, got, done };
}
const run = (home: string, ...args: string[]) => start(home, ...args).done;

async function desk() {
  const server = await startServer({ dataDir: tmp('data'), port: 0, helper: async () => ({ text: 'stub' }) });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const get = async (path: string) => (await fetch(base + path)).json() as Promise<any>;
  return {
    server,
    base,
    get,
    runner: async () => ((await get('/api/projects')) as { name: string; runner: RunnerInfo | null }[]).find((p) => p.name === 'alpha')?.runner ?? null,
    close: async () => {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    },
  };
}

function configFor(base: string, repo: string, bin: string): RunnerConfig {
  const fake = { command: fakeClaudeCommand(bin), permission_mode: 'auto' as const, mcp_server: 'pm', strict_mcp: false };
  return { server: base, max_active_tasks: 2, default_profile: 'claude', paused: false, run_timeout_minutes: 120, drivers: { claude: fake, claude2: fake }, repos: { alpha: { path: repo } }, orchestrator: { model: 'opus', effort: 'high', review: false }, antigravity: { on: false, command: 'agy' } };
}

test('add puts a repository in the config, named after its folder', async () => {
  const home = tmp('home');
  const { repo } = makeRepoWithRemote(); // …/work, with a remote that is a folder
  mkdirSync(join(repo, 'src', 'deep'), { recursive: true });

  const added = await run(home, 'add', join(repo, 'src', 'deep'));
  assert.equal(added.code, 0, added.err);
  assert.match(added.out, new RegExp(`Added "work" \\(${repo}\\)\\.`));
  assert.match(added.out, /Its work stays on a branch here: nothing is pushed/);
  assert.deepEqual(loadConfig(home).repos, { work: { path: repo } });

  const again = await run(home, 'add', repo);
  assert.equal(again.code, 0);
  assert.match(again.out, /"work" is already in the config/);

  // Another repository whose folder has the same name.
  const other = makeRepoWithRemote().repo;
  const clash = await run(home, 'add', other);
  assert.equal(clash.code, 1);
  assert.match(clash.err, /A repository named "work" is already in the config/);
  assert.deepEqual(loadConfig(home).repos, { work: { path: repo } });

  const github = makeRepo();
  sh(github, 'remote', 'add', 'origin', 'git@github.com:someone/thing.git');
  const pr = await run(home, 'add', github);
  assert.equal(pr.code, 0, pr.err);
  assert.match(pr.out, /Its work is handed in as a pull request on GitHub/);
  // What else the file says is kept.
  assert.equal(Object.keys(loadConfig(home).repos).length, 2);

  const none = await run(home, 'add', tmp('plain'));
  assert.equal(none.code, 1);
  assert.match(none.err, /is not inside a git repository/);
  const missing = await run(home, 'add');
  assert.equal(missing.code, 1);
  assert.match(missing.err, /Usage:/);
});

test('add leaves a broken config file alone', async () => {
  const home = tmp('home');
  writeFileSync(join(home, 'config.json'), '{ "max_active_tasks": "many" }');
  const res = await run(home, 'add', makeRepo());
  assert.equal(res.code, 1);
  assert.match(res.err, /max_active_tasks must be a whole number from 1 to 64/);
  assert.equal(readFileSync(join(home, 'config.json'), 'utf8'), '{ "max_active_tasks": "many" }');
});

test('status says when the runner is not running, and what it does when it is', async () => {
  const home = tmp('home');
  const off = await run(home, 'status');
  assert.equal(off.code, 1);
  assert.match(off.out, /The runner is not running\./);

  const status: RunnerStatus = {
    version: 1,
    pid: process.pid,
    runner_id: 'runner-test-0001',
    host: 'test-mac',
    runner_version: '0.1.0',
    server: 'http://127.0.0.1:4317',
    updated_at: new Date().toISOString(),
    connection: 'connected',
    connection_detail: '',
    paused: false,
    max_active_tasks: 2,
    running: [{ task_id: 12, title: 'Add CSV export', project: 'alpha', profile: 'claude', step: 'claim', attempt: 2, started_at: new Date(Date.now() - 125_000).toISOString(), pid: 4250 }],
    waiting: 1,
    skipped: [{ task_id: 13, reason: 'The runner gave up on this step. Press Try again on the task.' }],
    profiles: [
      { name: 'claude', ok: true, detail: '2.1.341 (Claude Code)', limited_until: null },
      { name: 'claude2', ok: false, detail: 'claude is not installed or not on the PATH.', limited_until: null },
    ],
    config_error: '/x/config.json is not valid JSON: Unexpected end of JSON input',
    last_problem: { at: '2026-12-11T09:00:00.000Z', message: 'The runner stopped trying task #9.' },
  };
  writeStatus(home, status);
  const on = await run(home, 'status');
  assert.equal(on.code, 0, on.err);
  assert.match(on.out, /The runner on test-mac is connected to http:\/\/127\.0\.0\.1:4317\./);
  assert.match(on.out, /Running \(1 of 2\):\n  #12 Add CSV export \(alpha\): step claim with claude, attempt 2, for 2 min/);
  assert.match(on.out, /Waiting \(1\):\n  #13: The runner gave up on this step\. Press Try again on the task\./);
  assert.match(on.out, /claude: ok, 2\.1\.341 \(Claude Code\)/);
  assert.match(on.out, /claude2: not usable: claude is not installed or not on the PATH\./);
  assert.match(on.out, /The config file is wrong, so the last good one is in use: \/x\/config\.json is not valid JSON/);
  assert.match(on.out, /Last problem \(2026-12-11T09:00:00\.000Z\): The runner stopped trying task #9\./);

  const json = await run(home, 'status', '--json');
  assert.deepEqual(JSON.parse(json.out), status);

  writeStatus(home, { ...status, connection: 'sign_in_needed', connection_detail: 'Token expired', paused: true, running: [], updated_at: new Date().toISOString() });
  const signIn = await run(home, 'status');
  assert.match(signIn.out, /The runner on test-mac needs a sign-in for http:\/\/127\.0\.0\.1:4317: Token expired/);
  assert.match(signIn.out, /It is paused: it starts nothing\./);
  assert.match(signIn.out, /Nothing is running\./);

  // A file nobody has written for more than 90 seconds is a runner that is gone.
  writeStatus(home, { ...status, updated_at: new Date(Date.now() - 91_000).toISOString() });
  const stale = await run(home, 'status');
  assert.equal(stale.code, 1);
  assert.match(stale.out, /The runner is not running\./);
});

test('run says hello and keeps a status file; a signal stops it cleanly; a second one is refused', async () => {
  const d = await desk();
  const home = tmp('home');
  saveConfig(home, configFor(d.base, makeRepoWithRemote().repo, tmp('bin')));
  const first = start(home, 'run');
  try {
    const seen = await until(async () => ((await d.runner())?.connected ? d.runner() : null), 'the hello');
    const id = readFileSync(join(home, 'runner-id'), 'utf8').trim();
    assert.equal(seen!.id, id);
    assert.match(seen!.version, /^\d+\.\d+\.\d+/);
    assert.deepEqual(seen!.projects, [{ name: 'alpha', deliver: 'branch' }]);
    const status = await until(() => readStatus(home), 'the status file');
    assert.equal(status.pid, first.child.pid);
    assert.equal(status.connection, 'connected');
    await until(() => /The runner is up/.test(first.got.out), 'the line that says it is up');

    const second = await run(home, 'run');
    assert.equal(second.code, 1);
    assert.match(second.err, new RegExp(`A runner is already running here \\(process ${first.child.pid}\\)`));
    assert.equal((await d.runner())!.connected, true, 'the refused one did not say it stops');

    // Just after the Mac slept, the file is old and the runner is there: it answers on its socket.
    writeStatus(home, { ...readStatus(home)!, updated_at: new Date(Date.now() - 91_000).toISOString() });
    const third = await run(home, 'run');
    assert.equal(third.code, 1);
    assert.match(third.err, /A runner is already running here/);

    first.child.kill('SIGTERM');
    const ended = await first.done;
    assert.equal(ended.code, 0, ended.err);
    assert.equal((await d.runner())!.connected, false);
    assert.equal(existsSync(join(home, 'status.json')), false);
  } finally {
    first.child.kill('SIGKILL');
    await d.close();
  }
});

test('run with a broken config file stays up, says what is wrong, and goes on when the file is put right', async () => {
  const d = await desk();
  const home = tmp('home');
  writeFileSync(join(home, 'config.json'), '{ "server": ');
  const proc = start(home, 'run');
  try {
    const status = await until(() => readStatus(home), 'the status file');
    assert.match(status.config_error!, /config\.json is not valid JSON/);
    assert.equal(status.connection, 'reconnecting');
    assert.equal(proc.child.exitCode, null, 'it did not exit');
    assert.equal(await d.runner(), null, 'nothing was said to any Plan desk meanwhile');

    saveConfig(home, configFor(d.base, makeRepoWithRemote().repo, tmp('bin')));
    await until(async () => (await d.runner())?.connected, 'the hello, once the file is right');
    await until(() => readStatus(home)?.config_error === null && readStatus(home)?.connection === 'connected', 'the status to say so');

    proc.child.kill('SIGINT');
    assert.equal((await proc.done).code, 0);
    assert.equal((await d.runner())!.connected, false);
  } finally {
    proc.child.kill('SIGKILL');
    await d.close();
  }
});

test('run follows a changed server: the same process says hello to the Plan desk the file now names', async () => {
  // Where nothing answers: a runner started before the address of the hosted Plan desk was written.
  // The port is held for the whole test. One that was only closed can be given to the next server
  // that starts (Linux does), and the runner would then find a Plan desk there.
  const dead = createServer((socket) => socket.destroy());
  await new Promise<void>((r) => dead.listen(0, '127.0.0.1', r));
  const gone = { base: `http://127.0.0.1:${(dead.address() as AddressInfo).port}` };
  const first = await desk();
  const second = await desk();
  const home = tmp('home');
  const repo = makeRepoWithRemote().repo;
  const bin = tmp('bin');
  saveConfig(home, configFor(gone.base, repo, bin));
  const proc = start(home, 'run');
  const at = (base: string) => until(() => (readStatus(home)?.server === base && readStatus(home)?.connection === 'connected' ? readStatus(home) : null), `the status to name ${base}`);
  try {
    await until(() => readStatus(home)?.connection === 'reconnecting', 'the status to say nothing answers');

    saveConfig(home, configFor(first.base, repo, bin));
    await until(async () => (await first.runner())?.connected, 'the hello to the Plan desk the file names');
    assert.equal((await at(first.base))!.pid, proc.child.pid, 'the same process: nobody restarted it');

    // From one Plan desk to another: the one it leaves hears that it is gone.
    saveConfig(home, configFor(second.base, repo, bin));
    await until(async () => (await second.runner())?.connected, 'the hello to the second Plan desk');
    await until(async () => (await first.runner())?.connected === false, 'the goodbye to the first');
    assert.equal((await at(second.base))!.pid, proc.child.pid);
    assert.equal(proc.child.exitCode, null);

    proc.child.kill('SIGTERM');
    assert.equal((await proc.done).code, 0);
    assert.equal((await second.runner())!.connected, false);
    assert.equal(existsSync(join(home, 'status.json')), false);
  } finally {
    proc.child.kill('SIGKILL');
    dead.close();
    await first.close();
    await second.close();
  }
});

test('run that never gets a good config file still stops cleanly', async () => {
  const home = tmp('home');
  writeFileSync(join(home, 'config.json'), '[]');
  const proc = start(home, 'run');
  try {
    const status = await until(() => readStatus(home), 'the status file');
    assert.match(status.config_error!, /must hold one JSON object/);
    proc.child.kill('SIGTERM');
    assert.equal((await proc.done).code, 0);
    assert.equal(existsSync(join(home, 'status.json')), false);
  } finally {
    proc.child.kill('SIGKILL');
  }
});

test('retry starts a step the runner gave up on', async () => {
  const d = await desk();
  const home = tmp('home');
  saveConfig(home, configFor(d.base, makeRepoWithRemote().repo, tmp('bin')));
  writeFileSync(join(home, 'runner-id'), 'runner-test-0001\n');
  try {
    const client = createClient({ server: d.base });
    await client.hello({ id: 'runner-test-0001', host: 'test-mac', version: '0.1.0', projects: [{ name: 'alpha', deliver: 'branch' }], drivers: [], max_active_tasks: 2, running: 0, paused: false });
    const made = await fetch(`${d.base}/api/tasks`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project: 'alpha', kind: 'feature', title: 'Stuck', body: '', released: true }) });
    const { id } = (await made.json()) as { id: number };

    const early = await run(home, 'retry', String(id));
    assert.equal(early.code, 1);
    assert.match(early.err, new RegExp(`The runner has not given up on task #${id}\\.`));

    await client.setRuntime(id, { runner_id: 'runner-test-0001', state: 'gave_up', agent_profile: 'claude', session_id: 'abc', item_key: 'claim', attempts: 3, detail: 'The agent ended its reply without doing the step.' });
    const res = await run(home, 'retry', `#${id}`);
    assert.equal(res.code, 0, res.err);
    assert.match(res.out, new RegExp(`Task #${id} will be tried again\\.`));
    const runtime = ((await d.get(`/api/tasks/${id}`)) as TaskDetail).runtime!;
    assert.deepEqual([runtime.state, runtime.attempts, runtime.detail, runtime.session_id, runtime.item_key, runtime.agent_profile], ['stopped', 0, '', 'abc', 'claim', 'claude']);

    const unknown = await run(home, 'retry', '999');
    assert.equal(unknown.code, 1);
    assert.match(unknown.err, /The runner has not given up on task #999\./);
    const words = await run(home, 'retry', 'soon');
    assert.equal(words.code, 1);
    assert.match(words.err, /Usage:/);
  } finally {
    await d.close();
  }
});

test('an unknown command prints the commands', async () => {
  const res = await run(tmp('home'), 'dance');
  assert.equal(res.code, 1);
  assert.match(res.err, /Usage:/);
  for (const command of ['run', 'add <path>', 'status', 'retry <task>']) assert.ok(res.err.includes(command), command);
  const help = await run(tmp('home'), '--help');
  assert.equal(help.code, 0);
  assert.match(help.out, /Usage:/);
});

test('run keeps the Mac awake for as long as it runs', { skip: process.platform !== 'darwin' && 'caffeinate is part of macOS' }, async (t) => {
  const d = await desk();
  t.after(d.close);
  const home = tmp('home');
  const bin = tmp('bin');
  saveConfig(home, configFor(d.base, makeRepo(), bin));
  // In the place of /usr/bin/caffeinate: it writes down how it was started.
  const seen = join(bin, 'caffeinate-args');
  const standIn = join(bin, 'caffeinate');
  writeFileSync(standIn, `#!/bin/sh\necho "$@" > '${seen}'\n`, { mode: 0o755 });

  const runner = startWith({ PLANDESK_CAFFEINATE: standIn }, home, 'run');
  t.after(() => void runner.child.kill('SIGKILL'));
  await until(() => existsSync(seen), 'caffeinate to be started');
  // No idle sleep, no disk sleep, no system sleep; and it ends with the runner, however that ends.
  assert.equal(readFileSync(seen, 'utf8').trim(), `-ims -w ${runner.child.pid}`);
  runner.child.kill('SIGTERM');
  assert.equal((await runner.done).code, 0);
});

test('doctor lists what it checked: 0 when all is well, 1 with what is wrong', async () => {
  const home = tmp('home');
  const bin = tmp('bin');
  const config = configFor('http://127.0.0.1:9', makeRepo(), bin);
  saveConfig(home, config);
  const well = await run(home, 'doctor');
  assert.equal(well.code, 0, well.out + well.err);
  assert.match(well.out, /^ok  Profile claude: \d/m);
  assert.match(well.out, /^ok  Project alpha: /m);
  assert.match(well.out, /Nothing is wrong\./);

  saveConfig(home, { ...config, drivers: { ...config.drivers, claude2: { ...config.drivers.claude2, command: join(bin, 'no-such-cli') } } });
  const ill = await run(home, 'doctor');
  assert.equal(ill.code, 1);
  assert.match(ill.out, /^no  Profile claude2: .*no-such-cli is not installed or not on the PATH\.$/m);
  assert.match(ill.out, /^ok  Profile claude: /m);
});

test('login at a Plan desk in local mode says that none is needed', async (t) => {
  const d = await desk();
  t.after(d.close);
  const home = tmp('home');
  saveConfig(home, configFor(d.base, makeRepo(), tmp('bin')));
  const done = await run(home, 'login');
  assert.equal(done.code, 0, done.err);
  assert.match(done.out, /runs in local mode: it needs no sign-in/);
  assert.equal(existsSync(join(home, 'credentials.json')), false);
});

test('help lists every command', async () => {
  const help = await run(tmp('home'), 'help');
  assert.equal(help.code, 0);
  for (const command of ['run', 'login', 'add <path>', 'remove <project>', 'config', 'set <key> <value>', 'doctor', 'install', 'uninstall', 'status [--json]', 'retry <task>']) {
    assert.match(help.out, new RegExp(`^  ${command.replace(/[[\]<>]/g, '\\$&')}\\s`, 'm'), command);
  }
});

/** The six modes of the CLI, in the order the runner lists them. */
const MODES = ['acceptEdits', 'auto', 'bypassPermissions', 'manual', 'dontAsk', 'plan'];

test('config prints the settings in use, for a person and for the app', async () => {
  const home = tmp('home');
  const shop = makeRepo();
  sh(shop, 'remote', 'add', 'origin', 'https://github.com/acme/shop.git');
  const notes = makeRepo();
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({
      server: 'https://desk.example',
      max_active_tasks: 3,
      default_profile: 'claude2',
      run_timeout_minutes: 90,
      drivers: { claude: { mcp_servers: ['playwright'] }, claude2: { config_dir: '~/.claude-2', permission_mode: 'plan', strict_mcp: true } },
      repos: { shop: { path: shop, test_command: 'npm test', deliver: 'branch' }, notes: { path: notes }, gone: { path: join(home, 'no-such-folder') } },
    }),
  );
  noteServers(home, 'claude2', ['pm', 'playwright']);
  const before = readFileSync(join(home, 'config.json'), 'utf8');

  const res = await run(home, 'config');
  assert.equal(res.code, 0, res.err);
  const got = JSON.parse(res.out);
  assert.equal(got.file, join(home, 'config.json'));
  // What the file leaves out is there with its default.
  assert.equal(got.config.drivers.claude.permission_mode, 'auto');
  assert.equal(got.config.paused, false);
  // What the remote decides, whatever `deliver` says; a folder that cannot be asked pushes nothing.
  assert.deepEqual(got.remote_delivers, { shop: 'pr', notes: 'branch', gone: 'branch' });
  assert.deepEqual(got.permission_modes, MODES);
  // The tool servers the runner has seen per account: what the window offers to choose from.
  assert.deepEqual(got.servers_seen, { claude2: ['playwright', 'pm'] });
  assert.equal(readFileSync(join(home, 'config.json'), 'utf8'), before);

  // The Swift tests decode this file. A change to what `config` prints fails here until the
  // fixture is that output again, which is when the app's model gets the change.
  const fixture = join(import.meta.dirname, '..', 'apps', 'macos', 'Tests', 'PlanDeskCoreTests', 'Fixtures', 'config.json');
  assert.equal(res.out.replaceAll(shop, '/Users/me/code/shop').replaceAll(notes, '/Users/me/code/notes').replaceAll(home, '/Users/me/.plandesk'), readFileSync(fixture, 'utf8'));

  const fresh = tmp('home');
  const none = await run(fresh, 'config');
  assert.equal(none.code, 0, none.err);
  assert.equal(JSON.parse(none.out).config.server, 'http://127.0.0.1:4317');
  assert.equal(existsSync(join(fresh, 'config.json')), false);

  writeFileSync(join(fresh, 'config.json'), '{ "max_active_tasks": "many" }');
  const broken = await run(fresh, 'config');
  assert.equal(broken.code, 1);
  assert.match(broken.err, /max_active_tasks must be a whole number from 1 to 64/);
  assert.equal(broken.out, '');

  const words = await run(home, 'config', 'now');
  assert.equal(words.code, 1);
  assert.match(words.err, /Usage:/);
});

test('config prints every line of its own: a character that ends a line for the app is written as an escape', async () => {
  const home = tmp('home');
  writeFileSync(join(home, 'config.json'), JSON.stringify({ repos: { shop: { path: makeRepo() } } }));
  // Pasted from a web page: a line separator, a paragraph separator and a "next line" inside a command.
  const command = 'echo a\u2028b\u2029c\u0085d';
  const set = await run(home, 'set', '--json', JSON.stringify({ repos: { shop: { test_command: command } } }));
  assert.equal(set.code, 0, set.err);
  assert.equal(loadConfig(home).repos.shop.test_command, command);

  const res = await run(home, 'config');
  assert.equal(res.code, 0, res.err);
  // The menu bar app reads the output line by line, and Foundation ends a line at each of these
  // three: left as they are, they cut a line of the settings in two and the window reads nothing.
  assert.doesNotMatch(res.out, /[\u0085\u2028\u2029]/);
  assert.match(res.out, /"test_command": "echo a\\u2028b\\u2029c\\u0085d"/);
  assert.equal(JSON.parse(res.out).config.repos.shop.test_command, command);
});

test('set changes one setting, says what it changed, and writes nothing when nothing changes', async () => {
  const home = tmp('home');
  const file = join(home, 'config.json');
  writeFileSync(file, JSON.stringify({ repos: { shop: { path: makeRepo() } } }));

  const one = await run(home, 'set', 'default_profile', 'claude2');
  assert.equal(one.code, 0, one.err);
  assert.match(one.out, /^Set default_profile: "claude2"$/m);
  assert.match(one.out, /A runner that is running picks it up in a few seconds\./);
  assert.equal(loadConfig(home).default_profile, 'claude2');

  // A write puts a new file in the place of the old one: the same file means nothing was written.
  const written = statSync(file).ino;
  const again = await run(home, 'set', 'default_profile', 'claude2');
  assert.equal(again.code, 0, again.err);
  assert.match(again.out, /Nothing changed: the config already says that\./);
  assert.equal(statSync(file).ino, written);

  const command = await run(home, 'set', 'repos.shop.test_command', 'npm test');
  assert.match(command.out, /^Set repos\.shop\.test_command: "npm test"$/m);
  assert.equal(loadConfig(home).repos.shop.test_command, 'npm test');
  const back = await run(home, 'set', 'repos.shop.test_command', '--default');
  assert.equal(back.code, 0, back.err);
  assert.match(back.out, /^Took out repos\.shop\.test_command\.$/m);
  assert.equal('test_command' in loadConfig(home).repos.shop, false);

  const moved = await run(home, 'set', 'server', 'https://desk.example');
  assert.equal(moved.code, 0, moved.err);
  assert.match(moved.out, /stops what it runs and starts over with the new Plan desk/);
  assert.doesNotMatch(moved.out, /picks it up in a few seconds/);

  for (const args of [[], ['paused'], ['a', 'b', 'c'], ['--json']]) {
    const res = await run(home, 'set', ...args);
    assert.equal(res.code, 1, args.join(' '));
    assert.match(res.err, /Usage:/, args.join(' '));
  }
});

test('set --json changes several settings in one write, and keeps what it does not name', async () => {
  const home = tmp('home');
  const file = join(home, 'config.json');
  writeFileSync(file, JSON.stringify({ server: 'http://127.0.0.1:1', note: 'mine', repos: { shop: { path: makeRepo() } } }));

  const res = await run(home, 'set', '--json', '{"drivers":{"claude2":{"permission_mode":"plan"}},"max_active_tasks":3}');
  assert.equal(res.code, 0, res.err);
  assert.match(res.out, /^Set drivers\.claude2\.permission_mode: "plan"$/m);
  assert.match(res.out, /^Set max_active_tasks: 3$/m);
  // The account keeps the folder of its own sign-in, which the patch did not name.
  const account = loadConfig(home).drivers.claude2;
  assert.equal(account.config_dir, '~/.claude-2');
  assert.equal(account.permission_mode, 'plan');
  assert.equal(loadConfig(home).max_active_tasks, 3);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).note, 'mine');

  // What somebody else changed meanwhile (the menu's Pause) stays.
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), paused: true }));
  const later = await run(home, 'set', '--json', '{"run_timeout_minutes":90}');
  assert.equal(later.code, 0, later.err);
  assert.equal(loadConfig(home).paused, true);
  assert.equal(loadConfig(home).run_timeout_minutes, 90);
  assert.equal(loadConfig(home).max_active_tasks, 3);
});

test('set refuses what it may not do, and leaves the file as it was', async () => {
  const home = tmp('home');
  const file = join(home, 'config.json');
  writeFileSync(file, JSON.stringify({ repos: { shop: { path: makeRepo() } } }));
  const before = readFileSync(file, 'utf8');

  const refused: [string[], RegExp][] = [
    [['run_timeout_minutes', '0'], /^run_timeout_minutes must be a whole number of minutes from 1 to 1440\.$/m],
    [['max_tasks', '3'], /max_tasks is not a setting/],
    [['drivers.cluade2.permission_mode', 'plan'], /No account named "cluade2"/],
    [['drivers.claude.permission_mode', 'bypassPermissions'], /bypassPermissions is chosen only by hand/],
    [['--json', '{"repos":{"shop":null}}'], /takes no account and no repository out/],
    [['--json', '{"paused":'], /The patch is not valid JSON/],
  ];
  for (const [args, said] of refused) {
    const res = await run(home, 'set', ...args);
    assert.equal(res.code, 1, args.join(' '));
    assert.match(res.err, said);
    assert.equal(res.out, '', args.join(' '));
    assert.equal(readFileSync(file, 'utf8'), before, args.join(' '));
  }
  // The sentence about bypassPermissions names the file to write it in.
  assert.ok((await run(home, 'set', 'drivers.claude.permission_mode', 'bypassPermissions')).err.includes(file));

  // A config file that does not load is the user's to put right.
  writeFileSync(file, '{ "max_active_tasks": "many" }');
  const broken = await run(home, 'set', 'paused', 'true');
  assert.equal(broken.code, 1);
  assert.match(broken.err, /max_active_tasks must be a whole number from 1 to 64/);
  assert.equal(readFileSync(file, 'utf8'), '{ "max_active_tasks": "many" }');
});

test('remove takes a repository out of the config and leaves everything of it on the disk', async () => {
  const home = tmp('home');
  const shop = makeRepo();
  const notes = makeRepo();
  writeFileSync(join(home, 'config.json'), JSON.stringify({ repos: { shop: { path: shop }, notes: { path: notes } } }));

  const unknown = await run(home, 'remove', 'shp');
  assert.equal(unknown.code, 1);
  assert.match(unknown.err, /No repository named "shp" is in the config/);

  const running: RunnerStatus = {
    version: 1,
    pid: process.pid,
    runner_id: 'runner-test-0001',
    host: 'test-mac',
    runner_version: '0.1.0',
    server: 'http://127.0.0.1:4317',
    updated_at: new Date().toISOString(),
    connection: 'connected',
    connection_detail: '',
    paused: false,
    max_active_tasks: 2,
    running: [{ task_id: 12, title: 'Add CSV export', project: 'shop', profile: 'claude', step: 'build', attempt: 1, started_at: new Date().toISOString(), pid: 4250 }],
    waiting: 0,
    skipped: [],
    profiles: [],
    config_error: null,
    last_problem: null,
  };
  writeStatus(home, running);
  const busy = await run(home, 'remove', 'shop');
  assert.equal(busy.code, 1);
  assert.match(busy.err, /Task #12 of "shop" is running a step now/);
  assert.equal('shop' in loadConfig(home).repos, true);
  // A step of one project does not keep another one in.
  const other = await run(home, 'remove', 'notes');
  assert.equal(other.code, 0, other.err);
  assert.deepEqual(Object.keys(loadConfig(home).repos), ['shop']);

  // A status file nobody has written for two minutes is of a runner that is gone.
  writeStatus(home, { ...running, updated_at: new Date(Date.now() - 120_000).toISOString() });
  const done = await run(home, 'remove', 'shop');
  assert.equal(done.code, 0, done.err);
  assert.match(done.out, /^Removed "shop" from the config\.$/m);
  assert.match(done.out, /its branches and its worktrees under .* are left as they are/);
  assert.ok(done.out.includes(shop), done.out);
  assert.deepEqual(loadConfig(home).repos, {});
  assert.equal(existsSync(join(shop, 'README.md')), true);

  for (const args of [[], ['a', 'b']]) {
    const res = await run(home, 'remove', ...args);
    assert.equal(res.code, 1, args.join(' '));
    assert.match(res.err, /Usage:/, args.join(' '));
  }
});
