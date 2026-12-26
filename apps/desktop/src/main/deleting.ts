// Deletes a project from Plan desk: in the runner's settings, on the server, and what is left of it
// on this Mac. The order is what makes it safe. First it only looks. Then the project goes out of
// the settings, because the server deletes none that a runner serves, and with a refusal it comes
// back as it was. What cannot come back, the chats and the copies, goes last, and the copies only
// to the Trash. A note of where it is (`deleting.json` in the runner's home) outlives a crash.
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { expandHome, loadConfig, saveConfig, type RepoConfig } from '../../../../runner/config.ts';
import { forgetPlace, readPlaces } from '../../../../runner/places.ts';
import { withRepo } from '../../../../runner/settings.ts';
import { copiesOf, repoIsThere } from '../../../../runner/worktree.ts';
import { BUSY, type Chat, type Deletion } from '../shared/bridge.ts';
import type { PlanDeskServer } from './server.ts';

export interface Ways {
  /** The runner's folder. */
  home: string;
  /** This Mac, as the runner calls it at Plan desk; null when that is not known. */
  host: () => string | null;
  /** The task of the project that an agent works on now. */
  running: (project: string) => number | null;
  server: PlanDeskServer;
  /** Out of the runner's settings. */
  takeOut: (project: string) => Promise<void>;
  chats: () => Promise<Chat[]>;
  closeChat: (id: number) => Promise<void>;
  /** To the Trash: a folder with copies of the project. */
  trash: (path: string, project: string) => Promise<void>;
  waitMs?: number;
  everyMs?: number;
}

export interface Deletes {
  look(project: string): Promise<Deletion>;
  /** `tasks`: how many the owner was told of. */
  delete(project: string, tasks: number): Promise<string>;
  /** Puts back or finishes what an earlier start of the app did not get done. */
  finish(): Promise<void>;
}

interface Noted {
  name: string;
  /** Its place in the settings, and what they said; null when it was not in them. */
  at: number;
  repo: RepoConfig | null;
  tasks: number;
  /** `server`: it may still be there. `clean`: it is gone there, and the rest on this Mac goes too. */
  step: 'server' | 'clean';
}

/** The server hears of a change of the settings within seconds, and of a runner that ended within a minute and a half. */
const WAIT_MS = 100_000;

