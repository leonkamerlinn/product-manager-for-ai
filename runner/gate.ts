// The hand-in gate. The runner attaches it to every run as a PreToolUse hook on Plan desk's
// `submit_for_review`: the call goes through only when the task's branch is committed, has the
// newest default branch and passes the tests (checks.ts). Where the agent still pushes itself, for
// a Plan desk from before the runner did, also only when what it pushed is what was tested.
//
// It checks and changes nothing in the repository. When a check fails it ends with code 2 and says
// on its error output what is wrong and what to do; the agent reads that as the tool's answer and
// puts it right in its own session. When all pass it writes a marker, which the runner looks for.
//
//   node runner/gate.ts --home … --repo … --worktree … --branch … --base … --deliver pr|branch
//                       --marker … [--hands-in runner|agent] [--test …] [--test-timeout <seconds>]
//
// The hook's JSON (the call and its arguments) comes on standard input.
import { mkdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGAIN, checkWork, Refused, TEST_TIMEOUT_S, type WorkToCheck } from './checks.ts';
import { git } from './worktree.ts';

export interface GateArgs extends Pick<WorkToCheck, 'home' | 'repo' | 'worktree' | 'branch' | 'base' | 'test' | 'testTimeout'> {
  deliver: 'pr' | 'branch';
  /** Who pushes and opens the pull request, once the checks passed. */
  handsIn: 'runner' | 'agent';
  /** The file written when every check passed. */
  marker: string;
}

export const GATE_MATCHER = '^mcp__.*__submit_for_review$';
/** Refused outright, in every permission mode. No step needs it: merging a pull request is the user's to do. */
export const DENIED = ['Bash(gh pr merge:*)'];
/** Beside the tests: a wait for the repository's lock and a fetch, each two minutes at most, and room to spare. */
const OTHER_S = 300;
const FETCH_TIMEOUT_MS = 120_000;

const GATE_PATH = fileURLToPath(import.meta.url);
const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

function flagsOf(a: GateArgs): string[] {
  const flags = ['--home', a.home, '--repo', a.repo, '--worktree', a.worktree, '--branch', a.branch, '--base', a.base, '--deliver', a.deliver, '--hands-in', a.handsIn, '--marker', a.marker];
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
  return { home: got.home, repo: got.repo, worktree: got.worktree, branch: got.branch, base: got.base, deliver: got.deliver, handsIn: got['hands-in'] === 'runner' ? 'runner' : 'agent', marker: got.marker, test: got.test || null, testTimeout: limit };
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

async function check(a: GateArgs, input: Record<string, unknown>, signal: AbortSignal): Promise<void> {
  const tree = a.worktree;
  const agentPushes = a.deliver === 'pr' && a.handsIn === 'agent';
  const { head, baseHead, tests } = await checkWork({ ...a, signal, afterRebase: agentPushes ? `, push it with git push --force-with-lease origin ${a.branch}` : undefined });

  // Where the agent pushes: what is pushed is what was tested, and the call says where the pull request is.
  const prUrl = typeof input.pr_url === 'string' && input.pr_url.trim() ? input.pr_url.trim() : null;
  if (agentPushes) {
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
    tests,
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
    // The CLI stops a hook that takes too long: the tests must not go on without it.
    const stop = new AbortController();
    process.once('SIGTERM', () => {
      stop.abort();
      process.exit(2);
    });
    await check(args, await readInput(), stop.signal);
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
