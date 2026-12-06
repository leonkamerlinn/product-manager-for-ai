// Notify me, for the app shell: the state of the switch, and what happens around it.
import { createContext, useEffect, useRef, useState } from 'react';
import { api, type ProjectInfo } from './api.ts';
import { allowNotifications, isNotifyChoice, needsYouText, notificationsGranted, notifyChoice, setFavicon, shouldNotify, showNotification, storeNotifyChoice } from './notify.ts';
import { browserSubscription, capabilities, channelFor, chosenChannel, endBrowserSubscription, placeFrom, showInstallHint, storedChoice, switchOn, within, type Channel } from './push.ts';
import { reportProblem } from './report.ts';

export interface NotifyState {
  /** How this browser can notify; null when it can't (no switch). */
  available: Channel | null;
  on: boolean;
  busy: boolean;
  /** Why it isn't on, or what is limited. Shown by the switch. */
  note: string | null;
  toggle: () => void;
  /** An iPhone or iPad browser tab: the app must be on the Home Screen before it can notify. */
  installHint: boolean;
  /** Before signing out: this browser stops being notified. Never fails and never takes long. */
  leave: () => Promise<void>;
}

export const NotifyContext = createContext<NotifyState | null>(null);

/** A browser without a push service may never answer: the switch must not stay busy for good. */
const SUBSCRIBE_TIMEOUT_MS = 12_000;
/** The server sends a first push before it answers, and gives the push service 10 seconds. */
const SERVER_TIMEOUT_MS = 15_000;
/** Signing out waits no longer than this for the subscription to end. */
const LEAVE_TIMEOUT_MS = 3_000;

/** This browser stops being notified: its subscription ends and the server forgets it. Never throws. */
async function forget(): Promise<void> {
  const endpoint = await endBrowserSubscription().catch(() => null);
  if (endpoint) await api.pushUnsubscribe(endpoint).catch(() => {});
}

/**
 * Subscribes this browser and gives the server the subscription. `switching`: the user is switching
 * Notify me on, so the server sends a first push, and a step that answers after its time limit is
 * undone: by then the switch has said that it failed. On a visit's own re-sync a late answer is kept.
 */
async function subscribe(switching: boolean): Promise<{ delivered: boolean | null }> {
  const { key } = await within(SERVER_TIMEOUT_MS, api.pushKey(), () => {}, 'Plan desk did not answer in time.');
  const subscription = await within(
    SUBSCRIBE_TIMEOUT_MS,
    browserSubscription(key),
    (late) => {
      if (switching) void late.unsubscribe().catch(() => {});
    },
    'The browser did not answer the push subscription in time.',
  );
  return within(
    SERVER_TIMEOUT_MS,
    api.pushSubscribe(subscription.toJSON(), switching),
    () => {
      if (switching) void forget();
    },
    'Plan desk did not answer the push subscription in time.',
  );
}

/**
 * `projects` and `total` are what needs the user now; `open` goes to a place in the app (a hash).
 * Also keeps the dot on the tab's icon.
 */
export function useNotify(projects: ProjectInfo[] | null, total: number, open: (hash: string) => void): NotifyState {
  const [can] = useState(capabilities);
  const available = channelFor(can);
  const [channel, setChannel] = useState<Channel | null>(() => chosenChannel(notifyChoice(), notificationsGranted(), available));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  // The choice as it is now, for work that finishes after a later click.
  const current = useRef(channel);
  const choose = (next: Channel | null) => {
    current.current = next;
    storeNotifyChoice(storedChoice(next));
    setChannel(next);
  };

  // One thing at a time: the visit's own sync must not cross a click on the switch.
  const turn = useRef<Promise<unknown>>(Promise.resolve());
  function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const mine = turn.current.then(work, work);
    turn.current = mine.catch(() => {});
    return mine;
  }

  // A dot on the tab's icon while anything needs the user. And, without push, a notification from
  // this tab when the count rises while it is in the background. With push the service worker
  // shows it, so the page stays quiet.
  const lastCount = useRef<number | null>(null);
  useEffect(() => {
    if (!projects) return;
    setFavicon(total > 0);
    if (shouldNotify(lastCount.current, total, document.hidden, channel === 'page')) {
      showNotification(needsYouText(projects), () => open('#/'));
    }
    lastCount.current = total;
  }, [projects, total, channel]);

  // On every visit with the switch on: the server gets this browser's current subscription
  // (browsers replace them now and then). A choice made before push existed moves over to push.
  // With the switch off, a subscription that was left behind ends: off means no notifications.
  useEffect(() => {
    if (available !== 'push') return;
    void inTurn(async () => {
      if (!current.current) return forget();
      try {
        await subscribe(false);
        if (current.current === 'page') choose('push');
      } catch {
        // offline, or this browser has no push service: it stays as it was
      }
    });
  }, []);

  // Another tab switched it: this one shows the same.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (!isNotifyChoice(e)) return;
      const next = chosenChannel(notifyChoice(), notificationsGranted(), available);
      current.current = next;
      setChannel(next);
      setNote(null);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [available]);

  // A click on a notification while the app is open: the service worker says where to go.
  useEffect(() => {
    if (!can.worker) return;
    const onMessage = (e: MessageEvent) => {
      const hash = placeFrom(e.data, window.location.origin);
      if (hash) open(hash);
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [can.worker, open]);

  async function toggle() {
    if (busy || !available) return;
    setNote(null);
    setBusy(true);
    try {
      await inTurn(async () => {
        const was = current.current;
        if (was) {
          choose(null);
          if (was === 'push') await forget();
          return;
        }
        setNote('Switching on…');
        const result = await switchOn({
          available,
          fallback: channelFor({ ...can, worker: false }),
          // Asked at once, inside the click: a browser shows its question only then.
          allow: allowNotifications,
          subscribe: () => subscribe(true),
          undo: forget,
          report: (e) => {
            const err = e instanceof Error ? e : new Error(String(e));
            // The browser's limit, not a fault of the app: a warning.
            reportProblem({ message: `Push could not be switched on: ${err.name}: ${err.message}`, stack: err.stack, level: 'warning' });
          },
        });
        choose(result.channel);
        setNote(result.note);
      });
    } finally {
      setBusy(false);
    }
  }

  return {
    available,
    on: channel !== null,
    busy,
    note,
    toggle: () => void toggle(),
    installHint: showInstallHint(navigator as { standalone?: boolean }, available),
    leave: () => (available === 'push' ? within(LEAVE_TIMEOUT_MS, inTurn(forget), () => {}, 'slow').catch(() => {}) : Promise.resolve()),
  };
}
