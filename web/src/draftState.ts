/** What a draft is to Claude: in its queue, filed by it and waiting for you, or yours alone. */
export type DraftState = 'queued' | 'claude' | 'mine';

/** Queued comes first: once a draft is sent, who filed it no longer matters. */
export function draftState(task: { released?: number | boolean | null }, byClaude: boolean): DraftState {
  if (task.released) return 'queued';
  return byClaude ? 'claude' : 'mine';
}
