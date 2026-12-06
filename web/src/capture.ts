// Quick capture: one line typed on the list becomes a draft, without leaving the list.
import type { Kind } from '../../server/domain/types.ts';

/** The title a typed line gives: spaces at the ends dropped, runs of them inside made one. Null when nothing was written. */
export function captureTitle(raw: string): string | null {
  const title = raw.replace(/\s+/g, ' ').trim();
  return title || null;
}

/** The kind of the task being added: the picked one, else the kind the list is filtered to, else an issue. */
export function captureKind(filter: 'all' | Kind, picked: Kind | null): Kind {
  return picked ?? (filter === 'feature' ? 'feature' : 'issue');
}

/**
 * What stays in the box once the line `sent` is saved, when the box now holds `now`: whatever was
 * typed behind it meanwhile (the next title), or the whole line if it was changed instead.
 */
export function afterCapture(sent: string, now: string): string {
  return now.startsWith(sent) ? now.slice(sent.length).trimStart() : now;
}

/** What the list says once the task is saved. */
export function capturedLine(id: number): string {
  return `Added #${id} to Drafts.`;
}
