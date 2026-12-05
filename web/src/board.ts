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

/** How many of these tasks fall in each column. */
/**
 * The Closed column. It shows when the user asked for it, or when a search matches closed tasks.
 * The board slides to it (`reveal`) only when the user asked: a search must not move the board.
 */
export function closedColumn(asked: boolean, searching: boolean, closedMatches: number): { shown: boolean; reveal: boolean } {
  return { shown: asked || (searching && closedMatches > 0), reveal: asked };
}

export function columnCounts(tasks: { status: Status; released: number }[]): Record<ColumnKey, number> {
  const counts = Object.fromEntries(BOARD_COLUMNS.map((c) => [c.key, 0])) as Record<ColumnKey, number>;
  for (const t of tasks) counts[boardColumn(t)]++;
  return counts;
}
