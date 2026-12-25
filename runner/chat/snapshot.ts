// The files of a chat's copy at one moment, kept by git and out of the way: a commit under a ref of
// the runner's own (`refs/plandesk/chat-<id>/<n>`), made through an index of its own, so neither the
// branch nor what is staged moves. Undo goes back to one. Keeping commits chosen files to the
// chat's branch; discarding puts chosen files back to the last commit.
//
// What git ignores (.env, node_modules) is in no snapshot, and no undo or discard touches it.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { safeGitArgs } from '../safeGit.ts';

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

/** A plain folder: a link to one is a file to git, and a repository inside is on record as its commit. */
function isFolder(path: string): boolean {
  try {
    return lstatSync(path).isDirectory() && !existsSync(join(path, '.git'));
  } catch {
    // gone, or what was a folder above it is a file now
    return false;
  }
}

/**
 * Puts files as they are now into the index: `paths`, or every changed one. Not with `git add`,
 * which looks into a repository inside the copy, with the filters that one names.
 */
async function addNow(worktree: string, env: Record<string, string>, paths?: string[]): Promise<void> {
  const found = paths ?? (await git(worktree, ['ls-files', '-z', '--others', '--modified', '--deleted', '--exclude-standard'], { env })).split('\0').filter(Boolean);
  const files: string[] = [];
  const gone: string[] = [];
  for (const path of new Set(found)) {
    // A file on record that is a folder now: the file goes, and what is in the folder is listed by itself.
    if (!path.endsWith('/')) (isFolder(join(worktree, path)) ? gone : files).push(path);
    // A repository inside: on record as the commit it is on, and left out while it has none.
    else if (await git(join(worktree, path), ['rev-parse', '--verify', '--quiet', 'HEAD']).catch(() => '')) files.push(path.slice(0, -1));
  }
  if (gone.length) await git(worktree, ['update-index', '-z', '--force-remove', '--stdin'], { env, input: `${gone.join('\0')}\0` });
  if (files.length) await git(worktree, ['update-index', '-z', '--add', '--remove', '--replace', '--stdin'], { env, input: `${files.join('\0')}\0` });
}

/** Runs `fn` with an index that holds every file of the copy as it is now. The real one is only read. */
async function withFilesNow<T>(worktree: string, fn: (index: Record<string, string>, file: string) => Promise<T>): Promise<T> {
  const folder = (await git(worktree, ['rev-parse', '--absolute-git-dir'])).trim();
  const file = join(folder, `plandesk-index-${randomBytes(6).toString('hex')}`);
  const real = join(folder, 'index');
  try {
    // From a copy of the real one, git reads only the files that changed since.
    if (existsSync(real)) copyFileSync(real, file);
    const index = { GIT_INDEX_FILE: file };
    await addNow(worktree, index);
    return await fn(index, file);
  } finally {
    rmSync(file, { force: true });
    rmSync(`${file}.lock`, { force: true });
  }
}

/** Keeps the copy's files as they are now, under `ref`. Gives the commit. */
export function takeSnapshot(worktree: string, ref: string): Promise<string> {
  return withFilesNow(worktree, async (index) => {
    const tree = (await git(worktree, ['write-tree'], { env: index })).trim();
    const made = (await git(worktree, ['commit-tree', tree, '-p', 'HEAD', '-m', 'Plan desk: before a message'], { env: OURS })).trim();
    await git(worktree, ['update-ref', ref, made]);
    return made;
  });
}

/** Makes the copy's files what they were in the snapshot: files made since go, ones that went return. */
export async function restoreSnapshot(worktree: string, commit: string): Promise<void> {
  await withFilesNow(worktree, async (index) => {
    await git(worktree, ['read-tree', '--reset', '-u', `${commit}^{tree}`], { env: index });
  });
  // What was staged since is about files that are no longer so.
  await git(worktree, ['reset', '--quiet']);
}

/** The files that are not as the last commit has them, new ones included, sorted. */
export async function changedPaths(worktree: string): Promise<string[]> {
  const said = await git(worktree, ['status', '-z', '--porcelain=v1', '--untracked-files=all', '--no-renames', '--ignore-submodules=dirty'], { env: { GIT_OPTIONAL_LOCKS: '0' } });
  return [...new Set(said.split('\0').filter(Boolean).map((e) => e.slice(3)))].sort();
}

async function checkChosen(worktree: string, paths: string[]): Promise<void> {
  if (!paths.length) throw new Error('No file was chosen.');
  const changed = new Set(await changedPaths(worktree));
  const wrong = paths.find((p) => !changed.has(p));
  if (wrong !== undefined) throw new Error(`"${wrong}" is not among the changes of this chat's copy. It may have changed back since.`);
}

/** Commits the chosen files, and nothing else, to the branch the copy is on. In the owner's name, as git's settings say it; not signed: the program that signs may ask for a password nobody sees. */
export async function keepFiles(worktree: string, paths: string[], message: string): Promise<string> {
  await checkChosen(worktree, paths);
  await addNow(worktree, {}, paths);
  await git(worktree, ['commit', '--quiet', '--no-verify', '--only', '-m', message], { paths });
  return (await git(worktree, ['rev-parse', 'HEAD'])).trim();
}

/** Puts the chosen files back to the last commit; a new file goes. */
export async function discardFiles(worktree: string, paths: string[]): Promise<void> {
  await checkChosen(worktree, paths);
  await withFilesNow(worktree, async (index, file) => {
    // The files as they are now, with the chosen ones as the last commit has them.
    const wanted = { GIT_INDEX_FILE: `${file}-wanted` };
    try {
      copyFileSync(file, wanted.GIT_INDEX_FILE);
      await git(worktree, ['reset', '--quiet', 'HEAD'], { env: wanted, paths });
      const tree = (await git(worktree, ['write-tree'], { env: wanted })).trim();
      await git(worktree, ['read-tree', '--reset', '-u', tree], { env: index });
    } finally {
      rmSync(wanted.GIT_INDEX_FILE, { force: true });
    }
  });
  // And nothing of them stays staged.
  await git(worktree, ['reset', '--quiet', 'HEAD'], { paths });
}

/** Forgets the snapshots under a prefix (`refs/plandesk/chat-<id>/`); git tidies their files up in time. */
export async function dropSnapshots(repoPath: string, prefix: string): Promise<void> {
  const refs = await git(repoPath, ['for-each-ref', '--format=delete %(refname)', prefix]);
  if (refs.trim()) await git(repoPath, ['update-ref', '--stdin'], { input: refs });
}
