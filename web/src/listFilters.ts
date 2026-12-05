// The task list's filters: what a search matches, what is kept for the browser session, and the
// order of finished tasks.
import { TAGS, type Tag } from '../../server/domain/types.ts';

export interface ListFilters {
  kind: 'all' | 'issue' | 'feature';
  tag: Tag | null;
  area: string | null;
  /** The search box, as typed. */
  q: string;
}

export const DEFAULT_FILTERS: ListFilters = { kind: 'all', tag: null, area: null, q: '' };

/**
 * Every word of the search must match. `#12` is task number 12 and nothing else; `12` is that
 * task or a title with "12" in it; any other word is looked for in the title, case ignored.
 * An empty search, or a `#` with nothing after it yet, matches every task.
 */
export function matchesQuery(t: { id: number; title: string }, q: string): boolean {
  const title = t.title.toLowerCase();
  return words(q).every((word) => {
    if (/^#\d+$/.test(word)) return t.id === Number(word.slice(1));
    if (/^\d+$/.test(word) && t.id === Number(word)) return true;
    return title.includes(word);
  });
}

/** The search has something to look for. While it does, the list shows every match, folded or not. */
export function hasQuery(q: string): boolean {
  return words(q).length > 0;
}

function words(q: string): string[] {
  return q
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word && word !== '#');
}

/** Reads filters kept in storage. Anything missing or wrong falls back to its default. */
export function parseFilters(raw: string | null): ListFilters {
  let stored: unknown = null;
  try {
    stored = raw === null ? null : JSON.parse(raw);
  } catch {
    // not JSON: the defaults
  }
  if (typeof stored !== 'object' || stored === null) return { ...DEFAULT_FILTERS };
  const { kind, tag, area, q } = stored as Record<string, unknown>;
  return {
    kind: kind === 'issue' || kind === 'feature' ? kind : 'all',
    tag: TAGS.includes(tag as Tag) ? (tag as Tag) : null,
    area: typeof area === 'string' && area ? area : null,
    q: typeof q === 'string' ? q : '',
  };
}

/** For finished tasks: the most recently changed first; at the same moment, the newer task first. */
export function recentFirst(a: { updated_at: string; id: number }, b: { updated_at: string; id: number }): number {
  return b.updated_at.localeCompare(a.updated_at) || b.id - a.id;
}