export function deleter(ways: Ways): Deletes {
  const { home, server } = ways;
  const file = join(home, 'deleting.json');

  const notes = (): Noted[] => {
    try {
      const all: unknown = JSON.parse(readFileSync(file, 'utf8'));
      return Array.isArray(all) ? all.filter((n: Partial<Noted> | null) => typeof n?.name === 'string' && (n.step === 'server' || n.step === 'clean')) : [];
    } catch {
      return [];
    }
  };
  /** Notes where the delete of a project is; null when there is nothing more to do. */
  const note = (project: string, now: Noted | null) => {
    const all = [...notes().filter((n) => n.name !== project), ...(now ? [now] : [])];
    if (!all.length) return rmSync(file, { force: true });
    writeFileSync(`${file}.new`, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 });
    renameSync(`${file}.new`, file);
  };

  const isServed = (project: string) => Object.hasOwn(loadConfig(home).repos, project);
  const putBack = ({ name, repo, at }: Noted) => {
    if (repo && !isServed(name)) saveConfig(home, withRepo(loadConfig(home), name, repo, at));
  };

  /**
   * Folders with copies of the project: the one in use, and those that were set aside, a day each.
   * None when another project has the same folder: a name is made fit for the disk, and there
   * `my app` and `my_app` are one, and on a Mac `Shop` and `shop`.
   */
  const copies = (project: string, chats: Chat[]): string[] => {
    const own = copiesOf(home, project);
    const others = new Set([...Object.keys(loadConfig(home).repos), ...Object.keys(readPlaces(home)), ...chats.map((c) => c.project)]);
    others.delete(project);
    if ([...others].some((name) => copiesOf(home, name).toLowerCase() === own.toLowerCase())) return [];
    const aside = join(home, 'set-aside');
    const name = basename(own);
    const days = existsSync(aside) ? readdirSync(aside).filter((n) => n.startsWith(`${name}-`) && /^\d{4}-\d{2}-\d{2}$/.test(n.slice(name.length + 1))) : [];
    return [own, ...days.sort().map((n) => join(aside, n))].filter((path) => existsSync(path));
  };
  const elsewhere = (project: string, host: string) => `The runner on ${host} works on ${project} too. Remove the project there first.`;

  /** Changes nothing. */
  async function look(project: string): Promise<Deletion & { exists: boolean }> {
    const [there, all] = await Promise.all([server.look(project).catch((e: Error) => e), ways.chats()]);
    const chats = all.filter((c) => c.project === project);
    const here = { chats: chats.length, copies: copies(project, all).length > 0 };
    // It came back while the question was open: a disk that was plugged in.
    const own = loadConfig(home).repos[project];
    if (own && repoIsThere(expandHome(own.path))) return { exists: true, tasks: 0, unfinished: 0, ...here, problem: `The folder of ${project} is on this Mac. Only a project whose folder is gone is deleted here.` };
    if (there instanceof Error) return { exists: true, tasks: 0, unfinished: 0, ...here, problem: there.message };
    const task = ways.running(project);
    const problem =
      there.served_by && there.served_by !== ways.host()
        ? elsewhere(project, there.served_by)
        : task !== null
          ? `An agent works on task #${task} now. Wait until it is done, or stop it.`
          : chats.some((c) => BUSY.includes(c.state))
            ? 'An agent works in one of its chats. Wait until it is done, or stop it.'
            : null;
    return { exists: there.exists, tasks: there.tasks, unfinished: there.unfinished, ...here, problem };
  }

  /** The server deletes no project that a runner serves. */
  async function untilUnserved(project: string): Promise<void> {
    const end = Date.now() + (ways.waitMs ?? WAIT_MS);
    for (;;) {
      const { served_by } = await server.look(project);
      if (!served_by) return;
      if (served_by !== ways.host()) throw new Error(elsewhere(project, served_by));
      if (Date.now() >= end) throw new Error(`Plan desk still has it that this Mac works on ${project}. Try again in a minute.`);
      await new Promise((r) => setTimeout(r, ways.everyMs ?? 500));
    }
  }

  /** What is left of it on this Mac. */
  async function clean(project: string): Promise<void> {
    // A chat may still work in its copy: that goes only when all of them are closed.
    const chats = await ways.chats();
    for (const chat of chats) if (chat.project === project) await ways.closeChat(chat.id);
    for (const path of copies(project, chats)) await ways.trash(path, project);
    forgetPlace(home, project);
    note(project, null);
  }

  async function remove(project: string, tasks: number): Promise<string> {
    const found = await look(project);
    if (found.problem) throw new Error(found.problem);
    if (found.tasks !== tasks) throw new Error(`${project} has ${found.tasks} ${found.tasks === 1 ? 'task' : 'tasks'} now, not ${tasks}. Look again before you delete it.`);
    const { repos } = loadConfig(home);
    const now: Noted = { name: project, at: Object.keys(repos).indexOf(project), repo: repos[project] ?? null, tasks, step: 'server' };
    note(project, now);
    try {
      if (now.repo) await ways.takeOut(project);
      if (found.exists) {
        await untilUnserved(project);
        // An answer that got lost is no refusal.
        await server.remove(project, tasks).catch(async (e: Error) => {
          if ((await server.look(project).catch(() => null))?.exists !== false) throw e;
        });
      }
    } catch (e) {
      putBack(now);
      note(project, null);
      throw e;
    }
    note(project, { ...now, step: 'clean' });
    const done = `${project} is deleted from Plan desk.`;
    return clean(project).then(
      () => done,
      () => `${done} What agents left of it on this Mac is tidied up the next time Plan desk starts.`,
    );
  }

  async function finish(): Promise<void> {
    for (const n of notes()) {
      // It is here again, cloned or added anew: what is called so now is not what was deleted.
      if (isServed(n.name)) {
        note(n.name, null);
        continue;
      }
      try {
        if (n.step === 'server' && (await server.look(n.name)).exists) {
          putBack(n);
          note(n.name, null);
        } else {
          note(n.name, { ...n, step: 'clean' });
          await clean(n.name);
        }
      } catch {
        // The note stays: the next time.
      }
    }
  }

  /** One after the other: each reads and writes the same settings and notes. */
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(what: () => Promise<T>): Promise<T> => {
    const mine = last.then(what);
    last = mine.catch(() => {});
    return mine;
  };
  return {
    async look(project) {
      const { exists: _, ...found } = await look(project);
      return found;
    },
    delete: (project, tasks) => inTurn(() => remove(project, tasks)),
    finish: () => inTurn(finish),
  };
}
