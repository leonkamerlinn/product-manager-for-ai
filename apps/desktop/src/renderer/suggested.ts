// Tasks that an agent thinks are done: what each is by Plan desk's own word, and whether it can be
// marked. Only the reason is the agent's.
import { statusInfo } from '../../../../web/src/status.ts';
import { unseen, unsentOf } from '../../../../web/src/unsent.ts';
import type { TaskDetail } from '../../../../server/domain/types.ts';
import type { Suggested } from '../../../../runner/chat/suggest.ts';

export type { Suggested };

export interface Row extends Suggested {
  /** '' until Plan desk said it, and for a task that is not there. */
  title: string;
  /** Its project, when that is not the chat's. */
  project: string | null;
  /** The owner can mark it done. */
  can: boolean;
  /** It is ticked until the owner says otherwise. */
  ticked: boolean;
  /** Why it cannot be marked, or what to know before. */
  says: string;
}

/** `known`: the tasks as Plan desk has them; null for one that is not there, and none for one not read yet. */
export function rowsOf(o: { tasks: Suggested[]; marked: number[]; known: Record<number, TaskDetail | null | undefined>; project: string }): Row[] {
  return o.tasks.map((asked): Row => {
    const d = o.known[asked.id];
    const row = { ...asked, title: d?.task.title ?? '', project: d && d.project.name !== o.project ? d.project.name : null, can: false, ticked: false };
    if (!d) return { ...row, says: d === null ? 'There is no such task in Plan desk.' : '' };
    const { status, released } = d.task;
    if (status === 'done') return { ...row, says: 'Done' };
    if (o.marked.includes(asked.id)) return { ...row, says: 'You marked it done here.' };
    if (status !== 'needs_review') return { ...row, says: `${statusInfo(status, !!released).label}: only a task that waits for your review can be marked done.` };
    const unsent = unsentOf(d);
    return { ...row, can: true, ticked: !unsent, says: unsent ? `${unsent.words}: ${unseen(unsent.count)}.` : '' };
  });
}
