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
  /** The file is something else on the disk than what was opened: `now`, or null when that is no text. Not `there`: it is gone. */
  clash: { now: string | null; there: boolean } | null;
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
  /** With the stamp of what the owner is shown of it. */
  clash: { now: string | null; there: boolean; stamp: string | null } | null;
  /** Its text is being put in, not typed. */
  filling: boolean;
}
interface Room {
  files: Kept[];
  current: string | null;
}

const NOTHING: OpenIn = { files: [], current: null };
const keyOf = (p: Place) => `${p.project}/${p.chat ?? ''}/${p.task ?? ''}`;
const dirty = (f: Kept) => f.box !== null && f.box.version() !== f.saved;
const stampOf = (read: FileRead | null) => (read && 'stamp' in read ? read.stamp : null);
const clashWith = (read: FileRead | null) => ({ now: read && 'text' in read ? read.text : null, there: read !== null, stamp: stampOf(read) });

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
    const r = rooms.get(keyOf(place));
    if (!r) return;
    views.set(keyOf(place), { current: r.current, files: r.files.map((f) => ({ path: f.path, shown: f.shown, dirty: dirty(f), clash: f.clash && { now: f.clash.now, there: f.clash.there } })) });
    heard.forEach((fn) => fn());
  }

  function boxFor(place: Place, f: Kept, text: string): Box {
    const box = o.box(keyOf(place), f.path, text);
    box.onChange(() => {
      // Said when it differs from what the window shows, not at each letter.
      const shown = views.get(keyOf(place))?.files.find((v) => v.path === f.path);
      if (!f.filling && shown && shown.dirty !== dirty(f)) changed(place);
    });
    return box;
  }

  /** Puts what was read into the file. */
  function fill(place: Place, f: Kept, read: FileRead): void {
    if ('text' in read) {
      f.filling = true;
      if (f.box) f.box.set(read.text);
      else f.box = boxFor(place, f, read.text);
      f.filling = false;
      f.saved = f.box.version();
      f.stamp = read.stamp;
      f.shown = { kind: 'text' };
      return;
    }
    f.box?.dispose();
    f.box = null;
    f.stamp = stampOf(read);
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
    if (f.stamp !== stamp || !rooms.get(keyOf(place))?.files.includes(f)) return;
    if (stamp !== null && stampOf(read) === stamp) {
      if (f.clash) {
        f.clash = null;
        changed(place);
      }
      return;
    }
    if (dirty(f)) f.clash = clashWith(read);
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
    } else f.clash = { now: written.now, there: written.stamp !== null, stamp: written.stamp };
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
      const read = find(place, path) ? null : await o.read(place, path);
      const r = room(place);
      if (read && !find(place, path)) {
        const f: Kept = { path, shown: { kind: 'text' }, box: null, stamp: null, saved: null, clash: null, filling: false };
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
    /** The owner saw both and wants what they typed. False when the file is a newer one by now, which is shown then. */
    keepMine(place: Place, path: string): Promise<boolean> {
      const f = find(place, path);
      return f ? write(place, f, f.clash ? f.clash.stamp : f.stamp) : Promise.resolve(false);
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
      await Promise.all([...(rooms.get(keyOf(place))?.files ?? [])].map((f) => look(place, f)));
    },
    /** A file or a folder has another name now. */
    async moved(place: Place, from: string, to: string): Promise<void> {
      const r = rooms.get(keyOf(place));
      if (!r) return;
      for (const f of [...r.files]) {
        if (f.path !== from && !f.path.startsWith(`${from}/`)) continue;
        const path = to + f.path.slice(from.length);
        if (r.current === f.path) r.current = path;
        f.path = path;
        let stamp: string | null;
        let read: FileRead | null;
        do {
          stamp = f.stamp;
          read = await o.read(place, path).catch(() => null);
          // Saved meanwhile: what was read is old.
        } while (f.stamp !== stamp);
        if (!f.box || !r.files.includes(f)) continue;
        // A new box: the name says which language it is.
        const typed = dirty(f) ? f.box.text() : null;
        if (typed === null && !read) continue;
        f.box.dispose();
        f.box = null;
        if (typed === null) fill(place, f, read!);
        else if (read && 'text' in read && read.stamp === f.stamp) {
          fill(place, f, read);
          (f as Kept).box!.set(typed);
        } else {
          // The rename decides nothing: both versions are still there to choose from.
          f.box = boxFor(place, f, typed);
          f.saved = {};
          f.clash = clashWith(read);
        }
      }
      changed(place);
    },
    /** The place itself is gone, and nothing typed there can be saved any more. */
    drop(place: Place): void {
      const r = rooms.get(keyOf(place));
      if (!r) return;
      rooms.delete(keyOf(place));
      views.delete(keyOf(place));
      heard.forEach((fn) => fn());
      for (const f of r.files) f.box?.dispose();
    },
    unsavedIn: (place: Place): string[] => (rooms.get(keyOf(place))?.files ?? []).filter(dirty).map((f) => f.path),
    unsaved: (): string[] => [...rooms.values()].flatMap((r) => r.files.filter(dirty).map((f) => f.path)),
  };
}
export type OpenFiles = ReturnType<typeof openFiles>;
