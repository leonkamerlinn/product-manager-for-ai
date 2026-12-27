// What goes on around the app that Preview starts: Claude suggests how, the owner says when, a
// command that failed is mended three times at most, and one whose page is there is saved.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { onThisMac } from '../../../../runner/config.ts';
import { databasesElsewhere, namesLocalDatabase, type Elsewhere } from '../../../../runner/databases.ts';
import { whoHas } from '../../../../runner/ports.ts';
import type { PreviewAnswer, Tried } from '../../../../runner/preview.ts';
import type { Place, PreviewState, Suggested } from '../shared/bridge.ts';
import { portOf } from './page.ts';
import type { AppState, Previews, Starts } from './preview.ts';

/** How often Claude may be wrong before it only says what the matter is. */
const TRIES = 3;

/** A place, and the folder that its app runs in. */
export interface At {
  key: string;
  place: Place;
  folder: string;
}

export interface Previewing {
  state(at: At): PreviewState;
  setUp(at: At): void;
  change(at: At, o: { command: string; address: string | null }): void;
  start(at: At, o: { command: string; anyway?: string[]; instead?: boolean }): Promise<void>;
  keep(at: At): Promise<void>;
  drop(at: At): void;
  /** Ends what is under way. What was suggested stays. */
  stop(key: string): Promise<void>;
  /** Ends it and forgets it: its folder goes away. */
  end(key: string): Promise<void>;
  /** The keys of those whose folder is not there any more. */
  gone(): string[];
  /** The keys of all that run, are set up, or were. */
  keys(): string[];
  /** From the app that runs: it changed, or it was stopped (null). */
  changed(key: string, app: AppState | null): void;
  closeAll(): Promise<void>;
}

/** The owner's "Start anyway", kept from one start of the app to the next. */
export interface Allowed {
  has(project: string, id: string): boolean;
  add(project: string, ids: string[]): void;
}

export function allowedIn(file: string): Allowed {
  const read = (): Record<string, string[]> => {
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as Record<string, string[]>;
    } catch {
      // None yet.
      return {};
    }
  };
  return {
    has: (project, id) => !!read()[project]?.includes(id),
    add(project, ids) {
      const all = read();
      // An id goes with its file as it was: the old ones are never asked for again.
      all[project] = [...new Set([...(all[project] ?? []), ...ids])].slice(-50);
      writeFileSync(`${file}.new`, JSON.stringify(all), { mode: 0o600 });
      renameSync(`${file}.new`, file);
    },
  };
}

const HERE = /^(?:localhost|.+\.localhost|127(?:\.\d+){3}|\[::1?\]|0\.0\.0\.0|host\.docker\.internal|)$/i;
/** The start of a command's name, with or without its folder. */
const WORD = String.raw`(?:^|[\s;&|("'\`])(?:/(?:usr/(?:local/)?)?bin/)?`;

