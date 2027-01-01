// What an agent closed because the owner asked it to. Each can be taken back from here.
import { useState } from 'react';
import { api, ApiError, useLoad } from '../../../../web/src/api.ts';
import { href } from '../../../../web/src/nav.ts';
import { attempt, desk, tell } from './desk.ts';
import { rowsOf, type ClosedTask } from './closed.ts';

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

export function ClosedCard({ chat, tasks, reopened }: { chat: { id: number; project: string }; tasks: ClosedTask[]; reopened: number[] }) {
  const ids = tasks.filter((t) => t.status).map((t) => t.id);
  const { data, reload } = useLoad(() => look(ids), [ids.join()], 'tasks', `desk-closed:${ids.join()}`);
  const [busy, setBusy] = useState(false);
  const rows = rowsOf({ tasks, reopened, known: data ?? {}, project: chat.project });
  const open = rows.filter((r) => r.undo);

  async function undo(which: number[]) {
    setBusy(true);
    const back: number[] = [];
    const wrong: string[] = [];
    for (const id of which) {
      try {
        await api.reopen(id);
        back.push(id);
      } catch (e) {
        wrong.push(`#${id} was not reopened: ${(e as Error).message}`);
      }
    }
    if (back.length) await attempt(() => desk.tasksReopened(chat.id, back));
    if (wrong.length) tell(wrong.join(' '), true);
    await reload();
    setBusy(false);
  }

  const count = ids.length;
  return (
    <section className="ask over" aria-label="Closed tasks">
      <p>{count ? `Claude closed ${count} task${count > 1 ? 's' : ''}, as you asked` : 'Claude closed no task'}</p>
      <div>
        {rows.map((r) => (
          <div key={r.id} className="opt off">
            <span>
              {r.title ? <a href={href.task(r.id)}>#{r.id} {r.title}</a> : `#${r.id}`}
              {r.project && <span className="muted"> in {r.project}</span>}
              <small>{r.why}</small>
              <small>{r.says}</small>
            </span>
            {r.undo && (
              <button type="button" className="undo" aria-label={`Undo: reopen #${r.id}`} disabled={busy} onClick={() => void undo([r.id])}>
                Undo
              </button>
            )}
          </div>
        ))}
        {open.length > 1 && (
          <div className="row">
            <button type="button" className="btn" disabled={busy} onClick={() => void undo(open.map((r) => r.id))}>
              Undo all {open.length}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
