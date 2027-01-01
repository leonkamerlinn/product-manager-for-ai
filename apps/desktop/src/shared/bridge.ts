// What the page can ask of the main process, and what the main process tells by itself. The page has
// no Node and sees no path of this Mac that it did not get from here.
import type { Chat, ChatView } from '../../../../runner/chat/chats.ts';
import type { Image } from '../../../../runner/chat/protocol.ts';
import type { Elsewhere } from '../../../../runner/databases.ts';
import type { FeedEntry } from '../../../../runner/feed.ts';
import type { GitView } from '../../../../runner/gitView.ts';
import type { Account, Repository } from '../../../../runner/github.ts';
import type { LocalEvent } from '../../../../runner/local/server.ts';
import type { PublishLook } from '../../../../runner/publish.ts';
import type { shownSettings } from '../../../../runner/settings.ts';
import type { RunnerStatus } from '../../../../runner/status.ts';

export type { Account, Chat, ChatView, Elsewhere, FeedEntry, GitView, Image, PublishLook, Repository, RunnerStatus };
export type Settings = Awaited<ReturnType<typeof shownSettings>>;

/** An agent is at work in a chat in one of these, or waits for the owner's word to go on. */
export const BUSY: Chat['state'][] = ['starting', 'working', 'asking'];

/** Code: a chat's copy, a task's copy, another worktree of the repository, or the project's own folder. */
export interface Place {
  project: string;
  chat?: number;
  task?: number;
  /** Git's own name of the worktree, never where it is; `.` for the main one, when the project's folder is not that. */
  tree?: string;
}

/** Where a folder is: its branch, and how far that is from the one it follows, as of the last fetch. */
export interface Where {
  branch: string | null;
  /** Its commit, when it is on no branch. */
  head: string | null;
  ahead: number;
  behind: number;
}
/** One of a repository's worktrees; the project's own folder is one too. */
export interface Worktree {
  /** Null when it cannot be looked at: its folder is gone, or was moved. */
  place: Place | null;
  /** To read, not to ask with. */
  path: string;
  branch: string | null;
  head: string | null;
}
export interface Branch {
  name: string;
  /** The remote that has it, when there is none of its name here. */
  remote: string | null;
  /** When its newest commit was made. */
  at: string;
}
export interface Branches {
  trees: Worktree[];
  /** The newest first. */
  branches: Branch[];
}

export interface FileEntry {
  name: string;
  path: string;
  /** `other`: a link out of the folder, or no plain file. It does not open. */
  kind: 'folder' | 'file' | 'other';
}
export type FileRead = { text: string; stamp: string } | { picture: string } | { binary: true; stamp: string } | { tooLarge: true; stamp: string };
/** `now`: what the file holds instead; null when it is no text, or gone. `stamp`: of that; null when it is gone. */
export type FileWritten = { ok: true; stamp: string } | { ok: false; now: string | null; stamp: string | null };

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
  /** Its newest commit. */
  head: string;
}
/** How a chat's work gets into main: a pull request on GitHub, a merge here, or by the owner's own hand. */
export type Delivery = 'pr' | 'merge' | 'none';

/** One run of a task's agent. */
export interface AgentRun {
  task: number;
  /** The feed's name. */
  name: string;
  title: string;
  project: string;
  step: string;
  profile: string;
  model: string | null;
  started_at: string;
  ended_at: string | null;
  /** `ok`, `failed`, `stopped` or `limit`; null while it goes on, or when it ended without a word. */
  outcome: string | null;
  running: boolean;
}

export interface RunnerView {
  /** `old`: a runner from before this app runs, and has no line to it. */
  link: 'up' | 'down' | 'old';
  status: RunnerStatus | null;
  chats: Chat[];
  /** Tasks the owner stopped. */
  stopped: number[];
  /** Of those, the ones whose work was in a folder that is gone. */
  lost: number[];
  /** The projects this Mac has the code of. */
  projects: string[];
  /** The ones it should have by its settings, and their folder is not there. */
  missing: string[];
  /** The ones that are being cloned. */
  cloning: string[];
  accounts: string[];
  /** The account a chat or a task gets when none is chosen. */
  usual_account: string;
}

