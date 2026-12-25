// The files open in the editor, by the place they belong to. An agent may write the same files:
// a file nobody typed in follows it, and one that was typed in is never overwritten unasked.
import type { FileRead, FileWritten, Place } from '../shared/bridge.ts';

/** The text being edited; the editor's own model stands behind it. */
export interface Box {
  text(): string;
  /** The same again after an undo back to it. */
  version(): unknown;
  set(text: string): void;
  onChange(fn: () => void): void;
  dispose(): void;
}

export type Shown = { kind: 'text' } | { kind: 'picture'; src: string } | { kind: 'binary' } | { kind: 'large' } | { kind: 'wrong'; message: string };

export interface OpenFile {
  path: string;
  shown: Shown;
  /** Typed in and not saved. */
  dirty: boolean;
  /** The file is something else on the disk than what was opened: `now`, or null when it is gone. */
  clash: { now: string | null } | null;
}

export interface OpenIn {
  files: OpenFile[];
  current: string | null;
}

interface Kept {
  path: string;
  shown: Shown;
  box: Box | null;
  stamp: string | null;
  /** The box's version that is on the disk. */
  saved: unknown;
  clash: OpenFile['clash'];
}
interface Room {
  files: Kept[];
  current: string | null;
}

const NOTHING: OpenIn = { files: [], current: null };
const keyOf = (p: Place) => `${p.project}/${p.chat ?? ''}/${p.task ?? ''}`;
const dirty = (f: Kept) => f.box !== null && f.box.version() !== f.saved;

