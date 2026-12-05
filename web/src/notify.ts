// Ways the app says a task needs you while you look elsewhere: a dot on the tab's icon, and, if
// you switch it on, a desktop notification when the count rises while the tab is in the background.

const ICON =
  "<rect x='4' y='3' width='24' height='26' rx='3' fill='%232346D8'/>" +
  "<path d='M10 11h12M10 16h12M10 21h7' stroke='white' stroke-width='2.4' stroke-linecap='round'/>";
const DOT = "<circle cx='25' cy='7' r='6' fill='%23F0B25A' stroke='white' stroke-width='2'/>";

/** The tab icon as a data URL, with an amber dot while something needs the user. Without it: the icon in index.html. */
export function faviconHref(dot: boolean): string {
  return `data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'>${ICON}${dot ? DOT : ''}</svg>`;
}

export function setFavicon(dot: boolean): void {
  document.getElementById('favicon')?.setAttribute('href', faviconHref(dot));
}

/**
 * Whether a change of the needs-you count is worth a notification: the switch is on, the tab is
 * in the background, and the count rose. The first count after loading (`prev` null) is not news.
 */
export function shouldNotify(prev: number | null, next: number, hidden: boolean, on: boolean): boolean {
  return on && hidden && prev !== null && next > prev;
}

/** The notification's text: "1 task needs you in shop." or "3 tasks need you: 2 in shop, 1 in blog." */
export function needsYouText(projects: { name: string; needs_you: number }[]): string {
  const waiting = projects.filter((p) => p.needs_you > 0);
  const total = waiting.reduce((n, p) => n + p.needs_you, 0);
  const head = `${total} task${total === 1 ? ' needs' : 's need'} you`;
  if (waiting.length <= 1) return `${head}${waiting.length ? ` in ${waiting[0].name}` : ''}.`;
  return `${head}: ${waiting.map((p) => `${p.needs_you} in ${p.name}`).join(', ')}.`;
}

const KEY = 'pm.notify';

/**
 * Desktop notifications can work here. Not on touch devices: a phone's browser shows a page's
 * notification only through a service worker, which this app doesn't have.
 */
export function notifySupported(): boolean {
  return typeof Notification !== 'undefined' && !window.matchMedia?.('(pointer: coarse)').matches;
}

/** The switch is on: the user chose it here, and the browser still allows it. */
export function notifyWanted(): boolean {
  try {
    return notifySupported() && Notification.permission === 'granted' && localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

export function storeNotify(on: boolean): void {
  try {
    if (on) localStorage.setItem(KEY, '1');
    else localStorage.removeItem(KEY);
  } catch {
    // storage unavailable: the choice lasts until the page is reloaded
  }
}

/** Asks the browser for permission if it hasn't been asked. True when notifications are allowed. */
export async function allowNotifications(): Promise<boolean> {
  try {
    const permission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
    return permission === 'granted';
  } catch {
    return false;
  }
}

/** One notification at a time: a newer one replaces the one before. A click brings the tab forward. */
export function showNotification(body: string, onClick: () => void): void {
  try {
    const n = new Notification('Plan desk', { body, tag: 'pm-needs-you' });
    n.onclick = () => {
      window.focus();
      onClick();
      n.close();
    };
  } catch {
    // the browser refused: the title count and the icon dot still show it
  }
}
