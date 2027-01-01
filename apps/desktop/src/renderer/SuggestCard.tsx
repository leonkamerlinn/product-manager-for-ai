// The agent thinks these tasks are done; the owner marks them done, all with one press.
import { useState } from 'react';
import { api, ApiError, useLoad } from '../../../../web/src/api.ts';
import { href } from '../../../../web/src/nav.ts';
import { attempt, desk, tell, useSettled } from './desk.ts';
import { rowsOf, type Suggested } from './suggested.ts';

/** Null for a task that is not there. */
const look = (id: number) =>
  api.task(id).catch((e: Error) => {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  });

export function SuggestCard({ chat, tasks, marked, newest }: { chat: { id: number; project: string }; tasks: Suggested[]; marked: number[]; newest: boolean }) {
  const ids = tasks.map((t) => t.id);
  const { data, error, reload } = useLoad(async () => Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await look(id)] as const))), [ids.join()], 'tasks', `desk-suggested:${ids.join()}`);
  /** What the owner ticked or unticked by hand. */
  const [by, setBy] = useState<Record<number, boolean>>({});
  const [busy, setBusy] = useState(false);
  const rows = rowsOf({ tasks, marked, known: data ?? {}, project: chat.project });
  const open = newest ? rows.filter((r) => r.can) : [];
  const chosen = open.filter((r) => by[r.id] ?? r.ticked);
  // A press meant for what was there before hits nothing.
  const ready = useSettled(`${chat.id}/${open.map((r) => r.id).join()}`);

  async function mark() {
    setBusy(true);
    const done: number[] = [];
    const wrong: string[] = [];
    for (const { id } of chosen) {
      try {
        await api.done(id);
        done.push(id);
      } catch (e) {
        wrong.push(`#${id} was not marked done: ${(e as Error).message}`);
      }
    }
    if (done.length) await attempt(() => desk.tasksMarkedDone(chat.id, done));
    if (wrong.length) tell(wrong.join(' '), true);
    await reload();
    setBusy(false);
  }

  return (
    <section className={open.length ? 'ask' : 'ask over'} aria-label="Tasks that look done">
      <p>{!data ? 'Tasks that look done' : open.length ? 'The agent thinks these are done. Untick what is not.' : 'The agent thought these were done'}</p>
      <div>
        {error && !data && <span className="muted">Plan desk did not say how these tasks are: {error}</span>}
        {rows.map((r) => {
          const words = (
            <span>
              #{r.id} {r.title}
              {r.project && <span className="muted"> in {r.project}</span>}
              <small>{r.why}</small>
              {r.says && <small>{r.says}</small>}
            </span>
          );
          const link = r.title && <a href={href.task(r.id)}>Open</a>;
          return open.includes(r) ? (
            <label key={r.id} className="opt">
              <input type="checkbox" disabled={busy} checked={chosen.includes(r)} onChange={(e) => setBy({ ...by, [r.id]: e.target.checked })} />
              {words}
              {link}
            </label>
          ) : (
            <div key={r.id} className="opt off">
              {words}
              {link}
            </div>
          );
        })}
        {open.length > 0 && (
          <div className="row wrap">
            <button type="button" className="btn ink" disabled={!ready || busy || !chosen.length} onClick={() => void mark()}>
              {chosen.length > 1 ? `Mark ${chosen.length} done` : 'Mark done'}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
