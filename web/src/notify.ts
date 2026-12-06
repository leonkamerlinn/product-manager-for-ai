// Ways the app says a task needs you while you look elsewhere: a dot on the tab's icon, and, if
// you switch Notify me on, a notification. Where the browser has push, the server sends it and
// the service worker shows it (push.ts); otherwise an open tab shows it when the count rises
// while the tab is in the background (this file).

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

// The notification's text: "1 task needs you in shop." The server's pushes say the same words.
export { needsYouText } from '../../server/domain/ask.ts';

const KEY = 'pm.notify';

/** What the user chose in this browser (see `chosenChannel`), or null. */
export function notifyChoice(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

/** A `storage` event about the choice: another tab switched Notify me, or storage was cleared (no key). */
export function isNotifyChoice(e: { key: string | null }): boolean {
  return e.key === null || e.key === KEY;
}

export function storeNotifyChoice(choice: string | null): void {
  try {
    if (choice) localStorage.setItem(KEY, choice);
    else localStorage.removeItem(KEY);
  } catch {
    // storage unavailable: the choice lasts until the page is reloaded
  }
}

/** The browser allows notifications for this site right now. */
export function notificationsGranted(): boolean {
  try {
    return Notification.permission === 'granted';
  } catch {
    return false;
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
