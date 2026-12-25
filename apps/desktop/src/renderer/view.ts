// What the window shows beside the conversation, and how much room it has.
import type { Image } from '../shared/bridge.ts';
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

/** A picture of the preview, for the chat beside it. */
export const picture = store<{ image: Image; chat: number; key: number } | null>(null);
export const givePicture = (chat: number, image: Image) => picture.set({ chat, image, key: ++count });
