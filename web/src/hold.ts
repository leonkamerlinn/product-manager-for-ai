// A hold on a task ("not before" a day, "waits for" other tasks): what the user types and what a row says.
import type { Hold } from '../../server/domain/types.ts';

/** What still blocks a task that hasn't started, as the lists carry it. */
export interface RowHold {
  not_before: string | null;
  waits_for: number[];
}

/** "#6, 12" is [6, 12]; empty text is no tasks. Null when something in it is not a task number. */
export function parseTaskNumbers(text: string): number[] | null {
  const ids: number[] = [];
  for (const word of text.split(/[\s,]+/)) {
    if (!word || word === 'and') continue;
    if (!/^#?\d+$/.test(word)) return null;
    const id = Number(word.replace('#', ''));
    if (id < 1 || !Number.isSafeInteger(id)) return null;
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** "9 Dec" for a day (`YYYY-MM-DD`), with the year when it is not this year. A calendar day: no time zone moves it. */
export function dayLabel(day: string, now = new Date(), locale?: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(locale, {
    day: 'numeric',
    month: 'short',
    ...(y === now.getFullYear() ? {} : { year: 'numeric' }),
    timeZone: 'UTC',
  });
}

function numberList(ids: number[]): string {
  const names = ids.map((id) => `#${id}`);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names.join('');
}

/** What a task on hold waits for: "until 9 Dec, for #6 and #12". */
export function holdLabel(hold: RowHold, now = new Date(), locale?: string): string {
  const parts: string[] = [];
  if (hold.not_before) parts.push(`until ${dayLabel(hold.not_before, now, locale)}`);
  if (hold.waits_for.length) parts.push(`for ${numberList(hold.waits_for)}`);
  return parts.join(', ');
}

/** What still blocks, from a task's stored hold: the day while it is too early, the tasks that aren't done. */
export function blockingOf(hold: Hold): RowHold {
  return { not_before: hold.too_early ? hold.not_before : null, waits_for: hold.waits_for.filter((w) => w.blocking).map((w) => w.id) };
}

/** Tasks the hold waits for that the user closed: they will never be done, so the hold never ends by itself. */
export function closedBlockers(hold: Hold): number[] {
  return hold.waits_for.filter((w) => w.blocking && w.status === 'closed').map((w) => w.id);
}

/** When Claude starts building a task on hold: "from 9 Dec, once #6 and #12 are done". */
export function startsWhen(hold: RowHold, now = new Date(), locale?: string): string {
  const parts: string[] = [];
  if (hold.not_before) parts.push(`from ${dayLabel(hold.not_before, now, locale)}`);
  if (hold.waits_for.length) parts.push(`once ${numberList(hold.waits_for)} ${hold.waits_for.length > 1 ? 'are' : 'is'} done`);
  return parts.join(', ');
}
