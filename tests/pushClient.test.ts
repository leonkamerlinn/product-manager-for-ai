// The browser's side of Notify me: which way of notifying a browser has, what the stored choice
// means, and the small conversions around a push subscription.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { channelFor, chosenChannel, endSubscription, keyBytes, placeFrom, sameKey, showInstallHint, storedChoice, switchHelp, switchOn, within } from '../web/src/push.ts';

test('a browser with a service worker gets push; a desktop browser without one notifies from the open tab', () => {
  assert.equal(channelFor({ notification: true, worker: true, coarse: false }), 'push');
  assert.equal(channelFor({ notification: true, worker: true, coarse: true }), 'push', 'a phone');
  assert.equal(channelFor({ notification: true, worker: false, coarse: false }), 'page');
  assert.equal(channelFor({ notification: true, worker: false, coarse: true }), null, "a phone's page cannot show one itself");
  assert.equal(channelFor({ notification: false, worker: true, coarse: false }), null);
});

test('the switch is on only while the browser still allows notifications', () => {
  assert.equal(chosenChannel('push', true, 'push'), 'push');
  assert.equal(chosenChannel('1', true, 'page'), 'page');
  assert.equal(chosenChannel('1', true, 'push'), 'page', 'switched on before push existed: still the open tab, until it is moved over');
  assert.equal(chosenChannel('push', true, 'page'), null, 'push is gone from this browser');
  assert.equal(chosenChannel('push', false, 'push'), null, 'permission was taken back');
  assert.equal(chosenChannel('1', true, null), null);
  assert.equal(chosenChannel(null, true, 'push'), null);
  assert.equal(chosenChannel('yes', true, 'push'), null);
});

test('the choice is stored in a way older pages understand', () => {
  assert.equal(storedChoice('page'), '1');
  assert.equal(storedChoice('push'), 'push');
  assert.equal(storedChoice(null), null);
  for (const channel of ['page', 'push'] as const) assert.equal(chosenChannel(storedChoice(channel), true, channel), channel);
});

test("the server's key becomes the bytes a browser subscribes with", () => {
  const key = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 0xfb)]);
  const bytes = keyBytes(key.toString('base64url'));
  assert.equal(bytes.length, 65);
  assert.deepEqual(Buffer.from(bytes), key);
  // base64url: '-' and '_' and no padding
  assert.deepEqual([...keyBytes('-_8')], [0xfb, 0xff]);
});

test('a subscription made with another key is recognised', () => {
  const key = keyBytes(Buffer.from([4, 1, 2, 3]).toString('base64url'));
  assert.equal(sameKey(new Uint8Array([4, 1, 2, 3]).buffer, key), true);
  assert.equal(sameKey(new Uint8Array([4, 1, 2, 9]).buffer, key), false);
  assert.equal(sameKey(new Uint8Array([4, 1, 2]).buffer, key), false);
  assert.equal(sameKey(null, key), false);
});

test('an iPhone browser tab is told to add the app to the Home Screen', () => {
  assert.equal(showInstallHint({ standalone: false }, null), true, 'Safari on iPhone: no push until installed');
  assert.equal(showInstallHint({ standalone: true }, 'push'), false, 'installed');
  assert.equal(showInstallHint({ standalone: true }, null), false, 'installed on an iPhone too old for push: nothing to suggest');
  assert.equal(showInstallHint({}, null), false, 'not an iPhone');
  assert.equal(showInstallHint({}, 'push'), false);
});

test('the switch says what it does here', () => {
  assert.match(switchHelp('push'), /even when Plan desk is closed/);
  assert.match(switchHelp('page'), /this tab is in the background/);
});

test('a click on a notification goes to a place inside the app only', () => {
  const origin = 'https://pm.example.com';
  assert.equal(placeFrom({ type: 'pm-open', url: '/#/t/12' }, origin), '#/t/12');
  assert.equal(placeFrom({ type: 'pm-open', url: '/#/' }, origin), '#/');
  assert.equal(placeFrom({ type: 'pm-open', url: '/' }, origin), '#/');
  assert.equal(placeFrom({ type: 'pm-open', url: 'https://evil.example/#/t/12' }, origin), null);
  assert.equal(placeFrom({ type: 'pm-open', url: '//evil.example/#/t/12' }, origin), null);
  assert.equal(placeFrom({ type: 'pm-open', url: '/login#/t/12' }, origin), null, 'another page of the site');
  assert.equal(placeFrom({ type: 'other', url: '/#/t/12' }, origin), null);
  assert.equal(placeFrom({ type: 'pm-open' }, origin), null);
  assert.equal(placeFrom(null, origin), null);
  assert.equal(placeFrom('pm-open', origin), null);
});

