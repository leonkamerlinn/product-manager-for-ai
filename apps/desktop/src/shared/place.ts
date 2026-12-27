// Which folder of code is meant, as one word. What is open, runs or is typed there is kept by it.
import type { Place } from './bridge.ts';

/** The project's name, a slash, and nothing more for its own folder. */
export function keyOf(p: Place | null): string {
  if (!p) return '';
  return `${p.project}/${p.chat !== undefined ? `chat-${p.chat}` : p.task !== undefined ? `task-${p.task}` : p.tree !== undefined ? `tree-${p.tree}` : ''}`;
}
export const samePlace = (a: Place | null, b: Place | null) => keyOf(a) === keyOf(b);

/** The project's own folder: no agent's copy, and no other worktree. */
export const isOwn = (p: Place) => p.chat === undefined && p.task === undefined && p.tree === undefined;
