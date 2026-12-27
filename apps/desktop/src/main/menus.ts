// The menu at the top of the screen, and the one behind the icon in the menu bar.
import { Menu, nativeImage, Tray, type MenuItemConstructorOptions } from 'electron';
import type { MenuAction, RunnerView } from '../shared/bridge.ts';
import { menuSummary } from './summary.ts';

export function appMenu(o: { act: (action: MenuAction) => void; openDesk: () => void; quit: () => void }): void {
  const to = (label: string, action: MenuAction, accelerator?: string): MenuItemConstructorOptions => ({ label, accelerator, click: () => o.act(action) });
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: 'Plan desk',
        submenu: [
          { role: 'about' },
          { type: 'separator' },
          to('Settings…', 'settings', 'Cmd+,'),
          { type: 'separator' },
          { role: 'services' },
          { type: 'separator' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { label: 'Quit Plan desk', accelerator: 'Cmd+Q', click: o.quit },
        ],
      },
      {
        label: 'File',
        submenu: [
          to('New chat', 'new-chat', 'Cmd+N'),
          to('New task', 'new-task', 'Cmd+Shift+N'),
          to('New project…', 'new-project'),
          { type: 'separator' },
          to('Open file…', 'quick-open', 'Cmd+P'),
          to('Save', 'save', 'Cmd+S'),
          { type: 'separator' },
          to('Close file', 'close-tab', 'Cmd+W'),
          { role: 'close', accelerator: 'Cmd+Shift+W', label: 'Close window' },
        ],
      },
      {
        label: 'Edit',
        submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'pasteAndMatchStyle' }, { role: 'selectAll' }, { type: 'separator' }, to('Search the project', 'search', 'Cmd+Shift+F')],
      },
      {
        label: 'View',
        submenu: [
          to('Changes', 'changes', 'Cmd+1'),
          to('Files', 'files', 'Cmd+2'),
          to('Terminal', 'terminal', 'Cmd+3'),
          to('Preview', 'preview', 'Cmd+4'),
          { type: 'separator' },
          to('Branches and worktrees…', 'branches', 'Cmd+B'),
          to('Fill the window with the code', 'wide', 'Cmd+\\'),
          to('Past runs', 'runs'),
          { type: 'separator' },
          { role: 'resetZoom' },
          { role: 'zoomIn' },
          { role: 'zoomOut' },
          { role: 'togglefullscreen' },
          { type: 'separator' },
          to('Reload the preview', 'reload-preview', 'Cmd+R'),
          { role: 'toggleDevTools' },
        ],
      },
      { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { type: 'separator' }, { role: 'front' }] },
      { role: 'help', submenu: [{ label: 'Open Plan desk in the browser', click: o.openDesk }] },
    ]),
  );
}

export interface TrayDeps {
  icon: string;
  view: () => RunnerView;
  settings: () => { paused: boolean; most: number } | null;
  startsAtLogin: () => boolean;
  canCommand: () => boolean;
  /** Opens the window, at an address of the page when one is given. */
  open: (to?: string) => void;
  openDesk: () => void;
  signIn: () => void;
  addRepository: () => void;
  change: (patch: Record<string, unknown>) => void;
  setStartsAtLogin: (on: boolean) => void;
  quit: () => void;
}

/** What the last action said, under the menu's actions. */
let notice: string | null = null;

export function menuBar(o: TrayDeps): { update(): void; say(text: string | null): void } {
  const icon = nativeImage.createFromPath(o.icon);
  icon.setTemplateImage(true);
  const tray = new Tray(icon);
  tray.setToolTip('Plan desk');

  function update(): void {
    const s = menuSummary(o.view(), Date.now());
    const now = o.settings();
    const said = (label: string | null): MenuItemConstructorOptions[] => (label === null ? [] : [{ label, enabled: false }]);
    const counts = [...new Set([1, 2, 3, 4, 6, 8, ...(now ? [now.most] : [])])].sort((a, b) => a - b);
    // A number beside the icon while a chat waits for the owner.
    tray.setTitle(s.asks ? String(s.asks) : '');
    tray.setContextMenu(
      Menu.buildFromTemplate([
        ...s.head.flatMap(said),
        ...(s.count ? [{ type: 'separator' } as const, ...said(s.count)] : []),
        ...s.running.map((r) => ({ label: r.text, click: () => o.open(r.to) })),
        ...said(s.waiting),
        ...(s.accounts.length ? [{ type: 'separator' } as const, ...s.accounts.flatMap(said)] : []),
        ...(s.problem ? [{ type: 'separator' } as const, ...said(s.problem)] : []),
        { type: 'separator' },
        { label: 'Open', click: () => o.open() },
        { label: 'New chat', click: () => o.open('#/new') },
        { label: 'Open Plan desk in the browser', click: o.openDesk },
        { type: 'separator' },
        { label: now?.paused ? 'Resume' : 'Pause', enabled: now !== null, click: () => o.change({ paused: !now?.paused }) },
        { label: 'Sign in…', enabled: o.canCommand(), click: o.signIn },
        { label: 'New project…', enabled: o.canCommand(), click: () => o.open('#/new-project') },
        { label: 'Add repository…', enabled: o.canCommand(), click: o.addRepository },
        { label: 'Past runs…', click: () => o.open('#/runs') },
        { label: 'Settings…', click: () => o.open('#/settings') },
        {
          label: 'Tasks at once',
          enabled: now !== null,
          submenu: counts.map((n) => ({ label: String(n), type: 'radio' as const, checked: n === now?.most, click: () => o.change({ max_active_tasks: n }) })),
        },
        { label: 'Start at login', type: 'checkbox', enabled: o.canCommand(), checked: o.startsAtLogin(), click: () => o.setStartsAtLogin(!o.startsAtLogin()) },
        ...(notice ? [{ type: 'separator' } as const, ...said(notice.slice(0, 120))] : []),
        { type: 'separator' },
        { label: 'Quit', click: o.quit },
      ]),
    );
  }
  update();
  return {
    update,
    say(text) {
      notice = text;
      update();
    },
  };
}
