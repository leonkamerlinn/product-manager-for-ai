// The runner's commands: `npm run runner -- <command>`, or `node runner/index.ts <command>`.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { hostname } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { login, tokenSource } from './auth.ts';
import { createChats } from './chat/chats.ts';
import { ServerError, createClient } from './client.ts';
import { cloneInto } from './clone.ts';
import { configPath, expandHome, loadConfig, plandeskHome, runnerId, saveConfig, watchConfig, type RunnerConfig } from './config.ts';
import { doctor } from './doctor.ts';
import { account, find, repositories } from './github.ts';
import { startedByAgent } from './guard.ts';
import { install, uninstall } from './launchd.ts';
import { runnerAnswers, socketPath, startLocalApi, type LocalApi } from './local/server.ts';
import { createDesks } from './desks.ts';
import { createRunner } from './loop.ts';
import { repairCopies } from './oldCopies.ts';
import { notePlace, readPlaces } from './places.ts';
import { howItStarts, type Tried } from './preview.ts';
import { lookBeforePublish, publish } from './publish.ts';
import { change, patchFor, shownSettings, withoutRepo, withRepo } from './settings.ts';
import { clearStatus, isFresh, readStatus, writeStatus, type RunnerStatus } from './status.ts';
import { makeProject, newProjectProblem, PROJECT_NAME, suggestNames } from './projects.ts';
import { deliveryOf, fetchUrl, git, nameOnGitHub, repoIsThere } from './worktree.ts';

