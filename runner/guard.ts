// The guard on a runner agent's pushes and commands. Where the runner delivers the work, a task's
// agent pushes nothing to the task's repository and writes nothing to GitHub. In a chat, and with
// a Plan desk from before that, an agent pushes its own branch there and nothing else. No command
// merges a pull request: the owner merges. It stops the plain ways, which is what an agent writes
// by mistake; it is not proof against an agent set on getting around it.
//
// Two hooks carry it, both written by the runner:
//   - git's `pre-push`, through `core.hooksPath` set in the run's environment only. Every other git
//     hook in that folder hands over to the repository's own hook, so husky and the like still run.
//   - a `PreToolUse` hook on the CLI's Bash tool, in the run's settings.
//
//   node runner/guard.ts pre-push <remote name> <remote url>   (the refs on standard input)
//   node runner/guard.ts command                                (the hook's JSON on standard input)
import { chmodSync, mkdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { commandsIn } from './shellWords.ts';

const GUARD_PATH = fileURLToPath(import.meta.url);
const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const ZERO = /^0+$/;
/** What to do instead. In a chat there is nothing to hand in: the owner has buttons. */
const HAND_IN = process.env.PLANDESK_CHAT ? 'In a chat, the owner pushes, opens the pull request and merges, with buttons in Plan desk.' : 'Hand the work in with submit_for_review; the owner merges.';

/** A remote's address with the ways of writing it taken out: one repository, one string. A local path is kept as given. */
export function tidyRemote(url: string): string {
  const u = url.trim();
  let host: string;
  let path: string;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?(\/.*)?$/i.exec(u);
  const scp = /^(?:[^@/\s:]+@)?([^:/\s]+):(?!\/\/)(.+)$/.exec(u);
  if (withScheme) [host, path] = [withScheme[1], withScheme[2] ?? ''];
  else if (scp && !u.startsWith('/') && !u.startsWith('.')) [host, path] = [scp[1], scp[2]];
  else return u;
  path = path.replace(/\/{2,}/g, '/').replace(/^\/+/, '').replace(/\/+$/, '').replace(/\.git$/i, '');
  return `${host}/${path}`.toLowerCase();
}

/**
 * Not a folder on this Mac, by git's own rule: an address is local only when it starts with
 * exactly `file://`, or has no colon before its first slash. Anything else (a URL, `host:path`,
 * a transport like `ext::`) may reach the network.
 */
function onNetwork(url: string): boolean {
  const u = url.trim();
  if (u.startsWith('file://')) return false;
  const colon = u.indexOf(':');
  const slash = u.indexOf('/');
  return colon !== -1 && (slash === -1 || colon < slash);
}

export interface PushRef {
  localRef: string;
  localSha: string;
  remoteRef: string;
  remoteSha: string;
}

/** The lines git gives a pre-push hook: `<local ref> <local sha> <remote ref> <remote sha>`. */
export function parsePushRefs(input: string): PushRef[] {
  return input
    .split('\n')
    .map((l) => l.trim().split(/\s+/))
    .filter((p) => p.length === 4)
    .map(([localRef, localSha, remoteRef, remoteSha]) => ({ localRef, localSha, remoteRef, remoteSha }));
}

const RUNNER_PUSHES = "The runner pushes a task's work once it is checked, where the project has it pushed. Commit, and hand it in with submit_for_review.";

/**
 * Why a push is refused; null to let it go on. To the task's own repository only the task's branch
 * goes, and with `runnerPushes` nothing; another repository on the network is refused; a folder on this Mac (the scratch
 * repositories a project's tests make) is not the guard's business.
 */
export function pushVerdict(o: { branch: string; origin: string | null; remoteUrl: string; refs: PushRef[]; runnerPushes?: boolean }): string | null {
  const toOrigin = o.origin !== null && tidyRemote(o.remoteUrl) === tidyRemote(o.origin);
  if (!toOrigin) {
    if (!onNetwork(o.remoteUrl)) return null;
    // Named as tidied: an address may carry a token.
    return `The runner lets an agent push only to the task's own repository, and ${tidyRemote(o.remoteUrl)} is another one. ${HAND_IN}`;
  }
  if (o.runnerPushes) return RUNNER_PUSHES;
  const own = `refs/heads/${o.branch}`;
  for (const ref of o.refs) {
    const name = ref.remoteRef.replace(/^refs\/heads\//, '');
    if (ZERO.test(ref.localSha)) return `The runner does not let an agent delete ${name} on the task's repository. ${HAND_IN}`;
    if (ref.remoteRef !== own) {
      return `The runner lets an agent push only its own branch, ${o.branch}, to the task's repository: ${name} was refused. ${HAND_IN}`;
    }
  }
  return null;
}

const MERGE = `Merging is the owner's to do: the runner refuses "gh pr merge" and GitHub's merge endpoint. ${HAND_IN}`;
const SKIPS = `This push would skip the runner's check of what is pushed (--no-verify, or another hooks setting). Push your task's branch with a plain git push. ${HAND_IN}`;

const GUARDED = `The runner's guard settings (PLANDESK_TASK_BRANCH, PLANDESK_TASK_ORIGIN, PLANDESK_HOOKS, PLANDESK_RUNNER_PUSHES) are not for an agent to change. ${HAND_IN}`;
const ALIAS = `gh's aliases are the owner's: an agent does not set or import them. ${HAND_IN}`;
const REFS = `Moving a branch through GitHub's API is a push the runner does not check. Push your task's branch with a plain git push. ${HAND_IN}`;

const SOCKET = `The runner's socket (runner.sock) is for the owner's desktop app, not for an agent. ${HAND_IN}`;

const TO_GITHUB = 'The runner opens the pull request and keeps it up to date, once the work is checked. An agent writes nothing to GitHub: say what it should know in submit_for_review.';

/** What gh may still be asked for, by its groups; null: for all of it. A group that is not here may be an extension, which can do anything. */
const GH_READS: Record<string, string[] | null> = {
  pr: ['list', 'view', 'status', 'diff', 'checks', 'checkout'],
  issue: ['list', 'view', 'status'],
  release: ['list', 'view', 'download', 'verify', 'verify-asset'],
  repo: ['list', 'view', 'clone', 'set-default', 'gitignore', 'license'],
  workflow: ['list', 'view'],
  run: ['list', 'view', 'watch', 'download'],
  secret: ['list'],
  variable: ['list', 'get'],
  label: ['list'],
  cache: ['list'],
  gist: ['list', 'view', 'clone'],
  project: ['list', 'view', 'item-list', 'field-list'],
  ruleset: ['list', 'view', 'check'],
  codespace: ['list', 'view', 'logs'],
  'ssh-key': ['list'],
  'gpg-key': ['list'],
  auth: ['status'],
  config: ['get', 'list'],
  alias: ['list'],
  org: ['list'],
  extension: ['list', 'search'],
  'agent-task': ['list', 'view'],
  attestation: ['verify', 'download'],
  search: null,
  status: null,
  help: null,
  version: null,
  completion: null,
};
const WRITING = /^(?:PATCH|POST|PUT|DELETE)$/i;

/** The methods a call names: `-X POST`, `-XPOST`, `--method=POST`. Which of several counts is the program's to say. */
function methodsOf(words: string[]): string[] {
  return words.flatMap((w, n) => {
    const said = /^(?:-[a-zA-Z]*?X|--method|--request)(?:=?(.+))?$/.exec(w);
    return said ? [said[1] ?? words[n + 1] ?? ''] : [];
  });
}

/** Does this command change something on GitHub? */
function writesToGitHub([program, ...rest]: string[]): boolean {
  const name = program.split('/').pop();
  if (name === 'curl') {
    if (!rest.some((w) => /(?:^|[/.@])github\.com\b/i.test(w))) return false;
    const methods = methodsOf(rest);
    if (methods.length) return methods.some((m) => WRITING.test(m));
    return rest.some((w) => /^(?:-[sSfLkvgiIjlNnO#]*[dFT]|--(?:data|json|form|upload-file)\b)/.test(w));
  }
  if (name !== 'gh') return false;
  // `gh -R owner/name pr --repo … create`: the flags that take a value go with it.
  const plain: string[] = [];
  for (let n = 0; n < rest.length && plain.length < 2; n++) {
    if (/^(?:-R|--repo|--hostname)$/.test(rest[n])) n++;
    else if (!rest[n].startsWith('-')) plain.push(rest[n]);
    else if (plain[0] === 'api') break;
  }
  const [group, verb] = plain;
  if (group === 'api') {
    const query = rest.some((w) => w === 'graphql');
    if (query) return rest.some((w) => /\bmutation\b/.test(w) || /^(?:-[fF])?query=@/.test(w) || /^--input\b/.test(w));
    const methods = methodsOf(rest);
    if (methods.length) return methods.some((m) => WRITING.test(m));
    return rest.some((w) => /^(?:-[fF]|--(?:raw-)?field\b|--input\b)/.test(w));
  }
  if (!group) return false;
  if (!Object.hasOwn(GH_READS, group)) return true;
  return !!verb && GH_READS[group] !== null && !GH_READS[group].includes(verb);
}

/**
 * Why a Bash command is refused; null to let it run. `runnerPushes`: the runner delivers this
 * task's work, so nothing is written to GitHub. A check on the command's text: it stops the
 * plain forms, which is what an agent writes by mistake, not an agent set on getting around it.
 */
export function commandVerdict(command: string, o: { runnerPushes?: boolean } = {}): string | null {
  // The guard's own variables only: PLANDESK_HOME and the like are a project's to set (Plan desk's own tests do).
  if (/\b(?:PLANDESK_TASK_BRANCH|PLANDESK_TASK_ORIGIN|PLANDESK_HOOKS|PLANDESK_RUNNER_PUSHES)=|(?:\bunset\b|\benv\b[^;&|\n]*\s(?:-\w*u|--unset))[^;&|\n]*?(?:PLANDESK_TASK_BRANCH|PLANDESK_TASK_ORIGIN|PLANDESK_HOOKS|PLANDESK_RUNNER_PUSHES)\b/.test(command)) return GUARDED;
  // Without the quotes and backslashes the shell drops, and with the patterns it fills in. The name
  // alone is only a word: it takes the runner's folder, or a program that opens a socket. This
  // stops a mistake, as the rest of the guard does; it is no wall around the agent.
  const said = command.replace(/["'\\]/g, '');
  if (/\.plandesk\/(?:runner\.sock\b|[^\s/]*[*?[])/i.test(said)) return SOCKET;
  for (const [, to] of said.matchAll(/(?:--unix-socket[= ]\s*|\b(?:nc|ncat|netcat)\b[^;&|\n]*\s-\w*U\w*\s+|\bUNIX-CONNECT:)(\S+)/gi)) if (/(?:^|\/)(?:runner\.sock$|r[\w.]*[*?[])/i.test(to)) return SOCKET;
  // Over the whole command: a setting exported in one part is in force for a push in the next.
  const pushes = /\bgit\b[^;&|\n]*\bpush\b/.test(command);
  // Git's setting names ignore letter case, and --config-env sets one from the environment.
  if (pushes && /--no-ver|\bcore\.hookspath\b|--config-env\b|\bGIT_CONFIG_[A-Z0-9_]*=|\bunset\b[^;&|\n]*\bGIT_CONFIG|--git-dir\b|--work-tree\b|\benv\b[^;&|\n]*\s(?:-(?=\s)|-\w*i|--ignore-environment\b|(?:-\w*u|--unset)[= ]*GIT_CONFIG)/i.test(command)) return o.runnerPushes ? RUNNER_PUSHES : SKIPS;
  for (const part of command.split(/&&|\|\||[;|\n]/)) {
    // `merge` as gh's subcommand (flags may come between), not the word in a title or a body. Quotes
    // and backslashes go first, as the shell takes them away: gh pr "merge" is gh pr merge.
    const bare = part.replace(/["'\\]/g, '');
    // An alias could merge under another name, and gh's aliases are the owner's.
    if (/\bgh\s+alias\s+(?:set|import)\b/.test(bare)) return ALIAS;
    if (/\bgh\s+(?:-{1,2}[\w-]+(?:[= ]\S+)?\s+)*pr\s+(?:-{1,2}[\w-]+(?:[= ]\S+)?\s+)*merge\b/.test(bare)) return MERGE;
    const api = /\bgh\s+api\b/.test(part) || (/\bcurl\b/.test(part) && /github/i.test(part));
    if (!api) continue;
    if (/\/merges?\b|mergePullRequest|enablePullRequestAutoMerge/.test(part)) return MERGE;
    const writes = /(?:-X|--method|--request)\s*=?\s*['"]?(?:PATCH|POST|PUT|DELETE)\b|\s-[fFd]\s|--(?:raw-)?field\b|--data\b|--input\b/i.test(part);
    if (/\bgit\/refs\b/.test(part) && writes) return o.runnerPushes ? RUNNER_PUSHES : REFS;
  }
  if (o.runnerPushes && commandsIn(command).some(writesToGitHub)) return TO_GITHUB;
  return null;
}

/** The PreToolUse entry for the CLI's Bash tool. A hook that breaks or times out refuses the command. */
export function bashGuardHook(): { matcher: string; hooks: { type: 'command'; command: string; timeout: number; onFailure: 'block' }[] } {
  const command = [process.execPath, '--disable-warning=ExperimentalWarning', GUARD_PATH, 'command'].map(quote).join(' ');
  return { matcher: '^Bash$', hooks: [{ type: 'command', command, timeout: 10, onFailure: 'block' }] };
}

/**
 * The client hooks handed over to the repository's own. Left out: `reference-transaction`,
 * `post-index-change` and `fsmonitor-watchman`, which git calls on every ref or index change: a
 * shim there would start a shell many times a command.
 */
const HANDED_OVER = [
  'applypatch-msg',
  'pre-applypatch',
  'post-applypatch',
  'pre-commit',
  'pre-merge-commit',
  'prepare-commit-msg',
  'commit-msg',
  'post-commit',
  'pre-rebase',
  'post-checkout',
  'post-merge',
  'pre-auto-gc',
  'post-rewrite',
  'sendemail-validate',
];

/** Sets `own` to the repository's own hooks folder; ends the hook when that is the runner's own. */
const OWN = `own=$(git config --local --get core.hooksPath 2>/dev/null)
[ -n "$own" ] || own="$(git rev-parse --path-format=absolute --git-common-dir)/hooks"
case "$own" in "$PLANDESK_HOOKS"|"$PLANDESK_HOOKS/") exit 0 ;; esac`;

function handOver(name: string): string {
  return `#!/bin/sh
# Written by the Plan desk runner: runs the repository's own ${name} hook, if it has one.
${OWN}
[ -x "$own/${name}" ] || exit 0
exec "$own/${name}" "$@"
`;
}

function prePush(): string {
  const guard = [process.execPath, '--disable-warning=ExperimentalWarning', GUARD_PATH, 'pre-push'].map(quote).join(' ');
  // $(cat) drops the last newline; printf puts it back, or "while read" in the next hook skips the last ref.
  return `#!/bin/sh
# Written by the Plan desk runner: what a runner agent may push to the task's repository.
input=$(cat)
if [ -n "$input" ]; then printf '%s\\n' "$input"; fi | ${guard} "$1" "$2" || exit 1
${OWN}
[ -x "$own/pre-push" ] || exit 0
if [ -n "$input" ]; then printf '%s\\n' "$input"; fi | "$own/pre-push" "$@"
`;
}

/** Writes the hooks folder under the runner's home (each start, whole) and gives its path. */
export function ensureGuardHooks(home: string): string {
  const dir = join(home, 'hooks');
  mkdirSync(dir, { recursive: true });
  const files: [string, string][] = [['pre-push', prePush()], ...HANDED_OVER.map((n): [string, string] => [n, handOver(n)])];
  for (const [name, text] of files) {
    // Written aside and moved in: a git that runs the hook meanwhile sees the old one or the new one, whole.
    const aside = join(dir, `.${name}.${process.pid}`);
    writeFileSync(aside, text);
    chmodSync(aside, 0o755);
    renameSync(aside, join(dir, name));
  }
  return dir;
}

/** Is this environment one that the runner gave an agent? What only the owner may do looks for it. */
export const startedByAgent = (env: NodeJS.ProcessEnv = process.env): boolean => !!env.PLANDESK_HOOKS || !!env.PLANDESK_CHAT;

/**
 * What a run's environment adds: git's hooks folder set to the runner's (after any settings the
 * environment already gives this way), and what the hooks need to know.
 */
export function guardEnv(o: { hooks: string; branch: string; origin: string | null; runnerPushes?: boolean; base?: NodeJS.ProcessEnv }): Record<string, string> {
  const base = o.base ?? process.env;
  const n = Math.max(0, Number.parseInt(base.GIT_CONFIG_COUNT ?? '0', 10) || 0);
  return {
    GIT_CONFIG_COUNT: String(n + 1),
    [`GIT_CONFIG_KEY_${n}`]: 'core.hooksPath',
    [`GIT_CONFIG_VALUE_${n}`]: o.hooks,
    PLANDESK_HOOKS: o.hooks,
    PLANDESK_TASK_BRANCH: o.branch,
    PLANDESK_TASK_ORIGIN: o.origin ?? '',
    PLANDESK_RUNNER_PUSHES: o.runnerPushes ? '1' : '0',
  };
}

async function readInput(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

async function main(): Promise<number> {
  const [what, , remoteUrl] = process.argv.slice(2);
  const input = await readInput();
  // Without the setting nobody knows who pushes: then the agent does not.
  const runnerPushes = process.env.PLANDESK_RUNNER_PUSHES !== '0';
  if (what === 'pre-push') {
    const refused = pushVerdict({
      branch: process.env.PLANDESK_TASK_BRANCH ?? '',
      origin: process.env.PLANDESK_TASK_ORIGIN || null,
      remoteUrl: remoteUrl ?? '',
      refs: parsePushRefs(input),
      runnerPushes,
    });
    if (refused) process.stderr.write(`${refused}\n`);
    return refused ? 1 : 0;
  }
  if (what === 'command') {
    let command = '';
    try {
      command = String((JSON.parse(input) as { tool_input?: { command?: unknown } }).tool_input?.command ?? '');
    } catch {
      // not the hook's JSON: nothing to check
    }
    const refused = commandVerdict(command, { runnerPushes });
    if (refused) process.stderr.write(`${refused}\n`);
    // Exit code 2 is how a PreToolUse hook refuses a call; its error output is what the agent reads.
    return refused ? 2 : 0;
  }
  process.stderr.write('Use: guard.ts pre-push <remote> <url> | guard.ts command\n');
  return 2;
}

const real = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};
// Run as a command (a hook), not when another module takes what it exports.
if (process.argv[1] && real(process.argv[1]) === real(GUARD_PATH)) process.exit(await main());
