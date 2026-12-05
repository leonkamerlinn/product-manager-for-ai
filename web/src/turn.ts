// Whose move a task is. The list groups, the task page's callout and "what is next" all ask this.
import type { Priority, Status } from '../../server/domain/types.ts';
import { byPriority } from './priority.ts';

export type Turn = 'you' | 'claude' | 'none';

/** `checking`: Claude is looking at the results the user sent, so a task in review is Claude's again. */
export function turn(t: { status: Status; released: number }, checking: boolean): Turn {
  switch (t.status) {
    case 'waiting_for_me':
      return 'you';
    case 'needs_review':
      return checking ? 'claude' : 'you';
    case 'draft':
      return t.released ? 'claude' : 'none';
    case 'planning':
    case 'plan_accepted':
    case 'in_progress':
      return 'claude';
    default:
      return 'none';
  }
}

/** The task to go to after this one: another that needs the user, high priority first, then newest. */
export function nextNeedsYou<T extends { id: number; status: Status; released: number; checking: boolean; priority: Priority }>(
  tasks: T[],
  currentId: number,
): T | null {
  const waiting = tasks.filter((t) => t.id !== currentId && turn(t, t.checking) === 'you');
  return waiting.sort(byPriority)[0] ?? null;
}
