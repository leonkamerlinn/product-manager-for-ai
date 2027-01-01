// The agent thinks these tasks are done; the owner marks them done, all with one press.
import { useState } from 'react';
import { api, ApiError, useLoad } from '../../../../web/src/api.ts';
import { href } from '../../../../web/src/nav.ts';
import { attempt, desk, tell, useSettled } from './desk.ts';
import { changedOf, rowsOf, type Suggested } from './suggested.ts';

/** As Plan desk has them now; null for one that is not there. */
const look = async (ids: number[]) =>
  Object.fromEntries(
    await Promise.all(
      ids.map(async (id) => {
        const task = await api.task(id).catch((e: Error) => {
          if (e instanceof ApiError && e.status === 404) return null;
          throw e;
        });
        return [id, task] as const;
      }),
    ),
  );

/** What the owner ticked or unticked by hand, by card. It outlives the card: they may open a task from it and come back. */
const byHand = new Map<string, Record<number, boolean>>();

export function SuggestCard({ chat, card, tasks, marked, newest }: { chat: { id: number; project: string }; card: number; tasks: Suggested[]; marked: number[]; newest: boolean }) {
  const ids = tasks.map((t) => t.id);
  const { data, error, reload } = useLoad(() => look(ids), [ids.join()], 'tasks', `desk-suggested:${ids.join()}`);
  const key = `${chat.id}/${card}`;
  const [by, setBy] = useState(byHand.get(key) ?? {});
  const [busy, setBusy] = useState(false);
  const rows = rowsOf({ tasks, marked, known: data ?? {}, project: chat.project });
  const open = newest ? rows.filter((r) => r.can) : [];
  const chosen = open.filter((r) => by[r.id] ?? r.ticked);
  // A press meant for what was there before hits nothing. Their own ticks need no such pause.
  const ready = useSettled(`${key}/${open.map((r) => `${r.id}${r.ticked ? '+' : ''}`).join()}`);

  function tick(id: number, on: boolean) {
    const now = { ...by, [id]: on };
    byHand.set(key, now);
    setBy(now);
  }

  async function mark() {
    setBusy(true);
    await markChosen();
    await reload();
    setBusy(false);
  }

  async function markChosen() {
    // What is on the card may be older than what the owner wrote on a task since.
    const now = await attempt(() => look(chosen.map((r) => r.id)));
    if (!now) return;
    const changed = changedOf(chosen, rowsOf({ tasks: chosen, marked, known: now, project: chat.project }));
    if (changed.length) return tell(`Nothing was marked done: ${changed.map((id) => `#${id}`).join(', ')} changed meanwhile. Look at the card again.`, true);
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
              <input type="checkbox" disabled={busy} checked={chosen.includes(r)} onChange={(e) => tick(r.id, e.target.checked)} />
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
