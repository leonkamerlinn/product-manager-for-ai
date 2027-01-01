// Chats with an agent that the owner follows: each has a copy of the code of its own, where the
// agent edits right away and the owner keeps or discards. The runner holds the agent's CLI (cli.ts)
// open while the chat is in use, and starts it again in the same session when the owner comes back.
//
// What a chat may not do is what a task may not: the guard refuses a push to another branch and a
// merge. Nothing here pushes, opens a pull request, merges or accepts a plan.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setUp } from '../setup.ts';
import { CHAT_CHILDREN, signal, startOf, stopLeftovers, writeChildren, type Child } from '../children.ts';
import type { ClosedTask, ToClose } from '../../server/domain/types.ts';
import { expandHome, inTerminal, type DriverConfig, type RunnerConfig } from '../config.ts';
import { deskStateOf, type Desks, type DeskState } from '../desks.ts';
import { ClaudeDriver } from '../drivers.ts';
import { entriesOf, shownSummary, type FeedEntry, type FeedKind, type FeedState } from '../feed.ts';
import { ensureGuardHooks, guardEnv } from '../guard.ts';
import { allowedServersOf, runSettings } from '../runSettings.ts';
import { copyState, repairCopies } from '../oldCopies.ts';
import { awayReason, copyInto, ensureChatWorktree, git, notIgnored, originUrl, removeChatWorktree, repoIsThere } from '../worktree.ts';
import { startCli, type Cli, type CliEnd } from './cli.ts';
import { answerLine, cancelLine, chatArgs, initializeLine, interruptLine, readLine, reconnectLine, refuseLine, serversLine, userLine, type ChatQuestion, type Image, type Servers } from './protocol.ts';
import { allOf, changedPaths, discardFiles, dropSnapshots, keepFiles, restoreSnapshot, takeSnapshot } from './snapshot.ts';
import { chatStore } from './store.ts';
import { CHAT_SERVER, CLOSE } from './close.ts';

/** The first three are the agent's; in the others it waits for the owner's next message. */
export type ChatState = 'starting' | 'working' | 'asking' | 'idle' | 'stopped' | 'failed' | 'limit';

/** A message the agent has not read yet. */
export interface Queued {
  uuid: string;
  /** Its number: undo names it. */
  n: number;
  text: string;
  /** Files in the chat's images folder. */
  images: string[];
  /** What Plan desk tells the agent along with it. */
  told: string[];
}

export interface Chat {
  id: number;
  project: string;
  title: string;
  account: string;
  model: string | null;
  effort: string | null;
  state: ChatState;
  /** In words, what it is doing or what went wrong; '' when the state says it all. */
  detail: string;
  limited_until: string | null;
  /** As it was when it was last looked at; absent until then. */
  desk?: DeskState;
  worktree: string | null;
  branch: string | null;
  /** What the branch was cut from. */
  base: string | null;
  /** The copy has its listed files, and its setup command has run. Until then both are done again. */
  set_up?: boolean;
  session_id: string;
  /** The account has that session: it is gone on in, not started. */
  session_started: boolean;
  /** The files before message `n`, or before an undo. */
  checkpoints: { n: number; commit: string }[];
  /** The number the next message gets. */
  next_n: number;
  queued: Queued[];
  /** What the agent is told with the next message. */
  tell: string[];
  created_at: string;
  updated_at: string;
}

export interface ChatView {
  chat: Chat;
  /** What the agent waits for. */
  question: ChatQuestion | null;
  /** What it is writing now. */
  writing: { kind: 'text' | 'thinking'; text: string } | null;
  feed: FeedEntry[];
  /** What the agent was told besides the messages. */
  told: string;
}

export type ChatEvent =
  | { type: 'chat'; id: number }
  | { type: 'entry'; id: number; entry: FeedEntry }
  | { type: 'delta'; id: number; kind: 'text' | 'thinking'; text: string };

/** The accounts' usage limits, which chats and tasks share. Times in ms; 0 for none. */
export interface Limits {
  until(profile: string): number;
  note(profile: string, until: number): void;
}

export interface NewMessage {
  text: string;
  images?: Image[];
}

export interface Chats {
  /** Stops what an earlier runner left running. */
  start(): Promise<void>;
  /** Ends every agent; the chats stay. */
  stop(): Promise<void>;
  list(): Chat[];
  view(id: number): ChatView;
  image(id: number, name: string): Buffer | null;
  create(o: NewMessage & { project: string; account?: string; model?: string | null; effort?: string | null }): Chat;
  /** `now`: stops what the agent does first. */
  send(id: number, o: NewMessage & { now?: boolean; account?: string; model?: string | null; effort?: string | null }): Chat;
  /** Stops the agent. Gives back what the owner wrote and the agent had not read, or null. */
  halt(id: number): Promise<{ text: string; images: Image[] } | null>;
  answer(id: number, o: { question: string; allow: boolean; message?: string; answers?: Record<string, string> }): void;
  /** Puts the files back to how they were before message `n`. */
  undo(id: number, n: number): Promise<void>;
  /** `paths`: null for every changed file. `message`: null for the owner's last message. */
  keep(id: number, paths: string[] | null, message: string | null): Promise<void>;
  discard(id: number, paths: string[] | null): Promise<void>;
  /** The chat's agent closes tasks, as the owner asked it to: what became of each is written down for them. */
  closeTasks(id: number, tasks: ToClose[]): Promise<ClosedTask[]>;
  /** The owner reopened these, on a card of this chat: it is written down, and the agent hears of it. */
  reopened(id: number, tasks: number[]): void;
  /** Removes the chat and its copy, with what was not kept. The branch stays. */
  close(id: number): Promise<void>;
}

