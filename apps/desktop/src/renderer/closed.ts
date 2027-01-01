// Tasks that an agent closed because the owner asked it to: what each is by now, and whether that can
// be undone. What came of it is the runner's word; how a task is since, Plan desk's.
import { statusInfo } from '../../../../web/src/status.ts';
import type { ClosedTask, TaskDetail } from '../../../../server/domain/types.ts';

export type { ClosedTask };

export interface Row {
  id: number;
  title: string;
  /** Its project, when that is not the chat's. */
  project: string | null;
  why: string;
  says: string;
  /** The owner can reopen it here. */
  undo: boolean;
}

const numbered = (ids: number[]) => ids.map((id) => `#${id}`).join(', ').replace(/, ([^,]*)$/, ' and $1');

/** `known`: the tasks as Plan desk has them; null for one that is not there, and none for one not read yet. */
export function rowsOf(o: { tasks: ClosedTask[]; reopened: number[]; known: Record<number, TaskDetail | null | undefined>; project: string }): Row[] {
  return o.tasks.map((t): Row => {
    const row = { id: t.id, title: t.title, project: t.project && t.project !== o.project ? t.project : null, why: t.why, undo: false };
    if (!t.status) return { ...row, says: `Not closed. ${t.refused ?? ''}`.trim() };
    if (o.reopened.includes(t.id)) return { ...row, says: 'You reopened it.' };
    const d = o.known[t.id];
    if (d === null) return { ...row, says: 'It is deleted.' };
    if (d && d.task.status !== 'done' && d.task.status !== 'closed') return { ...row, says: `Open again: ${statusInfo(d.task.status, !!d.task.released).label}` };
    const waits = t.waiting.length ? ` ${numbered(t.waiting)} ${t.waiting.length > 1 ? 'were' : 'was'} waiting for it.` : '';
    return { ...row, says: `${t.status === 'done' ? 'Done' : 'Closed'}.${waits}`, undo: !!d };
  });
}
