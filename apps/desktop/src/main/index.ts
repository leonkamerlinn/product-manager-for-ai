// The desktop app's main process. It signs in to Plan desk, talks to the runner, and does with the
// owner's rights what the page asks for by name (shared/bridge.ts).
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, Notification, protocol, shell } from 'electron';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { loadConfig, watchConfig, type RunnerConfig } from '../../../../runner/config.ts';
import { withoutSecrets } from '../../../../runner/databases.ts';
import type { PreviewAnswer } from '../../../../runner/preview.ts';
import { readStatus } from '../../../../runner/status.ts';
import type { DeskEvent, MenuAction, RunnerView } from '../shared/bridge.ts';
import { makeCalls } from './calls.ts';
import { deleter } from './deleting.ts';
import { appMenu, menuBar } from './menus.ts';
import { previews } from './preview.ts';
import { allowedIn, previewing } from './previewing.ts';
import { cloner, missingOf } from './projects.ts';
import { runnerLink, withFile } from './runner.ts';
import { planDesk } from './server.ts';
import { newsOf } from './summary.ts';
import { terminals } from './terminals.ts';
import { where } from './where.ts';
import { isPage, mainWindow, openOutside, servePage, serverSession, signInWindow } from './window.ts';

app.setName('Plan desk');
// The tests' app keeps its own things.
if (process.env.PLANDESK_DESKTOP_DATA) app.setPath('userData', process.env.PLANDESK_DESKTOP_DATA);
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);

if (app.requestSingleInstanceLock()) void app.whenReady().then(start);
else app.quit();

