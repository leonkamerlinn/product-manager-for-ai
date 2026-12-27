// What the window shows beside the conversation, and how much room it has.
import { remember, remembered, store } from './desk.ts';

export type Tab = 'changes' | 'files' | 'terminal' | 'preview';

export const tab = store<Tab>('changes');
/** The code fills the window. */
export const wide = store(false);
/** The list on the left, in a narrow window. */
export const drawer = store(false);
/** The share of the room the conversation has beside the code. */
export const share = store(Number(remembered('share')) || 0.47);
export function setShare(value: number): void {
  share.set(Math.min(0.75, Math.max(0.25, value)));
  remember('share', String(share.get()));
}
/** The width of the list on the left, in pixels. */
export const LIST = { usual: 252, least: 200, most: 480 };
const listWidth = (value: number) => Math.round(Math.min(LIST.most, Math.max(LIST.least, value)));
export const list = store(listWidth(Number(remembered('list')) || LIST.usual));
export function setList(value: number): void {
  list.set(listWidth(value));
  remember('list', String(list.get()));
}

/** The worktree that is looked at instead of a project's own folder, by project. A new start of the app begins in the owner's own. */
export const looking = store<Record<string, string>>({});
export function lookAt(project: string, tree: string | null): void {
  const { [project]: _before, ...others } = looking.get();
  looking.set(tree === null ? others : { ...others, [project]: tree });
}
/** The list of branches and worktrees is open. */
export const branching = store(false);

/** The folder of the code that is shown, for a link that names a file by its whole path. */
export const root = store<string | null>(null);

/** A file to look at: its changes, or the file itself. `key` tells one asking from the next. */
export const wanted = store<{ path: string; line?: number; at: Tab; key: number } | null>(null);
let count = 0;
export function look(path: string, at: Tab, line?: number): void {
  tab.set(at);
  if (matchMedia('(max-width: 1080px)').matches) wide.set(true);
  wanted.set({ path, line, at, key: ++count });
}

/** The left part of Files: the folders, or a search. */
export const searching = store(false);
export const quickOpen = store(false);

/** What the owner can turn to that takes the keyboard. */
type Part = 'editor' | 'terminal' | 'search';
let turned: Part | null = null;
/** Counts it, for a part that is up already. */
export const turns = store(0);
/** The owner turns to this part: it has the keyboard as soon as it is up. */
export function toPart(part: Part): void {
  turned = part;
  turns.set((n) => n + 1);
}
export function turnTo(name: Tab): void {
  tab.set(name);
  if (name === 'files') toPart(searching.get() ? 'search' : 'editor');
  if (name === 'terminal') toPart(name);
}
/** The owner went on writing somewhere else before it was up. */
export const elsewhere = () => void (turned = null);
/** Whether this part may take the keyboard, once for each time the owner turned to it. */
export function takesKeyboard(part: Part): boolean {
  if (turned !== part) return false;
  turned = null;
  return true;
}
