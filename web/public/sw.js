// Plan desk's service worker. It exists for one thing: to show a notification when the server
// pushes one, with no tab open. It caches nothing and answers no requests, so the app always
// loads from the server.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

/** Only a place inside this app: '/#/t/12'. Anything else opens the home page. */
function place(url) {
  try {
    const to = new URL(typeof url === 'string' ? url : '/', self.location.origin);
    return to.origin === self.location.origin && to.pathname === '/' ? '/' + to.hash : '/';
  } catch {
    return '/';
  }
}

self.addEventListener('push', (event) => {
  let message = {};
  try {
    message = (event.data && event.data.json()) || {};
  } catch {
    // unreadable: still say something, below
  }
  const text = (value, fallback) => (typeof value === 'string' && value ? value : fallback);
  // Always show one: a browser cancels the subscription of a worker that takes pushes silently.
  event.waitUntil(
    self.registration.showNotification(text(message.title, 'Plan desk'), {
      body: text(message.body, 'A task needs you.'),
      // One notification at a time: a newer one replaces the one before, and still makes a sound.
      tag: text(message.tag, 'pm-needs-you'),
      renotify: true,
      icon: '/icon-192.png',
      data: { url: place(message.url) },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = place(event.notification.data && event.notification.data.url);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const open = windows.find((w) => w.focused) || windows[0];
      if (!open) return self.clients.openWindow(url);
      // The app is open: it goes to the task itself, without a reload that would lose typed text.
      open.postMessage({ type: 'pm-open', url });
      return open.focus();
    })(),
  );
});

// The browser replaced the subscription on its own (rare): tell the server the new one, or the
// pushes stop until the app is opened again.
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      const { key } = await (await fetch('/api/push/key')).json();
      const subscription = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      await fetch('/api/push/subscribe', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ subscription: subscription.toJSON() }),
      });
    })().catch(() => {
      // signed out, or offline: the page sends the subscription the next time it is opened
    }),
  );
});
