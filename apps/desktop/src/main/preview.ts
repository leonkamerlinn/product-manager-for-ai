// The project's own app, started for a place and shown in the window. Its page is a view of its
// own: other cookies, no bridge, and nothing of this app within its reach.
import { shell, WebContentsView, type BrowserWindow } from 'electron';
import { spawn, type IPty } from 'node-pty';
import type { Place, PreviewState, Rect } from '../shared/bridge.ts';
import { addressIn } from './address.ts';
import { ownersEnv, ownersShell } from './terminals.ts';

const KEPT = 40_000;

interface Running {
  place: Place;
  command: string;
  pty: IPty | null;
  output: string;
  state: PreviewState['state'];
  url: string | null;
  view: WebContentsView | null;
}

export interface Previews {
  state(key: string, command: string | null): PreviewState;
  start(key: string, place: Place, command: string, cwd: string): void;
  stop(key: string): Promise<void>;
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

export function previews(window: () => BrowserWindow | null, onChange: (place: Place, state: PreviewState) => void): Previews {
  const all = new Map<string, Running>();
  let shown: string | null = null;

  const stateOf = (r: Running): PreviewState => ({ state: r.state, command: r.command, url: r.view?.webContents.getURL() || r.url, output: r.output });
  const tell = (r: Running) => onChange(r.place, stateOf(r));

  function hide(): void {
    const view = shown ? all.get(shown)?.view : null;
    if (view) window()?.contentView.removeChildView(view);
    shown = null;
  }

  function viewOf(r: Running): WebContentsView {
    if (r.view) return r.view;
    const view = new WebContentsView({ webPreferences: { partition: 'persist:preview', sandbox: true, contextIsolation: true, nodeIntegration: false } });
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
    page.on('did-navigate', () => tell(r));
    page.on('did-navigate-in-page', () => tell(r));
    r.view = view;
    return view;
  }

  /** Ends the command and what it started: they are one group. */
  async function end(r: Running): Promise<void> {
    const { pty } = r;
    r.pty = null;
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
    if (!r) return Promise.resolve();
    if (shown === key) hide();
    const ended = end(r);
    r.view?.webContents.close();
    all.delete(key);
    onChange(r.place, { state: 'off', command: r.command, url: null, output: '' });
    return ended;
  }

  return {
    state(key, command) {
      const r = all.get(key);
      return r ? stateOf(r) : { state: command ? 'off' : 'none', command, url: null, output: '' };
    },
    start(key, place, command, cwd) {
      void stop(key);
      const pty = spawn(ownersShell(), ['-l', '-c', command], { name: 'xterm-256color', cwd, cols: 120, rows: 40, env: ownersEnv({ BROWSER: 'none' }) });
      const r: Running = { place, command, pty, output: '', state: 'starting', url: null, view: null };
      all.set(key, r);
      pty.onData((text) => {
        r.output = (r.output + text).slice(-KEPT);
        if (r.state === 'starting') {
          r.url = addressIn(r.output);
          if (r.url) {
            r.state = 'running';
            void viewOf(r).webContents.loadURL(r.url).catch(() => {});
          }
          tell(r);
        }
      });
      pty.onExit(() => {
        if (all.get(key) !== r) return;
        r.pty = null;
        r.state = 'ended';
        if (shown === key) hide();
        tell(r);
      });
      tell(r);
    },
    stop,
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
      await Promise.all([...all.keys()].map(stop));
    },
  };
}
