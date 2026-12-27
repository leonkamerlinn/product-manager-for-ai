// A git worktree for each task: its own folder under the runner's home and its own branch, so an
// agent never works in the user's checkout, and two agents never work in one folder.
import { execFile } from 'node:child_process';
import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { keptNote, putBack } from './keep.ts';
import { withRepoLock } from './lock.ts';
import { copyState, settleCopy } from './oldCopies.ts';
import { safeGitArgs } from './safeGit.ts';

/** Well under the ten minutes after which a repository's lock is taken over. */
const FETCH_TIMEOUT_MS = 5 * 60_000;
const GIT_TIMEOUT_MS = 60_000;
/** Another git in the same repository (an agent committing) holds one of git's own locks for a moment. */
const GIT_BUSY = /\.lock': File exists|Unable to create '.*\.lock'|cannot lock ref|could not lock config file/i;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function once(cwd: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((done, fail) => {
    execFile(
      'git',
      args,
      { cwd, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } },
      (error, stdout, stderr) => {
        if (!error) return done(stdout.trim());
        // Without the settings before the command: nobody chose those.
        let at = 0;
        while (args[at] === '-c') at += 2;
        const said = (stderr || `it ended with ${error.code ?? error.signal}`).trim();
        fail(new Error(error.killed ? `git ${args[at]} took longer than ${Math.round(timeoutMs / 1000)} s in ${cwd}.` : `git ${args.slice(at).join(' ')} failed in ${cwd}: ${said}`));
      },
    );
  });
}

/** Runs git in a folder and gives what it printed. Tries again for a moment while another git holds a lock. */
export async function git(cwd: string, args: string[], opts: { timeoutMs?: number } = {}): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await once(cwd, args, opts.timeoutMs ?? GIT_TIMEOUT_MS);
    } catch (e) {
      if (attempt >= 5 || !GIT_BUSY.test((e as Error).message)) throw e;
      await sleep(200 * attempt);
    }
  }
}

const tryGit = (cwd: string, args: string[]) => git(cwd, args).catch(() => null);
const refExists = async (repo: string, ref: string) => (await tryGit(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])) !== null;
const hasOrigin = async (repo: string) => (await tryGit(repo, ['remote', 'get-url', 'origin'])) !== null;

const LETTERS: Record<string, string> = { đ: 'dj', ß: 'ss', æ: 'ae', ø: 'o', ł: 'l' };

/** A title as part of a branch name: lowercase letters, digits and dashes, 40 at most. '' when nothing is left. */
export function slug(title: string): string {
  return title
    .toLowerCase()
    .replace(/[đßæøł]/g, (c) => LETTERS[c])
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
}

/** The branch the runner makes for a task. */
export function branchFor(taskId: number, title: string): string {
  const s = slug(title);
  return s ? `pm/${taskId}-${s}` : `pm/${taskId}`;
}

/** Where the copies of a project's repository are. */
export const copiesOf = (home: string, project: string) => join(home, 'worktrees', project.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '_') || '_');

export function worktreePath(home: string, project: string, taskId: number): string {
  return join(copiesOf(home, project), `task-${taskId}`);
}

/** A chat's copy. Named unlike a task's, so tidying up after tasks never touches it. */
export function chatWorktreePath(home: string, project: string, chatId: number): string {
  return join(copiesOf(home, project), `chat-${chatId}`);
}

/**
 * What a task's branch is cut from: the default branch of the remote `origin` (as `origin/<name>`),
 * or, without that remote, the repository's own default branch.
 */