/** Why a project is not on this Mac. */
export interface Away {
  /** `gone`: its folder is not there. `removed`: it was taken out of the settings, and its folder is there. `elsewhere`: it was never here, as far as is known. */
  why: 'gone' | 'removed' | 'elsewhere';
  /** Where its folder was or is, or where it would go. */
  path: string;
  /** Its repository on GitHub, as noted when it was here. */
  github: string | null;
}

/** What deleting a project takes with it. */
export interface Deletion {
  tasks: number;
  unfinished: number;
  chats: number;
  /** Agents' copies of its code: they go to the Trash. */
  copies: boolean;
  /** What is in the way. */
  problem: string | null;
}

/** `other`: the folder is of another repository than the project was, and the owner is asked first. */
export type Located = { project: string; renamed: boolean } | { other: { folder: string | null; project: string }; folder: string };

export interface Setup {
  account?: string;
  model?: string | null;
  effort?: string | null;
}

/** A command that is not saved: Claude's, or one that the owner typed. */
export interface Suggested {
  command: string;
  address: string | null;
  /** What starts, in Claude's words; empty for the owner's own. */
  summary: string;
  /** What it makes on this Mac that stays. */
  creates: string[];
  /** What the owner should look at first, each a sentence. */
  marks: string[];
  /** It uses a database on this Mac, which every copy of the project then shares. */
  sharesDatabase: boolean;
}

/** The app of a place: how it starts, and what it shows. */
export interface PreviewState {
  /** `none`: the project has no command for it. `reading`: Claude looks how it starts. `found`: a command waits for Start. */
  state: 'none' | 'reading' | 'found' | 'off' | 'starting' | 'running' | 'ended';
  command: string | null;
  /** The page it is waited for; null for the first address that the command prints. */
  address: string | null;
  /** Where it is shown now. */
  url: string | null;
  /** The end of what the command printed. */
  output: string;
  /** What is wrong, or why there is nothing to start. */
  said: string | null;
  /** The command, while it is not saved. */
  suggested: Suggested | null;
  /** The project has a command that is saved. */
  saved: boolean;
  /** What leads to a database that is not on this Mac, without the owner's word yet. */
  elsewhere: Elsewhere[];
  /** Another preview that has its port, in a sentence. */
  inTheWay: string | null;
  /** The error that its page answers with. */
  status: number | null;
  /** Its page answered without an error since it was started. */
  answered: boolean;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What the page can ask for. Each is a call by its name; there is no way to ask for anything else. */
export interface DeskCalls {
  about(): { server: string; home: string; version: string; canCommand: boolean };
  /** In the browser. */
  openLink(url: string): void;
  signIn(): void;
  signOut(): void;
  /** The number on the Dock icon. */
  badge(count: number): void;
  /** Hides the window. Everything goes on, and what is typed stays. */
  closeWindow(): void;
  /** Something typed is not saved: quitting asks first. */
  unsaved(names: string[]): void;
  /** Bytes free on this Mac's disk. */
  freeSpace(): number;

  runner(): RunnerView;
  sync(): void;
  stopRun(task: number): void;
  startRun(task: number): void;
  runs(): AgentRun[];
  runFeed(task: number, name: string, after: number): FeedEntry[];

  chat(id: number): ChatView;
  createChat(o: Setup & { project: string; text: string; images: Image[] }): Chat;
  sendMessage(id: number, o: Setup & { text: string; images: Image[]; now?: boolean }): Chat;
  /** Stops the agent. Gives back what it had not read. */
  haltChat(id: number): { text: string; images: Image[] } | null;
  answerChat(id: number, o: { question: string; allow: boolean; message?: string; answers?: Record<string, string> }): void;
  undoChat(id: number, n: number): void;
  /** How many files each of these chats changed and did not keep. */
  drafts(ids: number[]): Record<number, number>;
  keepChanges(id: number, paths: string[] | null): void;
  discardChanges(id: number, paths: string[] | null): void;
  /** Writes down in the chat that the owner marked these tasks done on its card. Plan desk knows it already. */
  tasksMarkedDone(id: number, tasks: number[]): void;
  closeChat(id: number): void;
  /** A picture in a chat, as a data address. */
  chatImage(id: number, name: string): string;

