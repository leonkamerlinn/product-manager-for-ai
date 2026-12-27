// The worktrees of a repository, read from git's own notes: `.git/worktrees/<name>` says where one
// is, and the `.git` file there says which note is its. An agent can write such a note, so one counts
// only when both say the same: a note alone leads nowhere.
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

export interface Tree {
  /** Git's own name for it; `.` for the main one. */
  name: string;
  path: string;
}

/** As the disk writes it: `~/Code` and `~/code` are one folder. Null when it is not there. */
export const real = (path: string): string | null => {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
};
const read = (file: string): string | null => {
  try {
    return readFileSync(file, 'utf8').trim();
  } catch {
    return null;
  }
};

/** Where git keeps what belongs to the folder with this `.git`; null when that is neither a folder nor git's file. */
function gitOf(root: string): string | null {
  const at = join(root, '.git');
  const is = lstatSync(at, { throwIfNoEntry: false });
  if (is?.isDirectory()) return real(at);
  const named = is?.isFile() ? /^gitdir: (.+)$/m.exec(read(at) ?? '')?.[1] : undefined;
  return named === undefined ? null : real(resolve(root, named));
}

/** `root`: of the worktree that the folder is in; null without git. `trees`: all others that are there. */
export function treesOf(folder: string): { root: string | null; trees: Tree[] } {
  let root = real(folder);
  while (root && !lstatSync(join(root, '.git'), { throwIfNoEntry: false })) root = dirname(root) === root ? null : dirname(root);
  const git = root && gitOf(root);
  if (!root || !git) return { root: null, trees: [] };
  const shared = read(join(git, 'commondir'));
  const common = shared === null ? git : real(resolve(git, shared));
  if (!common) return { root, trees: [] };

  const trees: Tree[] = [];
  const main = dirname(common);
  if (common !== git && basename(common) === '.git' && gitOf(main) === common) trees.push({ name: '.', path: main });
  let names: string[] = [];
  try {
    names = readdirSync(join(common, 'worktrees')).sort();
  } catch {
    // It never had one.
  }
  for (const name of names) {
    const note = join(common, 'worktrees', name);
    const at = read(join(note, 'gitdir'));
    const path = at === null ? null : real(dirname(resolve(note, at)));
    if (path && note !== git && gitOf(path) === note) trees.push({ name, path });
  }
  return { root, trees };
}
