// The hand-in gate. The runner attaches it to every run as a PreToolUse hook on Plan desk's
// `submit_for_review`: the call goes through only when the task's branch is committed, has the
// newest default branch, passes the tests and (with pull requests) is pushed as tested.
//
// It checks and changes nothing in the repository. When a check fails it ends with code 2 and says
// on its error output what is wrong and what to do; the agent reads that as the tool's answer and
// puts it right in its own session. When all pass it writes a marker, which the runner looks for.
//
//   node runner/gate.ts --home … --repo … --worktree … --branch … --base … --deliver pr|branch
//                       --marker … [--test …] [--test-timeout <seconds>]
//
// The hook's JSON (the call and its arguments) comes on standard input.
import { spawn } from 'node:child_process';
import { mkdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withRepoLock } from './lock.ts';
import { git } from './worktree.ts';

export interface GateArgs {
  /** The runner's folder: the repository's lock is there. */
  home: string;
  /** The repository the worktree belongs to. */
  repo: string;
  worktree: string;
  /** The branch the runner made the worktree for. */
  branch: string;
  /** What the branch must contain: `origin/<default branch>`, or a local branch where there is no remote. */
  base: string;
  deliver: 'pr' | 'branch';
  /** The file written when every check passed. */
  marker: string;
  /** The repository's test command; null when it has none. */
  test: string | null;
  /** How long the tests may take, in seconds. Default: twenty minutes. */
  testTimeout?: number;
}

export const GATE_MATCHER = '^mcp__.*__submit_for_review$';
/** Refused outright, in every permission mode. No step needs it: merging a pull request is the user's to do. */
export const DENIED = ['Bash(gh pr merge:*)'];
const TEST_TIMEOUT_S = 20 * 60;
/** Beside the tests: a wait for the repository's lock and a fetch, each two minutes at most, and room to spare. */
const OTHER_S = 300;
const FETCH_TIMEOUT_MS = 120_000;
const LOCK_WAIT_MS = 120_000;
const OUTPUT_LINES = 40;
const OUTPUT_CHARS = 4000;
const AGAIN = 'then call submit_for_review again';

const GATE_PATH = fileURLToPath(import.meta.url);
const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

function flagsOf(a: GateArgs): string[] {
  const flags = ['--home', a.home, '--repo', a.repo, '--worktree', a.worktree, '--branch', a.branch, '--base', a.base, '--deliver', a.deliver, '--marker', a.marker];
  if (a.test) flags.push('--test', a.test);
  if (a.testTimeout !== undefined) flags.push('--test-timeout', String(a.testTimeout));
  return flags;
}

/**
 * The gate's entry among a run's PreToolUse hooks (see runSettings.ts): on `submit_for_review` only.
 * `onFailure: "block"` is what makes a hook that breaks or runs out of time refuse the call;
 * without it the call goes through.
 */
export function gateHook(args: GateArgs): { matcher: string; hooks: { type: 'command'; command: string; timeout: number; onFailure: 'block' }[] } {
  const command = [process.execPath, '--disable-warning=ExperimentalWarning', GATE_PATH, ...flagsOf(args)].map(quote).join(' ');
  const timeout = Math.ceil((args.testTimeout ?? TEST_TIMEOUT_S) + OTHER_S);
  return { matcher: GATE_MATCHER, hooks: [{ type: 'command', command, timeout, onFailure: 'block' }] };
}

/** A check that failed: what is wrong and what to do, for the agent. */
class Refused extends Error {}

function parseArgs(argv: string[]): GateArgs {
  const got: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i];
    const value = argv[i + 1];
    if (!name?.startsWith('--') || value === undefined) throw new Error(`The gate was started with arguments it cannot read (at "${name}").`);
    got[name.slice(2)] = value;
  }
  for (const name of ['home', 'repo', 'worktree', 'branch', 'base', 'deliver', 'marker']) {
    if (!got[name]) throw new Error(`The gate was started without --${name}.`);
  }
  if (got.deliver !== 'pr' && got.deliver !== 'branch') throw new Error('The gate was started with --deliver that is neither pr nor branch.');
  const limit = got['test-timeout'] === undefined ? undefined : Number(got['test-timeout']);
  if (limit !== undefined && !(limit > 0)) throw new Error('The gate was started with a --test-timeout that is not a number of seconds.');
  return { home: got.home, repo: got.repo, worktree: got.worktree, branch: got.branch, base: got.base, deliver: got.deliver, marker: got.marker, test: got.test || null, testTimeout: limit };
}

