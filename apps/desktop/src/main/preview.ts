// The project's own app, started for a place and shown in the window. Its page is a view of its
// own: other cookies, no bridge, and nothing of this app within its reach.
import { shell, WebContentsView, type BrowserWindow } from 'electron';
import { existsSync } from 'node:fs';
import { spawn, type IPty } from 'node-pty';
import type { Rect } from '../shared/bridge.ts';
import { addressIn } from './address.ts';
import { waitForPage } from './page.ts';
import { ownersEnv, ownersShell } from './terminals.ts';

const KEPT = 40_000;

/** A command that starts an app. `address`: its page; null for the first address on this Mac that it prints. */
export interface Starts {
  command: string;
  address: string | null;
}

/** An app that was started. */
export interface AppState {
  state: 'starting' | 'running' | 'ended';
  /** Where it is shown now. */
  url: string | null;
  /** The end of what the command printed. */
  output: string;
  /** What its page answered with, when that was an error and stayed one. */
  status: number | null;
  /** Why its page never came. */
  failed: string | null;
}

interface Running extends AppState {
  cwd: string;
  pty: IPty | null;
  view: WebContentsView | null;
  /** Its page is waited for until this. */
  waits: AbortController;
}

export interface Previews {
  /** Null when none was started, or it was stopped. */
  state(key: string): AppState | null;
  start(key: string, what: Starts, cwd: string): Promise<void>;
  stop(key: string): Promise<void>;
  /** The keys of those whose folder is not there any more. */
  gone(): string[];
  show(key: string, at: Rect | null): void;
  reload(key: string): void;
  go(key: string, address: string): void;
  picture(key: string): Promise<{ media_type: 'image/png'; data: string }>;
  /** Done when nothing of them runs. */
  closeAll(): Promise<void>;
}

/** What a stopped app has to end by itself. */
const GRACE_MS = 2500;

const isWeb = (address: string) => /^https?:\/\//i.test(address);

