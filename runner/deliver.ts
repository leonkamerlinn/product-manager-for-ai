// What becomes of a build once it is handed in: the runner brings the branch up to date with the
// default branch, pushes the commit that was checked, and opens the pull request or keeps the one
// there is up to date. No agent does any of it. The git here runs outside an agent's session, so
// no program that the repository names is run (safeGit.ts), its own hooks neither.
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import type { HandIn, HandInMark } from '../server/domain/types.ts';
import { AGAIN, contains, fetchBase, inOrder, Refused, runTests, TEST_TIMEOUT_S, type WorkToCheck } from './checks.ts';
import { run } from './github.ts';
import { putBack } from './review.ts';
import { fetchUrl, git, nameOnGitHub, sentElsewhere, wholeRef } from './worktree.ts';

/** The branch and the default branch changed the same lines: somebody has to decide. */
export class Conflict extends Error {}
/** Commits came to the branch since it was checked. */
export class Changed extends Error {}
/** Somebody else than the runner is in the middle of a rebase in the task's copy: that is theirs to finish. */
export class Halfway extends Error {}
/** Trying again would not help: this is not to be delivered as things are. */
export class Never extends Error {}

const PUSH_MS = 10 * 60_000;
const GITHUB_MS = 60_000;

// ---------- up to date ----------
/** The file that is there while the runner itself rebases. */
export const ourRebase = async (tree: string): Promise<string> => resolve(tree, await git(tree, ['rev-parse', '--git-path', 'plandesk-rebase']));

/**
 * A runner that was stopped in the middle left its rebase half done: the branch itself is where it
 * was. A rebase that is not the runner's has somebody's work in it, and stays: throws `Halfway`.
 */
export async function takeBack(tree: string, safe: string[]): Promise<void> {
  const ours = await ourRebase(tree);
  const at = (await git(tree, ['rev-parse', '--git-path', 'rebase-merge', '--git-path', 'rebase-apply'])).split('\n');
  if (at.some((path) => existsSync(resolve(tree, path)))) {
    if (!existsSync(ours)) throw new Halfway(`A rebase was begun in this task's copy, and is not finished: ${tree}. Finish it there (git rebase --continue), or undo it (git rebase --abort).`);
    await git(tree, [...safe, 'rebase', '--abort']);
  }
  rmSync(ours, { force: true });
}

/**
 * The copy as it was before the project's tests ran in it: a report, a file they changed. That is
 * no part of the work, and nobody is asked to commit it. What was there is kept under a ref.
 */
export const afterTests = (o: Pick<WorkToCheck, 'worktree' | 'branch'>, commit: string): Promise<boolean> => putBack({ worktree: o.worktree, branch: o.branch, commit, ref: `refs/plandesk/tests/${o.branch}` });

/**
 * The task's branch with the newest default branch in it, and its tests run on what is there.
 * `checked`: the commit that passed before, which passes still when nothing changed (`tests` is
 * null then); `tip`: what the runner made of it since, when it is another one. `base`: the default branch's newest commit, where the work begins now. Throws `Conflict`,
 * with the copy as it was, `Refused`, `Halfway`, or `Changed` when the branch is at neither.
 */
export async function bringUpToDate(o: WorkToCheck & { checked: string | null; tip?: string }): Promise<{ commit: string; base: string; rebased: boolean; tests: 'passed' | 'none' | null }> {
  const { worktree: tree, base } = o;
  const safe = o.safe ?? [];
  await takeBack(tree, safe);
  await inOrder(o);
  const baseHead = await fetchBase(o);
  const wanted = o.tip ?? o.checked;
  if (wanted && (await git(tree, ['rev-parse', 'HEAD'])) !== wanted) throw new Changed('Commits came to the branch since it was checked.');
  if (wanted && (await contains(tree, wanted, baseHead))) {
    if (wanted === o.checked) return { commit: wanted, base: baseHead, rebased: false, tests: null };
  } else if (!(await contains(tree, 'HEAD', baseHead))) {
    writeFileSync(await ourRebase(tree), '');
    try {
      await git(tree, [...safe, '-c', 'rerere.enabled=false', '-c', 'rebase.autoStash=false', '-c', 'rebase.updateRefs=false', 'rebase', '--quiet', baseHead], { timeoutMs: PUSH_MS });
      await takeBack(tree, safe);
    } catch (e) {
      const files = (await git(tree, [...safe, 'diff', '--no-ext-diff', '--name-only', '--diff-filter=U']).catch(() => '')).split('\n').filter(Boolean);
      await takeBack(tree, safe);
      if (!files.length) throw e;
      const shown = files.slice(0, 20).map((f) => `  ${f}`);
      if (files.length > 20) shown.push(`  … and ${files.length - 20} more`);
      throw new Conflict(`${base} has moved on, and this branch changes the same lines:\n${shown.join('\n')}\nRebase it (git rebase ${base}), resolve the conflicts so that both changes hold, run the tests, ${AGAIN}.`);
    }
  }
  const commit = await git(tree, ['rev-parse', 'HEAD']);
  if (o.test) {
    const failed = await runTests(o.test, tree, o.testTimeout ?? TEST_TIMEOUT_S, o).then(() => null, (e: Error) => e);
    await afterTests(o, commit).catch((e: Error) => {
      if (!failed) throw e;
    });
    if (failed) throw failed;
  }
  return { commit, base: baseHead, rebased: o.checked !== null, tests: o.test ? 'passed' : 'none' };
}

