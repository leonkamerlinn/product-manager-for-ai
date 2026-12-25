// The project's files and the editor. What is shown is the copy the open chat or task works in.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { FileEntry, Place } from '../shared/bridge.ts';
import type { Changes } from './Changes.tsx';
import { code, onPlace, useOpen } from './code.ts';
import { attempt, desk, keyOf, soon, useDesk } from './desk.ts';
import { DiffView } from './DiffView.tsx';
import { Editor, forgetView } from './Editor.tsx';
import { Dialog, Empty, Icon } from './parts.tsx';
import { SearchPane } from './SearchPane.tsx';
import { searching, toPart, wanted } from './view.ts';

/** The folders that are open, by place: they stay so while the window shows something else. */
const opened = new Map<string, Set<string>>();

function useFolders(place: Place) {
  const key = keyOf(place);
  if (!opened.has(key)) opened.set(key, new Set(['']));
  const open = opened.get(key)!;
  const [lists, setLists] = useState<{ key: string; of: Record<string, FileEntry[]> }>({ key, of: {} });
  const read = useCallback(
    async (dir: string) => {
      const entries = await desk.list(place, dir).catch(() => null);
      if (!entries && dir) open.delete(dir);
      setLists((was) => ({ key, of: { ...(was.key === key ? was.of : {}), [dir]: entries ?? [] } }));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key],
  );
  useEffect(() => {
    const all = () => [...open].forEach((dir) => void read(dir));
    all();
    return onPlace(place, soon(all, 100));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [read]);
  const show = useCallback(
    (path: string) => {
      const parts = path.split('/').slice(0, -1);
      parts.forEach((_, i) => {
        const dir = parts.slice(0, i + 1).join('/');
        if (open.has(dir)) return;
        open.add(dir);
        void read(dir);
      });
    },
    [open, read],
  );
  return {
    lists: lists.key === key ? lists.of : {},
    open,
    toggle(dir: string) {
      if (open.delete(dir)) setLists((was) => ({ ...was }));
      else {
        open.add(dir);
        void read(dir);
      }
    },
    show,
    read,
  };
}

type Naming = { what: 'new' | 'rename'; path: string };

function NameField({ start, onDone }: { start: string; onDone: (name: string | null) => void }) {
  const [name, setName] = useState(start);
  const over = useRef(false);
  const end = (value: string | null) => {
    if (over.current) return;
    over.current = true;
    onDone(value);
  };
  return (
    <input
      type="text"
      className="naming"
      aria-label="Name"
      value={name}
      autoFocus
      onFocus={(e) => e.target.setSelectionRange(0, start.lastIndexOf('.') > 0 ? start.lastIndexOf('.') : start.length)}
      onChange={(e) => setName(e.target.value)}
      onBlur={() => end(null)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          end(name.trim() || null);
        }
        if (e.key === 'Escape') end(null);
      }}
    />
  );
}