  settings(): Settings;
  changeSettings(patch: Record<string, unknown>): Settings;
  startsAtLogin(): boolean;
  setStartsAtLogin(on: boolean): string;
  /** The runner's own sign-in, in the browser. */
  signInRunner(): string;
  /** Asks for a folder. Null when none was chosen. */
  addRepository(): string | null;
  removeRepository(project: string): string;
  /** Where a new project's folder goes. */
  projectsFolder(): string;
  chooseFolder(): string | null;
  suggestNames(description: string): string[];
  newProject(o: { folder: string; name: string; description: string }): string;

  /** Null when it is on this Mac. */
  away(project: string): Away | null;
  /** Who is signed in to GitHub with `gh`; with `repositories` all there are, with `find` those that are called so. `here`: the projects of this Mac by their repository, in small letters. */
  gitHub(o: { repositories?: boolean; find?: string }): { account: Account; repositories?: Repository[]; here: Record<string, string> };
  /** Gives the project's name. `project`: one that Plan desk has already. Without `folder` it goes where it was, or beside the others. */
  cloneProject(o: { repository: string; project: string | null; folder: string | null; name: string | null }): string;
  cancelClone(project: string): void;
  /** Without `folder` it asks for one. Null when none was chosen. */
  locateProject(project: string, folder: string | null, anyway?: boolean): Located | null;
  deletion(project: string): Deletion;
  /** `tasks`: how many the owner was told of. Gives what to say of it. */
  deleteProject(project: string, tasks: number): string;
  publishLook(project: string): PublishLook;
  /** `branch` and `head`: as `publishLook` said them. */
  publish(project: string, o: { owner: string; branch: string; head: string }): { name: string; url: string };

  /** Where the code of a place is: the project's own folder when it has no copy yet. */
  folder(place: Place): ({ place: Place; path: string } & Where) | null;
  /** The repository's worktrees and branches; null without git. */
  branches(place: Place): Branches | null;
  /** The project's own folder goes to this branch, with what is not committed. `remote`: one that only that remote has. */
  switchBranch(place: Place, to: { name: string; remote: string | null }): void;
  /** From now on `files` events tell of this place; null for none. */
  watch(place: Place | null): void;
  list(place: Place, dir: string): FileEntry[];
  read(place: Place, path: string): FileRead;
  write(place: Place, path: string, text: string, stamp: string | null): FileWritten;
  rename(place: Place, from: string, to: string): void;
  /** To the Trash. */
  trash(place: Place, path: string): void;
  showInFinder(place: Place, path: string): void;
  allFiles(place: Place): string[];
  /** A newer search ends the one before, which then gives null. */
  search(place: Place, words: string, options: SearchOptions): Found | null;

  changes(place: Place): GitView | null;
  pair(place: Place, path: string): Pair;
  delivery(place: Place): Delivery;
  pullRequest(place: Place): PullRequest | null;
  openPullRequest(place: Place, o: { title: string; body: string }): PullRequest;
  mergeIntoMain(place: Place, title: string): void;

  terminals(place: Place): number[];
  openTerminal(place: Place, columns: number, rows: number): number;
  /** What it printed so far. */
  terminalOutput(id: number): string;
  typeTerminal(id: number, text: string): void;
  sizeTerminal(id: number, columns: number, rows: number): void;
  closeTerminal(id: number): void;

