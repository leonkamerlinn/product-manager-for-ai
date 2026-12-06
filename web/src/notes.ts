// Claude's notes on a task (add_note): which rows they are, and whether the user has yet to see one.
import type { Progress } from '../../server/domain/types.ts';

/** The notes on the task itself, oldest first; progress notes and review summaries are not among them. */
export function taskNotes<T extends Pick<Progress, 'kind'>>(progress: T[]): T[] {
  return progress.filter((p) => p.kind === 'task_note');
}

/** The newest note's id while the user hasn't seen it (`seenId`: the newest they have seen), else null. */
export function unseenNote(progress: Pick<Progress, 'id' | 'kind'>[], seenId: number): number | null {
  const newest = Math.max(0, ...taskNotes(progress).map((p) => p.id));
  return newest > seenId ? newest : null;
}

/**
 * The rows a folded or capped group still shows: the first `cap`, and every task with a note the user
 * hasn't seen. A note doesn't move a task, so without this the mark could sit on a row nobody sees.
 */
export function keepNoted<T extends { new_note: boolean }>(all: T[], cap: number): T[] {
  return all.filter((t, i) => i < cap || t.new_note);
}