export async function baseRef(repoPath: string, safe: string[] = []): Promise<string> {
  if (await hasOrigin(repoPath)) {
    const head = await tryGit(repoPath, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
    if (head && (await refExists(repoPath, `refs/remotes/${head}`))) return head;
    // No origin/HEAD here (the remote was added by hand): the remote says which one it is.
    const said = await tryGit(repoPath, [...safe, 'ls-remote', '--symref', 'origin', 'HEAD']);
    const named = said?.match(/^ref: refs\/heads\/(\S+)\s+HEAD/m)?.[1];
    for (const name of [named, 'main', 'master']) {
      if (name && (await refExists(repoPath, `refs/remotes/origin/${name}`))) return `origin/${name}`;
    }
  }
  for (const name of ['main', 'master']) if (await refExists(repoPath, `refs/heads/${name}`)) return name;
  const current = await tryGit(repoPath, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  if (current && (await refExists(repoPath, `refs/heads/${current}`))) return current;
  throw new Error(`${repoPath} has no default branch to start a task from.`);
}

/** Where a push to the repository's remote `origin` goes (its push address when it has one); null when it has no `origin`. */
export async function originUrl(repoPath: string): Promise<string | null> {
  return (await tryGit(repoPath, ['remote', 'get-url', '--push', 'origin']))?.trim() || null;
}

/** An address, or a setting's name with one in it, without the name and password that may be in it. */
export const withoutLogin = (text: string): string => text.replace(/\/\/[^/\s]*@/g, '//');

/** The setting that would send git's words to another place than the address it is given, for people to read; null when there is none. */
export async function sentElsewhere(cwd: string, address: string): Promise<string | null> {
  const settings = await git(cwd, ['config', '-z', '--get-regexp', '^(url|remote)\\.']).catch((e: Error) => {
    // Nothing of the kind is set.
    if (/it ended with 1$/.test(e.message)) return '';
    throw e;
  });
  for (const setting of settings.split('\0').filter(Boolean)) {
    const cut = setting.indexOf('\n');
    const [name, value] = cut < 0 ? [setting, ''] : [setting.slice(0, cut), setting.slice(cut + 1)];
    if (/^url\..*\.(?:insteadof|pushinsteadof)$/is.test(name) ? address.startsWith(value) : name.startsWith(`remote.${address}.`)) return withoutLogin(name);
  }
  return null;
}

/** The whole name of what `baseRef` gives: git takes a tag or a branch that is called "origin/main" too before the remote's. */
export const wholeRef = (base: string): string => (base.startsWith('origin/') ? `refs/remotes/${base}` : `refs/heads/${base}`);

/** Where the repository's remote `origin` is fetched from; null when it has no `origin`. */
export async function fetchUrl(repoPath: string): Promise<string | null> {
  return (await tryGit(repoPath, ['remote', 'get-url', 'origin'])) || null;
}

/** `owner/name`, for an address on GitHub itself and nowhere else. */
export const nameOnGitHub = (address: string): string | null =>
  /^(?:https:\/\/(?:[^@/\s]+@)?github\.com\/|(?:ssh:\/\/)?(?:[^@/\s]+@)?github\.com[:/])([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i.exec(address)?.[1] ?? null;

/** The folder is there, and it is a git repository or a folder in one. */
export function repoIsThere(path: string): boolean {
  try {
    if (!statSync(path).isDirectory()) return false;
  } catch {
    return false;
  }
  for (let at = resolve(path); ; at = dirname(at)) {
    if (existsSync(join(at, '.git'))) return true;
    if (at === dirname(at)) return false;
  }
}

/** Why nothing of a project can be worked on. */
export const awayReason = (project: string) => `The folder of ${project} is not on this Mac.`;

/** `pr` when the repository's remote is on GitHub; otherwise `branch`: nothing is pushed. */
export async function deliveryOf(repoPath: string): Promise<'pr' | 'branch'> {
  const url = await fetchUrl(repoPath);
  return url && /^(https?:\/\/|ssh:\/\/)?([^@/\s]+@)?github\.com[:/]/.test(url) ? 'pr' : 'branch';
}

const real = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};

/** The repository's worktrees: where each one is, which branch it is on (null: on no branch), and its commit (null: none yet). `bare`: the repository itself, without files. */
export async function worktrees(repoPath: string): Promise<{ path: string; branch: string | null; head: string | null; bare: boolean }[]> {
  const out = await git(repoPath, ['worktree', 'list', '--porcelain']);
  return out
    .split(/\n\n+/)
    .filter(Boolean)
    .map((block) => ({
      path: real(block.match(/^worktree (.+)$/m)?.[1] ?? ''),
      branch: block.match(/^branch refs\/heads\/(.+)$/m)?.[1] ?? null,
      head: block.match(/^HEAD (?!0+$)(\S+)$/m)?.[1] ?? null,
      bare: /^bare$/m.test(block),
    }));
}

/**
 * Where the runner keeps the name of the branch it made a task's worktree for: beside the folder,
 * not in it. What the folder is on says nothing: a run cut in the middle of a rebase leaves it on
 * no branch, and an agent may have switched it, even to the default branch.
 */
export const branchNote = (path: string) => `${path}.branch`;
/** What the copy was set up for (build.ts), beside it as well. */
export const setupNote = (path: string) => `${path}.setup`;
const notedBranch = (path: string): string | null => {
  try {
    return readFileSync(branchNote(path), 'utf8').trim() || null;
  } catch {
    return null;
  }
};

export interface WorktreeRequest {
  home: string;
  project: string;
  repoPath: string;
  taskId: number;
  title: string;
  /** The branch Plan desk has on record for the task, if any. */
  recordedBranch: string | null;
  /** The task has been built, in part at least: a new copy without its branch would lack that. */
  hasWork: boolean;
  /** Only the branch that the work is on will do: without it there is no copy, rather than an empty one. */
  onlyWithWork?: boolean;
}

/** The task's work was only in a copy of a repository that is gone. Its files are in `setAside`. */
export class WorkGone extends Error {
  setAside: string;
  constructor(setAside: string) {
    super(`Its work was only in the deleted folder. The files are in ${setAside}.`);
    this.setAside = setAside;
  }
}

/**
 * Sets a copy of another repository aside (oldCopies.ts) and gives its new place. The remote is
 * asked first: when it cannot be, nothing is moved, and the next try finds everything as it was.
 */
async function settle(o: { home: string; project: string; repoPath: string; copy: string }, fetch: () => Promise<void>): Promise<string | null> {
  if ((await copyState(o.repoPath, o.copy)) === 'foreign') await fetch();
  return settleCopy(o);
}

/** In the repository itself, or in what is known of its remote. */
const hasBranch = async (repoPath: string, name: string) => (await refExists(repoPath, `refs/heads/${name}`)) || (await refExists(repoPath, `refs/remotes/origin/${name}`));

/**
 * For a task in review, which no step waits for: its copy of another repository is set aside now,
 * before the owner takes for done what may be nowhere else. `there`: the repository has the
 * branch. Null when the copy is the repository's own, or when the runner has no note of its branch.
 */
export async function settleInReview(o: Pick<WorktreeRequest, 'home' | 'project' | 'repoPath' | 'taskId'>): Promise<{ setAside: string; there: boolean } | null> {
  const copy = worktreePath(o.home, o.project, o.taskId);
  return withRepoLock(o.home, o.repoPath, async () => {
    const branch = notedBranch(copy);
    const setAside = branch && (await settle({ ...o, copy }, fetchOnce(o.repoPath, await safeGitArgs(o.repoPath))));
    if (!setAside) return null;
    const there = await hasBranch(o.repoPath, branch);
    // The next copy goes on from it.
    if (there) writeFileSync(branchNote(copy), `${branch}\n`);
    return { setAside, there };
  });
}

/** Asks the remote `origin`, if there is one, for what is new: once, however often it is called. */
function fetchOnce(repoPath: string, safe: string[] = []): () => Promise<void> {
  let asked = false;
  return async () => {
    if (!asked && (await hasOrigin(repoPath))) await git(repoPath, [...safe, 'fetch', '--quiet', 'origin'], { timeoutMs: FETCH_TIMEOUT_MS });
    asked = true;
  };
}

/**
 * The task's worktree: made if it is not there yet. A new one is on the branch Plan desk has on
 * record when that branch exists and no other worktree has it, else on a branch of the task's own
 * (`pm/<id>-<slug>`), cut from the default branch as the remote has it now. The branch is made
 * with no upstream, so a plain `git push` cannot aim at the default branch. `setAside`: where the
 * copy of another repository went that was in its place.
 */
export async function ensureWorktree(req: WorktreeRequest): Promise<{ path: string; branch: string; created: boolean; setAside: string | null }> {
  const { home, repoPath, taskId } = req;
  const path = worktreePath(home, req.project, taskId);
  return withRepoLock(home, repoPath, async () => {
    // A build that was cut off may have changed what leads git and other agents here.
    putBack(path);
    // With no agent to follow, nothing that the repository names is run.
    const safe = req.onlyWithWork ? await safeGitArgs(repoPath) : [];
    const fetch = fetchOnce(repoPath, safe);
    const noted = notedBranch(path);
    const setAside = await settle({ home, project: req.project, repoPath, copy: path }, fetch);
    if (setAside && req.hasWork) {
      const work = req.recordedBranch ?? noted;
      if (!work || !(await hasBranch(repoPath, work))) throw new WorkGone(setAside);
    }
    // Forget worktrees whose folders are gone, or git refuses to make them again.
    await git(repoPath, [...safe, 'worktree', 'prune']);
    const trees = await worktrees(repoPath);
    const mine = existsSync(path) ? trees.find((t) => t.path === real(path)) : undefined;
    if (mine) {
      let branch = notedBranch(path);
      if (!branch) {
        // Made by a runner that kept no note: the branch it is on unless that is the default one, else the task's own in the repository.
        const main = (await baseRef(repoPath)).replace(/^origin\//, '');
        const others = new Set(trees.filter((t) => t !== mine).map((t) => t.branch));
        branch = mine.branch !== null && mine.branch !== main ? mine.branch : ((await taskBranches(repoPath, taskId)).find((b) => !others.has(b)) ?? null);
        if (!branch) {
          const on = mine.branch === null ? 'no branch' : `"${mine.branch}"`;
          throw new Error(`The worktree ${path} is on ${on}, and the runner has no record of the branch it made it for. Switch it to the task's branch, or remove the folder.`);
        }
        writeFileSync(branchNote(path), `${branch}\n`);
      }
      return { path, branch, created: false, setAside };
    }
    mkdirSync(dirname(path), { recursive: true });
    const taken = new Set(trees.map((t) => t.branch).filter((b): b is string => b !== null));
    await fetch();

    const add = async (branch: string, how: string[]) => {
      await git(repoPath, [...safe, 'worktree', 'add', '--quiet', ...(req.onlyWithWork ? ['--no-checkout'] : []), ...how]);
      if (req.onlyWithWork) await fillCopy(repoPath, path, safe);
      writeFileSync(branchNote(path), `${branch}\n`);
      return { path, branch, created: true, setAside };
    };
    const onExisting = (branch: string) => add(branch, [path, branch]);
    const onNew = (branch: string, from: string) => add(branch, ['--no-track', '-b', branch, path, from]);

    // The branch on record is used when it can be. Never the default branch: work on it would not be the task's own.
    const base = await baseRef(repoPath);
    const recorded = req.recordedBranch ?? noted;
    if (recorded && recorded !== base.replace(/^origin\//, '') && !taken.has(recorded) && (await tryGit(repoPath, ['check-ref-format', '--branch', recorded])) === recorded) {
      if (await refExists(repoPath, `refs/heads/${recorded}`)) return onExisting(recorded);
      if (await refExists(repoPath, `refs/remotes/origin/${recorded}`)) return onNew(recorded, `origin/${recorded}`);
    }
    // A branch the runner made for this task before (its folder was removed since): the work on it goes on.
    const earlier = await taskBranches(repoPath, taskId);
    const free = earlier.find((b) => !taken.has(b));
    if (free) return onExisting(free);

    if (req.onlyWithWork) throw new Error(`The branch of task #${taskId}${recorded ? `, ${recorded},` : ''} is not in the repository, or another folder has it open.`);

    const wanted = branchFor(taskId, req.title);
    let branch = wanted;
    for (let n = 2; earlier.includes(branch); n++) branch = `${wanted}-${n}`;
    return onNew(branch, base);
  });
}

/** Puts the files into a copy that was made without them, with the settings that are in force in the copy itself: its branch may bring in some of its own. */
async function fillCopy(repoPath: string, path: string, safe: string[]): Promise<void> {
  try {
    await git(path, [...(await safeGitArgs(path)), 'reset', '--quiet', '--hard']);
  } catch (e) {
    // Without its files it would look as if they had all been deleted.
    await git(repoPath, [...safe, 'worktree', 'remove', '--force', path]).catch(() => {});
    throw e;
  }
}

/** The branches the runner made for a task in a repository: `pm/<id>` and `pm/<id>-…`. */
async function taskBranches(repoPath: string, taskId: number): Promise<string[]> {
  return (await git(repoPath, ['for-each-ref', '--format=%(refname:short)', `refs/heads/pm/${taskId}`, `refs/heads/pm/${taskId}-*`])).split('\n').filter(Boolean);
}

/** The ids of the tasks of a project that have a worktree folder here. */
export function worktreeTaskIds(home: string, project: string): number[] {
  try {
    return readdirSync(dirname(worktreePath(home, project, 0)))
      .map((name) => name.match(/^task-(\d+)$/)?.[1])
      .filter((id): id is string => id !== undefined)
      .map(Number);
  } catch {
    return [];
  }
}

export interface ChatWorktreeRequest {
  home: string;
  project: string;
  repoPath: string;
  chatId: number;
  title: string;
  /** The branch the chat already has; null for a new chat. */
  branch: string | null;
}

/**
 * A chat's own copy of the repository: made from the default branch as the remote has it now, on a
 * branch of its own (`pm/chat-<id>-<slug>`) with no upstream. A copy whose folder is gone is made
 * again on the chat's branch, as the repository or else the remote has it. `setAside`: where the
 * copy of another repository went that was in its place.
 */
export async function ensureChatWorktree(req: ChatWorktreeRequest): Promise<{ path: string; branch: string; base: string; created: boolean; setAside: string | null }> {
  const { home, repoPath, chatId } = req;
  const path = chatWorktreePath(home, req.project, chatId);
  return withRepoLock(home, repoPath, async () => {
    // An agent of an earlier chat could have set hooks and filters in the repository: none of them runs here.
    const safe = await safeGitArgs(repoPath);
    const fetch = fetchOnce(repoPath, safe);
    const setAside = await settle({ home, project: req.project, repoPath, copy: path }, fetch);
    await git(repoPath, [...safe, 'worktree', 'prune']);
    const there = existsSync(path) && (await worktrees(repoPath)).some((t) => t.path === real(path));
    if (there && req.branch) return { path, branch: req.branch, base: await baseRef(repoPath, safe), created: false, setAside };
    if (!req.branch && existsSync(path)) {
      // Half made by a runner that ended meanwhile: the chat never had it, so nothing of it is anybody's.
      if (there) await git(repoPath, [...safe, 'worktree', 'remove', '--force', '--force', path]).catch(() => {});
      rmSync(path, { recursive: true, force: true });
      await git(repoPath, [...safe, 'worktree', 'prune']);
    }
    mkdirSync(dirname(path), { recursive: true });
    await fetch();
    const base = await baseRef(repoPath, safe);
    let branch = req.branch;
    if (branch && (await refExists(repoPath, `refs/heads/${branch}`))) {
      await git(repoPath, [...safe, 'worktree', 'add', '--quiet', '--no-checkout', path, branch]);
    } else if (branch && (await refExists(repoPath, `refs/remotes/origin/${branch}`))) {
      await git(repoPath, [...safe, 'worktree', 'add', '--quiet', '--no-checkout', '--no-track', '-b', branch, path, `origin/${branch}`]);
    } else {
      const s = slug(req.title);
      const wanted = s ? `pm/chat-${chatId}-${s}` : `pm/chat-${chatId}`;
      branch = wanted;
      for (let n = 2; await refExists(repoPath, `refs/heads/${branch}`); n++) branch = `${wanted}-${n}`;
      await git(repoPath, [...safe, 'worktree', 'add', '--quiet', '--no-checkout', '--no-track', '-b', branch, path, base]);
    }
    await fillCopy(repoPath, path, safe);
    return { path, branch, base, created: true, setAside };
  });
}

/** Removes a chat's copy, whatever is in it: the caller has asked the owner. The branch, with all that was kept, stays. A copy of another repository is set aside. */
export async function removeChatWorktree(req: Pick<ChatWorktreeRequest, 'home' | 'project' | 'repoPath' | 'chatId'>): Promise<void> {
  const path = chatWorktreePath(req.home, req.project, req.chatId);
  await withRepoLock(req.home, req.repoPath, async () => {
    await settleCopy({ home: req.home, project: req.project, repoPath: req.repoPath, copy: path });
    const safe = await safeGitArgs(existsSync(path) ? path : req.repoPath);
    if (existsSync(path)) await git(req.repoPath, [...safe, 'worktree', 'remove', '--force', path]);
    await git(req.repoPath, [...safe, 'worktree', 'prune']);
  });
}

/**
 * Copies files that git ignores into a new copy: the listed ones that are plain files of the
 * repository itself (a link may lead anywhere) and are not in the copy already. Gives those copied.
 */
export function copyInto(o: { from: string; to: string; files: string[] }): string[] {
  const root = real(o.from);
  return o.files.filter((file) => {
    const source = join(o.from, file);
    try {
      if (real(source) !== join(root, file) || !statSync(source).isFile()) return false;
      const target = join(o.to, file);
      mkdirSync(dirname(target), { recursive: true });
      if (!`${real(dirname(target))}${sep}`.startsWith(`${real(o.to)}${sep}`)) return false;
      copyFileSync(source, target, constants.COPYFILE_EXCL);
      return true;
    } catch {
      // not there, or in the copy already
      return false;
    }
  });
}

/** Of the listed files that are there to copy, those git would not ignore in the copy: they would be committed with the rest. */
export async function notIgnored(o: { from: string; to: string; files: string[] }): Promise<string[]> {
  const found: string[] = [];
  for (const file of o.files) {
    if (!existsSync(join(o.from, file)) || existsSync(join(o.to, file))) continue;
    if ((await tryGit(o.to, ['check-ignore', '--quiet', '--', file])) === null) found.push(file);
  }
  return found;
}

export type PrState = 'merged' | 'closed' | 'open' | 'unknown';

/** What GitHub says of a pull request (asked through `gh`, which also knows a squash merge). `unknown`: it could not be asked. */
export function prState(prUrl: string, gh = 'gh'): Promise<PrState> {
  return new Promise((done) => {
    execFile(gh, ['pr', 'view', prUrl, '--json', 'state'], { timeout: 30_000, env: { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' } }, (error, stdout) => {
      if (error) return done('unknown');
      let state: unknown;
      try {
        state = (JSON.parse(stdout) as { state?: unknown }).state;
      } catch {
        return done('unknown');
      }
      done(state === 'MERGED' ? 'merged' : state === 'CLOSED' ? 'closed' : state === 'OPEN' ? 'open' : 'unknown');
    });
  });
}

export interface RemoveRequest {
  home: string;
  project: string;
  repoPath: string;
  taskId: number;
  /** Where the task stands in Plan desk. */
  status: string;
  prUrl: string | null;
  gh?: string;
  /** Asks GitHub; the runner passes one that remembers the answers for a while. */
  prStateOf?: (prUrl: string) => Promise<PrState>;
}

/**
 * Removes the worktree of a task that is over: done or closed in Plan desk, nothing uncommitted in
 * the folder, and its pull request (if it has one) merged or closed. Never by force, and the branch
 * is never deleted: whatever was committed is still there. True when the folder was removed.
 */
export async function removeIfFinished(req: RemoveRequest): Promise<boolean> {
  if (req.status !== 'done' && req.status !== 'closed') return false;
  const path = worktreePath(req.home, req.project, req.taskId);
  if (!existsSync(path)) return false;
  if ((await tryGit(path, ['status', '--porcelain'])) !== '') return false;
  if (req.prUrl) {
    const state = await (req.prStateOf ?? ((url: string) => prState(url, req.gh)))(req.prUrl);
    if (state !== 'merged' && state !== 'closed') return false;
  }
  return withRepoLock(req.home, req.repoPath, async () => {
    // Without --force git refuses a folder with changes, should some have appeared since the look above.
    const removed = (await tryGit(req.repoPath, ['worktree', 'remove', path])) !== null && !existsSync(path);
    if (removed) for (const note of [branchNote(path), setupNote(path), keptNote(path)]) rmSync(note, { recursive: true, force: true });
    return removed;
  });
}
