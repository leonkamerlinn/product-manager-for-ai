// Notify me, the browser's side. A browser has one of two ways to say that a task needs the user:
// - push: the server sends it through the browser's push service and the service worker (sw.js)
//   shows it, with no tab open. A phone has only this one.
// - page: an open tab shows the notification itself. For a desktop browser without push.

export type Channel = 'push' | 'page';

export interface Capabilities {
  /** The browser can show notifications at all. */
  notification: boolean;
  /** A service worker can take pushes here. */
  worker: boolean;
  /** A touch screen is the main input: a phone or a tablet. */
  coarse: boolean;
}

/** The best way this browser has, or null when it has none (the switch is not shown). */
export function channelFor(can: Capabilities): Channel | null {
  if (!can.notification) return null;
  if (can.worker) return 'push';
  // A phone's browser shows a notification only through a service worker.
  return can.coarse ? null : 'page';
}

/** Asked of the browser by capability, never by its name. */
export function capabilities(): Capabilities {
  return {
    notification: typeof Notification !== 'undefined',
    worker: window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window,
    coarse: !!window.matchMedia?.('(pointer: coarse)').matches,
  };
}

/**
 * What the stored choice means now: the switch is on only while the browser still allows
 * notifications. '1' is a choice made before push existed; it stays with the open tab until the
 * page has moved it over.
 */
export function chosenChannel(stored: string | null, granted: boolean, available: Channel | null): Channel | null {
  if (!granted || !available) return null;
  if (stored === 'push') return available === 'push' ? 'push' : null;
  return stored === '1' ? 'page' : null;
}

export function storedChoice(channel: Channel | null): string | null {
  return channel === 'push' ? 'push' : channel === 'page' ? '1' : null;
}

/** The server's public key (base64url) as the bytes a browser subscribes with. */
export function keyBytes(key: string): Uint8Array<ArrayBuffer> {
  const text = atob(key.replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes;
}

/** Whether a subscription was made with this key. One made with another can't be pushed to by this server. */
export function sameKey(subscribedWith: ArrayBuffer | null, key: Uint8Array): boolean {
  if (!subscribedWith) return false;
  const had = new Uint8Array(subscribedWith);
  return had.length === key.length && had.every((b, i) => b === key[i]);
}

/**
 * An iPhone or iPad browser tab: push works there only for an app on the Home Screen.
 * `standalone` exists on those devices alone, and is false in a tab.
 */
export function showInstallHint(nav: { standalone?: boolean }, available: Channel | null): boolean {
  return nav.standalone === false && available !== 'push';
}

/** What the switch does in this browser, for the info icon beside it. */
export function switchHelp(available: Channel): string {
  return available === 'push'
    ? 'A notification on this device when a task needs you, even when Plan desk is closed'
    : 'A desktop notification when a task needs you and this tab is in the background';
}

/**
 * The service worker says a notification was clicked: the place in the app to go to, as a hash.
 * Only a place inside this app counts.
 */
export function placeFrom(data: unknown, origin: string): string | null {
  const message = data as { type?: unknown; url?: unknown } | null;
  if (!message || typeof message !== 'object' || message.type !== 'pm-open' || typeof message.url !== 'string') return null;
  try {
    const to = new URL(message.url, origin);
    return to.origin === origin && to.pathname === '/' ? to.hash || '#/' : null;
  } catch {
    return null;
  }
}

/**
 * The user switched Notify me on. Push where the browser has it; if that fails on a desktop, the
 * open tab notifies instead, as it did before push. The note is shown beside the switch.
 */
export async function switchOn(deps: {
  available: Channel;
  /** What is left without push: 'page' on a desktop, nothing on a phone. */
  fallback: Channel | null;
  /** Asks the browser for permission. */
  allow(): Promise<boolean>;
  /** Subscribes this browser and has the server send a first push. `delivered`: the push service took it. */
  subscribe(): Promise<{ delivered: boolean | null }>;
  /** After a subscribe that failed: nothing stays subscribed, in the browser or on the server. Never throws. */
  undo(): Promise<void>;
  report(e: unknown): void;
}): Promise<{ channel: Channel | null; note: string | null }> {
  if (!(await deps.allow())) return { channel: null, note: "Notifications are blocked for this site in the browser's settings." };
  if (deps.available === 'page') return { channel: 'page', note: null };
  try {
    const { delivered } = await deps.subscribe();
    return { channel: 'push', note: delivered === false ? 'On, but the test notification failed. The reason is on the Problems page.' : null };
  } catch (e) {
    // It may have got half way (subscribed in the browser, or kept by the server whose answer was lost).
    await deps.undo();
    deps.report(e);
    return deps.fallback
      ? { channel: deps.fallback, note: "No push in this browser: you're notified while a tab is open." }
      : { channel: null, note: "Push couldn't be switched on here. The reason is on the Problems page." };
  }
}

/** Starts the service worker and returns this browser's subscription for the server's key, making one if needed. */
export async function browserSubscription(key: string): Promise<PushSubscription> {
  await navigator.serviceWorker.register('/sw.js');
  const registration = await navigator.serviceWorker.ready;
  const bytes = keyBytes(key);
  let subscription = await registration.pushManager.getSubscription();
  // Made with another key (the server's data was replaced): the push service would refuse this server.
  if (subscription && !sameKey(subscription.options.applicationServerKey, bytes)) {
    await subscription.unsubscribe();
    subscription = null;
  }
  return subscription ?? (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes }));
}

/**
 * Ends a subscription. Returns its address, for telling the server; null when there is none.
 * The address comes back even if the browser fails to end it: the server must stop sending to it.
 */
export async function endSubscription(subscription: { endpoint: string; unsubscribe(): Promise<boolean> } | null | undefined): Promise<string | null> {
  if (!subscription) return null;
  const { endpoint } = subscription;
  await subscription.unsubscribe().catch(() => false);
  return endpoint;
}

/** Ends this browser's subscription, if it has one. Registers nothing and asks nothing. */
export async function endBrowserSubscription(): Promise<string | null> {
  const registration = await navigator.serviceWorker.getRegistration();
  return endSubscription(await registration?.pushManager.getSubscription());
}

/**
 * `work`, given `ms` to finish. When it takes longer this fails with `message`, and the work is not
 * left half done: once it does finish, `undo` gets what it made.
 */
export function within<T>(ms: number, work: Promise<T>, undo: (late: T) => void, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      reject(new Error(message));
    }, ms);
    work.then(
      (made) => {
        clearTimeout(timer);
        if (late) undo(made);
        else resolve(made);
      },
      (error) => {
        clearTimeout(timer);
        if (!late) reject(error);
      },
    );
  });
}
