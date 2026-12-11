// The runner's commands: `npm run runner -- <command>`, or `node runner/index.ts <command>`.
import { readFileSync, realpathSync } from 'node:fs';
import { hostname } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { ServerError, createClient } from './client.ts';
import { configPath, expandHome, loadConfig, plandeskHome, runnerId, saveConfig, watchConfig, type RunnerConfig } from './config.ts';
import { createRunner } from './loop.ts';
import { clearStatus, isFresh, readStatus, writeStatus, type RunnerStatus } from './status.ts';
import { deliveryOf, git } from './worktree.ts';

const USAGE = `Usage: npm run runner -- <command>

  run              Run in the foreground: start an agent for each step that waits for one.
  add <path>       Serve the repository at <path>: the tasks of its project are run on this Mac.
  status [--json]  What the runner is doing now.
  retry <task>     Try again a step the runner gave up on.
`;

/** Ends the command with a message and exit code 1. */
class Fail extends Error {}
class WrongUse extends Error {}

const say = (line: string) => process.stdout.write(`${line}\n`);
const log = (line: string) => say(`${new Date().toISOString()} ${line}`);
const version = (): string => (JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8')) as { version: string }).version;
const host = () => hostname().replace(/\.local$/, '');
const real = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** Waits for a config file that loads, and says in the status file what is wrong meanwhile. */
function goodConfig(home: string, first: string, ending: Promise<void>): Promise<RunnerConfig | null> {
  const status = (error: string): RunnerStatus => ({
    version: 1,
    pid: process.pid,
    runner_id: runnerId(home),
    host: host(),
    runner_version: version(),
    server: '',
    updated_at: new Date().toISOString(),
    connection: 'reconnecting',
    connection_detail: 'Waiting for a config file that can be read.',
    paused: false,
    max_active_tasks: 0,
    running: [],
    waiting: 0,
    skipped: [],
    profiles: [],
    config_error: error,
    last_problem: null,
  });
  let error = first;
  const write = () => writeStatus(home, status(error));
  log(`The config file is wrong; waiting for it to be put right. ${error}`);
  write();
  const beat = setInterval(write, 30_000);
  return new Promise((done) => {
    const finish = (config: RunnerConfig | null) => {
      clearInterval(beat);
      stop();
      done(config);
    };
    const stop = watchConfig(
      home,
      (config) => finish(config),
      (message) => {
        error = message;
        log(`The config file is still wrong. ${message}`);
        write();
      },
    );
    void ending.then(() => finish(null));
    // Put right between the failed load and the watch: no event will say so.
    try {
      finish(loadConfig(home));
    } catch {
      // still wrong
    }
  });
}

async function run(): Promise<number> {
  const home = plandeskHome();
  const other = readStatus(home);
  if (other && isFresh(other, Date.now()) && other.pid !== process.pid && alive(other.pid)) {
    throw new Fail(`A runner is already running here (process ${other.pid}). Stop it first, or see "status".`);
  }

  let signal!: (name: string) => void;
  const ending = new Promise<string>((r) => (signal = r));
  process.once('SIGINT', () => signal('SIGINT'));
  process.once('SIGTERM', () => signal('SIGTERM'));

  let config: RunnerConfig | null;
  try {
    config = loadConfig(home);
  } catch (e) {
    // With no config that loads there is no Plan desk to talk to yet: wait, and say why.
    config = await goodConfig(home, (e as Error).message, ending.then(() => {}));
    if (!config) {
      clearStatus(home);
      return 0;
    }
  }

  const runner = createRunner({ home, config, client: createClient({ server: config.server }), runnerId: runnerId(home), host: host(), version: version(), log });
  const up = runner.start().then(() => {
    const projects = Object.keys(config.repos);
    log(`The runner is up: ${host()} serves ${projects.length ? projects.join(', ') : 'no project yet (use "add <path>")'} at ${config.server}.`);
  });
  const name = await ending;
  log(`Got ${name}: stopping.`);
  await up.catch(() => {});
  await runner.stop();
  return 0;
}

async function add(args: string[]): Promise<number> {
  if (args.length !== 1) throw new WrongUse();
  const home = plandeskHome();
  const given = resolve(expandHome(args[0]));
  const root = await git(given, ['rev-parse', '--show-toplevel']).catch(() => {
    throw new Fail(`${given} is not inside a git repository.`);
  });
  const name = basename(root);
  // A config file that does not load is the user's to put right: rewriting it would lose what it says.
  const config = loadConfig(home);
  const there = config.repos[name];
  if (there && real(expandHome(there.path)) !== real(root)) {
    throw new Fail(`A repository named "${name}" is already in the config (${there.path}). To serve both, give this one another project name by hand in ${configPath(home)}.`);
  }
  if (there) {
    say(`"${name}" is already in the config (${there.path}).`);
    return 0;
  }
  config.repos[name] = { path: root };
  saveConfig(home, config);
  const deliver = await deliveryOf(root);
  say(`Added "${name}" (${root}).`);
  say(deliver === 'pr' ? 'Its work is handed in as a pull request on GitHub.' : 'Its work stays on a branch here: nothing is pushed.');
  say('A runner that is running picks it up in a few seconds.');
  return 0;
}

const minutes = (since: string) => {
  const n = Math.floor((Date.now() - Date.parse(since)) / 60_000);
  return n < 1 ? 'under a minute' : `${n} min`;
};

function describe(s: RunnerStatus): string[] {
  const out: string[] = [];
  const where = s.server || 'Plan desk';
  if (s.connection === 'connected') out.push(`The runner on ${s.host} is connected to ${where}.`);
  else if (s.connection === 'sign_in_needed') out.push(`The runner on ${s.host} needs a sign-in for ${where}: ${s.connection_detail}`);
  else out.push(`The runner on ${s.host} is trying to reach ${where}: ${s.connection_detail}`);
  if (s.paused) out.push('It is paused: it starts nothing.');
  if (s.config_error) out.push(`The config file is wrong, so the last good one is in use: ${s.config_error}`);
  out.push('');
  if (s.running.length) {
    out.push(`Running (${s.running.length} of ${s.max_active_tasks}):`);
    for (const r of s.running) out.push(`  #${r.task_id} ${r.title} (${r.project}): step ${r.step} with ${r.profile}, attempt ${r.attempt}, for ${minutes(r.started_at)}`);
  } else {
    out.push('Nothing is running.');
  }
  if (s.waiting) {
    out.push(`Waiting (${s.waiting}):`);
    for (const w of s.skipped) out.push(`  #${w.task_id}: ${w.reason}`);
  }
  if (s.profiles.length) {
    out.push('', 'Profiles:');
    for (const p of s.profiles) {
      const limit = p.limited_until ? `, at its usage limit until ${p.limited_until}` : '';
      out.push(`  ${p.name}: ${p.ok ? `ok, ${p.detail}` : `not usable: ${p.detail}`}${limit}`);
    }
  }
  if (s.last_problem) out.push('', `Last problem (${s.last_problem.at}): ${s.last_problem.message}`);
  return out;
}

function status(args: string[]): number {
  const s = readStatus(plandeskHome());
  if (!s || !isFresh(s, Date.now())) {
    say('The runner is not running.');
    return 1;
  }
  if (args.includes('--json')) say(JSON.stringify(s, null, 2));
  else for (const line of describe(s)) say(line);
  return 0;
}

async function retry(args: string[]): Promise<number> {
  const id = Number((args[0] ?? '').replace(/^#/, ''));
  if (args.length !== 1 || !Number.isInteger(id) || id <= 0) throw new WrongUse();
  const home = plandeskHome();
  const client = createClient({ server: loadConfig(home).server });
  const me = runnerId(home);
  const queue = await client.queue(me, []).catch((e) => {
    // A runner Plan desk has never heard of has given up on nothing.
    if (e instanceof ServerError && e.status === 409) return { items: [], tasks: [] };
    throw new Fail((e as Error).message);
  });
  const runtime = queue.items.find((i) => i.task_id === id)?.runtime;
  if (runtime?.state !== 'gave_up') {
    const running = isFresh(readStatus(home), Date.now());
    throw new Fail(`The runner has not given up on task #${id}.${running ? '' : ' (The runner is not running: its tasks are listed only while it runs.)'}`);
  }
  // The same step, with its count started over; the session is kept.
  await client.setRuntime(id, { runner_id: me, state: 'stopped', agent_profile: runtime.agent_profile, session_id: runtime.session_id, item_key: runtime.item_key, attempts: 0, detail: '', started_at: runtime.started_at });
  say(`Task #${id} will be tried again.`);
  return 0;
}

async function main(argv: string[]): Promise<number> {
  const [command, ...args] = argv;
  try {
    if (command === 'run' && !args.length) return await run();
    if (command === 'add') return await add(args);
    if (command === 'status') return status(args);
    if (command === 'retry') return await retry(args);
    if (command === 'help' || command === '--help' || command === '-h') {
      process.stdout.write(USAGE);
      return 0;
    }
    throw new WrongUse();
  } catch (e) {
    if (e instanceof WrongUse) process.stderr.write(USAGE);
    else process.stderr.write(`${(e as Error).message}\n`);
    return 1;
  }
}

process.exit(await main(process.argv.slice(2)));
