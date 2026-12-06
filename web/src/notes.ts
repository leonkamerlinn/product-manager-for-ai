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