export function openFiles(o: {
  read: (place: Place, path: string) => Promise<FileRead>;
  write: (place: Place, path: string, text: string, stamp: string | null) => Promise<FileWritten>;
  box: (key: string, path: string, text: string) => Box;
}) {
  const rooms = new Map<string, Room>();
  /** What the window reads; made anew at each change, so it can tell. */
  const views = new Map<string, OpenIn>();
  const heard = new Set<() => void>();

  const room = (place: Place): Room => {
    const key = keyOf(place);
    if (!rooms.has(key)) rooms.set(key, { files: [], current: null });
    return rooms.get(key)!;
  };
  const find = (place: Place, path: string) => rooms.get(keyOf(place))?.files.find((f) => f.path === path);

  function changed(place: Place): void {
    const r = room(place);
    views.set(keyOf(place), { current: r.current, files: r.files.map((f) => ({ path: f.path, shown: f.shown, dirty: dirty(f), clash: f.clash })) });
    heard.forEach((fn) => fn());
  }

  /** Puts what was read into the file. */
  function fill(place: Place, f: Kept, read: FileRead): void {
    if ('text' in read) {
      if (f.box) f.box.set(read.text);
      else {
        f.box = o.box(keyOf(place), f.path, read.text);
        let was = false;
        f.box.onChange(() => {
          if (dirty(f) === was) return;
          was = dirty(f);
          changed(place);
        });
      }
      f.saved = f.box.version();
      f.stamp = read.stamp;
      f.shown = { kind: 'text' };
      return;
    }
    f.box?.dispose();
    f.box = null;
    f.stamp = null;
    f.shown = 'picture' in read ? { kind: 'picture', src: read.picture } : { kind: 'binary' in read ? 'binary' : 'large' };
  }

  async function look(place: Place, f: Kept): Promise<void> {
    const { stamp } = f;
    let read: FileRead | null = null;
    let message = '';
    try {
      read = await o.read(place, f.path);
    } catch (e) {
      message = (e as Error).message;
    }
    // Saved, renamed or closed meanwhile: what was read is old.
    if (f.stamp !== stamp || !room(place).files.includes(f)) return;
    if (read && 'text' in read && f.box && read.stamp === stamp) {
      if (f.clash) {
        f.clash = null;
        changed(place);
      }
      return;
    }
    if (dirty(f)) f.clash = { now: read && 'text' in read ? read.text : null };
    else if (read) {
      f.clash = null;
      fill(place, f, read);
    } else {
      f.box?.dispose();
      f.box = null;
      f.stamp = null;
      f.shown = { kind: 'wrong', message };
    }
    changed(place);
  }

  async function write(place: Place, f: Kept, stamp: string | null): Promise<boolean> {
    if (!f.box) return false;
    const [text, version] = [f.box.text(), f.box.version()];
    const written = await o.write(place, f.path, text, stamp);
    if (written.ok) {
      f.stamp = written.stamp;
      f.saved = version;
      f.clash = null;
    } else f.clash = { now: written.now };
    changed(place);
    return written.ok;
  }

  return {
    subscribe(fn: () => void): () => void {
      heard.add(fn);
      return () => void heard.delete(fn);
    },
    of: (place: Place): OpenIn => views.get(keyOf(place)) ?? NOTHING,
    box: (place: Place, path: string): Box | null => find(place, path)?.box ?? null,

    async open(place: Place, path: string): Promise<void> {
      const r = room(place);
      const there = find(place, path);
      if (there) {
        r.current = path;
        return changed(place);
      }
      const read = await o.read(place, path);
      if (!find(place, path)) {
        const f: Kept = { path, shown: { kind: 'text' }, box: null, stamp: null, saved: null, clash: null };
        fill(place, f, read);
        r.files.push(f);
      }
      r.current = path;
      changed(place);
    },
    show(place: Place, path: string): void {
      if (!find(place, path)) return;
      room(place).current = path;
      changed(place);
    },
    close(place: Place, path: string): void {
      const r = room(place);
      const i = r.files.findIndex((f) => f.path === path);
      if (i < 0) return;
      const [f] = r.files.splice(i, 1);
      if (r.current === path) r.current = (r.files[i] ?? r.files[i - 1])?.path ?? null;
      changed(place);
      f.box?.dispose();
    },
    save(place: Place, path: string): Promise<boolean> {
      const f = find(place, path);
      return f ? write(place, f, f.stamp) : Promise.resolve(false);
    },
    /** The owner saw both and wants what they typed. */
    async keepMine(place: Place, path: string): Promise<boolean> {
      const f = find(place, path);
      if (!f) return false;
      const now = await o.read(place, path).catch(() => null);
      return write(place, f, now && 'text' in now ? now.stamp : null);
    },
    async takeTheirs(place: Place, path: string): Promise<void> {
      const f = find(place, path);
      if (!f) return;
      const read = await o.read(place, path).catch((e: Error) => e);
      f.clash = null;
      if (read instanceof Error) {
        f.box?.dispose();
        f.box = null;
        f.stamp = null;
        f.shown = { kind: 'wrong', message: read.message };
      } else fill(place, f, read);
      changed(place);
    },
    /** Something changed in the place's folder. */
    async refresh(place: Place): Promise<void> {
      await Promise.all([...room(place).files].map((f) => look(place, f)));
    },
    /** A file or a folder has another name now. */
    async moved(place: Place, from: string, to: string): Promise<void> {
      const r = room(place);
      for (const f of r.files) {
        if (f.path !== from && !f.path.startsWith(`${from}/`)) continue;
        const path = to + f.path.slice(from.length);
        if (r.current === f.path) r.current = path;
        const typed = f.box && dirty(f) ? f.box.text() : null;
        f.path = path;
        if (!f.box) continue;
        // A new box: the name says which language it is.
        const saved = await o.read(place, path).catch(() => null);
        f.box.dispose();
        f.box = null;
        if (saved) fill(place, f, saved);
        if (typed !== null) (f as Kept).box?.set(typed);
      }
      changed(place);
    },
    unsaved: (): string[] => [...rooms.values()].flatMap((r) => r.files.filter(dirty).map((f) => f.path)),
  };
}
export type OpenFiles = ReturnType<typeof openFiles>;