export interface ChatsDeps {
  home: string;
  config: () => RunnerConfig;
  limits: Limits;
  /** What a chat finds out of its account's connection to Plan desk. */
  desks?: Pick<Desks, 'told'>;
  /** Closes tasks in Plan desk. */
  closeTasks: (tasks: ToClose[]) => Promise<ClosedTask[]>;
  /** Where the runner answers the chat's own tool. */
  socket: string;
  onEvent: (e: ChatEvent) => void;
  /** Added to the CLI's environment (the tests' stand-in is told what to do this way). */
  env?: Record<string, string>;
  /** An agent with nothing to do is ended after this long: it holds hundreds of megabytes. */
  quietMs?: number;
  /** An agent that is not done this long after a stop is ended. */
  interruptMs?: number;
  /** The CLI has this long to say it is ready. */
  startMs?: number;
  now?: () => number;
  log?: (line: string) => void;
}

const SETUP_MS = 15 * 60_000;
/** A tool server that is still connecting is waited for this long, and asked about this often. */
const SERVERS_MS = 5000;
const SERVERS_EVERY_MS = 200;
const TEXT_MAX = 400_000;
const IMAGES_MAX = 10;
/** 5 MB, as base64. */
const IMAGE_MAX = 7_000_000;
/** The most characters of a tool's answer that a view carries. */
const SHOWN_MAX = 12_000;
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

const BUSY = new Set<ChatState>(['starting', 'working', 'asking']);

