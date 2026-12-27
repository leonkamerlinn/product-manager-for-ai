// What an agent must leave as it is in its copy: git's own file, and the places from which agents
// start programs. It is written down beside the copy before the agent works, and put back after. A
// runner that is cut off in between leaves the note there: whoever comes to the copy next, puts it
// back first (worktree.ts).
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const keptNote = (folder: string) => `${folder}.kept`;
const FILES = 'files';
const NAMES = 'names.json';

const there = (path: string) => lstatSync(path, { throwIfNoEntry: false });

/** As it is, links as links. */
function copyAs(from: string, to: string): void {
  cpSync(from, to, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false, filter: (path) => ((s) => s.isFile() || s.isDirectory() || s.isSymbolicLink())(lstatSync(path)) });
}

/** Writes down how these files and folders of `folder` are, also which of them are not there. */
export function keep(folder: string, names: string[]): void {
  const [note, making] = [keptNote(folder), `${keptNote(folder)}.new`];
  rmSync(making, { recursive: true, force: true });
  mkdirSync(join(making, FILES), { recursive: true });
  for (const name of names) if (there(join(folder, name))) copyAs(join(folder, name), join(making, FILES, name));
  writeFileSync(join(making, NAMES), JSON.stringify(names));
  rmSync(note, { recursive: true, force: true });
  renameSync(making, note);
}

/** The paths under two folders that are not the same. What cannot be read counts as changed. */
function differing(was: string, is: string, path: string): string[] {
  const [a, b] = [there(join(was, path)), there(join(is, path))];
  if (!a && !b) return [];
  const kind = (s: typeof a) => (!s ? 0 : s.isFile() ? 1 : s.isDirectory() ? 2 : s.isSymbolicLink() ? 3 : 4);
  const list = (at: string, s: typeof a): string[] => {
    try {
      return kind(s) === 2 ? readdirSync(join(at, path)) : [];
    } catch {
      return [];
    }
  };
  const under = [...new Set([...list(was, a), ...list(is, b)])].sort().flatMap((name) => differing(was, is, `${path}/${name}`));
  const same = () => {
    if (kind(a) !== kind(b)) return false;
    if (kind(a) === 3) return readlinkSync(join(was, path)) === readlinkSync(join(is, path));
    if (kind(a) === 2) return (readdirSync(join(is, path)), (a!.mode & 0o777) === (b!.mode & 0o777));
    // By its size first: whatever was put there is not read whole.
    return kind(a) === 1 && a!.size === b!.size && (a!.mode & 0o777) === (b!.mode & 0o777) && readFileSync(join(was, path)).equals(readFileSync(join(is, path)));
  };
  let equal = false;
  try {
    equal = same();
  } catch {
    // not as it was, then: that could be read
  }
  return equal ? under : [path, ...under];
}

/** Takes away what is there, also what was made hard to take away. Never what a link leads to. */
function takeAway(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true });
    if (!there(path)) return;
  } catch {
    // once more, below
  }
  // A Mac has two ways more to make a file stay than a file's mode: a flag, and a list of who may do what.
  const free = (paths: string[]) => {
    if (process.platform !== 'darwin') return;
    for (let i = 0; i < paths.length; i += 200)
      for (const [program, ...how] of [['/usr/bin/chflags', '-h', 'nouchg'], ['/bin/chmod', '-h', '-N']]) spawnSync(program, [...how, ...paths.slice(i, i + 200)], { stdio: 'ignore' });
  };
  const open = (at: string) => {
    if (!there(at)?.isDirectory()) return;
    chmodSync(at, 0o700);
    const inside = readdirSync(at).map((name) => join(at, name));
    free(inside);
    inside.forEach(open);
  };
  free([path]);
  open(path);
  rmSync(path, { recursive: true, force: true });
}

/**
 * Puts back what is not as `keep` found it, and gives the paths that were not. Nothing when nothing
 * was written down. Throws when something cannot be put back; the note stays then, so that the next
 * one who comes to the copy does not go in either.
 */
export function putBack(folder: string): string[] {
  const note = keptNote(folder);
  if (!existsSync(note) || !existsSync(folder)) return [];
  const names = JSON.parse(readFileSync(join(note, NAMES), 'utf8')) as string[];
  const [was, making] = [join(note, FILES), join(note, 'back')];
  const changed: string[] = [];
  let wrong: Error | null = null;
  for (const name of names) {
    const paths = differing(was, folder, name);
    if (!paths.length) continue;
    changed.push(...paths);
    try {
      // Made beside the copy, where the agent cannot write: whatever it left in it leads nowhere.
      rmSync(making, { recursive: true, force: true });
      if (there(join(was, name))) copyAs(join(was, name), making);
      takeAway(join(folder, name));
      if (there(making)) renameSync(making, join(folder, name));
    } catch (e) {
      wrong ??= new Error(`${name} in ${folder} was changed by the agent and could not be put back: ${(e as Error).message}`);
    }
  }
  if (wrong) throw wrong;
  rmSync(note, { recursive: true, force: true });
  return changed.sort();
}
