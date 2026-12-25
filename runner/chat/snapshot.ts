// The files of a chat's copy at one moment, kept by git and out of the way: a commit under a ref of
// the runner's own (`refs/plandesk/chat-<id>/<n>`), made through an index of its own, so neither the
// branch nor what is staged moves. Undo goes back to one. Keeping commits chosen files to the
// chat's branch; discarding puts chosen files back to the last commit.
//
// What git ignores (.env, node_modules) is in no snapshot, and no undo or discard touches it: see
// ignored.ts. Nor is anything else on the disk that the snapshot before does not hold.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { safeGitArgs } from '../safeGit.ts';
import { covers, readIgnored, writeIgnored } from './ignored.ts';

const TIMEOUT_MS = 120_000;
const GIT_BUSY = /\.lock': File exists|Unable to create '.*\.lock'|cannot lock ref/i;
/** A snapshot is the runner's, not the owner's: it is under no name of theirs. */
const OURS = { GIT_AUTHOR_NAME: 'Plan desk', GIT_AUTHOR_EMAIL: 'plandesk@localhost', GIT_COMMITTER_NAME: 'Plan desk', GIT_COMMITTER_EMAIL: 'plandesk@localhost' };

interface GitOptions {
  env?: Record<string, string>;
  /** Paths for `--pathspec-from-file=-`: a long list does not fit on a command line. */
  paths?: string[];
  /** Written to its standard input. */
  input?: string;
}

async function once(cwd: string, args: string[], o: GitOptions): Promise<string> {
  // Asked each time: an agent may have changed the copy's settings since.
  const safe = await safeGitArgs(cwd);
  return new Promise((done, fail) => {
    const child = spawn('git', [...safe, ...args, ...(o.paths ? ['--pathspec-from-file=-', '--pathspec-file-nul'] : [])], {
      cwd,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_LITERAL_PATHSPECS: '1', GIT_NO_LAZY_FETCH: '1', LC_ALL: 'C', ...o.env },
      timeout: TIMEOUT_MS,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const out: Buffer[] = [];
    let err = '';
    child.stdout.on('data', (c: Buffer) => out.push(c));
    child.stderr.on('data', (c: Buffer) => (err = (err + c.toString('utf8')).slice(-4000)));
    child.on('error', fail);
    child.on('close', (code) => (code === 0 ? done(Buffer.concat(out).toString('utf8')) : fail(new Error(`git ${args[0]} failed: ${err.trim() || `exit code ${code}`}`))));
    // It may end before it read everything.
    child.stdin.on('error', () => {});
    child.stdin.end(o.paths ? o.paths.join('\0') : o.input);
  });
}

/** Runs git in the copy. Tries again for a moment while another git (an agent's, the editor's) holds a lock. */
async function git(cwd: string, args: string[], o: GitOptions = {}): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await once(cwd, args, o);
    } catch (e) {
      if (attempt >= 5 || !GIT_BUSY.test((e as Error).message)) throw e;
      await new Promise((r) => setTimeout(r, 200 * attempt));
    }
  }
}

const list = (said: string) => said.split('\0').filter(Boolean);
const lines = (paths: string[]) => `${paths.join('\0')}\0`;

/** What is at a path of the copy. By the names the folders list: a link to a folder is not gone through, and capitals count, whatever the file system says. */
type Kind = 'file' | 'link' | 'folder' | null;
function disk(worktree: string): (path: string) => Kind {
  const folders = new Map<string, Map<string, Kind>>();
  const inside = (folder: string) => {
    let found = folders.get(folder);
    if (!found) {
      found = new Map();
      try {
        for (const e of readdirSync(join(worktree, folder), { withFileTypes: true })) found.set(e.name.normalize('NFC'), e.isDirectory() ? 'folder' : e.isSymbolicLink() ? 'link' : 'file');
      } catch {
        // not there
      }
      folders.set(folder, found);
    }
    return found;
  };
  return (path) => {
    const parts = path.replace(/\/$/, '').normalize('NFC').split('/');
    for (let i = 1; i < parts.length; i++) if (inside(parts.slice(0, i - 1).join('/')).get(parts[i - 1]) !== 'folder') return null;
    return inside(parts.slice(0, -1).join('/')).get(parts.at(-1)!) ?? null;
  };
}