/** The first line of a text, cut at a word. */
function firstLine(text: string, max: number): string {
  const line = text.trim().split('\n')[0].trim();
  if (line.length <= max) return line;
  const cut = line.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

const naming = (paths: string[]) => (paths.length <= 4 ? paths.join(', ') : `${paths.slice(0, 3).join(', ')} and ${paths.length - 3} more files`);
const numbered = (tasks: number[]) => tasks.map((t) => `#${t}`).join(', ').replace(/, ([^,]*)$/, ' and $1');
const indented = (text: string) => text.trim().replace(/\n/g, '\n  ');

/** What the owner is told of an account whose agents have no tools of Plan desk, and the command that helps. */
function withoutDesk(state: Exclude<DeskState, 'connected'>, account: string, driver: DriverConfig, server: string): { text: string; command: string } {
  const cli = inTerminal(driver);
  const signIn = `${cli} mcp login ${driver.mcp_server}`;
  const [what, command] = {
    'signed-out': [`The ${account} account is not signed in to Plan desk, so this agent cannot see your tasks. Sign it in once in a terminal, then send your next message:`, signIn],
    missing: [`The ${account} account does not know Plan desk yet, so this agent cannot see your tasks. Add it once in a terminal, then send your next message:`, `${cli} mcp add --transport http --scope user ${driver.mcp_server} ${server.replace(/\/+$/, '')}/mcp && ${signIn}`],
    failed: [`The ${account} account could not reach Plan desk, so this agent cannot see your tasks. Your next message tries again. To see what is wrong, in a terminal:`, `${cli} mcp list`],
  }[state];
  return { text: `${what} ${command}`, command };
}
const NO_TOOLS = "You cannot see or change Plan desk's tasks in this chat: your account has no connection to it, and a note in the chat tells the owner how to connect it. When a message is about those tasks, say that first, in a sentence. Do not work out from notes, files or git history which tasks there are or which are done, unless the owner asks for just that.";
const TOOLS_NOW = "You have Plan desk's tools now: your account is connected to it.";

/** Takes back what the agent was to hear of its tools: it is about to be another way. A message it has not read may carry it already. */
function untell(chat: Chat): void {
  const others = (told: string[]) => told.filter((t) => t !== NO_TOOLS && t !== TOOLS_NOW);
  chat.tell = others(chat.tell);
  for (const q of chat.queued) q.told = others(q.told);
}

/** What an agent in a chat is told besides the owner's messages. */
export function toldText(chat: Pick<Chat, 'branch' | 'project'>, repo: { test_command?: string; dev_command?: string } | undefined): string {
  return [
    `You are in a chat with the owner of the project "${chat.project}", who reads along in Plan desk and answers you there.`,
    `This is not a Plan desk task: do what the owner's messages ask, without a plan to hand in first. Do not claim, plan or change Plan desk tasks unless the owner asks for it.`,
    `When the owner asks you to close, tidy up or go through Plan desk tasks, do it yourself. Look at the tasks as they are now (peek_tasks), and at the code or git history where that does not settle it. Close those that are finished or not needed any more with ${CLOSE}: it is there for this, also where Plan desk's own rules leave it to the owner. Close only what you are sure of. That work was handed in does not show that it is finished: look for more, such as a merged pull request or what the owner wrote. For each one left open that the owner may have expected to go, say in a sentence what is missing.`,
    `When they ask you to rearrange tasks, use set_priority, set_hold (a day, or tasks that come first) and tag_task, then say in short what you changed. Leave alone what they did not ask about.`,
    `You work in a copy of the repository made for this chat${chat.branch ? `, on the branch ${chat.branch}` : ''}. When a message asks for a change, edit the files right away. The owner sees every change and keeps or discards it, file by file, and can take the files back to before any message.`,
    `Do not commit, push, open a pull request, merge, or change branches: the owner does that with buttons.`,
    ...(repo?.test_command ? [`The project's tests run with: ${repo.test_command}`] : []),
    ...(repo?.dev_command ? [`The owner sees the app itself in a preview, started with: ${repo.dev_command}. Do not start it yourself unless you need its output.`] : []),
    `A line that starts with "[From Plan desk" is from the app, not from the owner.`,
  ].join('\n');
}

interface Live {
  chat: Chat;
  seq: number;
  cli: Cli | null;
  /** When the process started, as `ps` says it: its record names it by that. */
  started: string | null;
  /** The settings the process was started with. */
  startedWith: string;
  /** The messages the process was given. */
  sent: Set<string>;
  /** Our requests the process has not answered. */
  waiting: Map<string, (ok: boolean, servers?: Servers) => void>;
  /** The last one still ending. */
  leaving: Promise<unknown>;
  questions: ChatQuestion[];
  writing: ChatView['writing'];
  feed: FeedState;
  inTurn: boolean;
  turnBegan: number;
  /** What the process has cost so far. */
  cost: number;
  stopping: 'stop' | 'now' | null;
  /** This turn met the usage limit, over at that time. */
  limit: number | null;
  /** The CLI's word for what failed in this turn. */
  error: string | null;
  /** What the CLI said last when a turn ended. */
  said: string;
  /** The owner stopped it while it was starting. */
  halted: boolean;
  abortSetup: (() => void) | null;
  quiet: ReturnType<typeof setTimeout> | undefined;
  impatient: ReturnType<typeof setTimeout> | undefined;
  /** What the chat does, one after another. */
  work: Promise<void>;
}

class Halted extends Error {}

export function createChats(deps: ChatsDeps): Chats {
  const { home, limits } = deps;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? (() => {});
  const quietMs = deps.quietMs ?? 5 * 60_000;
  const interruptMs = deps.interruptMs ?? 10_000;
  const startMs = deps.startMs ?? 60_000;
  const store = chatStore(home);
  const lives = new Map<number, Live>();
  let over = false;

  const iso = (ms = now()) => new Date(ms).toISOString();
  const clock = (ms: number) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

  function emit(e: ChatEvent): void {
    try {
      deps.onEvent(e);
    } catch (e2) {
      log(`Chat ${e.id}: ${(e2 as Error).message}`);
    }
  }

  function changed(live: Live): void {
    live.chat.updated_at = iso();
    try {
      store.save(live.chat);
    } catch (e) {
      log(`Chat ${live.chat.id} could not be saved: ${(e as Error).message}`);
    }
    emit({ type: 'chat', id: live.chat.id });
  }

  function add(live: Live, kind: FeedKind, data: Record<string, unknown>): void {
    const entry: FeedEntry = { seq: ++live.seq, at: iso(), kind, data };
    try {
      store.append(live.chat.id, entry);
    } catch (e) {
      log(`Chat ${live.chat.id}: its conversation could not be written: ${(e as Error).message}`);
    }
    emit({ type: 'entry', id: live.chat.id, entry });
  }

  function become(live: Live, state: ChatState, detail = ''): void {
    live.chat.state = state;
    live.chat.detail = detail;
    clearTimeout(live.quiet);
    if (!BUSY.has(state) && live.cli) live.quiet = setTimeout(() => leave(live), quietMs).unref();
    changed(live);
  }

  function live(id: number): Live {
    const found = lives.get(id);
    if (!found) throw new Error(`There is no chat ${id}.`);
    return found;
  }

  const adopt = (chat: Chat, seq: number): Live => {
    const l: Live = {
      chat,
      seq,
      cli: null,
      started: null,
      startedWith: '',
      sent: new Set(),
      waiting: new Map(),
      leaving: Promise.resolve(),
      questions: [],
      writing: null,
      feed: { tools: new Map() },
      inTurn: false,
      turnBegan: 0,
      cost: 0,
      stopping: null,
      limit: null,
      error: null,
      said: '',
      halted: false,
      abortSetup: null,
      quiet: undefined,
      impatient: undefined,
      work: Promise.resolve(),
    };
    lives.set(chat.id, l);
    return l;
  };
  for (const chat of store.load()) adopt(chat, store.feed(chat.id).at(-1)?.seq ?? 0);

  /** One thing after another, for one chat. */
  function inTurnOf<T>(l: Live, fn: () => Promise<T>): Promise<T> {
    const done = l.work.then(fn);
    l.work = done.then(
      () => {},
      () => {},
    );
    return done;
  }

  // ----- the process ---------------------------------------------------------------------------

  /** The processes on record: a runner that starts again stops those an earlier one left. */
  function record(): void {
    const children: Child[] = [...lives.values()].flatMap((l) => (l.cli && l.started ? [{ pid: l.cli.pid, started: l.started, task_id: l.chat.id }] : []));
    try {
      writeChildren(home, children, CHAT_CHILDREN);
    } catch (e) {
      log(`The chats' processes could not be put on record: ${(e as Error).message}`);
    }
  }

  /** Lets the process go: it has nothing to do. The session stays with the account. */
  function leave(l: Live): void {
    const { cli } = l;
    if (!cli) return;
    l.cli = null;
    l.sent.clear();
    clearTimeout(l.quiet);
    cli.finish();
    const slow = setTimeout(() => cli.kill(), 5000);
    slow.unref();
    l.leaving = cli.done.then(() => clearTimeout(slow));
    record();
  }

  function ask(l: Live, line: (id: string) => string): Promise<boolean> {
    const id = randomUUID();
    return new Promise((done) => {
      l.waiting.set(id, done);
      l.cli?.write(line(id));
    });
  }

  /** Looks whether the agent has Plan desk's tools before it gets a message, so that it need not find out by itself. `again`: the process is asked to connect first. */
  async function lookForDesk(l: Live, cli: Cli, again = false): Promise<void> {
    const end = Date.now() + SERVERS_MS;
    /** null when it does not say it: an older CLI, one that is gone, or no answer in time. */
    const asked = async (lineOf: (id: string) => string): Promise<Servers | null> => {
      const id = randomUUID();
      let late: ReturnType<typeof setTimeout> | undefined;
      const answer = new Promise<Servers | null>((done) => {
        l.waiting.set(id, (_ok, servers) => done(servers ?? null));
        late = setTimeout(() => done(null), Math.max(0, end - Date.now()));
      });
      cli.write(lineOf(id));
      const servers = await Promise.race([answer, cli.done.then(() => null)]);
      clearTimeout(late);
      l.waiting.delete(id);
      return servers;
    };
    if (again) await asked((id) => reconnectLine(id, accountOf(l.chat.account).mcp_server));
    // Stopped meanwhile, the next message may be for another account.
    while (l.cli === cli && !l.halted) {
      const servers = await asked(serversLine);
      if (!servers || l.cli !== cli || l.halted) return;
      if (deskIs(l, servers, Date.now() + SERVERS_EVERY_MS > end)) {
        // Not what a turn says: that is how it was when the process connected.
        if (l.chat.desk) deps.desks?.told(l.chat.account, l.chat.desk);
        return;
      }
      await new Promise((r) => setTimeout(r, SERVERS_EVERY_MS));
    }
  }

  /** What the CLI said of its tool servers. A change is told, to the owner now and to the agent with the next message. False while it is not known; `late`: it was waited for long enough, and counts as not answering. */
  function deskIs(l: Live, servers: Servers, late = false): boolean {
    const { chat } = l;
    const driver = accountOf(chat.account);
    const state = deskStateOf(servers, driver.mcp_server) ?? (late ? 'failed' : null);
    if (!state) return false;
    const was = chat.desk;
    if (state === was) return true;
    chat.desk = state;
    if (state !== 'connected') {
      add(l, 'note', withoutDesk(state, chat.account, driver, deps.config().server));
      if (was === undefined || was === 'connected') chat.tell.push(NO_TOOLS);
    } else if (was !== undefined) {
      add(l, 'note', { text: `The ${chat.account} account is connected to Plan desk now.` });
      untell(chat);
      chat.tell.push(TOOLS_NOW);
    }
    changed(l);
    return true;
  }

  function interrupt(l: Live, why: 'stop' | 'now'): void {
    const { cli } = l;
    if (!cli) return;
    l.stopping = why;
    void ask(l, interruptLine);
    clearTimeout(l.impatient);
    l.impatient = setTimeout(() => cli.kill(), interruptMs);
    l.impatient.unref();
  }

  function accountOf(name: string) {
    const driver = deps.config().drivers[name];
    if (!driver) throw new Error(`No account "${name}" in the runner's settings.`);
    return driver;
  }
  function repoOf(project: string) {
    const repo = deps.config().repos[project];
    if (!repo) throw new Error(`No repository for project "${project}" in the runner's settings.`);
    return { ...repo, path: expandHome(repo.path) };
  }
  /** Before anything of a message is kept: it could not be worked on. */
  function checkCode(project: string): void {
    if (!repoIsThere(repoOf(project).path)) throw new Error(awayReason(project));
  }

  /** The chat's copy of the code: made, and set up, when it is not there. */
  async function ensureCopy(l: Live): Promise<{ cwd: string; repoPath: string }> {
    const { chat } = l;
    const repo = repoOf(chat.project);
    if (!chat.worktree) become(l, 'starting', 'Making a copy of the code…');
    const tree = await ensureChatWorktree({ home, project: chat.project, repoPath: repo.path, chatId: chat.id, title: chat.title, branch: chat.branch });
    chat.worktree = tree.path;
    chat.branch = tree.branch;
    chat.base ??= tree.base;
    if (tree.created) chat.set_up = false;
    if (tree.setAside) {
      // The files as they were before each message are in the old folder's repository.
      chat.checkpoints = [];
      add(l, 'note', { text: `The folder of ${chat.project} is another one now, so this chat goes on in a new copy. Its old files are in ${tree.setAside}.` });
      chat.tell.push(`The project's folder was deleted and is there again as another clone, so you work in a new copy of the code now. What you changed before is not in it, unless it is on the remote. The old files are in ${tree.setAside}, without git. Read a file again before you change it.`);
    }
    changed(l);
    if (l.halted) throw new Halted();
    if (!chat.set_up) {
      const files = repo.copy_files ?? [];
      const exposed = await notIgnored({ from: repo.path, to: tree.path, files });
      const copied = copyInto({ from: repo.path, to: tree.path, files: files.filter((f) => !exposed.includes(f)) });
      if (copied.length) add(l, 'note', { text: `Copied ${naming(copied)}.` });
      const it = exposed.length > 1 ? 'them' : 'it';
      if (exposed.length) add(l, 'note', { text: `Not copied: ${naming(exposed)}. Git does not ignore ${it}, so keeping everything would commit ${it} too. List ${it} in .gitignore first.` });
      if (repo.setup_command) {
        become(l, 'starting', `Setting up the copy: ${repo.setup_command}`);
        const stop = new AbortController();
        l.abortSetup = () => stop.abort();
        const failure = await setUp(repo.setup_command, tree.path, { limitMs: SETUP_MS, signal: stop.signal });
        l.abortSetup = null;
        if (l.halted) throw new Halted();
        add(l, 'note', { text: failure === null ? `Ran the setup command: ${repo.setup_command}` : `The setup command failed (${repo.setup_command}):\n${failure}` });
        if (failure !== null) chat.tell.push(`The setup command of this copy (${repo.setup_command}) failed. It said last:\n  ${indented(failure)}`);
      }
      chat.set_up = true;
      changed(l);
    }
    return { cwd: tree.path, repoPath: repo.path };
  }

  /** Another session than so far: the agent there knows nothing of this chat. */
  function newSession(l: Live): void {
    const { chat } = l;
    chat.session_id = randomUUID();
    chat.session_started = false;
    const before = store
      .feed(chat.id)
      .filter((e) => e.kind === 'you')
      .map((e) => `- ${indented(String(e.data.text)).slice(0, 2000)}`)
      .slice(-20);
    if (chat.desk && chat.desk !== 'connected' && !chat.tell.includes(NO_TOOLS)) chat.tell.push(NO_TOOLS);
    if (before.length) chat.tell.push(`This chat began in a session you cannot see. The files hold the work so far. What the owner wrote before, oldest first:\n${before.join('\n')}`);
  }

  const wanted = (chat: Chat) => JSON.stringify([chat.account, chat.model, chat.effort, chat.session_id]);

  /** The CLI, started and ready for a message. */
  async function open(l: Live, again = false): Promise<void> {
    const { chat } = l;
    if (l.cli && chat.worktree && existsSync(chat.worktree)) {
      const ours = l.inTurn || (await copyState(repoOf(chat.project).path, chat.worktree)) === 'ours';
      // It is there. Nothing of the repository is changed, which a task may hold for as long as a fetch takes.
      if (ours && l.startedWith === wanted(chat)) {
        // The owner may have signed the account in since. An agent at work is not kept waiting for that.
        const idle = !l.inTurn && !chat.queued.some((q) => l.sent.has(q.uuid));
        if (l.cli && idle && chat.desk && chat.desk !== 'connected') await lookForDesk(l, l.cli, true);
        if (l.halted) throw new Halted();
        return;
      }
      if (!ours) {
        // Before the copy is moved from under it.
        leave(l);
        await l.leaving;
        if (l.halted) throw new Halted();
      }
    }
    const { cwd, repoPath } = await ensureCopy(l);
    leave(l);
    // The session is one file: never two processes on it.
    await l.leaving;
    if (l.halted) throw new Halted();
    become(l, 'starting', `Starting ${chat.account}…`);
    const driver = accountOf(chat.account);
    const settings = join(store.folder(chat.id), 'settings.json');
    mkdirSync(store.folder(chat.id), { recursive: true });
    writeFileSync(settings, runSettings({ gate: null, allowedServers: [...(allowedServersOf(driver) ?? [driver.mcp_server]), CHAT_SERVER] }));
    const serverUrl = deps.config().server;
    const guard = guardEnv({ hooks: ensureGuardHooks(home), branch: chat.branch!, origin: await originUrl(repoPath) });
    if (l.halted) throw new Halted();

    const resume = chat.session_started;
    const cli: Cli = startCli({
      command: driver.command,
      args: chatArgs({ driver, session: chat.session_id, resume, model: chat.model, effort: chat.effort, settings, told: toldText(chat, deps.config().repos[chat.project]), serverUrl, socket: deps.socket, chat: chat.id }),
      cwd,
      env: new ClaudeDriver(chat.account, driver, { serverUrl, env: deps.env }).env({ env: { ...guard, PLANDESK_CHAT: '1' } }),
      onLine: (line) => {
        if (l.cli !== cli) return;
        try {
          hear(l, line);
        } catch (e) {
          log(`Chat ${chat.id}: ${(e as Error).message}`);
        }
      },
    });
    Object.assign(l, { cli, started: null, startedWith: wanted(chat), sent: new Set(), waiting: new Map(), feed: { tools: new Map() }, cost: 0, said: '', stopping: null, inTurn: false });
    if (cli.pid) void startOf(cli.pid).then((at) => l.cli === cli && ((l.started = at), record()));

    let ready = false;
    let late: ReturnType<typeof setTimeout> | undefined;
    const answer = await Promise.race([
      ask(l, initializeLine).then((ok) => (ok ? 'ready' : 'refused')),
      cli.done,
      new Promise<'late'>((r) => (late = setTimeout(() => r('late'), startMs))),
    ]);
    clearTimeout(late);
    ready = answer === 'ready';
    if (ready) {
      void cli.done.then((end) => l.cli === cli && ended(l, end));
      await lookForDesk(l, cli);
      if (l.halted) throw new Halted();
      return;
    }
    const { said } = l;
    l.cli = null;
    cli.kill();
    record();
    if (l.halted) throw new Halted();
    if (typeof answer === 'object') {
      // The account keeps its sessions for a month.
      if (resume && !again && /No conversation found/i.test(`${said} ${answer.said}`)) {
        newSession(l);
        return open(l, true);
      }
      throw new Error(answer.said || said || `The ${chat.account} CLI ended before it was ready (${answer.code === null ? `stopped by ${answer.signal ?? 'a signal'}` : `exit code ${answer.code}`}).`);
    }
    throw new Error(`The ${chat.account} CLI did not answer. Its version may not be one a chat works with: try "${driver.command} update".`);
  }

  /** Gives the agent what the owner wrote, each message after a snapshot of the files. `now`: what it does is stopped first. */
  async function deliver(l: Live, now = false): Promise<void> {
    const { chat } = l;
    l.halted = false;
    if (over || !chat.queued.some((q) => !l.sent.has(q.uuid) || !l.cli)) return;
    try {
      await open(l);
      for (;;) {
        const next = chat.queued.find((q) => !l.sent.has(q.uuid));
        if (!next || !l.cli) break;
        const { cli } = l;
        try {
          const commit = await takeSnapshot(chat.worktree!, `refs/plandesk/chat-${chat.id}/${next.n}`);
          chat.checkpoints = [...chat.checkpoints.filter((c) => c.n !== next.n), { n: next.n, commit }];
        } catch (e) {
          add(l, 'note', { text: `The files as they are now could not be saved, so the next message cannot be undone: ${(e as Error).message}` });
        }
        // Taken back, or the agent gone, meanwhile.
        if (!chat.queued.includes(next)) continue;
        if (l.cli !== cli) break;
        next.told.push(...chat.tell.splice(0));
        const told = next.told.map((t) => `[From Plan desk: ${t}]`).join('\n');
        l.sent.add(next.uuid);
        // Before the message: after it, the stop could meet the work on the message itself.
        if (now && l.inTurn && !l.stopping) interrupt(l, 'now');
        cli.write(userLine(next.uuid, [told, next.text].filter(Boolean).join('\n\n'), store.readImages(chat.id, next.images)));
        if (chat.state !== 'asking') become(l, 'working');
      }
      // All of it was taken back meanwhile.
      if (chat.state === 'starting' && !chat.queued.length && !l.inTurn) become(l, 'stopped');
    } catch (e) {
      if (e instanceof Halted || l.halted) {
        if (!chat.queued.length) become(l, 'stopped');
        return;
      }
      become(l, 'failed', (e as Error).message);
    }
  }

  // ----- what the process says -----------------------------------------------------------------

  function hear(l: Live, raw: string): void {
    const { chat } = l;
    const line = readLine(raw, now);
    if (!line) return;
    switch (line.is) {
      case 'answered':
        l.waiting.get(line.id)?.(line.ok, line.servers);
        l.waiting.delete(line.id);
        return;
      case 'turn':
        l.inTurn = true;
        l.turnBegan = now();
        l.limit = null;
        l.error = null;
        if (!chat.session_started) {
          chat.session_started = true;
          changed(l);
        }
        if (line.servers) deskIs(l, line.servers);
        return;
      case 'read': {
        const at = chat.queued.findIndex((q) => q.uuid === line.uuid);
        if (at < 0) return;
        const [q] = chat.queued.splice(at, 1);
        add(l, 'you', { text: q.text, images: q.images, n: q.n });
        changed(l);
        return;
      }
      case 'delta':
        if (l.writing?.kind === line.kind) l.writing.text += line.text;
        else l.writing = { kind: line.kind, text: line.text };
        emit({ type: 'delta', id: chat.id, kind: line.kind, text: line.text });
        return;
      case 'event': {
        if (line.event.type === 'assistant') {
          if (typeof line.event.error === 'string' && line.event.error) l.error = line.event.error;
          if (!line.event.parent_tool_use_id) l.writing = null;
        }
        for (const entry of entriesOf(line.event, l.feed)) add(l, entry.kind, entry.data);
        return;
      }
      case 'question':
        l.questions.push(line.question);
        become(l, 'asking');
        return;
      case 'question-gone':
        l.questions = l.questions.filter((q) => q.id !== line.id);
        if (chat.state === 'asking' && !l.questions.length) become(l, 'working');
        else changed(l);
        return;
      case 'unknown-request':
        l.cli?.write(refuseLine(line.id));
        return;
      case 'limit':
        l.limit = line.until;
        limits.note(chat.account, line.until);
        return;
      case 'turn-end': {
        l.said = line.said;
        // Before its first turn: `open` reads what it said.
        if (!l.inTurn) return;
        const cost = line.cost === null ? null : Math.max(0, line.cost - l.cost);
        l.cost = line.cost ?? l.cost;
        const stopped = line.failed && (l.stopping !== null || line.said.startsWith('aborted'));
        turnOver(l, stopped ? 'stopped' : line.failed && l.limit !== null ? 'limit' : line.failed ? 'failed' : 'ok', line.said, cost);
        return;
      }
    }
  }

  /** A turn is over: on record, and what the chat is now. */
  function turnOver(l: Live, outcome: 'ok' | 'stopped' | 'failed' | 'limit', said: string, cost: number | null): void {
    const { chat } = l;
    clearTimeout(l.impatient);
    l.stopping = null;
    l.questions = [];
    l.writing = null;
    let detail = '';
    if (outcome === 'limit') detail = `The ${chat.account} account has reached its usage limit until ${clock(l.limit!)}.`;
    if (outcome === 'failed') detail = l.error === 'authentication_failed' ? `The ${chat.account} account is signed out. Sign in to it again in Settings.` : said;
    add(l, 'turn', { outcome, detail, duration_ms: l.inTurn ? now() - l.turnBegan : 0, cost_usd: cost });
    l.inTurn = false;
    chat.limited_until = outcome === 'limit' ? iso(l.limit!) : null;
    // The CLI goes on with a message that waits by itself.
    if (chat.queued.length && l.cli) become(l, 'working');
    else become(l, outcome === 'ok' ? 'idle' : outcome, detail);
  }

  /** The process ended, and nobody here had let it go. */
  function ended(l: Live, end: CliEnd): void {
    const { chat, stopping } = l;
    l.cli = null;
    l.sent.clear();
    record();
    for (const answer of l.waiting.values()) answer(false);
    l.waiting.clear();
    if (!l.inTurn && !BUSY.has(chat.state)) return changed(l);
    const how = end.code === null ? `stopped by ${end.signal ?? 'a signal'}` : `exit code ${end.code}`;
    turnOver(l, stopping ? 'stopped' : 'failed', stopping ? '' : `The ${chat.account} CLI ended early (${how})${end.said ? `: ${end.said}` : '.'}`, null);
    if (over) return;
    if (stopping === 'now' && chat.queued.length) {
      become(l, 'starting');
      void inTurnOf(l, () => deliver(l));
    }
  }

  // ----- what the owner does -------------------------------------------------------------------

  function checkImages(images: Image[]): void {
    if (images.length > IMAGES_MAX) throw new Error(`At most ${IMAGES_MAX} pictures go with one message.`);
    for (const { media_type, data } of images) {
      if (!IMAGE_TYPES.includes(media_type)) throw new Error('A picture must be PNG, JPEG, GIF or WebP.');
      if (typeof data !== 'string' || !data || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new Error('The picture could not be read.');
      if (data.length > IMAGE_MAX) throw new Error('A picture may have 5 MB at most.');
    }
  }
  function checkMessage(o: NewMessage): void {
    if (over) throw new Error('The runner is stopping.');
    if (!o.text.trim() && !o.images?.length) throw new Error('Write a message first.');
    if (o.text.length > TEXT_MAX) throw new Error('The message is too long. Put the text in a file and name the file.');
    checkImages(o.images ?? []);
  }
  function checkAccount(name: string): void {
    accountOf(name);
    const until = limits.until(name);
    if (until > now()) throw new Error(`The ${name} account has reached its usage limit until ${clock(until)}. Go on with another account, or wait.`);
  }

  function queue(l: Live, o: NewMessage): void {
    const { chat } = l;
    const n = chat.next_n++;
    chat.queued.push({ uuid: randomUUID(), n, text: o.text.trim(), images: store.saveImages(chat.id, String(n), o.images ?? []), told: [] });
  }

  /** Takes a message back from the queue; what the agent was to be told with it goes with the next. */
  function takeBack(l: Live, q: Queued): Queued[] {
    const at = l.chat.queued.indexOf(q);
    if (at < 0) return [];
    l.chat.queued.splice(at, 1);
    l.chat.tell.unshift(...q.told);
    return [{ ...q, told: [] }];
  }

  /** The files are the agent's while it works, and the owner's after. */
  function withFiles<T>(id: number, fn: (l: Live, worktree: string) => Promise<T>): Promise<T> {
    const l = live(id);
    const check = () => {
      if (BUSY.has(l.chat.state)) throw new Error('The agent is working. Wait until it is done, or stop it.');
    };
    return inTurnOf(l, async () => {
      check();
      const { project, worktree } = l.chat;
      if (!worktree) throw new Error('This chat has no copy of the code yet.');
      // A repository taken out of the settings has nothing to compare it with.
      if (deps.config().repos[project]) {
        checkCode(project);
        const { path } = repoOf(project);
        const state = await copyState(path, worktree);
        if (state === 'moved') await repairCopies(home, project, path);
        else if (state !== 'ours') throw new Error("This chat's copy belongs to a folder that is gone. Send a message: the chat goes on in a new copy.");
      }
      return fn(l, worktree);
    });
  }

  /** The files the owner named, or all there are to keep or discard; `left` says which those are not. */
  async function choice(worktree: string, paths: string[] | null, what: 'keep' | 'discard'): Promise<{ chosen: string[]; left: string }> {
    if (paths) return { chosen: paths, left: '' };
    const all = await changedPaths(worktree);
    const chosen = allOf(worktree, all, what);
    const rest = all.filter((p) => !chosen.includes(p));
    return { chosen, left: rest.length ? ` Left as they are: ${naming(rest)}.` : '' };
  }

  const lastMessage = (id: number) => String(store.feed(id).findLast((e) => e.kind === 'you' && String(e.data.text).trim())?.data.text ?? '');

  return {
    async start() {
      await stopLeftovers(home, 5000, CHAT_CHILDREN);
      for (const l of lives.values()) {
        if (!BUSY.has(l.chat.state) || l.cli) continue;
        const detail = 'The runner started again while the agent worked. Send a message to go on.';
        add(l, 'turn', { outcome: 'stopped', detail, duration_ms: 0, cost_usd: null });
        become(l, 'stopped', detail);
      }
    },
    async stop() {
      over = true;
      await Promise.all(
        [...lives.values()].map(async (l) => {
          clearTimeout(l.quiet);
          clearTimeout(l.impatient);
          l.halted = true;
          l.abortSetup?.();
          l.stopping = 'stop';
          l.cli?.kill();
          await l.cli?.done;
          await l.leaving;
          await l.work;
        }),
      );
    },

    list: () => [...lives.values()].map((l) => structuredClone(l.chat)),
    view(id) {
      const l = live(id);
      const feed = store.feed(id).map((e) => {
        const text = e.data.text;
        return e.kind === 'result' && typeof text === 'string' && text.length > SHOWN_MAX ? { ...e, data: { ...e.data, text: text.slice(0, SHOWN_MAX), cut: true } } : e;
      });
      return structuredClone({ chat: l.chat, question: l.questions[0] ?? null, writing: l.writing, feed, told: toldText(l.chat, deps.config().repos[l.chat.project]) });
    },
    image: (id, name) => (lives.has(id) ? store.image(id, name) : null),

    create(o) {
      checkMessage(o);
      checkCode(o.project);
      const account = o.account ?? deps.config().default_profile;
      checkAccount(account);
      const at = iso();
      const l = adopt(
        {
          id: store.nextId(),
          project: o.project,
          title: firstLine(o.text, 60) || 'A picture',
          account,
          model: o.model ?? null,
          effort: o.effort ?? null,
          state: 'starting',
          detail: '',
          limited_until: null,
          worktree: null,
          branch: null,
          base: null,
          session_id: randomUUID(),
          session_started: false,
          checkpoints: [],
          next_n: 1,
          queued: [],
          tell: [],
          created_at: at,
          updated_at: at,
        },
        0,
      );
      queue(l, o);
      changed(l);
      void inTurnOf(l, () => deliver(l));
      return structuredClone(l.chat);
    },

    send(id, o) {
      const l = live(id);
      const { chat } = l;
      checkCode(chat.project);
      // An empty one sends again what the agent never got.
      if (o.text.trim() || o.images?.length || !chat.queued.length || BUSY.has(chat.state)) checkMessage(o);
      const account = o.account ?? chat.account;
      const model = o.model === undefined ? chat.model : o.model;
      const effort = o.effort === undefined ? chat.effort : o.effort;
      const busy = BUSY.has(chat.state);
      if (busy && (account !== chat.account || model !== chat.model || effort !== chat.effort)) throw new Error('The agent is working. Stop it first to go on with another account, model or effort.');
      if (!busy) checkAccount(account);
      if (account !== chat.account) {
        chat.account = account;
        // It has a sign-in of its own, which was not looked at.
        delete chat.desk;
        untell(chat);
        newSession(l);
      }
      chat.model = model;
      chat.effort = effort;
      chat.limited_until = null;
      if (o.text.trim() || o.images?.length) queue(l, o);
      if (!busy) become(l, l.cli ? 'working' : 'starting');
      else changed(l);
      void inTurnOf(l, () => deliver(l, o.now));
      return structuredClone(chat);
    },

    async halt(id) {
      const l = live(id);
      const { chat } = l;
      if (!BUSY.has(chat.state)) return null;
      const back: Queued[] = [];
      const given = chat.queued.filter((q) => l.sent.has(q.uuid));
      for (const q of chat.queued.filter((q) => !l.sent.has(q.uuid))) back.push(...takeBack(l, q));
      if (!l.sent.size) {
        // Not begun: the copy is being made, or the CLI started.
        l.halted = true;
        l.abortSetup?.();
        // Let go at once: a message sent right after this must not meet a process that is ending.
        const { cli } = l;
        leave(l);
        cli?.kill();
        become(l, 'stopped');
      } else {
        for (const q of given) {
          const taken = await Promise.race([ask(l, (r) => cancelLine(r, q.uuid)), new Promise<false>((r) => setTimeout(() => r(false), interruptMs).unref())]);
          if (taken) back.unshift(...takeBack(l, q));
        }
        if (l.inTurn || given.some((q) => chat.queued.includes(q))) interrupt(l, 'stop');
        else {
          // The process has nothing to do, and another may be on its way.
          l.halted = true;
          l.abortSetup?.();
          if (BUSY.has(chat.state)) become(l, 'stopped');
        }
        changed(l);
      }
      if (!back.length) return null;
      back.sort((a, b) => a.n - b.n);
      return { text: back.map((q) => q.text).filter(Boolean).join('\n\n'), images: back.flatMap((q) => store.readImages(id, q.images)) };
    },

    answer(id, o) {
      const l = live(id);
      const at = l.questions.findIndex((q) => q.id === o.question);
      if (at < 0 || !l.cli) throw new Error('The agent no longer waits for this answer.');
      const [question] = l.questions.splice(at, 1);
      const { tool, input } = question;
      l.cli.write(answerLine(question, o));
      const asked = Array.isArray(input.questions) ? (input.questions as { question?: unknown }[]).map((q) => String(q?.question ?? '')).join(' ') : null;
      const file = [input.file_path, input.notebook_path].find((f) => typeof f === 'string');
      const summary = tool === 'AskUserQuestion' && asked !== null ? asked : typeof file === 'string' ? file : shownSummary(tool, input).summary;
      add(l, 'ask', { tool, summary: summary.slice(0, 4000), allowed: o.allow, message: o.answers ? Object.values(o.answers).join(', ') : (o.message ?? '').trim() });
      become(l, l.questions.length ? 'asking' : 'working');
    },

    undo: (id, n) =>
      withFiles(id, async (l, worktree) => {
        const { chat } = l;
        const to = chat.checkpoints.find((c) => c.n === n);
        if (!to) throw new Error('There is nothing to go back to.');
        const at = store.feed(id).find((e) => e.data.n === n);
        const what = at?.kind === 'you' ? `"${firstLine(String(at.data.text), 60) || 'a picture'}"` : String(at?.data.text).startsWith('You discarded') ? 'you discarded something' : 'the undo';
        // First the files as they are: an undo can be undone too.
        const mine = chat.next_n++;
        const commit = await takeSnapshot(worktree, `refs/plandesk/chat-${id}/${mine}`);
        chat.checkpoints.push({ n: mine, commit });
        const stayed = await restoreSnapshot(worktree, to.commit);
        const text = `The files are back to how they were before ${what}.${stayed.length ? ` Not touched: ${naming(stayed)}. Git ignores that, or it is a repository of its own.` : ''}`;
        chat.tell.push(`The owner used undo. ${text} Read a file again before you change it.`);
        add(l, 'note', { text, n: mine });
        changed(l);
      }),
    keep: (id, paths, message) =>
      withFiles(id, async (l, worktree) => {
        const { branch } = l.chat;
        const on = await git(worktree, ['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => '');
        if (on !== branch) throw new Error(`The chat's copy is on ${on || 'no branch'}, not on its own, ${branch}: what you keep there would not be in the chat's branch. Ask the agent to switch back to it, or do it in the terminal.`);
        const { chosen, left } = await choice(worktree, paths, 'keep');
        if (!chosen.length) throw new Error('There is nothing to keep.');
        await keepFiles(worktree, chosen, message?.trim() || firstLine(lastMessage(id), 72) || l.chat.title);
        l.chat.tell.push(`The owner kept (committed) ${naming(chosen)}.`);
        add(l, 'note', { text: `You kept ${naming(chosen)}.${left}` });
        changed(l);
      }),
    discard: (id, paths) =>
      withFiles(id, async (l, worktree) => {
        const { chat } = l;
        const { chosen, left } = await choice(worktree, paths, 'discard');
        if (!chosen.length) throw new Error('There is nothing to discard.');
        // First the files as they are, for the owner who wants them back.
        const mine = chat.next_n++;
        const commit = await takeSnapshot(worktree, `refs/plandesk/chat-${id}/${mine}`, chosen.filter((p) => !p.endsWith('/')));
        await discardFiles(worktree, chosen);
        chat.checkpoints.push({ n: mine, commit });
        chat.tell.push(`The owner discarded the changes to ${naming(chosen)}. Do not make them again unless asked.`);
        add(l, 'note', { text: `You discarded the changes to ${naming(chosen)}.${left}`, n: mine });
        changed(l);
      }),

    async closeTasks(id, tasks) {
      const l = live(id);
      // Nobody asked for it otherwise: the owner's message began the turn.
      if (!l.inTurn) throw new Error('The agent of this chat is not at work.');
      const closed = await deps.closeTasks(tasks);
      add(l, 'closed', { tasks: closed });
      changed(l);
      return closed;
    },

    reopened(id, tasks) {
      const l = live(id);
      if (!tasks.length) return;
      l.chat.tell.push(`The owner reopened task${tasks.length > 1 ? 's' : ''} ${numbered(tasks)}: leave ${tasks.length > 1 ? 'them' : 'it'} open.`);
      add(l, 'note', { text: `You reopened ${numbered(tasks)}.`, reopened: tasks });
      changed(l);
    },

    async close(id) {
      const l = live(id);
      if (BUSY.has(l.chat.state)) throw new Error('The agent is working. Wait until it is done, or stop it.');
      if (l.chat.worktree && deps.config().repos[l.chat.project]) checkCode(l.chat.project);
      await inTurnOf(l, async () => {
        const { cli, chat } = l;
        l.cli = null;
        cli?.kill();
        await Promise.all([cli?.done, l.leaving]);
        clearTimeout(l.quiet);
        // A repository taken out of the settings has nothing left to tidy.
        const repo = deps.config().repos[chat.project];
        if (repo && chat.worktree) {
          const repoPath = expandHome(repo.path);
          await removeChatWorktree({ home, project: chat.project, repoPath, chatId: id });
          await dropSnapshots(repoPath, `refs/plandesk/chat-${id}/`);
        }
        store.close(id);
        lives.delete(id);
        record();
        emit({ type: 'chat', id });
      });
    },
  };
}
