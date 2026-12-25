// What the page can ask of the main process, and what the main process tells by itself. The page has
// no Node and sees no path of this Mac that it did not get from here.
import type { Chat, ChatView } from '../../../../runner/chat/chats.ts';
import type { Image } from '../../../../runner/chat/protocol.ts';
import type { FeedEntry } from '../../../../runner/feed.ts';
import type { GitView } from '../../../../runner/gitView.ts';
import type { shownSettings } from '../../../../runner/settings.ts';
import type { RunnerStatus } from '../../../../runner/status.ts';

export type { Chat, ChatView, FeedEntry, GitView, Image, RunnerStatus };
export type Settings = Awaited<ReturnType<typeof shownSettings>>;

/** Code: a chat's copy, a task's copy, or the project's own folder. */
export interface Place {
  project: string;
  chat?: number;
  task?: number;
}

export interface FileEntry {
  name: string;
  path: string;
  /** `other`: a link out of the folder, or no plain file. It does not open. */
  kind: 'folder' | 'file' | 'other';
}
export type FileRead = { text: string; stamp: string } | { picture: string } | { binary: true } | { tooLarge: true };
/** `now`: what the file holds instead; null when it is gone or no text. */
export type FileWritten = { ok: true; stamp: string } | { ok: false; now: string | null };

export interface SearchOptions {
  regex?: boolean;
  word?: boolean;
  case?: boolean;
  /** Only files like this: `*.ts`. */
  include?: string;
}
export interface FoundLine {
  n: number;
  text: string;
  /** From and to, in characters of `text`. */
  at: [number, number][];
}
export interface Found {
  files: { path: string; lines: FoundLine[] }[];
  /** There is more than is shown. */
  cut: boolean;
}

/** A file as it was and as it is; null where it is not there, or no text. */
export interface Pair {
  before: string | null;
  after: string | null;
}
export interface PullRequest {
  url: string;
  number: number;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
}
/** How a chat's work gets into main: a pull request on GitHub, a merge here, or by the owner's own hand. */
export type Delivery = 'pr' | 'merge' | 'none';