  preview(place: Place): PreviewState;
  /** Claude reads the project, and suggests a command. After a start that failed it is told of that. */
  setUpPreview(place: Place): void;
  /** Another command to start, by the owner. It is saved when its page is there. */
  changePreview(place: Place, o: { command: string; address: string | null }): void;
  /** `command`: the one that is shown; another one is not started. `anyway`: the ids of `elsewhere` that the owner saw. `instead`: ends the preview that has the port. */
  startPreview(place: Place, o: { command: string; anyway?: string[]; instead?: boolean }): void;
  /** Saves the command although its page answers with an error. */
  keepPreview(place: Place): void;
  /** Back to the saved command, or to none. */
  dropPreview(place: Place): void;
  /** Ends the app, or Claude's reading. */
  stopPreview(place: Place): void;
  /** Puts the page of a place there in the window; null takes it away. */
  showPreview(place: Place, at: Rect | null): void;
  reloadPreview(place: Place): void;
  goPreview(place: Place, address: string): void;
  previewPicture(place: Place): Image;
}

export const CALLS = [
  ...(['about', 'openLink', 'signIn', 'signOut', 'badge', 'closeWindow', 'unsaved', 'freeSpace'] as const),
  ...(['runner', 'sync', 'stopRun', 'startRun', 'runs', 'runFeed'] as const),
  ...(['chat', 'createChat', 'sendMessage', 'haltChat', 'answerChat', 'undoChat', 'drafts', 'keepChanges', 'discardChanges', 'tasksMarkedDone', 'closeChat', 'chatImage'] as const),
  ...(['settings', 'changeSettings', 'startsAtLogin', 'setStartsAtLogin', 'signInRunner', 'addRepository', 'removeRepository', 'projectsFolder', 'chooseFolder', 'suggestNames', 'newProject'] as const),
  ...(['away', 'gitHub', 'cloneProject', 'cancelClone', 'locateProject', 'deletion', 'deleteProject', 'publishLook', 'publish'] as const),
  ...(['folder', 'branches', 'switchBranch', 'watch', 'list', 'read', 'write', 'rename', 'trash', 'showInFinder', 'allFiles', 'search'] as const),
  ...(['changes', 'pair', 'delivery', 'pullRequest', 'openPullRequest', 'mergeIntoMain'] as const),
  ...(['terminals', 'openTerminal', 'terminalOutput', 'typeTerminal', 'sizeTerminal', 'closeTerminal'] as const),
  ...(['preview', 'setUpPreview', 'changePreview', 'startPreview', 'keepPreview', 'dropPreview', 'stopPreview', 'showPreview', 'reloadPreview', 'goPreview', 'previewPicture'] as const),
] satisfies (keyof DeskCalls)[];

/** Fails to compile when a call is left out of the list above. */
type Missing = Exclude<keyof DeskCalls, (typeof CALLS)[number]>;
export const complete: [Missing] extends [never] ? true : Missing = true;

/** What the window's menu asks the page for. */
export type MenuAction = 'new-chat' | 'new-task' | 'quick-open' | 'search' | 'save' | 'close-tab' | 'reload-preview' | 'wide' | 'changes' | 'files' | 'terminal' | 'preview' | 'branches' | 'settings' | 'runs' | 'new-project';

/** What the main process tells the page. */
export type DeskEvent =
  | LocalEvent
  | { type: 'link'; link: RunnerView['link'] }
  | { type: 'files'; place: Place }
  | { type: 'terminal'; id: number; text: string }
  | { type: 'terminal-end'; id: number }
  | { type: 'preview'; place: Place; preview: PreviewState }
  | { type: 'signed-out' }
  | { type: 'signed-in' }
  | { type: 'menu'; action: MenuAction }
  /** Show this: an address of the page's own (`#/c/3`). */
  | { type: 'go'; to: string };

/** `window.desk`, as the page sees it. */
export type Desk = { [K in keyof DeskCalls]: (...args: Parameters<DeskCalls[K]>) => Promise<ReturnType<DeskCalls[K]>> } & {
  on(listener: (event: DeskEvent) => void): () => void;
};
