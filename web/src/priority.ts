// The order the user's lists and board use inside each group: high priority first, then newest.
import type { Priority } from '../../server/domain/types.ts';

const RANK: Record<Priority, number> = { high: 0, normal: 1, low: 2 };

export function byPriority(a: { id: number; priority: Priority }, b: { id: number; priority: Priority }): number {
  return RANK[a.priority] - RANK[b.priority] || b.id - a.id;
}
