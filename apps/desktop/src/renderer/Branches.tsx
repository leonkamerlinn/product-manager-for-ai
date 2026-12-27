// ⌘B: the repository's worktrees and branches. A worktree opens; a branch is what the owner's own
// folder goes to.
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../../../web/src/api.ts';
import type { Branches as Found, Place } from '../shared/bridge.ts';
import { code, onPlace } from './code.ts';
import { attempt, desk, isOwn, runner, soon, tell, useSettled } from './desk.ts';
import { Dialog, Icon, Pencil } from './parts.tsx';
import { to } from './route.ts';
import { lookAt, turnTo } from './view.ts';
import { listOf, usual, type Row } from './where.ts';

/** Shows the code of a place. A page about something else gives way to the project's. */
function open(place: Place, asked: Place): void {
  if (place.chat !== undefined) window.location.hash = to.chat(place.chat);
  else if (place.task !== undefined) window.location.hash = to.task(place.task);
  else {
    lookAt(place.project, place.tree ?? null);
    if (asked.project !== place.project || asked.chat !== undefined || asked.task !== undefined) window.location.hash = to.project(place.project);
  }
}

const files = (n: number) => (n === 1 ? 'a file' : `${n} files`);

export function Branches({ asked, place, branch, onClose }: { asked: Place; place: Place; branch: string | null; onClose: () => void }) {
  const [found, setFound] = useState<Found | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  const [tasks, setTasks] = useState<Map<number, string>>(new Map());
  const [typed, setTyped] = useState('');
  const [on, setOn] = useState<string | null>(null);
  /** The row that is on its way. */
  const [going, setGoing] = useState<string | null>(null);
  /** Files that are typed in and not saved: asked about before the switch to it. */
  const [unsaved, setUnsaved] = useState<{ row: Row; files: string[] } | null>(null);
  const [done, setDone] = useState(false);
  /** Why a switch did not go through. */
  const [refusal, setRefusal] = useState<string | null>(null);
  const chats = runner.use()?.chats;
  const list = useRef<HTMLDivElement>(null);
  /** Closed by the owner, who may have started a switch before. */
  const gone = useRef(false);
  useEffect(() => () => void (gone.current = true), []);
  // The click or the key that asks for a branch must not answer the question that comes up under it.
  const settled = useSettled(unsaved ? 'asked' : '');

  useEffect(() => {
    let gone = false;
    const read = () =>
      desk.branches(place).then(
        (all) => {
          if (gone) return;
          setFound(all ?? { trees: [], branches: [] });
          setWrong(null);
        },
        (e: Error) => !gone && setWrong(e.message),
      );
    void read();
    const off = onPlace(place, soon(read, 200));
    return () => {
      gone = true;
      off();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Their names are nice to have: without Plan desk the numbers and the branches are there.
  const projects = [...new Set((found?.trees ?? []).flatMap((t) => (t.place?.task !== undefined ? [t.place.project] : [])))].join('\n');
  useEffect(() => {
    if (!projects) return;
    let gone = false;
    void Promise.all(projects.split('\n').map((p) => api.tasks(p).catch(() => []))).then((all) => !gone && setTasks(new Map(all.flat().map((t) => [t.id, t.title]))));
    return () => void (gone = true);
  }, [projects]);

  const lists = useMemo(
    () => (found ? listOf({ found, now: place, branch, typed, clock: Date.now(), titles: { chat: (id) => chats?.find((c) => c.id === id)?.title ?? null, task: (id) => tasks.get(id) ?? null } }) : []),
    [found, place, branch, typed, chats, tasks],
  );
  const rows = lists.flatMap((l) => l.rows).filter((r) => r.does !== null);
  const chosen = rows.find((r) => r.key === on) ?? usual(rows, typed);
  const idOf = (r: Row) => `where-${lists.flatMap((l) => l.rows).indexOf(r)}`;
  const own = isOwn(place);

  /** The list goes at once, and still catches the second click of an impatient hand. */
  function close(): void {
    setDone(true);
    setTimeout(() => !gone.current && onClose(), 260);
  }

  async function go(row: Row): Promise<void> {
    if (going || done || row.does === null) return;
    if (row.does === 'stay') return close();
    if ('open' in row.does) {
      const { open: there } = row.does;
      setDone(true);
      setTimeout(() => {
        onClose();
        open(there, asked);
      }, 120);
      return;
    }
    const waiting = code.unsavedIn(place);
    if (waiting.length) return setUnsaved({ row, files: waiting });
    await switchTo(row);
  }

  async function switchTo(row: Row): Promise<void> {
    if (row.does === null || row.does === 'stay' || 'open' in row.does) return;
    const { switch: branchTo } = row.does;
    setUnsaved(null);
    setRefusal(null);
    setGoing(row.key);
    try {
      await desk.switchBranch(place, branchTo);
    } catch (e) {
      return gone.current ? tell((e as Error).message, true) : setRefusal((e as Error).message);
    } finally {
      setGoing(null);
    }
    close();
    const came = (await desk.changes(place).catch(() => null))?.uncommitted ?? 0;
    tell(`You are on ${branchTo.name} now.${came ? ` ${came === 1 ? 'Your uncommitted change' : `Your ${came} uncommitted changes`} came along.` : ''}`);
  }

  async function saveAndSwitch(): Promise<void> {
    if (!unsaved) return;
    for (const path of unsaved.files) {
      if (await attempt(() => code.save(place, path))) continue;
      // It is another file on the disk by now: both versions are shown there.
      onClose();
      code.show(place, path);
      return turnTo('files');
    }
    await switchTo(unsaved.row);
  }

  return (
    <Dialog label="Branches and worktrees" className={done ? 'branches done' : 'branches'} onClose={onClose}>
      {unsaved ? (
        <div className="first">
          <h2>Save {unsaved.files.length === 1 ? unsaved.files[0].slice(unsaved.files[0].lastIndexOf('/') + 1) : files(unsaved.files.length)} first?</h2>
          <p>You typed in {unsaved.files.slice(0, 3).join(', ')}{unsaved.files.length > 3 ? ` and ${unsaved.files.length - 3} more` : ''} and did not save. {unsaved.row.name} may have another version.</p>
          <div className="row end">
            <button type="button" className="btn" onClick={() => setUnsaved(null)}>
              Go back
            </button>
            <button type="button" className="btn ink" autoFocus aria-disabled={!settled || undefined} onKeyDown={(e) => e.repeat && e.preventDefault()} onClick={() => settled && void saveAndSwitch()}>
              Save and switch
            </button>
          </div>
        </div>
      ) : (
        <>
          <input
            type="text"
            autoFocus
            role="combobox"
            aria-expanded
            aria-controls="where-list"
            aria-activedescendant={chosen ? idOf(chosen) : undefined}
            aria-label="Find a branch or worktree"
            placeholder="Find a branch or worktree"
            spellCheck={false}
            value={typed}
            readOnly={going !== null}
            onChange={(e) => {
              setTyped(e.target.value);
              setOn(null);
              setRefusal(null);
              list.current?.scrollTo(0, 0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                // The list closes and the button used before has the focus again: the key must not press that.
                e.preventDefault();
                if (chosen && !e.repeat) void go(chosen);
              }
              const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
              if (!step || !chosen) return;
              e.preventDefault();
              const next = rows[Math.min(Math.max(rows.indexOf(chosen) + step, 0), rows.length - 1)];
              setOn(next.key);
              document.getElementById(idOf(next))?.scrollIntoView({ block: 'nearest' });
            }}
          />
          {refusal && (
            <p className="refusal wrong" role="alert">
              {refusal}
            </p>
          )}
          <div id="where-list" className="where-list" role="listbox" aria-label="Branches and worktrees" ref={list}>
            {lists.map((l) => (
              <div key={l.title} role="group" aria-label={l.title}>
                <h3 aria-hidden="true">{l.title}</h3>
                {l.title === 'Branches' && !own && <p className="muted">This worktree stays on its branch. Open your own folder to switch.</p>}
                {l.rows.map((r) => (
                  <div
                    key={r.key}
                    id={idOf(r)}
                    role="option"
                    className="spot"
                    aria-selected={r === chosen}
                    aria-current={r.here || undefined}
                    aria-disabled={r.does === null || undefined}
                    title={[r.name, r.about, r.note].filter(Boolean).join('\n')}
                    onPointerMove={() => r.does !== null && setOn(r.key)}
                    onClick={() => void go(r)}
                  >
                    <span className="tick">{r.here && <Icon name="check" />}</span>
                    <span className={l.title === 'Worktrees' ? 'name cut' : 'name mono cut'}>{r.at.length ? [...r.name].map((c, i) => (r.at.includes(i) ? <b key={i}>{c}</b> : c)) : r.name}</span>
                    {/* Of a long path the end says the most. */}
                    <span className={/^[~/]/.test(r.about) ? 'muted cut about path' : 'muted cut about'}>
                      <bdi>{r.about}</bdi>
                    </span>
                    {going === r.key ? (
                      <span className="busy note">
                        <Pencil /> Switching
                      </span>
                    ) : (
                      <span className={l.title === 'Worktrees' && r.does !== null ? 'muted mono cut note' : 'muted cut note'}>{r.note}</span>
                    )}
                  </div>
                ))}
                {l.more > 0 && <p className="muted">{l.more} more. Type to see them.</p>}
              </div>
            ))}
            {found && !lists.length && <p className="muted">{typed ? 'No branch or worktree is called that.' : 'No branches yet.'}</p>}
            {wrong && <p className="wrong">{wrong}</p>}
          </div>
        </>
      )}
    </Dialog>
  );
}
