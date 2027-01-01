// What stands behind each call of the bridge.
import { dialog, shell, type BrowserWindow } from 'electron';
import { execFile } from 'node:child_process';
import { existsSync, statfsSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { expandHome, type RunnerConfig } from '../../../../runner/config.ts';
import { changedPaths } from '../../../../runner/chat/snapshot.ts';
import { chatStore } from '../../../../runner/chat/store.ts';
import { readStatus, isFresh } from '../../../../runner/status.ts';
import { readPlaces } from '../../../../runner/places.ts';
import { PROJECT_NAME } from '../../../../runner/projects.ts';
import { awayReason } from '../../../../runner/worktree.ts';
import { BUSY, type Account, type Chat, type ChatView, type DeskCalls, type Place, type PublishLook, type Repository, type RunnerView, type Settings } from '../shared/bridge.ts';
import { keyOf } from '../shared/place.ts';
import type { Deletes } from './deleting.ts';
import { files } from './files.ts';
import { folderOf, placesOf, type Folder } from './folders.ts';
import { ownersGit } from './git.ts';
import type { Previews } from './preview.ts';
import type { At, Previewing } from './previewing.ts';
import { awayOf, missingOf, usualFolder, type Clones } from './projects.ts';
import { withFile, type RunnerLink } from './runner.ts';
import { runFeed, runs } from './runs.ts';
import { searcher } from './search.ts';
import type { Terminals } from './terminals.ts';
import { watchFolder } from './watchFolder.ts';

/** Every call of the bridge; most take their time. */
type Calls = { [K in keyof DeskCalls]: (...args: Parameters<DeskCalls[K]>) => ReturnType<DeskCalls[K]> | Promise<ReturnType<DeskCalls[K]>> };

/** The runner's LaunchAgent, as in runner/launchd.ts. */
const LABEL = 'com.plandesk.runner';

const NAME_RULE = 'A name has letters, digits, dots, dashes or underscores (100 at most), and starts with a letter or digit.';

/** A number that goes into an address of the runner's. */
function id(n: number): number {
  if (!Number.isInteger(n) || n <= 0) throw new Error('There is no such number.');
  return n;
}

export function makeCalls(o: {
  home: string;
  rg: string;
  version: string;
  canCommand: boolean;
  /** Throws, in words, when the config file cannot be read. */
  config: () => RunnerConfig;
  server: () => string;
  link: RunnerLink;
  shells: Terminals;
  apps: Previews;
  starts: Previewing;
  clones: Clones;
  deletes: Deletes;
  window: () => BrowserWindow | null;
  onFiles: (place: Place) => void;
  openOutside: (url: string) => void;
  signIn: () => void;
  signOut: () => Promise<void>;
  unsaved: (names: string[]) => void;
  closeWindow: () => void;
}): Calls & { endAll(project: string): Promise<void>; chatsNow(): Promise<Chat[]> } {
  const { home, link, shells, apps, starts, clones } = o;
  const git = ownersGit({});
  const find = searcher(o.rg);
  let searching: AbortController | null = null;
  let watched: { key: string; stop: () => void } | null = null;

  function folder(place: Place): Folder {
    const found = folderOf(home, o.config(), place);
    if (!found) throw new Error(`The runner on this Mac does not serve ${place.project}.`);
    if (!existsSync(found.path)) throw new Error(awayReason(place.project));
    return found;
  }
  const here = (place: Place) => files(folder(place).path);
  /** The place whose folder it really is: a chat without a copy shares the project's own. */
  const key = (place: Place) => keyOf(folder(place).place);
  const at = (place: Place): At => {
    const found = folder(place);
    return { key: keyOf(found.place), place: found.place, folder: found.path };
  };
  /** What runs in a copy goes before the copy does, or with it. */
  async function endIn(key: string): Promise<void> {
    for (const t of shells.of(key)) shells.close(t);
    if (watched?.key === key) {
      watched.stop();
      watched = null;
    }
    await starts.end(key);
  }
  /** Whatever the owner has open in the project, in its copies and in its other worktrees. */
  async function endAll(project: string): Promise<void> {
    const open = new Set([...shells.keys(), ...starts.keys(), ...(watched ? [watched.key] : [])]);
    await Promise.all([...open].filter((key) => key.startsWith(`${project}/`)).map(endIn));
  }
  const last = (lines: string[]) => lines.at(-1) ?? 'Done.';
  const first = (lines: string[]) => lines[0] ?? 'Done.';
  /** A command whose last line is its answer, as JSON. */
  const asked = async <T>(args: string[]) => JSON.parse(last(await link.command(args))) as T;

  /** The chats while the runner does not answer: their code is on this Mac all the same, and no agent works. */
  const chatsAsLeft = (): Chat[] => chatStore(home).load().map((c) => (BUSY.includes(c.state) ? { ...c, state: 'stopped' } : c));

  const chatsNow = async (): Promise<Chat[]> => (link.state() === 'up' ? (await link.call<{ chats: Chat[] }>('GET', '/state')).chats : chatsAsLeft());

  async function chooseFolder(title: string, message: string, button: string): Promise<string | null> {
    const options = { title, message, buttonLabel: button, properties: ['openDirectory' as const, 'createDirectory' as const] };
    const win = o.window();
    const { canceled, filePaths } = await (win?.isVisible() ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options));
    return canceled ? null : (filePaths[0] ?? null);
  }

  return {
    endAll,
    chatsNow,
    about: () => ({ server: o.server(), home, version: o.version, canCommand: o.canCommand }),
    openLink: o.openOutside,
    signIn: o.signIn,
    signOut: o.signOut,
    badge: async (count) => {
      const { app } = await import('electron');
      app.dock?.setBadge(count > 0 ? String(count) : '');
    },
    unsaved: o.unsaved,
    closeWindow: o.closeWindow,
    freeSpace: () => {
      const disk = statfsSync(existsSync(home) ? home : homedir());
      return disk.bavail * disk.bsize;
    },

    async runner(): Promise<RunnerView> {
      // A task's copy is removed by the runner, without a word to this app.
      for (const gone of new Set([...shells.gone(), ...starts.gone()])) void endIn(gone);
      const state = link.state();
      const config = o.config();
      const missing = missingOf(config);
      const ours = { projects: Object.keys(config.repos).filter((p) => !missing.includes(p)), missing, cloning: clones.now(), accounts: Object.keys(config.drivers), usual_account: config.default_profile };
      if (state === 'up') {
        // One from before this app knows of no lost work.
        const { runner, chats, stopped, lost = [] } = await link.call<{ runner: RunnerView['status']; chats: Chat[]; stopped: number[]; lost?: number[] }>('GET', '/state');
        return { link: 'up', status: runner, chats, stopped, lost, ...ours };
      }
      const status = readStatus(home);
      return { link: state, status: isFresh(status, Date.now()) ? status : null, chats: chatsAsLeft(), stopped: [], lost: [], ...ours };
    },
    sync: () => void link.call('POST', '/sync').catch(() => {}),
    stopRun: (task) => link.call('POST', `/runs/${id(task)}/stop`),
    startRun: (task) => link.call('POST', `/runs/${id(task)}/start`),
    runs: () => runs(home, new Set(readStatus(home)?.running.map((r) => r.task_id) ?? [])),
    runFeed: (task, name, after) => runFeed(home, task, name, after),

    chat: (n) => link.call<ChatView>('GET', `/chats/${id(n)}`),
    createChat: (what) => link.call<Chat>('POST', '/chats', what),
    sendMessage: (n, what) => link.call<Chat>('POST', `/chats/${id(n)}/messages`, what),
    haltChat: async (n) => (await link.call<{ back: ReturnType<DeskCalls['haltChat']> }>('POST', `/chats/${id(n)}/stop`)).back,
    answerChat: (n, what) => link.call('POST', `/chats/${id(n)}/answer`, what),
    undoChat: (n, message) => link.call('POST', `/chats/${id(n)}/undo`, { n: message }),
    async drafts(ids) {
      const found: Record<number, number> = {};
      const { chats } = await link.call<{ chats: Chat[] }>('GET', '/state');
      for (const chat of chats) {
        if (!ids.includes(chat.id) || !chat.worktree) continue;
        found[chat.id] = await changedPaths(folder({ project: chat.project, chat: chat.id }).path).then((p) => p.length, () => 0);
      }
      return found;
    },
    keepChanges: (n, paths) => link.call('POST', `/chats/${id(n)}/keep`, { paths }),
    discardChanges: (n, paths) => link.call('POST', `/chats/${id(n)}/discard`, { paths }),
    tasksReopened: (n, tasks) => link.call('POST', `/chats/${id(n)}/reopened`, { tasks }),
    async closeChat(n) {
      const chat = (await link.call<ChatView>('GET', `/chats/${id(n)}`)).chat;
      // The runner refuses this too, but by then the owner's terminals would be closed.
      if (BUSY.includes(chat.state)) throw new Error('The agent is working. Wait until it is done, or stop it.');
      await endIn(keyOf({ project: chat.project, chat: n }));
      await link.call('POST', `/chats/${n}/close`);
    },
    async chatImage(n, name) {
      if (!/^[A-Za-z0-9.-]+$/.test(name)) throw new Error('There is no such picture.');
      const { type, data } = await link.bytes(`/chats/${id(n)}/images/${name}`);
      return `data:${type};base64,${data.toString('base64')}`;
    },

    settings: () => link.call<Settings>('GET', '/settings').catch(async (e: Error) => {
      // Without the runner the settings are still there to read and to put right.
      if (!o.canCommand) throw e;
      return JSON.parse((await link.command(['config'])).join('\n')) as Settings;
    }),
    async changeSettings(patch) {
      if (link.state() === 'up') return link.call<Settings>('PATCH', '/settings', patch);
      await link.command(['set', '--json', JSON.stringify(patch)]);
      return JSON.parse((await link.command(['config'])).join('\n')) as Settings;
    },
    startsAtLogin: () => new Promise((done) => execFile('/bin/launchctl', ['print', `gui/${userInfo().uid}/${LABEL}`], (error) => done(!error))),
    setStartsAtLogin: async (on) => {
      await link.command([on ? 'install' : 'uninstall']);
      return on ? 'The runner starts at login, and runs now.' : 'The runner no longer starts at login.';
    },
    signInRunner: async () => last(await link.command(['login'])),
    async addRepository() {
      const path = await chooseFolder('Add repository', 'Choose a git repository. The runner then does the tasks of its Plan desk project on this Mac.', 'Add');
      return path === null ? null : first(await link.command(['add', path]));
    },
    removeRepository: async (project) => {
      if (!Object.hasOwn(o.config().repos, project)) throw new Error(`The runner does not serve ${project}.`);
      const said = first(await link.command(['remove', project]));
      // Nothing leads to it from here any more.
      await endAll(project);
      return said;
    },
    projectsFolder: () => usualFolder(o.config()),
    async chooseFolder() {
      const path = await chooseFolder('Where the project goes', 'Choose the folder that the new project’s folder goes in.', 'Choose');
      // A folder that is a project itself has the new one beside it, not inside.
      return path && existsSync(join(path, '.git')) ? dirname(path) : path;
    },
    suggestNames: (description) =>
      withFile(description, async (file) => {
        const said = (await link.command(['names', '--description', file])).reverse().find((l) => l.startsWith('{'));
        const names = said ? (JSON.parse(said) as { names: string[] }).names : [];
        if (!names.length) throw new Error('Claude suggested no names. Try again, or type one.');
        return names;
      }),
    async newProject({ folder: parent, name, description }) {
      if (!PROJECT_NAME.test(name) || basename(name) !== name) throw new Error(NAME_RULE);
      const path = join(expandHome(parent), name);
      if (!description.trim()) return first(await link.command(['new', path]));
      return withFile(description, async (file) => first(await link.command(['new', path, '--description', file])));
    },

    away: (project) => awayOf(home, o.config(), project),
    async gitHub({ repositories, find }) {
      const said = await asked<{ account: Account; repositories?: Repository[] }>(['github', ...(find !== undefined ? ['--find', find] : repositories ? ['--repositories'] : [])]);
      const { repos } = o.config();
      return { ...said, here: Object.fromEntries(Object.entries(readPlaces(home)).flatMap(([project, p]) => (p.github && Object.hasOwn(repos, project) ? [[p.github.toLowerCase(), project]] : []))) };
    },
    async cloneProject({ repository, project, folder: parent, name }) {
      const config = o.config();
      if (project !== null) {
        const away = awayOf(home, config, project);
        if (!away) throw new Error(`${project} is on this Mac already.`);
        return clones.start({ repository, project, target: parent === null ? away.path : join(expandHome(parent), basename(away.path)) });
      }
      const called = name ?? basename(repository);
      if (!PROJECT_NAME.test(called) || basename(called) !== called) throw new Error(NAME_RULE);
      return clones.start({ repository, project, target: join(expandHome(parent ?? usualFolder(config)), called) });
    },
    cancelClone: (project) => clones.stop(project),
    async locateProject(project, at, anyway) {
      const path = at ?? (await chooseFolder(`The folder of ${project}`, `Choose the folder that ${project} is in now.`, 'Choose'));
      if (path === null) return null;
      const said = await asked<{ project: string; path: string } | { other: { folder: string | null; project: string } }>(['locate', project, path, ...(anyway ? ['--anyway'] : [])]);
      return 'other' in said ? { ...said, folder: path } : { project, renamed: basename(said.path) !== project };
    },
    deletion: (project) => o.deletes.look(project),
    async deleteProject(project, tasks) {
      const said = await o.deletes.delete(project, tasks);
      await endAll(project);
      return said;
    },
    publishLook: (project) => asked<PublishLook>(['publish', project, '--look']),
    publish: (project, { owner, branch, head }) => asked(['publish', project, '--owner', owner, '--branch', branch, '--head', head]),

    async folder(place) {
      const found = folderOf(home, o.config(), place);
      if (!found || !existsSync(found.path)) return null;
      return { place: found.place, path: found.path, ...(await git.where(found)) };
    },
    async branches(place) {
      const found = await git.branches(folder(place), placesOf(home, o.config(), place.project));
      const shown = (path: string) => (path.startsWith(`${homedir()}/`) ? `~${path.slice(homedir().length)}` : path);
      return found && { ...found, trees: found.trees.map((t) => ({ ...t, path: shown(t.path) })) };
    },
    async switchBranch(place, to) {
      const at = folder(place);
      // Said here too: what is watched may be another folder, or see no file change.
      await git.switchBranch(at, to).finally(() => o.onFiles(at.place));
    },
    watch(place) {
      const next = place ? key(place) : null;
      if (next === (watched?.key ?? null)) return;
      watched?.stop();
      watched = null;
      if (place && next) {
        const at = folder(place);
        watched = { key: next, stop: watchFolder(at.path, () => o.onFiles(at.place)) };
      }
    },
    list: (place, dir) => here(place).list(dir),
    read: (place, path) => here(place).read(path),
    write: (place, path, text, stamp) => here(place).write(path, text, stamp),
    rename: (place, from, to) => here(place).rename(from, to),
    trash: (place, path) => shell.trashItem(here(place).itself(path)),
    showInFinder: (place, path) => shell.showItemInFolder(path ? here(place).itself(path) : folder(place).path),
    allFiles: (place) => find.files(folder(place).path),
    async search(place, words, options) {
      searching?.abort();
      const mine = (searching = new AbortController());
      try {
        return await find.search(folder(place).path, words, options, mine.signal);
      } catch (e) {
        if (mine.signal.aborted) return null;
        throw e;
      }
    },

    changes: (place) => git.changes(folder(place)),
    pair: (place, path) => git.pair(folder(place), path),
    delivery: (place) => git.delivery(folder(place)),
    pullRequest: (place) => git.pullRequestOf(folder(place)),
    openPullRequest: (place, what) => git.openPullRequest(folder(place), what),
    mergeIntoMain: (place, title) => git.mergeIntoMain(folder(place), title),

    terminals: (place) => shells.of(key(place)),
    openTerminal: (place, columns, rows) => shells.open(key(place), folder(place).path, columns, rows),
    terminalOutput: (n) => shells.output(n),
    typeTerminal: (n, text) => shells.type(n, text),
    sizeTerminal: (n, columns, rows) => shells.size(n, columns, rows),
    closeTerminal: (n) => shells.close(n),

    preview: (place) => starts.state(at(place)),
    setUpPreview: (place) => starts.setUp(at(place)),
    changePreview: (place, what) => starts.change(at(place), what),
    startPreview: (place, what) => starts.start(at(place), what),
    keepPreview: (place) => starts.keep(at(place)),
    dropPreview: (place) => starts.drop(at(place)),
    stopPreview: (place) => starts.stop(key(place)),
    showPreview: (place, rect) => apps.show(key(place), rect),
    reloadPreview: (place) => apps.reload(key(place)),
    goPreview: (place, address) => apps.go(key(place), address),
    previewPicture: (place) => apps.picture(key(place)),
  };
}
