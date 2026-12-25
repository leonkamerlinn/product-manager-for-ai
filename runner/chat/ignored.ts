// What git ignored in a chat's copy: .env, node_modules. Such files are in no snapshot, so undo and
// discard must leave them alone, also after a line of .gitignore came or went. The list is kept in
// the copy's own git folder and goes with it.
import { lstatSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** Paths as git gives them; a folder that is ignored whole ends with a slash. */
export interface Ignored {
  /** Ignored now, or at an earlier look. */
  seen: string[];
  /** Of those, what an undo or discard left behind and git no longer ignores: no change of the chat's. */
  left: string[];
}

function fileOf(worktree: string): string {
  const at = join(worktree, '.git');
  const folder = lstatSync(at).isDirectory() ? at : resolve(worktree, /^gitdir: (.+)$/m.exec(readFileSync(at, 'utf8'))?.[1]?.trim() ?? '.git');
  return join(folder, 'plandesk-ignored.json');
}

export function readIgnored(worktree: string): Ignored {
  try {
    const { seen, left } = JSON.parse(readFileSync(fileOf(worktree), 'utf8')) as Partial<Ignored>;
    const texts = (list: unknown) => (Array.isArray(list) ? list.filter((p): p is string => typeof p === 'string') : []);
    return { seen: texts(seen), left: texts(left) };
  } catch {
    return { seen: [], left: [] };
  }
}

export function writeIgnored(worktree: string, ignored: Ignored): void {
  const file = fileOf(worktree);
  writeFileSync(`${file}.new`, JSON.stringify(ignored));
  renameSync(`${file}.new`, file);
}

/** Whether a path is one of `entries`, or inside one. */
export function covers(entries: string[]): (path: string) => boolean {
  const all = new Set(entries);
  return (path) => {
    if (!all.size) return false;
    for (let at = path.indexOf('/'); at >= 0; at = path.indexOf('/', at + 1)) if (all.has(path.slice(0, at + 1)) || all.has(path.slice(0, at))) return true;
    return all.has(path);
  };
}