/** `onChange` gets null for one that was stopped. */
export function previews(window: () => BrowserWindow | null, onChange: (key: string, app: AppState | null) => void): Previews {
  const all = new Map<string, Running>();
  /** Stopped, and not done with it: it may still hold its port. */
  const ending = new Map<string, Promise<void>>();
  let shown: string | null = null;

  const stateOf = ({ state, url, output, status, failed, view }: Running): AppState => ({ state, url: view?.webContents.getURL() || url, output, status, failed });

  function hide(): void {
    const view = shown ? all.get(shown)?.view : null;
    if (view) window()?.contentView.removeChildView(view);
    shown = null;
  }

  function viewOf(key: string, r: Running): WebContentsView {
    if (r.view) return r.view;
    // It loads by itself while the owner writes a message: the keyboard stays with them.
    const view = new WebContentsView({ webPreferences: { partition: 'persist:preview', sandbox: true, contextIsolation: true, nodeIntegration: false, focusOnNavigation: false } });
    const page = view.webContents;
    page.session.setPermissionRequestHandler((_page, _permission, answer) => answer(false));
    page.setWindowOpenHandler(({ url }) => {
      if (isWeb(url)) void shell.openExternal(url);
      return { action: 'deny' };
    });
    const only = (event: { preventDefault(): void }, url: string) => {
      if (!isWeb(url)) event.preventDefault();
    };
    page.on('will-navigate', (event) => only(event, event.url));
    page.on('will-redirect', (event) => only(event, event.url));
    const tell = () => all.get(key) === r && onChange(key, stateOf(r));
    page.on('did-navigate', tell);
    page.on('did-navigate-in-page', tell);
    r.view = view;
    return view;
  }

  /** Ends the command and what it started: they are one group. */
  async function end(r: Running): Promise<void> {
    const { pty } = r;
    r.pty = null;
    r.waits.abort();
    if (!pty) return;
    const alive = (signal: NodeJS.Signals | 0) => {
      try {
        return process.kill(-pty.pid, signal);
      } catch {
        return false;
      }
    };
    alive('SIGTERM');
    for (let waited = 0; waited < GRACE_MS && alive(0); waited += 50) await new Promise((r) => setTimeout(r, 50));
    alive('SIGKILL');
  }

  function stop(key: string): Promise<void> {
    const r = all.get(key);
    if (!r) return ending.get(key) ?? Promise.resolve();
    if (shown === key) hide();
    void ended(key, r);
    r.view?.webContents.close();
    all.delete(key);
    onChange(key, null);
    return ending.get(key)!;
  }

  /** Ends it, and the next one of this place waits for that. */
  function ended(key: string, r: Running): Promise<void> {
    const over = Promise.all([ending.get(key), end(r)]).then(() => {
      if (ending.get(key) === over) ending.delete(key);
    });
    ending.set(key, over);
    return over;
  }

  function there(key: string, r: Running, url: string, status: number | null): void {
    Object.assign(r, { state: 'running', url, status });
    void viewOf(key, r).webContents.loadURL(url).catch(() => {});
    onChange(key, stateOf(r));
  }

  return {
    state(key) {
      const r = all.get(key);
      return r ? stateOf(r) : null;
    },
    async start(key, { command, address }, cwd) {
      void stop(key);
      await ending.get(key);
      // Asked for twice meanwhile.
      if (all.has(key)) return;
      const pty = spawn(ownersShell(), ['-l', '-c', command], { name: 'xterm-256color', cwd, cols: 120, rows: 40, env: ownersEnv({ BROWSER: 'none' }) });
      const r: Running = { cwd, pty, output: '', state: 'starting', url: null, status: null, failed: null, view: null, waits: new AbortController() };
      all.set(key, r);
      let heard = Date.now();
      pty.onData((text) => {
        heard = Date.now();
        r.output = (r.output + text).slice(-KEPT);
        if (r.state !== 'starting') return;
        const said = address === null ? addressIn(r.output) : null;
        if (said) there(key, r, said, null);
        else if (all.get(key) === r) onChange(key, stateOf(r));
      });
      pty.onExit(({ exitCode, signal }) => {
        if (all.get(key) !== r) return;
        if (r.state === 'starting') r.failed ??= `It ended${signal ? ` by signal ${signal}` : ` with exit code ${exitCode}`} before its page was there.`;
        r.pty = null;
        r.state = 'ended';
        r.waits.abort();
        if (shown === key) hide();
        onChange(key, stateOf(r));
      });
      onChange(key, stateOf(r));
      if (address === null) return;
      void waitForPage({ address, heard: () => heard, signal: r.waits.signal }).then((page) => {
        if (all.get(key) !== r || r.state !== 'starting') return;
        if (page.there) return there(key, r, address, page.status);
        r.failed = page.why;
        // It still runs, and nobody would look at it. That it ended is told when it did.
        void ended(key, r);
      });
    },
    stop,
    gone: () => [...all].filter(([, r]) => !existsSync(r.cwd)).map(([key]) => key),
    show(key, at) {
      const win = window();
      if (!at || !win) {
        if (shown === key) hide();
        return;
      }
      const r = all.get(key);
      if (!r?.view || r.state !== 'running') return;
      if (shown !== key) {
        hide();
        win.contentView.addChildView(r.view);
        shown = key;
      }
      // The page counts in its own pixels, which are other ones when it is zoomed.
      const zoom = win.webContents.getZoomFactor();
      r.view.setBounds({ x: Math.round(at.x * zoom), y: Math.round(at.y * zoom), width: Math.round(at.width * zoom), height: Math.round(at.height * zoom) });
    },
    reload: (key) => all.get(key)?.view?.webContents.reload(),
    go(key, address) {
      const url = isWeb(address) ? address : `http://${address}`;
      if (URL.canParse(url)) void all.get(key)?.view?.webContents.loadURL(url).catch(() => {});
    },
    async picture(key) {
      const page = all.get(key)?.view?.webContents;
      if (!page) throw new Error('The app is not running.');
      const picture = await page.capturePage();
      const wide = picture.getSize().width > 1600 ? picture.resize({ width: 1600 }) : picture;
      return { media_type: 'image/png', data: wide.toPNG().toString('base64') };
    },
    async closeAll() {
      for (const key of [...all.keys()]) void stop(key);
      await Promise.all(ending.values());
    },
  };
}