async function readInput(): Promise<Record<string, unknown>> {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  try {
    const parsed: unknown = JSON.parse(raw);
    const input = (parsed as { tool_input?: unknown } | null)?.tool_input;
    return typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const span = (seconds: number) => (seconds >= 120 ? `${Math.round(seconds / 60)} minutes` : `${seconds} ${seconds === 1 ? 'second' : 'seconds'}`);

function tail(output: string): string {
  const lines = output.trimEnd().split('\n').slice(-OUTPUT_LINES).join('\n');
  return lines.length > OUTPUT_CHARS ? lines.slice(-OUTPUT_CHARS) : lines;
}

/** Runs the repository's tests in the worktree. Throws `Refused` when they fail or take too long. */
function runTests(command: string, cwd: string, limitS: number): Promise<void> {
  return new Promise((done, fail) => {
    const child = spawn('sh', ['-c', command], { cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let output = '';
    const keep = (chunk: Buffer) => {
      output = (output + chunk.toString('utf8')).slice(-64 * 1024);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    // The command and whatever it started.
    const stop = () => {
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        // already gone
      }
    };
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      stop();
    }, limitS * 1000);
    process.once('SIGTERM', () => {
      stop();
      process.exit(2);
    });
    const said = () => (output.trim() ? ` The end of their output:\n${tail(output)}` : ' They printed nothing.');
    child.on('error', (e) => {
      clearTimeout(timer);
      fail(new Refused(`The tests (${command}) could not be started: ${e.message}`));
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (late) return fail(new Refused(`The tests (${command}) did not finish in ${span(limitS)} and were stopped. Make them finish, commit, ${AGAIN}.${said()}`));
      if (code === 0) return done();
      const how = code === null ? `stopped by ${signal}` : `exit code ${code}`;
      fail(new Refused(`The tests fail (${command}, ${how}). Fix what fails, commit, ${AGAIN}.${said()}`));
    });
  });
}

async function check(a: GateArgs, input: Record<string, unknown>): Promise<void> {
  const tree = a.worktree;
  // First of all: is this the task's branch? Advice about another branch would be advice to push it.
  const on = await git(tree, ['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => null);
  if (on !== a.branch) {
    const where = on === null ? 'is on no branch' : `is on the branch "${on}"`;
    throw new Refused(`This worktree ${where}, but the task's branch is "${a.branch}". Go back to it (git switch ${a.branch}) and hand the work in from there.`);
  }

  // 1. Everything is committed.
  const dirty = await git(tree, ['status', '--porcelain']);
  if (dirty) {
    const lines = dirty.split('\n');
    const shown = lines.slice(0, 20).map((l) => `  ${l}`);
    if (lines.length > 20) shown.push(`  … and ${lines.length - 20} more`);
    throw new Refused(`Not everything is committed:\n${shown.join('\n')}\nCommit what belongs to the task (and remove what does not), ${AGAIN}.`);
  }

  // 2. The branch has the newest default branch, as the remote has it now.
  const remote = a.base.startsWith('origin/');
  if (remote) await withRepoLock(a.home, a.repo, () => git(tree, ['fetch', '--quiet', 'origin'], { timeoutMs: FETCH_TIMEOUT_MS }), { waitMs: LOCK_WAIT_MS });
  const baseHead = await git(tree, ['rev-parse', '--verify', `${a.base}^{commit}`]);
  const has = await git(tree, ['merge-base', '--is-ancestor', baseHead, 'HEAD']).then(
    () => true,
    () => false,
  );
  if (!has) {
    const then = a.deliver === 'pr' ? `, push it with git push --force-with-lease origin ${a.branch}, ${AGAIN}` : `, ${AGAIN}`;
    throw new Refused(`This branch does not have the newest ${a.base}. Rebase it (git rebase ${a.base}), resolve the conflicts, run the tests${then}.`);
  }

  // 3. The tests pass.
  if (a.test) await runTests(a.test, tree, a.testTimeout ?? TEST_TIMEOUT_S);

  // 4. With pull requests: what is pushed is what was tested, and the call says where the pull request is.
  const head = await git(tree, ['rev-parse', 'HEAD']);
  const prUrl = typeof input.pr_url === 'string' && input.pr_url.trim() ? input.pr_url.trim() : null;
  if (a.deliver === 'pr') {
    const pushed = (await git(tree, ['ls-remote', 'origin', `refs/heads/${a.branch}`], { timeoutMs: FETCH_TIMEOUT_MS })).split(/\s+/)[0] || null;
    if (!pushed) throw new Refused(`This branch is not pushed. Push it (git push -u origin ${a.branch}), ${AGAIN}.`);
    if (pushed !== head) {
      throw new Refused(
        `What is pushed (${pushed.slice(0, 7)}) is not what is here (${head.slice(0, 7)}). Push this branch (git push origin ${a.branch}; after a rebase, git push --force-with-lease origin ${a.branch}), ${AGAIN}.`,
      );
    }
    if (!prUrl) {
      throw new Refused(`This project hands work in as a pull request, and the call has no pr_url. Open one (gh pr create --fill) and call submit_for_review again with its address as pr_url.`);
    }
  }

  const marker = {
    at: new Date().toISOString(),
    task_id: typeof input.task_id === 'number' ? input.task_id : null,
    branch: a.branch,
    head,
    base: a.base,
    base_head: baseHead,
    tests: a.test ? 'passed' : 'none',
    test_command: a.test,
    deliver: a.deliver,
    pr_url: prUrl,
  };
  mkdirSync(dirname(a.marker), { recursive: true });
  writeFileSync(`${a.marker}.tmp`, JSON.stringify(marker, null, 2) + '\n');
  renameSync(`${a.marker}.tmp`, a.marker);
}

async function main(): Promise<number> {
  try {
    const args = parseArgs(process.argv.slice(2));
    await check(args, await readInput());
    return 0;
  } catch (e) {
    const message = e instanceof Refused ? e.message : `The check before a hand-in could not be done, so the hand-in is refused: ${(e as Error).message}`;
    await new Promise((r) => process.stderr.write(`${message}\n`, r));
    return 2;
  }
}

const real = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};
// Run as a command (the hook), not when another module takes `gateHook` from here.
if (process.argv[1] && real(process.argv[1]) === real(GATE_PATH)) process.exit(await main());