const USAGE = `Usage: npm run runner -- <command>

  run              Run in the foreground: start an agent for each step that waits for one.
  login            Sign this Mac's runner in to a hosted Plan desk (in the browser, with the owner password).
  add <path>       Serve the repository at <path>: the tasks of its project are run on this Mac.
  new <path> [--description <file>]
                   Make a new project in a new or empty folder (git, README.md, PROMPT.md, a first commit) and serve it.
  names --description <file>
                   Names for a new project, suggested by the default account's Claude from its description (JSON).
  github [--repositories | --find <name>]
                   Who is signed in to GitHub (gh), and the repositories there, all or those called <name> (JSON).
  clone <owner/name> <folder> [--project <name>]
                   Clone a repository from GitHub and serve it, or bring a project back whose folder is gone.
  locate <project> <folder> [--anyway]
                   Say where a project's folder is now. One of another repository on GitHub needs --anyway.
  publish <project> (--look | --owner <owner> --branch <branch> --head <commit>)
                   Publish a project without a remote to a new, private repository on GitHub. --look: what that would publish.
  preview-setup <project> <folder> [--tried <file>]
                   Ask the default account's Claude how the project in <folder> starts (JSON). It only reads. --tried: what did not work.
  remove <project> Stop serving a repository. Its folder, its branches and its worktrees stay.
  config           The settings in use, as JSON: what the config file says, and the default for the rest.
  set <key> <value>  Change a setting. "set <key> --default" puts it back; "set --json <patch>" changes several at once.
  doctor           Check what the runner needs on this Mac: the CLIs, git, the repositories, gh.
  install          Keep the runner running: start it now and at every login (launchd).
  uninstall        Stop that, and remove it from launchd.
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

/**
 * Keeps the Mac awake while this process lives: no idle, disk or system sleep. `caffeinate -w`
 * ends with the process it watches, so nothing is left holding the Mac awake after a crash.
 * PLANDESK_CAFFEINATE=0 turns it off; any other value is the command to use in its place.
 */
function stayAwake(): void {
  const chosen = process.env.PLANDESK_CAFFEINATE;
  if (process.platform !== 'darwin' || chosen === '0') return;
  const child = spawn(chosen || '/usr/bin/caffeinate', ['-ims', '-w', String(process.pid)], { stdio: 'ignore', detached: true });
  child.on('error', (e) => log(`The Mac could not be kept awake (caffeinate: ${e.message}). It may sleep while a task runs.`));
  child.unref();
}

async function run(): Promise<number> {
  const home = plandeskHome();
  const other = readStatus(home);
  if (other && isFresh(other, Date.now()) && other.pid !== process.pid && alive(other.pid)) {
    throw new Fail(`A runner is already running here (process ${other.pid}). Stop it first, or see "status".`);
  }

  // Its file may be old, as just after the Mac slept. Before anything is taken over from it.
  if (await runnerAnswers(home)) throw new Fail(`A runner is already running here: it answers on ${socketPath(home)}. Stop it first, or see "status".`);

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

  stayAwake();
  // Once for each Plan desk the config file names while this process lives: a changed `server` is
  // followed without a restart, by stopping cleanly and starting over with the new address.
  for (;;) {
    const serving: RunnerConfig = config;
    let changed!: (next: RunnerConfig) => void;
    const another = new Promise<RunnerConfig>((r) => (changed = r));
    // The sign-in is read at each call: one made while the runner is up is used at once.
    const client = createClient({ server: serving.server, token: tokenSource(home, serving.server) });
    // The desktop app follows both over the socket.
    let api: LocalApi | null = null;
    const desks = createDesks({ home, config: () => runner.config(), onChange: () => api?.publish({ type: 'state' }), log });
    const runner = createRunner({ home, config: serving, client, runnerId: runnerId(home), host: host(), version: version(), log, onServerChange: changed, desks, onStatus: () => api?.publish({ type: 'state' }) });
    const chats = createChats({ home, config: runner.config, limits: runner.limits, desks, closeTasks: client.closeTasks, socket: socketPath(home), onEvent: (e) => api?.publish(e), log });
    await chats.start().catch((e: Error) => log(`The chats could not be taken up again: ${e.message}`));
    // The tasks run without it too.
    api = await startLocalApi({ home, runner, chats, log }).catch((e: Error) => {
      log(`The desktop app cannot reach this runner: ${e.message}`);
      return null;
    });
    const up = runner.start().then(() => {
      const projects = Object.keys(serving.repos);
      log(`The runner is up: ${host()} serves ${projects.length ? projects.join(', ') : 'no project yet (use "add <path>")'} at ${serving.server}.`);
    });
    desks.start();
    const next = await Promise.race([ending.then(() => null), another]);
    desks.stop();
    if (!next) log(`Got ${await ending}: stopping.`);
    await up.catch(() => {});
    await api?.close();
    await Promise.all([runner.stop(), chats.stop()]);
    if (!next) return 0;
    config = next;
  }
}

/** The repository a folder is in. */
async function rootOf(folder: string): Promise<string> {
  const given = resolve(expandHome(folder));
  return git(given, ['rev-parse', '--show-toplevel']).catch(() => {
    throw new Fail(`${given} is not inside a git repository.`);
  });
}

async function add(args: string[]): Promise<number> {
  if (args.length !== 1) throw new WrongUse();
  return serve(await rootOf(args[0]));
}

/** Refuses a project name the config has for another folder. */
function checkFree(home: string, name: string, root: string): void {
  // A config file that does not load is the user's to put right: rewriting it would lose what it says.
  const there = loadConfig(home).repos[name];
  if (there && real(expandHome(there.path)) !== real(root)) {
    throw new Fail(`A repository named "${name}" is already in the config (${there.path}). To serve both, give this one another project name by hand in ${configPath(home)}.`);
  }
}

/** Serves the repository at `root` (`add`, and `new` once it made one). */
async function serve(root: string): Promise<number> {
  const home = plandeskHome();
  const name = basename(root);
  checkFree(home, name, root);
  const config = loadConfig(home);
  const there = config.repos[name];
  if (there) {
    say(`"${name}" is already in the config (${there.path}).`);
    return 0;
  }
  saveConfig(home, withRepo(config, name, { path: root }));
  notePlace(home, name, { path: root, github: nameOnGitHub((await fetchUrl(root)) ?? '') });
  const deliver = await deliveryOf(root);
  say(`Added "${name}" (${root}).`);
  say(deliver === 'pr' ? 'Its work is handed in as a pull request on GitHub.' : 'Its work stays on a branch here: nothing is pushed.');
  say('A runner that is running picks it up in a few seconds.');
  return 0;
}

/** `new <path> [--description <file>]`: a new project in a new or empty folder, then served. */
async function newProject(args: string[]): Promise<number> {
  const at = args.indexOf('--description');
  const file = at === -1 ? null : args[at + 1];
  const rest = at === -1 ? args : args.filter((_, i) => i !== at && i !== at + 1);
  if (rest.length !== 1 || (at !== -1 && !file)) throw new WrongUse();
  const folder = resolve(expandHome(rest[0]));
  const problem = newProjectProblem(folder);
  if (problem) throw new Fail(problem);
  checkFree(plandeskHome(), basename(folder), folder);
  const description = file ? readFileSync(file, 'utf8') : '';
  await makeProject(folder, description);
  say(`Created ${folder}: a git repository on main with README.md${description.trim() ? ' and PROMPT.md' : ''} in its first commit.`);
  return serve(real(folder));
}

/** `github`: who is signed in to GitHub, and the repositories there, as JSON. */
async function gitHub(args: string[]): Promise<number> {
  const [what, name] = args;
  if (args.length && !(what === '--repositories' && args.length === 1) && !(what === '--find' && args.length === 2)) throw new WrongUse();
  const who = await account();
  // Without a sign-in there is nothing to ask for: the answer says what to do.
  const found = !who.ok || !what ? undefined : what === '--find' ? await find(name) : await repositories();
  say(JSON.stringify({ account: who, repositories: found }));
  return 0;
}

/** `clone <owner/name> <folder> [--project <name>]`: a repository from GitHub, served under its folder's name or as the project it was. */
async function clone(args: string[]): Promise<number> {
  const at = args.indexOf('--project');
  const rest = at === -1 ? args : args.filter((_, i) => i !== at && i !== at + 1);
  if (rest.length !== 2 || (at !== -1 && !args[at + 1])) throw new WrongUse();
  const [repository] = rest;
  const target = resolve(expandHome(rest[1]));
  const project = at === -1 ? basename(target) : args[at + 1];
  const home = plandeskHome();
  let cloned = false;
  const check = () => {
    if (at === -1 && !PROJECT_NAME.test(project)) throw new Fail(`"${project}" cannot be a project's name: use letters, digits, dots, dashes or underscores (100 at most), starting with a letter or digit.`);
    if (at === -1) return checkFree(home, project, target);
    const there = loadConfig(home).repos[project];
    const path = there && expandHome(there.path);
    // The second time, what is at `target` is the clone.
    if (path && repoIsThere(path) && !(cloned && resolve(path) === target)) throw new Fail(`${project} is on this Mac already (${there!.path}).`);
  };
  check();
  const stop = new AbortController();
  const onSignal = () => stop.abort();
  process.once('SIGTERM', onSignal);
  process.once('SIGINT', onSignal);
  await cloneInto({ repository, target, signal: stop.signal });
  cloned = true;
  // A clone takes its time, and the settings may be others by now.
  check();
  const config = loadConfig(home);
  const there = config.repos[project];
  // Written by hand, a path may begin with ~: when it is the same place, it stays as it is.
  const path = there && resolve(expandHome(there.path)) === target ? there.path : real(target);
  saveConfig(home, withRepo(config, project, { path }));
  notePlace(home, project, { path: real(target), github: nameOnGitHub((await fetchUrl(target)) ?? '') ?? repository });
  say(JSON.stringify({ project, path: real(target) }));
  return 0;
}