/** What the owner should look at in a command before it runs. The rules Claude has are no wall, and this is none either. */
export function marksOf(command: string): string[] {
  const hosts = [...command.matchAll(/\b[a-z][a-z0-9+.-]*:\/\/([^\s"'`/?#;|&)]*)/gi)].flatMap(([, who]) => who.slice(who.lastIndexOf('@') + 1).split(',')).map((h) => h.replace(/:\d+$/, ''));
  const far = [...new Set(hosts.filter((h) => !HERE.test(h) && !h.includes('$')))];
  const marks: string[] = [];
  if (far.length) marks.push(far.length === 1 ? `It names an address that is not on this Mac: ${far[0]}.` : `It names addresses that are not on this Mac: ${far.join(', ')}.`);
  if (new RegExp(`${WORD}sudo\\s`).test(command)) marks.push('It uses sudo.');
  if (new RegExp(`${WORD}(?:rm|rmdir|unlink)\\s`).test(command)) marks.push('It deletes files (rm).');
  if (/\bdropdb\b|\bdrop\s+(?:database|schema|table)\b/i.test(command)) marks.push('It deletes a database.');
  return marks;
}

interface Session {
  at: At;
  suggested: Suggested | null;
  /** Claude is at it: a start of its command that fails goes back to it by itself. */
  byClaude: boolean;
  /** How many of its commands failed. */
  tries: number;
  reading: { stop: AbortController; over: Promise<void> } | null;
  /** A start that is on its way: the old app ends, the port is looked at. */
  begins: object | null;
  /** What the app was started with, and whether how it goes still decides something. */
  runs: Starts | null;
  trial: boolean;
  said: string | null;
  inTheWay: string | null;
}

export function previewing(o: {
  apps: Pick<Previews, 'state' | 'start' | 'stop' | 'gone' | 'closeAll'>;
  /** The command that the settings have for a project. */
  saved: (project: string) => Starts | null;
  save: (project: string, what: Starts) => Promise<void>;
  ask: (what: { project: string; folder: string; tried: Tried | null; signal: AbortSignal }) => Promise<PreviewAnswer>;
  allowed: Allowed;
  whoHas?: typeof whoHas;
  onChange: (place: Place, state: PreviewState) => void;
}): Previewing {
  const { apps } = o;
  const sessions = new Map<string, Session>();
  const holder = o.whoHas ?? whoHas;

  function sessionOf(at: At): Session {
    let s = sessions.get(at.key);
    if (!s) sessions.set(at.key, (s = { at, suggested: null, byClaude: false, tries: 0, reading: null, begins: null, runs: null, trial: false, said: null, inTheWay: null }));
    s.at = at;
    return s;
  }

  const elsewhereOf = ({ place, folder }: At, command: string): Elsewhere[] => databasesElsewhere(folder, command).filter((e) => !o.allowed.has(place.project, e.id));

  function state(at: At): PreviewState {
    const s = sessions.get(at.key);
    const app = apps.state(at.key);
    const saved = o.saved(at.place.project);
    // Of one that ended, the command may have been changed in the settings since.
    const what = s?.suggested ?? (app && app.state !== 'ended' ? s?.runs : null) ?? saved;
    const now = s?.reading ? 'reading' : s?.begins ? 'starting' : app && what ? app.state : s?.suggested ? 'found' : saved ? 'off' : 'none';
    return {
      state: now,
      command: what?.command ?? null,
      address: what?.address ?? null,
      url: app?.url ?? null,
      output: app?.output ?? '',
      said: s?.said ?? app?.failed ?? null,
      suggested: s?.suggested ?? null,
      saved: saved !== null,
      // Only where there is a Start: a command that starts tells of itself many times a second.
      elsewhere: what && (now === 'off' || now === 'found' || now === 'ended') ? elsewhereOf(at, what.command) : [],
      inTheWay: s?.inTheWay ?? null,
      status: app?.status ?? null,
      answered: app?.answered ?? false,
    };
  }
  const tell = (at: At) => o.onChange(at.place, state(at));

  function ask(s: Session, tried: Tried | null): void {
    const stop = new AbortController();
    const mine = () => s.reading?.stop === stop;
    Object.assign(s, { said: null, inTheWay: null, trial: false });
    const answered = async () => {
      try {
        const answer = await o.ask({ project: s.at.place.project, folder: s.at.folder, tried, signal: stop.signal });
        if (!mine()) return;
        s.reading = null;
        if (answer.found && !tried?.last) {
          const { command, address, summary, creates } = answer;
          s.suggested = { command, address, summary, creates, marks: marksOf(command), sharesDatabase: namesLocalDatabase(command) };
          // What the last one printed is not of this one.
          void apps.stop(s.at.key);
        } else {
          s.said = answer.reason || answer.summary || tried?.happened || null;
          if (tried) s.byClaude = false;
        }
      } catch (e) {
        if (!mine()) return;
        s.reading = null;
        s.said = [tried?.happened, (e as Error).message].filter(Boolean).join(' ');
      }
      tell(s.at);
    };
    s.reading = { stop, over: Promise.resolve() };
    s.reading.over = answered();
    tell(s.at);
  }

  /** What Claude is told of the app that failed. */
  const triedOf = (what: Starts, app: AppState, last: boolean): Tried => ({
    command: what.command,
    address: what.address,
    happened: app.failed ?? (app.status ? `Its page answers with an error (${app.status}).` : app.state === 'running' ? 'It runs, and nothing answers at the address it printed.' : 'It ended by itself after its page was there.'),
    output: app.output,
    last,
  });

  async function save(s: Session): Promise<void> {
    const what = s.runs;
    if (!what) return;
    s.trial = false;
    try {
      await o.save(s.at.place.project, { command: what.command, address: what.address });
      s.said = null;
      if (s.suggested?.command === what.command) Object.assign(s, { suggested: null, byClaude: false, tries: 0 });
    } catch (e) {
      s.said = `The command could not be saved: ${(e as Error).message}`;
    }
    tell(s.at);
  }

  function changed(key: string, app: AppState | null): void {
    const s = sessions.get(key);
    if (!s) return;
    if (s.trial && app?.state === 'running' && app.answered) void save(s);
    else if (s.trial && app?.state === 'ended' && app.failed) {
      s.trial = false;
      if (s.byClaude && s.runs) return ask(s, triedOf(s.runs, app, ++s.tries >= TRIES));
    }
    tell(s.at);
  }

  const nameOf = (place: Place, project: string) =>
    place.project !== project ? `The preview of ${place.project}` : place.chat !== undefined ? 'The preview of another chat' : place.task !== undefined ? `The preview of task #${place.task}` : place.tree !== undefined ? 'The preview of another worktree' : 'The preview of your own folder';

  /** Another app of ours that has the port. */
  function ours(key: string, port: number): Session | undefined {
    return [...sessions.values()].find((s) => {
      const app = s.at.key === key ? null : apps.state(s.at.key);
      const address = s.runs?.address ?? app?.url;
      return app && app.state !== 'ended' && address && URL.canParse(address) && portOf(address) === port;
    });
  }

  async function stop(key: string): Promise<void> {
    const s = sessions.get(key);
    if (s?.reading) {
      s.reading.stop.abort();
      s.reading = null;
      return tell(s.at);
    }
    if (s) Object.assign(s, { begins: null, trial: false });
    const had = apps.state(key);
    await apps.stop(key);
    if (s && !had) tell(s.at);
  }

  async function end(key: string): Promise<void> {
    const s = sessions.get(key);
    s?.reading?.stop.abort();
    if (s) Object.assign(s, { reading: null, begins: null });
    sessions.delete(key);
    await apps.stop(key);
  }

  return {
    state,
    changed,
    stop,
    end,
    setUp(at) {
      const s = sessionOf(at);
      const app = apps.state(at.key);
      if (s.reading || s.begins || app?.state === 'starting' || (app?.state === 'running' && app.status === null && !s.suggested)) return;
      const what = s.runs ?? s.suggested ?? o.saved(at.place.project);
      const tried = app && what ? triedOf(what, app, false) : null;
      // One that runs without its page is a try that nobody counted yet.
      if (s.byClaude && s.suggested && app?.state === 'running' && !app.answered) tried!.last = ++s.tries >= TRIES;
      else Object.assign(s, { byClaude: true, tries: 0 });
      ask(s, tried);
      if (app?.state === 'running') void apps.stop(at.key);
    },
    change(at, { command, address }) {
      const s = sessionOf(at);
      if (s.reading || s.begins) return;
      const what = { command: command.trim(), address: address?.trim() || null };
      if (!what.command) throw new Error('Type the command that starts the app.');
      if (what.address && !onThisMac(what.address)) throw new Error('The address must be of a page on this Mac, like http://localhost:3000.');
      Object.assign(s, { suggested: { ...what, summary: '', creates: [], marks: marksOf(what.command), sharesDatabase: namesLocalDatabase(what.command) }, said: null, inTheWay: null });
      void apps.stop(at.key);
      tell(at);
    },
    async start(at, { command, anyway = [], instead }) {
      const s = sessionOf(at);
      if (s.reading || s.begins) return;
      const what = s.suggested ?? o.saved(at.place.project);
      if (!what) throw new Error(`Say first how ${at.place.project} starts.`);
      // The screen is behind: it shows what there is now, and the owner decides on that.
      if (what.command !== command) return tell(at);
      const far = elsewhereOf(at, command);
      if (far.some((e) => !anyway.includes(e.id))) return tell(at);
      if (far.length) o.allowed.add(at.place.project, far.map((e) => e.id));

      const mine = {};
      Object.assign(s, { begins: mine, trial: false, said: null, inTheWay: null });
      const off = (more: Partial<Session> = {}) => {
        Object.assign(s, { begins: null, ...more });
        tell(at);
      };
      tell(at);
      try {
        await apps.stop(at.key);
        const port = what.address ? portOf(what.address) : null;
        if (port !== null && s.begins === mine) {
          const other = ours(at.key, port);
          if (other && !instead) return off({ inTheWay: `${nameOf(other.at.place, at.place.project)} has port ${port}.` });
          if (other) await stop(other.at.key);
          const who = s.begins === mine ? await holder(port) : null;
          if (who && s.begins === mine) return off({ said: `Port ${port} is taken by ${who.name}${who.pid ? ` (process ${who.pid})` : ''}, so nothing was started.` });
        }
        // Stopped meanwhile.
        if (s.begins !== mine) return;
        Object.assign(s, { runs: { command: what.command, address: what.address }, trial: s.suggested !== null });
        await apps.start(at.key, { ...s.runs!, trial: s.trial }, at.folder);
        if (s.begins !== mine) return await apps.stop(at.key);
        off();
      } catch (e) {
        if (s.begins === mine) off({ said: (e as Error).message });
      }
    },
    async keep(at) {
      const s = sessionOf(at);
      if (s.suggested && s.runs?.command === s.suggested.command && apps.state(at.key)?.state === 'running') await save(s);
    },
    drop(at) {
      void end(at.key);
      tell(at);
    },
    keys: () => [...sessions.keys()],
    gone: () => [...new Set([...apps.gone(), ...[...sessions].filter(([, s]) => !existsSync(s.at.folder)).map(([key]) => key)])],
    async closeAll() {
      const reading = [...sessions.values()].flatMap((s) => (s.reading ? [s.reading] : []));
      for (const s of sessions.values()) Object.assign(s, { reading: null, begins: null });
      for (const r of reading) r.stop.abort();
      await Promise.all([apps.closeAll(), ...reading.map((r) => r.over)]);
    },
  };
}