export function FilesPane({ place, path: folderPath, branch, changes, visible }: { place: Place; path: string; branch: string | null; changes: Changes; visible: boolean }) {
  const { files, current } = useOpen(place);
  const folders = useFolders(place);
  const search = searching.use();
  const ask = wanted.use();
  const [line, setLine] = useState<{ n: number; key: number } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; entry: FileEntry | null } | null>(null);
  const [naming, setNaming] = useState<Naming | null>(null);
  const [closing, setClosing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<FileEntry | null>(null);
  const changed = new Map(changes.view?.files.filter((f) => f.uncommitted).map((f) => [f.path, f]));

  const open = useCallback(
    async (path: string, at?: number) => {
      toPart('editor');
      await attempt(() => code.open(place, path));
      folders.show(path);
      if (at) setLine({ n: at, key: Date.now() });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [keyOf(place)],
  );
  const askKey = ask?.at === 'files' ? ask.key : null;
  useEffect(() => {
    if (ask?.at !== 'files') return;
    wanted.set(null);
    void open(ask.path, ask.line);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askKey]);

  function close(path: string) {
    if (files.find((f) => f.path === path)?.dirty) return setClosing(path);
    forgetView(place, path);
    code.close(place, path);
  }
  useDesk((e) => {
    if (e.type !== 'menu' || !visible) return;
    if (e.action === 'save' && current) void attempt(() => code.save(place, current));
    if (e.action === 'close-tab' && current) close(current);
  });

  async function named(name: string | null) {
    const what = naming;
    setNaming(null);
    if (!what || !name) return;
    const dir = what.what === 'new' ? what.path : what.path.split('/').slice(0, -1).join('/');
    const to = dir ? `${dir}/${name}` : name;
    if (what.what === 'rename') {
      if (to === what.path) return;
      await attempt(async () => {
        await desk.rename(place, what.path, to);
        await code.moved(place, what.path, to);
      });
    } else
      await attempt(async () => {
        const made = await desk.write(place, to, '', null);
        if (!made.ok) throw new Error(`${to} is there already.`);
        await open(to);
      });
    void folders.read(dir);
  }

  const rows = (dir: string, depth: number): React.ReactNode[] =>
    (folders.lists[dir] ?? []).flatMap((e) => {
      const isOpen = e.kind === 'folder' && folders.open.has(e.path);
      const draft = e.kind === 'folder' ? !isOpen && [...changed.keys()].some((p) => p.startsWith(`${e.path}/`)) : changed.has(e.path);
      const pad = { paddingInlineStart: 6 + depth * 14 };
      if (naming?.what === 'rename' && naming.path === e.path)
        return [
          <div key={e.path} style={pad}>
            <NameField start={e.name} onDone={(n) => void named(n)} />
          </div>,
        ];
      return [
        <button
          key={e.path}
          type="button"
          style={pad}
          className={draft ? 'draftf' : ''}
          aria-current={e.path === current}
          aria-expanded={e.kind === 'folder' ? isOpen : undefined}
          disabled={e.kind === 'other'}
          title={e.kind === 'other' ? 'A link out of this folder' : draft ? `${e.path}, changed` : e.path}
          onClick={() => (e.kind === 'folder' ? folders.toggle(e.path) : void open(e.path))}
          onContextMenu={(ev) => {
            ev.preventDefault();
            setMenu({ x: ev.clientX, y: ev.clientY, entry: e });
          }}
        >
          <svg className="turn" viewBox="0 0 10 10" aria-hidden="true">
            {e.kind === 'folder' && <path d={isOpen ? 'M2 3.5l3 3 3-3' : 'M3.5 2l3 3-3 3'} />}
          </svg>
          <span className="cut">{e.name}</span>
        </button>,
        ...(isOpen ? rows(e.path, depth + 1) : []),
        ...(naming?.what === 'new' && naming.path === e.path && isOpen
          ? [
              <div key={`${e.path}/new`} style={{ paddingInlineStart: 20 + depth * 14 }}>
                <NameField start="" onDone={(n) => void named(n)} />
              </div>,
            ]
          : []),
      ];
    });

  const file = files.find((f) => f.path === current) ?? null;
  const own = place.chat === undefined && place.task === undefined;
  return (
    <div className="edit">
      <div className="side">
        <div className="row sub">
          <div className="switch2" role="tablist" aria-label="Files or search">
            <button type="button" role="tab" aria-selected={!search} onClick={() => searching.set(false)}>
              Files
            </button>
            <button type="button" role="tab" aria-selected={search} onClick={() => (searching.set(true), toPart('search'))}>
              Search
            </button>
          </div>
          <span className="grow" />
          {!search && (
            <button type="button" className="icon" aria-label="New file" title="New file" onClick={() => setNaming({ what: 'new', path: '' })}>
              <Icon name="plus" />
            </button>
          )}
        </div>
        {search ? (
          <SearchPane key={keyOf(place)} place={place} onOpen={(p, n) => void open(p, n)} />
        ) : (
          <div
            className="tree"
            aria-label="Files"
            role="group"
            onContextMenu={(e) => {
              if (e.target !== e.currentTarget) return;
              e.preventDefault();
              setMenu({ x: e.clientX, y: e.clientY, entry: null });
            }}
          >
            {naming?.what === 'new' && naming.path === '' && <NameField start="" onDone={(n) => void named(n)} />}
            {rows('', 0)}
          </div>
        )}
      </div>
      <div className="pane">
        {files.length > 0 && (
          <div className="otabs" role="tablist" aria-label="Open files">
            {files.map((f) => {
              const name = f.path.slice(f.path.lastIndexOf('/') + 1);
              return (
                <span key={f.path} data-on={f.path === current}>
                  <button type="button" role="tab" aria-selected={f.path === current} title={f.path} onClick={() => (toPart('editor'), code.show(place, f.path))} onAuxClick={(e) => e.button === 1 && close(f.path)}>
                    {name}
                    {f.dirty && <i> not saved</i>}
                  </button>
                  <button type="button" className="shut" aria-label={`Close ${name}`} onClick={() => close(f.path)}>
                    <Icon name="close" />
                  </button>
                </span>
              );
            })}
          </div>
        )}
        {!file ? (
          <Empty title="Open a file">
            <p>Pick one on the left, or press ⌘P and type a few letters of its name.</p>
          </Empty>
        ) : (
          <>
            {file.clash && <Clash place={place} path={file.path} clash={file.clash} />}
            {file.shown.kind === 'text' ? (
              <Editor place={place} path={file.path} line={line} />
            ) : file.shown.kind === 'picture' ? (
              <div className="picture">
                <img src={file.shown.src} alt={file.path} />
              </div>
            ) : (
              <Empty title={file.shown.kind === 'large' ? 'This file is too large to edit here' : file.shown.kind === 'binary' ? 'This file has no text' : 'This file is not there now'}>
                <p>{file.shown.kind === 'wrong' ? file.shown.message : file.shown.kind === 'large' ? 'It is larger than 5 MB.' : 'It opens in the app it belongs to.'}</p>
                <button type="button" className="btn" onClick={() => void attempt(() => desk.showInFinder(place, file.shown.kind === 'wrong' ? '' : file.path))}>
                  Show in Finder
                </button>
              </Empty>
            )}
            <div className="bar">
              <span className="muted grow cut">
                {own ? 'Your own folder' : "The agent's copy"}
                {branch && `, branch ${branch}`}
              </span>
              <button type="button" className="btn" disabled={!file.dirty} onClick={() => void attempt(() => code.save(place, file.path))}>
                Save
              </button>
            </div>
          </>
        )}
      </div>
      {menu && (
        <Menu x={menu.x} y={menu.y} onClose={() => setMenu(null)}>
          {(!menu.entry || menu.entry.kind === 'folder') && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const dir = menu.entry?.path ?? '';
                if (dir && !folders.open.has(dir)) folders.toggle(dir);
                setNaming({ what: 'new', path: dir });
              }}
            >
              New file
            </button>
          )}
          {menu.entry && (
            <button type="button" role="menuitem" onClick={() => setNaming({ what: 'rename', path: menu.entry!.path })}>
              Rename
            </button>
          )}
          <button type="button" role="menuitem" onClick={() => void attempt(() => desk.showInFinder(place, menu.entry?.path ?? ''))}>
            Show in Finder
          </button>
          <button type="button" role="menuitem" onClick={() => void navigator.clipboard.writeText(menu.entry ? `${folderPath}/${menu.entry.path}` : folderPath)}>
            Copy path
          </button>
          {menu.entry && (
            <button type="button" role="menuitem" onClick={() => setRemoving(menu.entry)}>
              Move to Trash…
            </button>
          )}
        </Menu>
      )}
      {removing && (
        <Dialog label="Move to Trash" onClose={() => setRemoving(null)}>
          <h2>Move {removing.name} to the Trash?</h2>
          <p>{removing.kind === 'folder' ? 'The folder goes with everything in it.' : 'You can put it back from the Trash.'}</p>
          <div className="row end">
            <button type="button" className="btn" onClick={() => setRemoving(null)}>
              Go back
            </button>
            <button
              type="button"
              className="btn ink"
              onClick={() => {
                const { path } = removing;
                setRemoving(null);
                void attempt(async () => {
                  await desk.trash(place, path);
                  for (const f of files) if ((f.path === path || f.path.startsWith(`${path}/`)) && !f.dirty) code.close(place, f.path);
                });
              }}
            >
              Move to Trash
            </button>
          </div>
        </Dialog>
      )}
      {closing && (
        <Dialog label="Not saved" onClose={() => setClosing(null)}>
          <h2>Save {closing.slice(closing.lastIndexOf('/') + 1)} before closing it?</h2>
          <p>What you typed is lost if you don't.</p>
          <div className="row end">
            <button type="button" className="btn" onClick={() => setClosing(null)}>
              Go back
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                code.close(place, closing);
                setClosing(null);
              }}
            >
              Don't save
            </button>
            <button
              type="button"
              className="btn ink"
              onClick={async () => {
                const path = closing;
                setClosing(null);
                if (await attempt(() => code.save(place, path))) code.close(place, path);
              }}
            >
              Save
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