function start(): void {
  const { home, program, rg } = where({ packaged: app.isPackaged, resources: process.resourcesPath, app: app.getAppPath() });
  const here = import.meta.dirname;

  let config: RunnerConfig;
  let wrong: string | null = null;
  try {
    config = loadConfig(home);
  } catch (e) {
    wrong = (e as Error).message;
    config = { ...loadConfig(join(home, 'nothing')), repos: {} };
  }
  watchConfig(
    home,
    (good) => {
      config = good;
      wrong = null;
      void look();
      send({ type: 'state' });
    },
    (message) => (wrong = message),
    wrong ? undefined : config,
  );

  let win: BrowserWindow | null = null;
  let signIn: BrowserWindow | null = null;
  /** The owner closed the sign-in window: it comes back when they ask for it. */
  let declined = false;
  let quitting = false;
  let unsaved: string[] = [];
  let view: RunnerView = { link: 'down', status: null, chats: [], stopped: [], lost: [], projects: [], missing: [], cloning: [], accounts: [], usual_account: '' };
  let seen: RunnerView | null = null;

  const send = (event: DeskEvent) => {
    if (win && !win.isDestroyed()) win.webContents.send('desk', event);
  };

  function open(to?: string): void {
    void app.dock?.show();
    if (!win) {
      win = mainWindow({ preload: join(here, '../preload/index.cjs'), boundsFile: join(app.getPath('userData'), 'window.json'), server: () => config.server });
      win.on('close', (event) => {
        if (quitting) return;
        // The agents go on, and so does what is typed here. The icon in the menu bar opens it again.
        event.preventDefault();
        win?.hide();
        app.dock?.hide();
      });
      win.on('closed', () => (win = null));
      const page = win.webContents;
      if (to) page.once('did-finish-load', () => send({ type: 'go', to }));
      return;
    }
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    if (to) send({ type: 'go', to });
  }

  function askToSignIn(asked: boolean): void {
    if (asked) declined = false;
    // It is there: it comes forward when the owner asks, not at each call that is refused meanwhile.
    if (signIn) return asked ? signIn.focus() : undefined;
    if (declined) return;
    let inside = false;
    signIn = signInWindow(config.server, win, () => {
      inside = true;
      send({ type: 'signed-in' });
      void deletes.finish();
    });
    signIn.on('closed', () => {
      signIn = null;
      declined = !inside;
    });
  }

  /** With the owner's sign-in, which the page never has. */
  const serverFetch = (url: string, init?: RequestInit) => serverSession().fetch(url, { ...init, credentials: 'include', bypassCustomProtocolHandlers: true });

  servePage(join(here, '../renderer'), {
    server: () => config.server,
    fetch: serverFetch,
    onSignedOut: () => {
      send({ type: 'signed-out' });
      askToSignIn(false);
    },
  });

  const link = runnerLink({
    home,
    program,
    onLink: (l) => {
      void look();
      send({ type: 'link', link: l });
      // At the start, and again when the runner is there: only it can close a chat.
      void deletes.finish();
    },
    onEvent: (e) => {
      if (e.type !== 'delta' && e.type !== 'entry') void look();
      send(e);
    },
  });
  const shells = terminals({ onText: (id, text) => send({ type: 'terminal', id, text }), onEnd: (id) => send({ type: 'terminal-end', id }) });
  const apps = previews(() => win, (key, app) => starts.changed(key, app));
  const starts = previewing({
    apps,
    saved: (project) => {
      const { dev_command: command, dev_address: address = null } = config.repos[project] ?? {};
      return command ? { command, address } : null;
    },
    save: async (project, { command, address }) => {
      // A runner from before this app knows of no address: it is only told of one when there is one.
      const page = address !== null || config.repos[project]?.dev_address !== undefined ? { dev_address: address } : {};
      await made.changeSettings({ repos: { [project]: { dev_command: command, ...page } } });
      // The settings come back through their file.
      for (let waited = 0; waited < 3000 && config.repos[project]?.dev_command !== command; waited += 20) await new Promise((r) => setTimeout(r, 20));
    },
    ask: ({ project, folder, tried, signal }) => {
      const command = ['preview-setup', project, folder];
      const answer = async (args: string[]) => JSON.parse((await link.command(args, { signal })).at(-1) ?? '') as PreviewAnswer;
      return tried ? withFile(JSON.stringify({ ...tried, output: withoutSecrets(tried.output, folder, tried.command) }), (file) => answer([...command, '--tried', file])) : answer(command);
    },
    allowed: allowedIn(join(app.getPath('userData'), 'preview-allowed.json')),
    onChange: (place, preview) => send({ type: 'preview', place, preview }),
  });

  const clones = cloner({
    ask: async (args, more) => JSON.parse((await link.command(args, more)).at(-1) ?? '') as { project: string },
    onChange: () => {
      void look();
      send({ type: 'state' });
    },
  });
  const deletes = deleter({
    home,
    // As runner/index.ts says it at Plan desk.
    host: () => readStatus(home)?.host ?? hostname().replace(/\.local$/, ''),
    running: (project) => view.status?.running.find((r) => r.project === project)?.task_id ?? null,
    server: planDesk({ server: () => config.server, fetch: serverFetch }),
    takeOut: async (project) => void (await link.command(['remove', project])),
    chats: () => chatsNow(),
    closeChat: (id) => link.call('POST', `/chats/${id}/close`),
    trash: async (path, project) => {
      await endAll(project);
      await shell.trashItem(path);
    },
  });

  const { endAll, chatsNow, ...made } = makeCalls({
    home,
    rg,
    version: app.getVersion(),
    canCommand: program !== null,
    config: () => {
      if (wrong) throw new Error(wrong);
      return config;
    },
    server: () => config.server,
    link,
    shells,
    apps,
    starts,
    clones,
    deletes,
    window: () => win,
    onFiles: (place) => send({ type: 'files', place }),
    openOutside,
    signIn: () => askToSignIn(true),
    signOut: async () => {
      await serverSession().fetch(new URL('/logout', config.server).href, { method: 'POST', credentials: 'include' }).catch(() => {});
      await serverSession().clearStorageData();
      send({ type: 'signed-out' });
    },
    unsaved: (names) => (unsaved = names),
    closeWindow: () => win?.close(),
  });

  /** The projects without a folder, as the page has them. */
  let shown: string | null = null;
  const calls = {
    ...made,
    runner: async () => {
      const now = await made.runner();
      shown = now.missing.join('\n');
      return now;
    },
  };

  ipcMain.handle('desk', async (event, name: string, args: unknown[]) => {
    // Only the window's own page, and only a call that has a name here.
    if (!isPage(win, event.sender, event.senderFrame?.url) || !Object.hasOwn(calls, name)) return { ok: false, message: 'Refused.' };
    try {
      return { ok: true, value: await (calls as unknown as Record<string, (...a: unknown[]) => unknown>)[name](...args) };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  });

  const act = (action: MenuAction) => {
    if (action === 'close-tab' && signIn?.isFocused()) return signIn.close();
    open();
    send({ type: 'menu', action });
  };
  const openDesk = () => openOutside(config.server);
  const quit = () => app.quit();
  appMenu({ act, openDesk, quit });

  let atLogin = false;
  const command = async (saying: string, what: () => unknown) => {
    bar.say(saying);
    try {
      bar.say(String((await what()) ?? '') || null);
    } catch (e) {
      bar.say((e as Error).message);
    }
    void look();
  };
  const bar = menuBar({
    icon: join(app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources'), 'trayTemplate.png'),
    view: () => view,
    settings: () => (wrong ? null : { paused: config.paused, most: config.max_active_tasks }),
    startsAtLogin: () => atLogin,
    canCommand: () => program !== null,
    open,
    openDesk,
    signIn: () => void command('Signing in: finish it in the browser that opens.', () => calls.signInRunner()),
    addRepository: () => void command('Adding a repository…', () => calls.addRepository()),
    change: (patch) => void command('Saving…', async () => void (await calls.changeSettings(patch))),
    setStartsAtLogin: (on) => void command(on ? 'Starting the runner…' : 'Stopping the runner…', () => calls.setStartsAtLogin(on)),
    quit,
  });

  /** Looks at the runner, for the menu bar and the notifications. Changes that come together are one look. */
  let looking: Promise<void> | null = null;
  let again = false;
  async function look(): Promise<void> {
    again = true;
    looking ??= (async () => {
      while (again) {
        again = false;
        view = await Promise.resolve(made.runner()).catch(() => view);
        atLogin = await Promise.resolve(calls.startsAtLogin()).catch(() => false);
        // While its line is down nothing is known of the chats.
        if (view.link === 'up') {
          for (const n of newsOf(seen, view)) tell(n.title, n.body, n.to);
          seen = view;
        }
        bar.update();
      }
      looking = null;
    })();
    return looking;
  }
  function tell(title: string, body: string, to: string): void {
    // It is in front of them.
    if (win?.isFocused() || !Notification.isSupported()) return;
    const note = new Notification({ title, body });
    note.on('click', () => open(to));
    note.show();
  }

  link.follow();
  void look();
  // How long a task has been running, and a runner that went without a word.
  setInterval(() => void look(), 30_000);
  // Nobody tells when a project's folder goes away or comes back.
  setInterval(() => {
    if (shown === null || missingOf(config).join('\n') === shown) return;
    void look();
    send({ type: 'state' });
  }, 3000);
  nativeTheme.on('updated', () => win?.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#17191b' : '#eff1f3'));

  app.on('second-instance', () => open());
  app.on('activate', () => open());
  app.on('window-all-closed', () => {
    // It stays in the menu bar.
  });
  let ended = false;
  app.on('before-quit', (event) => {
    if (ended) return;
    event.preventDefault();
    if (quitting) return;
    if (unsaved.length) {
      const list = unsaved.slice(0, 5).join(', ');
      const choice = dialog.showMessageBoxSync({ type: 'warning', message: `Not saved: ${list}`, detail: 'Quitting now loses what you typed there.', buttons: ['Go back', 'Quit without saving'], defaultId: 0, cancelId: 0 });
      if (choice === 0) return open();
    }
    quitting = true;
    link.close();
    shells.closeAll();
    void Promise.all([starts.closeAll(), clones.stopAll()]).then(() => {
      ended = true;
      // Once this request is over: asked inside it, as when no preview runs, the "no" above would
      // count for the second one too, and the app would stay behind without a window.
      setImmediate(() => app.quit());
    });
  });

  open();
}
