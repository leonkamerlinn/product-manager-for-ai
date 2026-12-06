// Reopening a done or closed task: when it is offered and what the page says about it.
import type { Status } from '../../server/domain/types.ts';

export function canReopen(status: Status): boolean {
  return status === 'done' || status === 'closed';
}

/** What reopening will do, said before the button is pressed. */
export function reopenEffect(status: 'done' | 'closed'): string {
  return status === 'done'
    ? 'It goes back to your review. Then write what is wrong as a comment and press Request changes, and Claude plans the fix.'
    : 'It goes back to where it was when you closed it, and Claude may work on it again.';
}

/**
 * Whether the task was reopened and nothing has happened to it since: then the page says so.
 * The reopening is written right after the status, so its time is never before the task's.
 */
export function justReopened(d: {
  task: { status: Status; updated_at: string };
  reopened: { from: 'done' | 'closed'; reopened_at: string } | null;
}): 'done' | 'closed' | null {
  if (!d.reopened || canReopen(d.task.status)) return null;
  return d.reopened.reopened_at >= d.task.updated_at ? d.reopened.from : null;
}