/** `locate <project> <folder> [--anyway]`: the project's folder is there now. */
async function locate(args: string[]): Promise<number> {
  const rest = args.filter((a) => a !== '--anyway');
  if (rest.length !== 2) throw new WrongUse();
  const [project] = rest;
  const home = plandeskHome();
  const root = await rootOf(rest[1]);
  const config = loadConfig(home);
  const other = Object.entries(config.repos).find(([name, repo]) => name !== project && real(expandHome(repo.path)) === real(root));
  if (other) throw new Fail(`${root} is the folder of "${other[0]}" already.`);
  const github = nameOnGitHub((await fetchUrl(root)) ?? '');
  const was = readPlaces(home)[project]?.github;
  if (was && was.toLowerCase() !== github?.toLowerCase() && !args.includes('--anyway')) {
    say(JSON.stringify({ other: { folder: github, project: was } }));
    return 0;
  }
  // First the agents' copies: the runner takes up the new path as soon as it is saved.
  await repairCopies(home, project, root);
  saveConfig(home, withRepo(config, project, { path: root }));
  notePlace(home, project, { path: root, github });
  if (basename(root) !== project) say(`The folder is called "${basename(root)}", and the project stays "${project}". An agent you start in it by hand goes by the folder's name, and would make a project of its own.`);
  say(JSON.stringify({ project, path: root }));
  return 0;
}