/**
 * Puts files as they are now into the index. Not with `git add`, which looks into a repository
 * inside the copy, with the filters that one names. Gives the repositories it had to leave out.
 */
async function addNow(worktree: string, env: Record<string, string>, paths: string[]): Promise<string[]> {
  const at = disk(worktree);
  const files: string[] = [];
  const gone: string[] = [];
  const out: string[] = [];
  for (const path of new Set(paths)) {
    if (!path.endsWith('/')) {
      const kind = at(path);
      // A file on record that is a folder now: the file goes, and what is in the folder is listed by itself. A repository is on record as its commit.
      (kind === null || (kind === 'folder' && !existsSync(join(worktree, path, '.git'))) ? gone : files).push(path);
    }
    // A repository inside: on record as the commit it is on, and left out while it has none.
    else if (await git(join(worktree, path), ['rev-parse', '--verify', '--quiet', 'HEAD']).catch(() => '')) files.push(path.slice(0, -1));
    else out.push(path);
  }
  if (gone.length) await git(worktree, ['update-index', '-z', '--force-remove', '--stdin'], { env, input: lines(gone) });
  if (files.length) await git(worktree, ['update-index', '-z', '--add', '--remove', '--replace', '--stdin'], { env, input: lines(files) });
  return out;
}

const ignoredNow = async (worktree: string) => list(await git(worktree, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory']));

/** An index that holds the copy's files as they are now, and what of the copy it does not hold. */
interface Now {
  env: Record<string, string>;
  file: string;
  /** What git ignores or did, and repositories without a commit. */
  unsaved: string[];
}

/** Runs `fn` with such an index. The real one is only read. `also`: files to have in it though git ignored them. */
async function withFilesNow<T>(worktree: string, also: string[], fn: (now: Now) => Promise<T>): Promise<T> {
  const folder = (await git(worktree, ['rev-parse', '--absolute-git-dir'])).trim();
  const file = join(folder, `plandesk-index-${randomBytes(6).toString('hex')}`);
  const real = join(folder, 'index');
  try {
    const before = readIgnored(worktree);
    const at = disk(worktree);
    const seen = [...new Set([...before.seen, ...(await ignoredNow(worktree))])].filter((p) => (p.endsWith('/') ? at(p) === 'folder' : at(p) !== null && at(p) !== 'folder'));
    writeIgnored(worktree, { seen, left: before.left });
    // From a copy of the real one, git reads only the files that changed since.
    if (existsSync(real)) copyFileSync(real, file);
    const env = { GIT_INDEX_FILE: file };
    const spared = covers(seen);
    const others = list(await git(worktree, ['ls-files', '-z', '--others', '--exclude-standard'], { env })).filter((p) => !spared(p));
    const changed = list(await git(worktree, ['ls-files', '-z', '--modified', '--deleted'], { env }));
    const out = await addNow(worktree, env, [...others, ...changed, ...also]);
    return await fn({ env, file, unsaved: [...seen, ...out] });
  } finally {
    for (const f of [file, `${file}-wanted`]) {
      rmSync(f, { force: true });
      rmSync(`${f}.lock`, { force: true });
    }
  }
}

/**
 * Makes the copy's files those of a tree. What `now` does not hold is nowhere else, so it stays as
 * it is; `chosen` are the files the owner named, which go whatever git ignored. Gives what is not as
 * the tree has it.
 */
async function goTo(worktree: string, now: Now, tree: string, chosen: string[]): Promise<string[]> {
  const at = disk(worktree);
  const unsaved = covers(now.unsaved);
  const named = new Set(chosen);
  const holds = (path: string) => now.unsaved.some((u) => u.startsWith(`${path}/`));
  // A file where the tree has a folder.
  const files = new Set(now.unsaved);
  const under = (path: string) => path.split('/').some((_, i, parts) => i > 0 && files.has(parts.slice(0, i).join('/')));
  const said = list(await git(worktree, ['diff-index', '--cached', '-z', '--no-renames', '--raw', tree], { env: now.env }));
  const stay: string[] = [];
  const back: string[] = [];
  const stayed: string[] = [];
  for (let i = 0; i + 1 < said.length; i += 2) {
    const [, mode, , , status] = said[i].split(' ');
    const path = said[i + 1];
    if (status === 'A') {
      // Ignored before, and on record only since.
      if (unsaved(path) && !named.has(path)) stay.push(path);
      else if (mode === '160000') stayed.push(`${path}/`);
    } else if (status === 'D') {
      const kind = at(path);
      if (kind === 'folder' ? holds(path) : kind !== null || under(path)) back.push(path);
    }
  }
  if (stay.length) await git(worktree, ['update-index', '-z', '--force-remove', '--stdin'], { env: now.env, input: lines(stay) });
  if (back.length) {
    const env = { GIT_INDEX_FILE: `${now.file}-wanted` };
    await git(worktree, ['read-tree', tree], { env });
    await git(worktree, ['update-index', '-z', '--force-remove', '--stdin'], { env, input: lines(back) });
    tree = (await git(worktree, ['write-tree'], { env })).trim();
  }
  await git(worktree, ['read-tree', '--reset', '-u', tree], { env: now.env });
  // With the rules as they are again, git may list what it ignored a moment ago.
  const still = covers(await ignoredNow(worktree));
  const { seen } = readIgnored(worktree);
  writeIgnored(worktree, { seen, left: seen.filter((p) => !still(p)) });
  return [...stayed, ...back].sort();
}

/** Keeps the copy's files as they are now, under `ref`, with the files `also` though git ignored them. Gives the commit. */
export function takeSnapshot(worktree: string, ref: string, also: string[] = []): Promise<string> {
  return withFilesNow(worktree, also, async ({ env }) => {
    const tree = (await git(worktree, ['write-tree'], { env })).trim();
    const made = (await git(worktree, ['commit-tree', tree, '-p', 'HEAD', '-m', 'Plan desk: before a message'], { env: OURS })).trim();
    await git(worktree, ['update-ref', ref, made]);
    return made;
  });
}

/**
 * Makes the copy's files what they were in the snapshot: files made since go, ones that went
 * return. Gives the ones that stayed as they are, for being in no snapshot.
 */
export async function restoreSnapshot(worktree: string, commit: string): Promise<string[]> {
  const stayed = await withFilesNow(worktree, [], (now) => goTo(worktree, now, `${commit}^{tree}`, []));
  // What was staged since is about files that are no longer so. This ends a merge that was open too.
  await git(worktree, ['reset', '--quiet']);
  return stayed;
}

/** The files that are not as the last commit has them, new ones included, sorted. A repository inside ends with a slash. */
export async function changedPaths(worktree: string): Promise<string[]> {
  const said = await git(worktree, ['status', '-z', '--porcelain=v1', '--untracked-files=all', '--no-renames', '--ignore-submodules=dirty'], { env: { GIT_OPTIONAL_LOCKS: '0' } });
  const left = covers(readIgnored(worktree).left);
  return [...new Set(list(said).filter((e) => !(e.startsWith('?? ') && left(e.slice(3)))).map((e) => e.slice(3)))].sort();
}

/** What "all" means: a repository inside is nobody's to keep or discard, and `discard` leaves alone what git ignored. */
export function allOf(worktree: string, changed: string[], what: 'keep' | 'discard'): string[] {
  const spared = what === 'discard' ? covers(readIgnored(worktree).seen) : () => false;
  const all = changed.filter((p) => !p.endsWith('/') && !spared(p));
  return all.length ? all : changed;
}

/** The commits a merge that is not finished brings in. */
async function mergeHeads(worktree: string): Promise<string[]> {
  const file = join((await git(worktree, ['rev-parse', '--absolute-git-dir'])).trim(), 'MERGE_HEAD');
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
}

async function checkChosen(worktree: string, paths: string[], what: 'keep' | 'discard', merging: boolean): Promise<void> {
  if (!paths.length) throw new Error('No file was chosen.');
  const now = await changedPaths(worktree);
  const changed = new Set(now);
  const wrong = paths.find((p) => !changed.has(p));
  if (wrong !== undefined) throw new Error(`"${wrong}" is not among the changes of this chat's copy. It may have changed back since.`);
  const inside = paths.find((p) => p.endsWith('/'));
  if (inside) throw new Error(`${inside} is a git repository of its own inside this copy, so its files can be neither kept nor discarded here. To make them part of the project, remove ${inside}.git first.`);
  const chosen = new Set(paths);
  if (merging && allOf(worktree, now, what).some((p) => !chosen.has(p))) throw new Error(`A merge is not finished in this copy, so its files go together: ${what} all of them.`);
}

/**
 * Commits the chosen files, and nothing else, to the branch the copy is on; a merge that waits for
 * its commit is finished by it. In the owner's name, as git's settings say it; no hook runs, and it
 * is not signed: the program that signs may ask for a password nobody sees.
 */
export async function keepFiles(worktree: string, paths: string[], message: string): Promise<string> {
  const merged = await mergeHeads(worktree);
  await checkChosen(worktree, paths, 'keep', merged.length > 0);
  const chosen = new Set(paths);
  for (const path of new Set(list(await git(worktree, ['ls-files', '-z', '--unmerged'])).map((e) => e.slice(e.indexOf('\t') + 1)))) {
    if (chosen.has(path) && disk(worktree)(path) === 'file' && /^(?:<{7}|>{7}) /m.test(readFileSync(join(worktree, path), 'utf8'))) throw new Error(`${path} still has the marks of a conflict (<<<<<<<). Put it right first, or ask the agent to.`);
  }
  const head = (await git(worktree, ['rev-parse', 'HEAD'])).trim();
  const file = join((await git(worktree, ['rev-parse', '--absolute-git-dir'])).trim(), `plandesk-index-${randomBytes(6).toString('hex')}`);
  let made: string;
  try {
    // The last commit, with the chosen files as they are now.
    const env = { GIT_INDEX_FILE: file };
    await git(worktree, ['read-tree', head], { env });
    await addNow(worktree, env, paths);
    const tree = (await git(worktree, ['write-tree'], { env })).trim();
    if (!merged.length && tree === (await git(worktree, ['rev-parse', `${head}^{tree}`])).trim()) throw new Error('To git these files are as the last commit has them: there is nothing to keep.');
    made = (await git(worktree, ['commit-tree', tree, ...[head, ...merged].flatMap((p) => ['-p', p]), '-F', '-'], { input: `${message.trim()}\n` })).trim();
  } finally {
    rmSync(file, { force: true });
    rmSync(`${file}.lock`, { force: true });
  }
  await git(worktree, ['update-ref', '-m', `commit: ${message.trim().split('\n')[0]}`, 'HEAD', made, head]);
  await git(worktree, merged.length ? ['reset', '--quiet'] : ['reset', '--quiet', 'HEAD'], merged.length ? {} : { paths });
  return made;
}

/** Puts the chosen files back to the last commit; a new file goes. */
export async function discardFiles(worktree: string, paths: string[]): Promise<void> {
  const merging = (await mergeHeads(worktree)).length > 0;
  await checkChosen(worktree, paths, 'discard', merging);
  await withFilesNow(worktree, paths, async (now) => {
    // The files as they are now, with the chosen ones as the last commit has them.
    const env = { GIT_INDEX_FILE: `${now.file}-wanted` };
    copyFileSync(now.file, env.GIT_INDEX_FILE);
    await git(worktree, ['reset', '--quiet', 'HEAD'], { env, paths });
    await goTo(worktree, now, (await git(worktree, ['write-tree'], { env })).trim(), paths);
  });
  // And nothing of them stays staged. Without paths, a merge is over with it.
  await git(worktree, merging ? ['reset', '--quiet'] : ['reset', '--quiet', 'HEAD'], merging ? {} : { paths });
}

/** Forgets the snapshots under a prefix (`refs/plandesk/chat-<id>/`); git tidies their files up in time. */
export async function dropSnapshots(repoPath: string, prefix: string): Promise<void> {
  const refs = await git(repoPath, ['for-each-ref', '--format=delete %(refname)', prefix]);
  if (refs.trim()) await git(repoPath, ['update-ref', '--stdin'], { input: refs });
}
