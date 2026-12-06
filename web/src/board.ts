// The board's columns: the stages a task moves through, left to right. The card's status badge
// still shows the exact status inside a stage (Queued or Claude is planning, Ready to test, …).
import type { Status } from '../../server/domain/types.ts';

export type ColumnKey = 'draft' | 'planning' | 'plan' | 'building' | 'review' | 'done' | 'closed';

/** `you`: the column holds tasks that wait for the user. Closed shows only when asked for. */
export const BOARD_COLUMNS: { key: ColumnKey; title: string; you?: boolean }[] = [
  { key: 'draft', title: 'Draft' },
  { key: 'planning', title: 'Planning' },
  { key: 'plan', title: 'Plan for you', you: true },
  { key: 'building', title: 'In progress' },
  { key: 'review', title: 'Review', you: true },
  { key: 'done', title: 'Done' },
  { key: 'closed', title: 'Closed' },
];

export function boardColumn(t: { status: Status; released: number }): ColumnKey {
  switch (t.status) {
    case 'draft':
      return t.released ? 'planning' : 'draft';
    case 'planning':
      return 'planning';
    case 'waiting_for_me':
      return 'plan';
    case 'plan_accepted':
    case 'in_progress':
      return 'building';
    case 'needs_review':
      return 'review';
    case 'done':
      return 'done';
    case 'closed':
      return 'closed';
  }
}

/**
 * The Closed column. It shows when the user asked for it, when a search matches closed tasks, or
 * when a closed task has a note the user hasn't seen (`noted`); in that last case alone it holds
 * only those tasks (`notedOnly`). The board slides to it (`reveal`) only when the user asked: a
 * search or a note must not move the board.
 */
export function closedColumn(
  asked: boolean,
  searching: boolean,
  closedMatches: number,
  noted = false,
): { shown: boolean; reveal: boolean; notedOnly: boolean } {
  const wanted = asked || (searching && closedMatches > 0);
  return { shown: wanted || noted, reveal: asked, notedOnly: noted && !wanted };
}

/** How many of these tasks fall in each column. */
export function columnCounts(tasks: { status: Status; released: number }[]): Record<ColumnKey, number> {
  const counts = Object.fromEntries(BOARD_COLUMNS.map((c) => [c.key, 0])) as Record<ColumnKey, number>;
  for (const t of tasks) counts[boardColumn(t)]++;
  return counts;
}