/** `publish <project> --look`, then with `--owner`, and the branch and commit that were shown: to a new, private repository on GitHub. */
async function toGitHub(args: string[]): Promise<number> {
  const [project, ...rest] = args;
  const look = rest.length === 1 && rest[0] === '--look';
  const [a, owner, b, branch, c, head] = rest;
  if (!look && !(rest.length === 6 && a === '--owner' && b === '--branch' && c === '--head')) throw new WrongUse();
  const home = plandeskHome();
  const repo = loadConfig(home).repos[project];
  if (!repo) throw new Fail(`No project "${project}" is on this Mac.`);
  const o = { home, project, path: expandHome(repo.path) };
  say(JSON.stringify(look ? await lookBeforePublish(o) : await publish({ ...o, owner, branch, head })));
  return 0;
}

/** `preview-setup <project> <folder> [--tried <file>]`: the command that starts the project, as the usual account's Claude suggests it, as JSON. */
async function previewSetup(args: string[]): Promise<number> {
  const [project, given, flag, file] = args;
  if (!(args.length === 2 || (args.length === 4 && flag === '--tried'))) throw new WrongUse();
  const folder = resolve(expandHome(given));
  if (!existsSync(folder)) throw new Fail(`${folder} is not there.`);
  const config = loadConfig(plandeskHome());
  const tried = file ? (JSON.parse(readFileSync(file, 'utf8')) as Tried) : null;
  const stop = new AbortController();
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => stop.abort());
  say(JSON.stringify(await howItStarts(config.drivers[config.default_profile], { project, folder, tried, signal: stop.signal })));
  return 0;
}

/** `names --description <file>`: names for a new project, from the default account's Claude, as JSON. */
async function names(args: string[]): Promise<number> {
  if (args.length !== 2 || args[0] !== '--description') throw new WrongUse();
  const description = readFileSync(args[1], 'utf8');
  if (!description.trim()) throw new Fail('Describe the project first: the names come from its description.');
  const config = loadConfig(plandeskHome());
  const driver = config.drivers[config.default_profile];
  if (!driver) throw new Fail(`No account named "${config.default_profile}" is in the config.`);
  try {
    say(JSON.stringify({ names: await suggestNames(driver, description) }));
  } catch (e) {
    throw new Fail((e as Error).message);
  }
  return 0;
}

function remove(args: string[]): number {
  if (args.length !== 1) throw new WrongUse();
  const home = plandeskHome();
  const [name] = args;
  const before = loadConfig(home);
  // Not while a step runs in it: the agent would go on in a repository the runner no longer serves.
  const config = withoutRepo(before, name, readStatus(home), Date.now());
  saveConfig(home, config);
  say(`Removed "${name}" from the config.`);
  say('The runner starts nothing more for it.');
  say(`Its folder (${before.repos[name].path}), its branches and its worktrees under ${join(home, 'worktrees')} are left as they are.`);
  say('A runner that is running picks it up in a few seconds.');
  return 0;
}