// ---------- switching it on ----------

function switching(over: Partial<Parameters<typeof switchOn>[0]> = {}) {
  const reported: unknown[] = [];
  const undone = { count: 0 };
  const deps: Parameters<typeof switchOn>[0] = {
    available: 'push',
    fallback: 'page',
    allow: async () => true,
    subscribe: async () => ({ delivered: true }),
    undo: async () => {
      undone.count++;
    },
    report: (e) => reported.push(e),
    ...over,
  };
  return { reported, undone, result: switchOn(deps) };
}

test('switching on: push when the browser has it', async () => {
  const { result, reported } = switching();
  assert.deepEqual(await result, { channel: 'push', note: null });
  assert.equal(reported.length, 0);
});

test('switching on: a browser that says no keeps the switch off and says where to change it', async () => {
  let asked = false;
  const { result } = switching({ allow: async () => false, subscribe: async () => ((asked = true), { delivered: true }) });
  assert.deepEqual(await result, { channel: null, note: "Notifications are blocked for this site in the browser's settings." });
  assert.equal(asked, false, 'nothing is subscribed without permission');
});

test('switching on: a desktop browser without push notifies from the open tab', async () => {
  let asked = false;
  const { result } = switching({ available: 'page', fallback: 'page', subscribe: async () => ((asked = true), { delivered: true }) });
  assert.deepEqual(await result, { channel: 'page', note: null });
  assert.equal(asked, false);
});

test('switching on: when push fails on a desktop the open tab takes over, and the reason is reported', async () => {
  const failure = new Error('Registration failed - push service not available');
  const { result, reported } = switching({ subscribe: async () => Promise.reject(failure) });
  assert.deepEqual(await result, { channel: 'page', note: "No push in this browser: you're notified while a tab is open." });
  assert.deepEqual(reported, [failure]);
});

test('switching on: when push fails on a phone the switch stays off', async () => {
  const { result, reported } = switching({ fallback: null, subscribe: async () => Promise.reject(new Error('nope')) });
  assert.deepEqual(await result, { channel: null, note: "Push couldn't be switched on here. The reason is on the Problems page." });
  assert.equal(reported.length, 1);
});

test('switching on: a first push that the push service refused is said, with the switch on', async () => {
  const { result } = switching({ subscribe: async () => ({ delivered: false }) });
  assert.deepEqual(await result, { channel: 'push', note: 'On, but the test notification failed. The reason is on the Problems page.' });
});

