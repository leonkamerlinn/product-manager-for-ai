// The agents' copies of a repository name it by its path. When the folder was deleted and cloned
// again to the same place, an old copy and a new one can share one record in the new repository,
// and a commit made in the old copy lands on the new one's branch. So before a copy is used or
// made, the runner looks whether the one that is there belongs to the repository that is there now.
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { keptNote, putBack } from './keep.ts';
import { withRepoLock } from './lock.ts';
import { branchNote, copiesOf, git, setupNote } from './worktree.ts';

/**
 * `ours`: the repository and the copy name each other. `moved`: the repository has the copy on
 * record, and the copy names a place where nothing of it is any more. `foreign`: it is of another
 * repository, there or gone. `none`: there is no copy, or git is off in it.
 */
export type CopyState = 'ours' | 'moved' | 'foreign' | 'none';

/** What `.git` is called in a copy that was set aside: no git takes the folder for a copy then. */
const OFF = '.git-of-the-deleted-folder';

const real = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};
const read = (file: string) => {
  try {
    return readFileSync(file, 'utf8').trim();
  } catch {
    return null;
  }
};

const isLink = (path: string) => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;

/** Does this record of a repository's (`.git/worktrees/<name>`) name the copy? */
const names = (record: string, copy: string) => {
  const at = read(join(record, 'gitdir'));
  return at !== null && real(dirname(resolve(record, at))) === real(copy);
};

/** How a copy stands to the repository, and the repository's record of it. */
async function look(repoPath: string, copy: string): Promise<{ state: CopyState; record: string | null }> {
  // Also when there is no copy: a repository that is not there says nothing about one.
  const records = join(await git(repoPath, ['rev-parse', '--path-format=absolute', '--git-common-dir']), 'worktrees');
  // The runner makes a folder. A link in its place leads to something that is not the runner's.
  if (isLink(copy)) return { state: 'foreign', record: null };
  const pointer = lstatSync(join(copy, '.git'), { throwIfNoEntry: false });
  if (!pointer) return { state: 'none', record: null };
  // Git writes a plain file there. An agent can put anything in its place, a link to a file of the owner's too.
  if (!pointer.isFile()) return { state: 'foreign', record: null };
  const named = read(join(copy, '.git'))?.match(/^gitdir: (.+)$/m)?.[1];
  const holder = named === undefined ? null : resolve(copy, named);
  if (holder && names(holder, copy)) return { state: real(dirname(holder)) === real(records) ? 'ours' : 'foreign', record: null };
  const record = (existsSync(records) ? readdirSync(records) : []).map((name) => join(records, name)).find((r) => names(r, copy)) ?? null;
  return { state: record ? 'moved' : 'foreign', record };
}

export const copyState = async (repoPath: string, copy: string): Promise<CopyState> => (await look(repoPath, copy)).state;

/** As `git worktree repair` does it, for this copy only. Moved into place: a link that is there by now is replaced, not followed. */
function repair(copy: string, record: string): void {
  const aside = join(copy, `.git-${randomUUID()}`);
  writeFileSync(aside, `gitdir: ${record}\n`, { flag: 'wx' });
  renameSync(aside, join(copy, '.git'));
}

/**
 * Makes sure that a copy which is there is the repository's own. One of a repository that was only
 * moved is told where that is now. One of another repository is moved to `set-aside`, with git
 * switched off in it, and its new place is given; nothing of it is deleted. The caller holds the
 * repository's lock.
 */
export async function settleCopy(o: { home: string; project: string; repoPath: string; copy: string }): Promise<string | null> {
  const { copy } = o;
  const { state, record } = await look(o.repoPath, copy);
  if (state === 'moved') repair(copy, record!);
  // Of a link nothing but the link is moved. Of a folder git first: from then on nothing that is done in it reaches a repository.
  if (state === 'foreign') {
    if (!isLink(copy)) renameSync(join(copy, '.git'), join(copy, OFF));
  } else if (state !== 'none' || !existsSync(join(copy, OFF))) return null;
  const day = join(o.home, 'set-aside', `${basename(copiesOf(o.home, o.project))}-${new Date().toISOString().slice(0, 10)}`);
  mkdirSync(day, { recursive: true });
  const name = basename(copy);
  let place = join(day, name);
  for (let n = 2; existsSync(place); n++) place = join(day, `${name}-${n}`);
  renameSync(copy, place);
  for (const note of [branchNote(copy), setupNote(copy), keptNote(copy)]) rmSync(note, { recursive: true, force: true });
  return place;
}

/** The project's folder was moved: every copy is told where it is now. */
export async function repairCopies(home: string, project: string, repoPath: string): Promise<void> {
  const copies = copiesOf(home, project);
  if (!existsSync(copies)) return;
  await withRepoLock(home, repoPath, async () => {
    for (const entry of readdirSync(copies, { withFileTypes: true })) {
      // The runner's notes of the branches are beside them.
      if (!entry.isDirectory()) continue;
      const copy = join(copies, entry.name);
      const { state, record } = await look(repoPath, copy);
      if (state === 'moved') repair(copy, record!);
    }
  });
}
