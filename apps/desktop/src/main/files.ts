// The files of one folder, for the editor. Every path is inside the folder once its links are
// followed, or it is refused; git's own folder is never one of them.
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, sep } from 'node:path';
import type { FileEntry, FileRead, FileWritten } from '../shared/bridge.ts';

const SIZE_MAX = 5 * 1024 * 1024;
const PICTURES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.avif': 'image/avif' };

export interface Files {
  /** What is in a folder; '' for the top one. */
  list(dir: string): FileEntry[];
  read(path: string): FileRead;
  /** `stamp`: what the file was when it was opened; null for a new file. Writes nothing when it is something else by now. */
  write(path: string, text: string, stamp: string | null): FileWritten;
  rename(from: string, to: string): void;
  /** Where a file is on this Mac: the link itself, when it is one. */
  itself(path: string): string;
}

const stampOf = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
/** Of a file too large to be read each time it is looked at. */
const stampOfLarge = (path: string) => {
  const { size, mtimeMs } = statSync(path);
  return `large:${size}:${mtimeMs}`;
};
const exists = (path: string) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

/** The text of a file, or null when it is none: a save would not give the same bytes back. */
function textOf(bytes: Buffer): string | null {
  if (bytes.subarray(0, 8000).includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

export function files(folder: string): Files {
  const root = realpathSync(folder);

  const allowed = (full: string): boolean => {
    const rel = relative(root, full);
    return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel) && !rel.split(sep).some((part) => part.toLowerCase() === '.git');
  };

  /** Where a path leads, with every link in it followed. The end of it need not be there yet. */
  function inside(path: string): string {
    const no = () => new Error(`${path || 'This'} is outside the folder.`);
    if (typeof path !== 'string' || path.includes('\0') || isAbsolute(path) || path.split('/').includes('..')) throw no();
    const full = join(root, path);
    if (!allowed(full)) throw no();
    let there = full;
    const missing: string[] = [];
    while (!exists(there)) {
      missing.unshift(basename(there));
      there = dirname(there);
    }
    let real: string;
    try {
      real = realpathSync(there);
    } catch {
      // A link to nothing: writing would make its target, wherever that is.
      throw no();
    }
    const found = join(real, ...missing);
    if (!allowed(found)) throw no();
    return found;
  }

  function itself(path: string): string {
    const parent = inside(dirname(path || '/'));
    const full = join(parent, basename(path));
    if (full === root || !allowed(full) || ['', '.', '..'].includes(basename(path))) throw new Error(`${path || 'This'} is outside the folder.`);
    return full;
  }

  const file = (path: string): string => {
    const full = inside(path);
    if (full === root || statSync(full, { throwIfNoEntry: false })?.isFile() === false) throw new Error(`${path || 'This'} is not a file.`);
    return full;
  };

  return {
    itself,
    list(dir) {
      const full = inside(dir);
      const order: Record<FileEntry['kind'], number> = { folder: 0, file: 1, other: 1 };
      return readdirSync(full, { withFileTypes: true })
        .filter((e) => e.name.toLowerCase() !== '.git' && e.name !== '.DS_Store')
        .map((e): FileEntry => {
          const path = dir ? `${dir}/${e.name}` : e.name;
          let kind: FileEntry['kind'] = e.isDirectory() ? 'folder' : e.isFile() ? 'file' : 'other';
          if (e.isSymbolicLink()) {
            try {
              const to = statSync(inside(path));
              kind = to.isDirectory() ? 'folder' : to.isFile() ? 'file' : 'other';
            } catch {
              // Out of the folder, or to nothing.
            }
          }
          return { name: e.name, path, kind };
        })
        .sort((a, b) => order[a.kind] - order[b.kind] || a.name.localeCompare(b.name, 'en', { numeric: true }));
    },
    read(path) {
      const full = file(path);
      const size = statSync(full, { throwIfNoEntry: false })?.size;
      if (size === undefined) throw new Error(`${path} is not there.`);
      if (size > SIZE_MAX) return { tooLarge: true, stamp: stampOfLarge(full) };
      const bytes = readFileSync(full);
      const picture = PICTURES[extname(full).toLowerCase()];
      if (picture) return { picture: `data:${picture};base64,${bytes.toString('base64')}` };
      const text = textOf(bytes);
      return text === null ? { binary: true, stamp: stampOf(bytes) } : { text, stamp: stampOf(bytes) };
    },
    write(path, text, stamp) {
      const full = file(path);
      const bytes = Buffer.from(text, 'utf8');
      if (stamp === null) {
        if (!exists(full)) {
          mkdirSync(dirname(full), { recursive: true });
          writeFileSync(full, bytes, { flag: 'wx' });
          return { ok: true, stamp: stampOf(bytes) };
        }
      }
      if (!exists(full)) return { ok: false, now: null, stamp: null };
      if (statSync(full).size > SIZE_MAX) {
        const large = stampOfLarge(full);
        if (large !== stamp) return { ok: false, now: null, stamp: large };
      } else {
        const now = readFileSync(full);
        if (stampOf(now) !== stamp) return { ok: false, now: textOf(now), stamp: stampOf(now) };
      }
      writeFileSync(full, bytes);
      return { ok: true, stamp: stampOf(bytes) };
    },
    rename(from, to) {
      const [old, fresh] = [itself(from), itself(to)];
      if (!exists(old)) throw new Error(`${from} is not there.`);
      // Only its capitals change: the Mac finds the same file under the new name.
      const same = exists(fresh) && lstatSync(fresh).ino === lstatSync(old).ino;
      if (exists(fresh) && !same) throw new Error(`${to} is there already.`);
      mkdirSync(dirname(fresh), { recursive: true });
      renameSync(old, fresh);
    },
  };
}
