// The list of worktrees and branches: what is in it, in which order, and what a click on each does.
import type { Branch, Branches, Place, Worktree } from '../shared/bridge.ts';
import { isOwn, samePlace } from '../shared/place.ts';
import { rank } from './fuzzy.ts';

/** `stay`: it is where the owner is. Null: nothing, in this folder. */
export type Does = 'stay' | { open: Place } | { switch: { name: string; remote: string | null } } | null;

export interface Row {
  key: string;
  name: string;
  about: string;
  note: string;
  here: boolean;
  /** Which letters of the name were typed. */
  at: number[];
  does: Does;
}
export interface List {
  title: 'Worktrees' | 'Branches' | 'On the remote only';
  rows: Row[];
  /** So many more there are than are shown. */
  more: number;
}

const DAY = 86_400_000;
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** How long ago, in the largest whole measure. */
export function since(iso: string, now: number): string {
  const ms = now - Date.parse(iso);
  const days = Math.floor(ms / DAY);
  if (ms < 60_000) return 'just now';
  if (ms < 60 * 60_000) return `${Math.floor(ms / 60_000)} min`;
  if (days < 1) return `${Math.floor(ms / (60 * 60_000))} h`;
  if (days < 14) return count(days, 'day');
  if (days < 63) return count(Math.floor(days / 7), 'week');
  if (days < 365) return count(Math.floor(days / 30.44), 'month');
  return count(Math.floor(days / 365), 'year');
}

/** What the folder is called that is looked at. */
export function nameOf(place: Place): string {
  if (place.chat !== undefined) return "This chat's worktree";
  if (place.task !== undefined) return `Task ${place.task}'s worktree`;
  if (place.tree !== undefined) return place.tree === '.' ? 'The main checkout' : `Worktree ${place.tree}`;
  return 'Your own folder';
}

export interface Titles {
  chat: (id: number) => string | null;
  task: (id: number) => string | null;
}

function treeRow(t: Worktree, now: Place, titles: Titles): Row {
  const { place } = t;
  const [name, about] = !place
    ? [t.path.slice(t.path.lastIndexOf('/') + 1), t.path]
    : place.chat !== undefined
      ? ['Chat', titles.chat(place.chat) ?? '']
      : place.task !== undefined
        ? [`Task ${place.task}`, titles.task(place.task) ?? '']
        : place.tree !== undefined
          ? [place.tree === '.' ? 'The main checkout' : place.tree, t.path]
          : place.project !== now.project
            ? [place.project, 'its own folder']
            : ['Your own folder', ''];
  const here = place !== null && samePlace(place, now);
  return { key: `tree ${t.path}`, name, about, note: !place ? 'its folder is gone' : (t.branch ?? (t.head ? `no branch, at ${t.head}` : 'no branch')), here, at: [], does: here ? 'stay' : place && { open: place } };
}

/** The owner's own first, then chats and tasks, the newest first, then others by name, and those that are gone last. */
function order(place: Place | null, now: Place): number {
  if (!place) return 4;
  if (place.chat !== undefined) return 1;
  if (place.task !== undefined) return 2;
  return isOwn(place) && place.project === now.project ? 0 : 3;
}

function branchRow(b: Branch, at: number[], o: { trees: Worktree[]; now: Place; branch: string | null; clock: number }): Row {
  const holder = b.remote === null ? o.trees.find((t) => t.branch === b.name) : undefined;
  const here = b.remote === null && b.name === o.branch;
  const old = since(b.at, o.clock);
  const elsewhere = !here && holder;
  return {
    key: `branch ${b.remote ?? ''} ${b.name}`,
    name: b.name,
    about: '',
    note: b.remote !== null ? `${b.remote}, ${old}` : !elsewhere ? old : !holder.place ? 'in a worktree whose folder is gone' : holder.place.project !== o.now.project && isOwn(holder.place) ? `${holder.place.project}'s folder` : holder.place.chat !== undefined ? "A chat's worktree" : nameOf(holder.place),
    here,
    at,
    does: here ? 'stay' : elsewhere && holder.place ? { open: holder.place } : isOwn(o.now) ? { switch: { name: b.name, remote: b.remote } } : null,
  };
}

/** `now` and `branch`: where the owner is. */
export function listOf(o: { found: Branches; now: Place; branch: string | null; typed: string; titles: Titles; clock: number; most?: number }): List[] {
  const { now, branch, most = 60 } = o;
  const { trees } = o.found;
  const typed = o.typed.trim().toLowerCase();
  const said = (r: Row) => `${r.name} ${r.about} ${r.note}`.toLowerCase();
  const places = trees
    .map((t) => ({ row: treeRow(t, now, o.titles), order: order(t.place, now), n: t.place?.chat ?? t.place?.task ?? 0 }))
    .sort((a, b) => a.order - b.order || b.n - a.n || a.row.name.localeCompare(b.row.name, 'en', { numeric: true }))
    .map((t) => t.row)
    .filter((r) => said(r).includes(typed));

  const lists: List[] = [{ title: 'Worktrees', rows: places, more: 0 }];
  for (const title of ['Branches', 'On the remote only'] as const) {
    const all = o.found.branches.filter((b) => (b.remote === null) === (title === 'Branches'));
    all.sort((a, b) => Number(b.name === branch) - Number(a.name === branch));
    // By name, once each: two remotes may have a branch of one name.
    const found = rank([...new Set(all.map((b) => b.name))], typed, Infinity).flatMap((r) => all.filter((b) => b.name === r.path).map((b) => ({ b, at: r.at })));
    lists.push({ title, rows: found.slice(0, most).map(({ b, at }) => branchRow(b, at, { trees, now, branch, clock: o.clock })), more: Math.max(0, found.length - most) });
  }
  return lists.filter((l) => l.rows.length);
}

/** The row that Enter takes when none was chosen. Who types a whole name means that one; else it is for something else than where the owner is already. */
export function usual(rows: Row[], typed: string): Row | undefined {
  const name = typed.trim().toLowerCase();
  const there = rows.filter((r) => r.does !== null);
  return (name && (there.find((r) => r.name.toLowerCase() === name) ?? there.find((r) => r.does !== 'stay'))) || there[0];
}