/** The settings in use, for a person to read and for the menu bar app's window to show. */
async function settings(args: string[]): Promise<number> {
  if (args.length) throw new WrongUse();
  const printed = JSON.stringify(await shownSettings(plandeskHome()), null, 2);
  // The menu bar app reads this line by line, and for it these three characters end a line as a
  // line feed does. JSON.stringify leaves them as they are (in a test command pasted from a web
  // page, say), so they are written as escapes: the same JSON, and no value over two lines.
  say(printed.replace(/[\u0085\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`));
  return 0;
}

function set(args: string[]): number {
  if (args.length !== 2) throw new WrongUse();
  const home = plandeskHome();
  // A config file that does not load is the user's to put right, here as in `add`.
  const before = loadConfig(home);
  const [key, value] = args;
  let patch: unknown;
  if (key === '--json') {
    try {
      patch = JSON.parse(value);
    } catch (e) {
      throw new Fail(`The patch is not valid JSON: ${(e as Error).message}`);
    }
  } else {
    patch = patchFor(key, value === '--default' ? null : value);
  }
  const { config, changed } = change(before, patch, configPath(home));
  if (!changed.length) {
    say('Nothing changed: the config already says that.');
    return 0;
  }
  saveConfig(home, config);
  for (const c of changed) say(c.value === undefined ? `Took out ${c.key}.` : `Set ${c.key}: ${JSON.stringify(c.value)}`);
  say(
    changed.some((c) => c.key === 'server')
      ? 'A runner that is running stops what it runs and starts over with the new Plan desk.'
      : 'A runner that is running picks it up in a few seconds.',
  );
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
  const { server } = loadConfig(home);
  const client = createClient({ server, token: tokenSource(home, server) });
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

async function signIn(args: string[]): Promise<number> {
  if (args.length) throw new WrongUse();
  const home = plandeskHome();
  await login({
    server: loadConfig(home).server,
    home,
    log: say,
    open: (url) => {
      // On another system the address is printed: the user opens it.
      if (process.platform !== 'darwin') return;
      const child = spawn('/usr/bin/open', [url], { stdio: 'ignore', detached: true });
      child.on('error', () => {});
      child.unref();
    },
  });
  return 0;
}

async function check(args: string[]): Promise<number> {
  if (args.length) throw new WrongUse();
  const report = await doctor(loadConfig(plandeskHome()));
  for (const line of report.lines) say(line);
  say('');
  say(report.ok ? 'Nothing is wrong.' : 'Put right what is marked "no", then run doctor again.');
  return report.ok ? 0 : 1;
}

async function main(argv: string[]): Promise<number> {
  const [command, ...args] = argv;
  try {
    if (command === 'run' && !args.length) return await run();
    if (command === 'login') return await signIn(args);
    if (command === 'add') return await add(args);
    if (command === 'new') return await newProject(args);
    if (command === 'names') return await names(args);
    if (command === 'github' || command === 'clone' || command === 'locate' || command === 'publish' || command === 'preview-setup') {
      // Not on the runner's socket, not among Plan desk's tools, and not for an agent's shell: what is on GitHub and on this Mac is the owner's to say.
      if (startedByAgent()) throw new Fail('Only you can do this, in Plan desk.');
      return await { github: gitHub, clone, locate, publish: toGitHub, 'preview-setup': previewSetup }[command](args);
    }
    if (command === 'remove') return remove(args);
    if (command === 'config') return await settings(args);
    if (command === 'set') return set(args);
    if (command === 'doctor') return await check(args);
    if ((command === 'install' || command === 'uninstall') && !args.length) {
      for (const line of await (command === 'install' ? install() : uninstall())) say(line);
      return 0;
    }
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

const code = await main(process.argv.slice(2));
// What goes to another program goes in pieces, and an exit takes away what is not written yet.
for (const out of [process.stdout, process.stderr]) await new Promise<void>((done) => out.write('', () => done()));
process.exit(code);
