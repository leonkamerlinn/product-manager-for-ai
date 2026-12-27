// What an agent must leave as it is in its copy: git's own file, and the places from which agents
// start programs. It is written down before the agent works, and put back after.
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

type Entry = { kind: 'file'; mode: number; data: Buffer } | { kind: 'link'; to: string } | { kind: 'folder' } | { kind: 'other' };

export interface Kept {
  folder: string;
  names: string[];
  /** By path in the folder; a folder comes before what is in it. */
  entries: Map<string, Entry>;
}

function read(folder: string, names: string[]): Map<string, Entry> {
  const entries = new Map<string, Entry>();
  const look = (path: string) => {
    const at = join(folder, path);
    const is = lstatSync(at, { throwIfNoEntry: false });
    if (!is) return;
    if (is.isSymbolicLink()) entries.set(path, { kind: 'link', to: readlinkSync(at) });
    else if (is.isFile()) entries.set(path, { kind: 'file', mode: is.mode & 0o777, data: readFileSync(at) });
    else if (is.isDirectory()) {
      entries.set(path, { kind: 'folder' });
      for (const name of readdirSync(at).sort()) look(`${path}/${name}`);
    }
    // A pipe is not read: that would wait for ever.
    else entries.set(path, { kind: 'other' });
  };
  names.forEach(look);
  return entries;
}

function same(a: Entry | undefined, b: Entry | undefined): boolean {
  if (a?.kind === 'file' && b?.kind === 'file') return a.mode === b.mode && a.data.equals(b.data);
  if (a?.kind === 'link' && b?.kind === 'link') return a.to === b.to;
  return a?.kind === b?.kind;
}

export const keep = (folder: string, names: string[]): Kept => ({ folder, names, entries: read(folder, names) });

/** Puts back what is not as it was. Gives the paths that were not. */
export function putBack({ folder, names, entries }: Kept): string[] {
  const now = read(folder, names);
  const changed = [...new Set([...entries.keys(), ...now.keys()])].filter((path) => !same(entries.get(path), now.get(path))).sort();
  // Made beside the copy, where the agent cannot write: whatever it left in it leads nowhere.
  const made = `${folder}.back`;
  for (const name of names.filter((n) => changed.some((path) => path === n || path.startsWith(`${n}/`)))) {
    rmSync(made, { recursive: true, force: true });
    mkdirSync(made);
    for (const [path, entry] of entries) {
      if (path !== name && !path.startsWith(`${name}/`)) continue;
      const at = join(made, path);
      if (entry.kind === 'folder') mkdirSync(at);
      else if (entry.kind === 'link') symlinkSync(entry.to, at);
      else if (entry.kind === 'file') {
        writeFileSync(at, entry.data);
        chmodSync(at, entry.mode);
      }
    }
    rmSync(join(folder, name), { recursive: true, force: true });
    if (lstatSync(join(made, name), { throwIfNoEntry: false })) renameSync(join(made, name), join(folder, name));
    rmSync(made, { recursive: true, force: true });
  }
  return changed;
}