test('switching on: a push that failed half way leaves nothing subscribed behind the switch', async () => {
  const failed = switching({ fallback: null, subscribe: async () => Promise.reject(new Error('the server did not answer')) });
  assert.equal((await failed.result).channel, null);
  assert.equal(failed.undone.count, 1, 'the browser and the server forget the subscription');

  const fine = switching();
  await fine.result;
  assert.equal(fine.undone.count, 0);
  const refused = switching({ allow: async () => false });
  await refused.result;
  assert.equal(refused.undone.count, 0);
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('work that finishes in time gives its result', async () => {
  const undone: string[] = [];
  assert.equal(await within(200, sleep(5).then(() => 'made'), (late) => undone.push(late), 'Too slow.'), 'made');
  await assert.rejects(within<string>(200, Promise.reject(new Error('refused')), (late) => undone.push(late), 'Too slow.'), /refused/);
  assert.deepEqual(undone, []);
});

test('work that takes too long fails, and what it makes later is undone', async () => {
  const undone: string[] = [];
  const slow = sleep(40).then(() => 'made late');
  await assert.rejects(within(5, slow, (late) => undone.push(late), 'Too slow.'), /^Error: Too slow\.$/);
  assert.equal(undone.length, 0, 'not yet');
  await slow;
  assert.deepEqual(undone, ['made late']);

  // Work that fails after the limit is nobody's problem any more.
  const failing: Promise<string> = sleep(20).then(() => Promise.reject(new Error('late failure')));
  await assert.rejects(within(5, failing, (late) => undone.push(late), 'Too slow.'), /Too slow/);
  await failing.catch(() => {});
  assert.deepEqual(undone, ['made late']);
});

test("ending a subscription gives its address for the server, even when the browser can't end it", async () => {
  assert.equal(await endSubscription(null), null);
  assert.equal(await endSubscription(undefined), null);
  let ended = 0;
  assert.equal(await endSubscription({ endpoint: 'https://push.example.net/send/1', unsubscribe: async () => (ended++, true) }), 'https://push.example.net/send/1');
  assert.equal(ended, 1);
  assert.equal(
    await endSubscription({ endpoint: 'https://push.example.net/send/2', unsubscribe: () => Promise.reject(new Error('InvalidStateError')) }),
    'https://push.example.net/send/2',
    'the server must stop sending to it all the same',
  );
});

/** The service worker, run with a stand-in for the browser around it. */
function worker(windows: { focused: boolean; got: unknown[] }[] = []) {
  const handlers = new Map<string, (event: unknown) => void>();
  const shown: { title: string; options: { body: string; tag: string; data: { url: string } } }[] = [];
  const opened: string[] = [];
  const self = {
    location: { origin: 'https://pm.example.com' },
    addEventListener: (type: string, handler: (event: unknown) => void) => handlers.set(type, handler),
    skipWaiting: () => {},
    registration: {
      showNotification: async (title: string, options: (typeof shown)[number]['options']) => {
        shown.push({ title, options });
      },
    },
    clients: {
      claim: async () => {},
      matchAll: async () =>
        windows.map((w) => ({ focused: w.focused, postMessage: (m: unknown) => w.got.push(JSON.parse(JSON.stringify(m))), focus: async () => {} })),
      openWindow: async (url: string) => {
        opened.push(url);
      },
    },
  };
  vm.runInNewContext(readFileSync(new URL('../web/public/sw.js', import.meta.url), 'utf8'), { self, URL });
  async function fire(type: string, event: object) {
    const waits: Promise<unknown>[] = [];
    handlers.get(type)!({ ...event, waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
  }
  return {
    shown,
    opened,
    push: (message: unknown) => fire('push', { data: { json: () => (message === undefined ? JSON.parse('not json') : message) } }),
    click: (url: unknown) => fire('notificationclick', { notification: { close: () => {}, data: { url } } }),
  };
}

test('the worker shows every push as a notification', async () => {
  const w = worker();
  await w.push({ title: 'Plan desk', body: 'Read the plan: #12 Fix the login button (shop)', url: '/#/t/12', tag: 'pm-needs-you' });
  await w.push(undefined);
  await w.push({ title: 7, body: '' });
  assert.deepEqual(
    w.shown.map((n) => [n.title, n.options.body, n.options.tag, n.options.data.url]),
    [
      ['Plan desk', 'Read the plan: #12 Fix the login button (shop)', 'pm-needs-you', '/#/t/12'],
      ['Plan desk', 'A task needs you.', 'pm-needs-you', '/'],
      ['Plan desk', 'A task needs you.', 'pm-needs-you', '/'],
    ],
    'unreadable or empty: it still says something',
  );
});

test('a notification opens only a place inside the app', async () => {
  const w = worker();
  const urls = ['/#/t/12', '/#/', '/', 'https://pm.example.com/#/problems', 'https://evil.example/#/t/1', '//evil.example/x', '/logout', '/api/attachments/3/file', 'javascript:alert(1)', 42];
  for (const url of urls) await w.push({ url });
  assert.deepEqual(
    w.shown.map((n) => n.options.data.url),
    ['/#/t/12', '/#/', '/', '/#/problems', '/', '/', '/', '/', '/', '/'],
  );
});

test('a click on a notification tells an open app where to go, and opens the app when it is closed', async () => {
  const background = { focused: false, got: [] as unknown[] };
  const front = { focused: true, got: [] as unknown[] };
  const open = worker([background, front]);
  await open.click('/#/t/12');
  assert.deepEqual(front.got, [{ type: 'pm-open', url: '/#/t/12' }], 'the window in front goes there, without a reload');
  assert.deepEqual(background.got, []);
  assert.deepEqual(open.opened, []);

  const closed = worker();
  await closed.click('/#/t/12');
  await closed.click('/logout');
  assert.deepEqual(closed.opened, ['/#/t/12', '/']);
});