// ---------- pushing ----------
export interface Push {
  repo: string;
  branch: string;
  commit: string;
  base: string;
  /** What goes between `git` and its command (safeGit.ts). */
  safe: string[];
  signal?: AbortSignal;
}

const DEFAULT = (base: string) => base.replace(/^origin\//, '');

/** Is there anything that the default branch does not have? */
export async function hasCommits(o: Pick<Push, 'repo' | 'base' | 'commit' | 'safe'>): Promise<boolean> {
  return (await git(o.repo, [...o.safe, 'rev-list', '--count', `${wholeRef(o.base)}..${o.commit}`])) !== '0';
}

/** `owner/name` on GitHub, where the project is fetched from and pushed to. */
async function onGitHub(repo: string): Promise<{ name: string; address: string }> {
  const from = await fetchUrl(repo);
  const name = from && nameOnGitHub(from);
  const all = (await git(repo, ['remote', 'get-url', '--push', '--all', 'origin']).catch(() => '')).split('\n').filter(Boolean);
  if (all.length > 1) throw new Never('The remote of the project pushes to more than one place, so nothing was pushed. Push the branch yourself.');
  const [address] = all;
  if (!name || !address) throw new Never('The remote of the project is not on GitHub, so nothing was pushed.');
  if (nameOnGitHub(address)?.toLowerCase() !== name.toLowerCase()) throw new Never(`The project is ${name} on GitHub, and its remote pushes to ${nameOnGitHub(address) ?? 'another place'}. Push the branch yourself.`);
  // It is used as an address from here on: no rule may lead that elsewhere.
  const rule = await sentElsewhere(repo, address);
  if (rule) throw new Never(`The repository's git settings send ${name} to another address (${rule}). Remove the setting, or push the branch yourself.`);
  return { name, address };
}

/**
 * Pushes one commit to the task's branch. What GitHub has there is replaced only when all of it
 * was once on this branch here (a rebase, a changed commit), and only if it is still that.
 */
export async function pushWork(o: Push): Promise<void> {
  const { repo, branch, commit, safe } = o;
  if (branch === DEFAULT(o.base)) throw new Never(`The task's branch is ${branch}, the default branch. The runner never pushes to that.`);
  const { address } = await onGitHub(repo);
  const ref = `refs/heads/${branch}`;
  const go = (args: string[]) => run('git', [...safe, ...args], { cwd: repo, timeout: PUSH_MS, signal: o.signal });
  const there = (await go(['ls-remote', address, ref])).split(/\s/)[0] || null;
  if (there === commit) return;
  if (there) {
    const tips = (await git(repo, ['log', '--walk-reflogs', '--format=%H', ref, '--']).catch(() => '')).split('\n').filter(Boolean);
    const unknown = await git(repo, [...safe, 'rev-list', '--max-count=1', there, '--not', commit, ...new Set(tips)]).catch(() => there);
    if (unknown) {
      throw new Refused(`On GitHub the branch ${branch} has commits that were never on it here (the newest is ${there.slice(0, 7)}). Nothing was pushed. Bring them in (git fetch origin, then git rebase origin/${branch}), run the tests, ${AGAIN}.`);
    }
  }
  await go(['push', '--quiet', '--no-signed', '--no-follow-tags', '--recurse-submodules=no', '--receive-pack=git-receive-pack', `--force-with-lease=${ref}:${there ?? ''}`, address, `${commit}:${ref}`]);
  // What git itself writes down when it pushes to a remote by its name.
  await git(repo, [...safe, 'update-ref', `refs/remotes/origin/${branch}`, commit]);
}

// ---------- the pull request ----------
const FROM = '<!-- plan-desk -->';
const TO = '<!-- /plan-desk -->';
/** Well under what GitHub takes (65,536). */
const TEXT_MAX = 60_000;

const MARKS: Record<HandInMark, string> = {
  reviewed: 'Reviewed by a second agent before it was handed in.',
  not_reviewed: 'Not reviewed.',
  not_independent: 'Not independently checked: the agent that reviewed it finished it itself.',
};

/**
 * An agent's words, on GitHub. A name with an @ would notify a person there, and #12 is a task of
 * Plan desk but an issue there ("Fixes #12" closes it). Outside of code both are taken apart.
 */
export const apart = (text: string) => text.replace(/(^|[^\w`])@(?=[A-Za-z0-9])/g, '$1@\u200b').replace(/#(?=\d)/g, '#\u200b').replace(/\bGH-(?=\d)/gi, '$&\u200b');
const quiet = (text: string) =>
  text
    .replace(/<!--\s*\/?plan-desk\s*-->/g, '')
    .split(/(```[\s\S]*?```|`[^`\n]*`)/)
    .map((part, n) => (n % 2 ? part : apart(part)))
    .join('')
    .trim();

/** Folders of this Mac have the owner's name in them: the repository's (`folders`) are called that, and the rest begins at `~`. */
export function nowhere(text: string, folders: string[]): string {
  const as = (path: string, name: string) => (t: string) => t.replace(new RegExp(`(?:/private)?${path.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')}(?![\\w-])`, 'g'), name);
  const names = [...folders].sort((a, b) => b.length - a.length).map((f) => as(f.replace(/^\/private(?=\/)/, ''), 'path/to/repository'));
  return [...names, as(homedir(), '~')].reduce((t, name) => name(t), text);
}

/** The part of a pull request's text that is Plan desk's. Not what a review said, and not where Plan desk is: a repository can be public. */
export function prText(h: Pick<HandIn, 'summary' | 'test_steps' | 'mark'>, folders: string[] = []): string {
  const parts = [quiet(h.summary)];
  if (h.test_steps.length) {
    parts.push('## How to test');
    parts.push(h.test_steps.map((s, n) => [`${n + 1}. ${quiet(s.action)}`, ...(s.expected.trim() ? [`   - You should see: ${quiet(s.expected)}`] : [])].join('\n')).join('\n'));
  }
  if (h.mark) parts.push(MARKS[h.mark]);
  return `${FROM}\n${nowhere(parts.join('\n\n'), folders).slice(0, TEXT_MAX)}\n${TO}`;
}

/** The text with Plan desk's part in it: in its place, or after what is there. */
function withPart(body: string, part: string): string {
  const from = body.indexOf(FROM);
  const to = body.indexOf(TO, from);
  if (from !== -1 && to !== -1) return body.slice(0, from) + part + body.slice(to + TO.length);
  return body.trim() ? `${body.trimEnd()}\n\n${part}` : part;
}

/** The branch's open pull request: the one there is (`known` first), with Plan desk's part brought up to date, or a new one. Gives its address. */
export async function openPullRequest(o: { gh?: string; repo: string; branch: string; base: string; title: string; handIn: Pick<HandIn, 'summary' | 'test_steps' | 'mark'>; known: string | null; folders?: string[]; signal?: AbortSignal }): Promise<string> {
  const { name } = await onGitHub(o.repo);
  // gh runs git where it is started: that is outside of what an agent can write.
  const gh = (...args: string[]) => run(o.gh ?? 'gh', args, { cwd: homedir(), timeout: GITHUB_MS, signal: o.signal });
  const found = JSON.parse(await gh('pr', 'list', '--repo', name, '--head', o.branch, '--state', 'open', '--limit', '10', '--json', 'url,number,body,isCrossRepository')) as { url: string; number: number; body: string; isCrossRepository?: boolean }[];
  // One from somebody's copy can have a branch of the same name.
  const own = found.filter((p) => !p.isCrossRepository);
  const there = own.find((p) => p.url === o.known) ?? own[0];
  const part = prText(o.handIn, o.folders);
  if (there) {
    // GitHub gives a text that was written on its page with the line ends of a form.
    const body = there.body.replace(/\r\n/g, '\n');
    const next = withPart(body, part);
    if (next !== body) await gh('api', '--method', 'PATCH', `repos/${name}/pulls/${there.number}`, '-f', `body=${next}`);
    return there.url;
  }
  const said = await gh('pr', 'create', '--repo', name, '--head', o.branch, '--base', DEFAULT(o.base), '--title', o.title, '--body', part);
  const url = /https:\/\/\S+\/pull\/\d+/.exec(said)?.[0];
  if (!url) throw new Error(`GitHub did not say where the pull request is: ${said}`);
  return url;
}
