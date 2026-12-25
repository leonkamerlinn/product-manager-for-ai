// The app's windows: the one the owner works in, and Plan desk's own sign-in page.
import { BrowserWindow, nativeTheme, screen, session, shell, type Session, type WebContents } from 'electron';
import { readFileSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { forward, type PlanDesk } from './plandesk.ts';

export const PAGE = 'app://plandesk/';

/** Plan desk's cookie lives here, and the page has no way in. */
export const serverSession = (): Session => session.fromPartition('persist:server');

const isWeb = (url: string) => /^https?:\/\//i.test(url);
export function openOutside(url: string): void {
  if (isWeb(url)) void shell.openExternal(url);
}

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.map': 'application/json' };
/** Styles are written into the page by the editor and the terminal; scripts come from this app's files only. */
const POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

/** Answers `app://plandesk/…`: Plan desk's `/api/`, or a file of this app. */
export function servePage(root: string, desk: PlanDesk, asking: Set<AbortController>): void {
  session.defaultSession.protocol.handle('app', async (request) => {
    const { host, pathname } = new URL(request.url);
    if (pathname.startsWith('/api/')) return forward(request, desk, asking);
    const name = pathname === '/' ? 'index.html' : pathname.slice(1);
    if (host !== 'plandesk' || !/^(?:[\w-]+\/)*[\w.-]+$/.test(name) || name.includes('..')) return new Response('Not found', { status: 404 });
    try {
      return new Response(new Uint8Array(readFileSync(join(root, name))), {
        headers: { 'content-type': TYPES[extname(name)] ?? 'application/octet-stream', 'content-security-policy': POLICY, 'x-content-type-options': 'nosniff' },
      });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
  // The page copies text; it needs nothing else.
  session.defaultSession.setPermissionRequestHandler((_page, permission, answer) => answer(permission === 'clipboard-sanitized-write'));
  session.defaultSession.setPermissionCheckHandler((_page, permission) => permission === 'clipboard-sanitized-write');
}

interface Bounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
}

/** Where the window was, when a screen still shows that. */
function boundsFrom(file: string): Bounds {
  const usual = { width: 1440, height: 900 };
  try {
    const was = JSON.parse(readFileSync(file, 'utf8')) as Required<Bounds>;
    const area = screen.getDisplayMatching(was).workArea;
    const seen = was.x < area.x + area.width - 80 && was.x + was.width > area.x + 80 && was.y >= area.y - 10 && was.y < area.y + area.height - 80;
    return seen && was.width >= 600 && was.height >= 400 ? was : usual;
  } catch {
    return usual;
  }
}

export function mainWindow(o: { preload: string; boundsFile: string; server: () => string }): BrowserWindow {
  const win = new BrowserWindow({
    ...boundsFrom(o.boundsFile),
    minWidth: 640,
    minHeight: 480,
    show: false,
    title: 'Plan desk',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 17 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#17191b' : '#eff1f3',
    webPreferences: { preload: o.preload, contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true },
  });
  const outside = (url: string) => {
    if (!url.startsWith(PAGE)) return openOutside(url);
    // A picture of a task's, opened from the web's pages: the server has it. Nothing else of the page's is anywhere.
    if (url.startsWith(`${PAGE}api/`)) openOutside(new URL(url.slice(PAGE.length - 1), o.server()).href);
  };
  win.webContents.setWindowOpenHandler(({ url }) => {
    outside(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event) => {
    // The page stays: loading it anew would lose what is typed in it. Its own addresses are after the #.
    event.preventDefault();
    outside(event.url);
  });
  let crashed = 0;
  win.webContents.on('render-process-gone', (_event, { reason }) => {
    if (reason === 'clean-exit' || win.isDestroyed()) return;
    // Better than an empty window; but not over and over.
    if (Date.now() - crashed > 10_000) win.webContents.reload();
    crashed = Date.now();
  });
  win.webContents.on('will-attach-webview', (event) => event.preventDefault());
  win.once('ready-to-show', () => win.show());
  win.on('close', () => {
    if (!win.isFullScreen()) writeFileSync(o.boundsFile, JSON.stringify(win.getNormalBounds()));
  });
  void win.loadURL(PAGE);
  return win;
}

/** Is it the window's own page, and not something it shows? */
export const isPage = (win: BrowserWindow | null, sender: WebContents, url: string | undefined): boolean => win !== null && sender === win.webContents && (url ?? '').startsWith(PAGE);

/** Plan desk's sign-in page, closed again as soon as it let the owner in. */
export function signInWindow(server: string, parent: BrowserWindow | null, onIn: () => void): BrowserWindow {
  const win = new BrowserWindow({
    width: 480,
    height: 620,
    title: 'Sign in to Plan desk',
    parent: parent ?? undefined,
    webPreferences: { session: serverSession(), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  const { origin } = new URL(server);
  const stay = (event: { preventDefault(): void }, url: string) => {
    if (URL.canParse(url) && new URL(url).origin === origin) return;
    event.preventDefault();
    openOutside(url);
  };
  win.webContents.on('will-navigate', (event) => stay(event, event.url));
  win.webContents.on('will-redirect', (event) => stay(event, event.url));
  win.webContents.setWindowOpenHandler(({ url }) => {
    openOutside(url);
    return { action: 'deny' };
  });
  win.webContents.on('did-navigate', (_event, url) => {
    if (new URL(url).pathname === '/login') return;
    onIn();
    win.close();
  });
  // A page that answers in a few bytes: it is never looked at.
  void win.loadURL(new URL('/login?next=/api/config', server).href).catch(() => {});
  return win;
}