/** Both wrote the file: the owner says which one it is. */
function Clash({ place, path, clash: { now, there } }: { place: Place; path: string; clash: { now: string | null; there: boolean } }) {
  const [comparing, setComparing] = useState(false);
  return (
    <div className="clash" role="alert">
      <p className="grow">{!there ? 'This file was deleted while you typed in it.' : now === null ? 'Something that is no text, or too large to show, took the place of this file while you typed in it.' : 'This file was changed on the disk while you typed in it.'}</p>
      {now !== null && (
        <button type="button" className="btn" onClick={() => setComparing(true)}>
          Compare
        </button>
      )}
      <button type="button" className="btn" onClick={() => void attempt(() => code.takeTheirs(place, path))}>
        {there ? 'Take the other version' : 'Let it go'}
      </button>
      <button type="button" className="btn" onClick={() => void attempt(() => code.keepMine(place, path))}>
        Save mine
      </button>
      {comparing && now !== null && <Compare place={place} path={path} now={now} onClose={() => setComparing(false)} />}
    </div>
  );
}

function Compare({ place, path, now, onClose }: { place: Place; path: string; now: string; onClose: () => void }) {
  const [pair] = useState(() => ({ before: now, after: code.box(place, path)?.text() ?? '' }));
  return (
    <Dialog label="Both versions" className="big" onClose={onClose}>
      <h2>On the disk, and what you typed</h2>
      <DiffView path={path} pair={pair} sideBySide drawn="draft" />
      <div className="row end">
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
      </div>
    </Dialog>
  );
}

export function Menu({ x, y, onClose, children }: { x: number; y: number; onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current!;
    const box = el.getBoundingClientRect();
    el.style.left = `${Math.min(x, innerWidth - box.width - 8)}px`;
    el.style.top = `${Math.min(y, innerHeight - box.height - 8)}px`;
    el.querySelector('button')?.focus();
    const away = (e: Event) => {
      if (!el.contains(e.target as Node)) onClose();
    };
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('blur', onClose);
    return () => {
      window.removeEventListener('pointerdown', away, true);
      window.removeEventListener('blur', onClose);
    };
  }, [x, y, onClose]);
  return (
    <div
      ref={ref}
      className="menu"
      role="menu"
      onClick={onClose}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose();
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        e.preventDefault();
        const all = [...ref.current!.querySelectorAll('button')];
        all[(all.indexOf(document.activeElement as HTMLButtonElement) + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length]?.focus();
      }}
    >
      {children}
    </div>
  );
}
