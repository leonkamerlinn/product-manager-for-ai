// Web Push without a library: the message encryption (RFC 8291), the sender's signature (RFC 8292),
// the stored subscriptions, and when a push goes out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDecipheriv, createECDH, createPublicKey, verify } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { createDomain, DomainError } from '../server/domain/tasks.ts';
import { createProblems } from '../server/problems.ts';
import {
  createPush,
  encryptPayload,
  generateVapidKeys,
  MAX_PLAINTEXT,
  MAX_SUBSCRIPTIONS,
  pushFor,
  vapidAuthorization,
  PUSH_TAG,
  watchLateReviews,
  watchNeedsYou,
  type PushMessage,
} from '../server/push.ts';
import { browser, open, service } from './support/webPush.ts';

const b = (s: string) => Buffer.from(s, 'base64url');

// RFC 8291, section 5 and appendix A.
const RFC = {
  plaintext: 'When I grow up, I want to be a watermelon',
  asPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  uaPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  cek: 'oIhVW04MRdy2XN9CiKLxTg',
  nonce: '4h_95klXJ5E_qnoN',
  message:
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};

function errorCode(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    if (e instanceof DomainError) return e.code;
    throw e;
  }
  return undefined;
}

function setup(answer?: (url: string) => number | Error) {
  const db = openDb(':memory:');
  const problems = createProblems(db);
  const svc = service(answer);
  const push = createPush(db, { subject: 'https://pm.example.com', problems, post: svc.post });
  return { db, problems, push, sent: svc.sent, post: svc.post };
}

const HELLO: PushMessage = { title: 'Plan desk', body: 'A task needs you.', url: '/#/', tag: 'pm-needs-you' };

const quiet = async <T>(fn: () => Promise<T>): Promise<T> => {
  const warn = console.warn;
  const err = console.error;
  console.warn = () => {};
  console.error = () => {};
  try {
    return await fn();
  } finally {
    console.warn = warn;
    console.error = err;
  }
};

// ---------- encryption ----------

test('a message is encrypted as in the RFC 8291 example', () => {
  const body = encryptPayload(Buffer.from(RFC.plaintext), RFC.uaPublic, RFC.auth, { salt: b(RFC.salt), privateKey: b(RFC.asPrivate) });
  // The header: salt, record size, key length, the sender's public key.
  assert.equal(body.subarray(0, 16).toString('base64url'), RFC.salt);
  assert.equal(body.readUInt32BE(16), 4096);
  assert.equal(body[20], 65);
  assert.equal(body.subarray(21, 86).toString('base64url'), RFC.asPublic);
  // The RFC's own content key and nonce open it, so ours were derived the same way.
  const d = createDecipheriv('aes-128-gcm', b(RFC.cek), b(RFC.nonce));
  d.setAuthTag(body.subarray(-16));
  assert.equal(Buffer.concat([d.update(body.subarray(86, -16)), d.final()]).toString(), `${RFC.plaintext}\x02`);
  assert.equal(body.toString('base64url'), RFC.message);
});

test('the browser in the RFC example can read it', () => {
  const ua = createECDH('prime256v1');
  ua.setPrivateKey(b(RFC.uaPrivate));
  const body = encryptPayload(Buffer.from(RFC.plaintext), RFC.uaPublic, RFC.auth, { salt: b(RFC.salt), privateKey: b(RFC.asPrivate) });
  assert.equal(open(body, ua, b(RFC.auth)), RFC.plaintext);
});

test('every message gets its own salt and sender key, and only its browser can read it', () => {
  const to = browser();
  const text = 'Read the plan: #12 Fix the login button (shop) ✓';
  const one = encryptPayload(Buffer.from(text), to.json.keys.p256dh, to.json.keys.auth);
  const two = encryptPayload(Buffer.from(text), to.json.keys.p256dh, to.json.keys.auth);
  assert.equal(open(one, to.ua, to.auth), text);
  assert.equal(open(two, to.ua, to.auth), text);
  assert.notDeepEqual(one.subarray(0, 16), two.subarray(0, 16), 'a new salt');
  assert.notDeepEqual(one.subarray(21, 86), two.subarray(21, 86), 'a new key pair');
  assert.throws(() => open(one, browser().ua, to.auth), 'another browser cannot');
});

test('a message too long for a push service is refused before it is sent', () => {
  const to = browser();
  const fits = encryptPayload(Buffer.alloc(MAX_PLAINTEXT, 'a'), to.json.keys.p256dh, to.json.keys.auth);
  assert.equal(fits.length, 4096, 'the largest body a push service must take');
  assert.throws(() => encryptPayload(Buffer.alloc(MAX_PLAINTEXT + 1, 'a'), to.json.keys.p256dh, to.json.keys.auth), /too long/);
});

// ---------- the sender's signature (VAPID) ----------

test('the Authorization header is a signed token for the push service, good for 12 hours', () => {
  const keys = generateVapidKeys();
  const now = Date.UTC(2026, 11, 6, 9, 0, 0);
  const header = vapidAuthorization('https://push.example.net/send/abc?x=1', keys, 'https://pm.example.com', now);
  const m = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(header);
  assert.ok(m, header);
  assert.deepEqual(JSON.parse(b(m[1]).toString()), { typ: 'JWT', alg: 'ES256' });
  assert.deepEqual(JSON.parse(b(m[2]).toString()), {
    aud: 'https://push.example.net',
    exp: now / 1000 + 12 * 60 * 60,
    sub: 'https://pm.example.com',
  });
  assert.equal(m[4], keys.publicKey);
  const raw = b(keys.publicKey);
  assert.equal(raw.length, 65);
  assert.equal(raw[0], 4, 'an uncompressed P-256 point');
  const key = createPublicKey({
    key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') },
    format: 'jwk',
  });
  const signature = b(m[3]);
  assert.equal(signature.length, 64, 'r and s, not DER');
  assert.equal(verify('sha256', Buffer.from(`${m[1]}.${m[2]}`), { key, dsaEncoding: 'ieee-p1363' }, signature), true);
});

// ---------- subscriptions ----------

test('the server keeps one key pair for good', () => {
  const { db, push } = setup();
  const key = push.publicKey();
  assert.equal(b(key).length, 65);
  assert.equal(push.publicKey(), key);
  assert.equal(createPush(db, { subject: 'https://pm.example.com' }).publicKey(), key, 'the same after a restart');
});

test('a subscription is checked before it is kept', () => {
  const { push } = setup();
  const good = browser().json;
  push.subscribe(good);
  assert.equal(push.count(), 1);
  const bad: unknown[] = [
    null,
    'x',
    {},
    { ...good, endpoint: 'http://push.example.net/send/1' },
    { ...good, endpoint: 'https://localhost/send/1' },
    { ...good, endpoint: 'https://127.0.0.1/send/1' },
    { ...good, endpoint: 'https://[::1]/send/1' },
    { ...good, endpoint: 'https://10.0.0.8:8443/send/1' },
    { ...good, endpoint: 'https://printer.local/send/1' },
    // A dot at the end names the same host.
    { ...good, endpoint: 'https://localhost./send/1' },
    { ...good, endpoint: 'https://printer.local./send/1' },
    { ...good, endpoint: 'https://metadata.google.internal./send/1' },
    { ...good, endpoint: 'https://caddy./send/1' },
    { ...good, endpoint: 'https://nas.localdomain/send/1' },
    { ...good, endpoint: 'https://router.home.arpa/send/1' },
    { ...good, endpoint: 'https://user:secret@push.example.net/send/1' },
    { ...good, endpoint: `https://push.example.net/${'a'.repeat(2100)}` },
    { ...good, endpoint: 'not a url' },
    { ...good, keys: { ...good.keys, p256dh: 'AAAA' } },
    { ...good, keys: { ...good.keys, p256dh: Buffer.alloc(65, 1).toString('base64url') } },
    { ...good, keys: { ...good.keys, auth: 'AAAA' } },
    { ...good, keys: {} },
    { endpoint: good.endpoint },
  ];
  for (const input of bad) assert.equal(errorCode(() => push.subscribe(input)), 'invalid_input', JSON.stringify(input)?.slice(0, 80));
  assert.equal(push.count(), 1);
});

test('subscribing again from the same browser replaces its keys', async () => {
  const { push, sent } = setup();
  const first = browser('https://push.example.net/send/same');
  const second = browser('https://push.example.net/send/same');
  push.subscribe(first.json);
  push.subscribe(second.json);
  assert.equal(push.count(), 1);
  await push.send(HELLO);
  assert.deepEqual(second.read(sent[0].body), HELLO);
});

test('unsubscribing forgets the browser', async () => {
  const { push, sent } = setup();
  const one = browser();
  push.subscribe(one.json);
  push.unsubscribe(one.json.endpoint);
  push.unsubscribe('https://push.example.net/send/never-there');
  assert.equal(push.count(), 0);
  assert.deepEqual(await push.send(HELLO), { sent: 0, failed: 0, removed: 0 });
  assert.equal(sent.length, 0);
});

test('only so many browsers are kept: the oldest goes first', async () => {
  const { push, sent } = setup();
  const all = Array.from({ length: MAX_SUBSCRIPTIONS + 1 }, (_, i) => browser(`https://push.example.net/send/${i}`));
  for (const one of all) push.subscribe(one.json);
  assert.equal(push.count(), MAX_SUBSCRIPTIONS);
  await push.send(HELLO);
  const urls = sent.map((s) => s.url);
  assert.equal(urls.includes(all[0].json.endpoint), false);
  assert.equal(urls.includes(all.at(-1)!.json.endpoint), true);
});

// ---------- sending ----------

test('a push goes to every browser, encrypted for each, with the headers a push service needs', async () => {
  const { push, sent } = setup();
  const phone = browser('https://fcm.example.net/send/phone');
  const laptop = browser('https://updates.example.org/wpush/laptop');
  push.subscribe(phone.json);
  push.subscribe(laptop.json);
  assert.deepEqual(await push.send(HELLO), { sent: 2, failed: 0, removed: 0 });
  assert.equal(sent.length, 2);
  for (const [who, request] of [
    [phone, sent.find((s) => s.url === phone.json.endpoint)!],
    [laptop, sent.find((s) => s.url === laptop.json.endpoint)!],
  ] as const) {
    assert.deepEqual(who.read(request.body), HELLO);
    assert.equal(request.headers['content-encoding'], 'aes128gcm');
    assert.equal(request.headers['content-type'], 'application/octet-stream');
    assert.equal(request.headers.ttl, String(24 * 60 * 60));
    assert.equal(request.headers.urgency, 'normal');
    assert.equal(request.headers.topic, 'pm-needs-you');
    const token = /^vapid t=[\w-]+\.([\w-]+)\.[\w-]+, k=([\w-]+)$/.exec(request.headers.authorization);
    assert.ok(token, request.headers.authorization);
    assert.equal(JSON.parse(b(token[1]).toString()).aud, new URL(request.url).origin, 'signed for that push service');
    assert.equal(token[2], push.publicKey());
  }
});

test('a push can go to one browser only', async () => {
  const { push, sent } = setup();
  const one = browser();
  const other = browser();
  push.subscribe(one.json);
  push.subscribe(other.json);
  assert.deepEqual(await push.send(HELLO, one.json.endpoint), { sent: 1, failed: 0, removed: 0 });
  assert.deepEqual(sent.map((s) => s.url), [one.json.endpoint]);
});

test('a browser the push service no longer knows is forgotten', async () => {
  const gone = browser('https://push.example.net/send/gone');
  const expired = browser('https://push.example.net/send/expired');
  const fine = browser('https://push.example.net/send/fine');
  const { push, problems } = setup((url) => (url.endsWith('/gone') ? 410 : url.endsWith('/expired') ? 404 : 201));
  for (const one of [gone, expired, fine]) push.subscribe(one.json);
  assert.deepEqual(await push.send(HELLO), { sent: 1, failed: 0, removed: 2 });
  assert.equal(push.count(), 1);
  assert.equal(problems.list('open').length, 0, 'that is how a subscription ends, not a problem');
});

test('a test notification that the push service calls gone is recorded, and the subscription is kept', async () => {
  // Seen once with a subscription made a moment before: taking the browser off the list would
  // leave Notify me on with nobody to notify, and nothing on the Problems page to say why.
  const one = browser('https://push.example.net/send/just-made');
  const { push, problems } = setup(() => 410);
  const endpoint = push.subscribe(one.json);
  assert.deepEqual(await quiet(() => push.send(HELLO, endpoint)), { sent: 0, failed: 1, removed: 0 });
  assert.equal(push.count(), 1, 'the next push decides');
  const [warning] = problems.list('warnings');
  assert.equal(warning.where, 'push');
  assert.match(warning.title, /answered 410 to the test notification/i);
  assert.match(warning.detail, /push\.example\.net/);
});

test('a push service that fails keeps the subscription and goes on the Problems page, without the secret address', async () => {
  const one = browser('https://push.example.net/send/SECRET-CAPABILITY');
  const { push, problems } = setup(() => 500);
  push.subscribe(one.json);
  assert.deepEqual(await quiet(() => push.send(HELLO)), { sent: 0, failed: 1, removed: 0 });
  assert.equal(push.count(), 1);
  const [warning] = problems.list('warnings');
  assert.equal(warning.where, 'push');
  assert.match(warning.title, /push service answered 500/i);
  assert.match(warning.detail, /push\.example\.net/);
  assert.doesNotMatch(warning.title + warning.detail, /SECRET-CAPABILITY/);
});

test('the server\'s own sender never connects to a private address', async () => {
  const db = openDb(':memory:');
  const problems = createProblems(db);
  const push = createPush(db, { subject: 'https://pm.example.com', problems }); // no stand-in: the real sender
  // An address the check on names would not have kept: put there by hand.
  const one = browser();
  db.prepare('INSERT INTO push_subscriptions (endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?)').run(
    'https://127.0.0.1:9/send/x',
    one.json.keys.p256dh,
    one.json.keys.auth,
    new Date().toISOString(),
  );
  assert.deepEqual(await quiet(() => push.send(HELLO)), { sent: 0, failed: 1, removed: 0 });
  const [warning] = problems.list('warnings');
  assert.match(warning.title, /could not reach the push service/i);
  assert.match(warning.detail, /not a public address/);
});

test('a push service that cannot be reached keeps the subscription and is recorded', async () => {
  const one = browser();
  const { push, problems } = setup(() => new TypeError('fetch failed'));
  push.subscribe(one.json);
  assert.deepEqual(await quiet(() => push.send(HELLO)), { sent: 0, failed: 1, removed: 0 });
  assert.equal(push.count(), 1);
  assert.match(problems.list('warnings')[0].title, /could not reach the push service/i);
});

// ---------- what a push says ----------

const waiting = (id: number, project: string, more: Partial<{ status: 'waiting_for_me' | 'needs_review'; revision_count: number; test_step_count: number; title: string }> = {}) => ({
  id,
  project,
  title: `Task ${id}`,
  status: 'waiting_for_me' as const,
  revision_count: 1,
  test_step_count: 0,
  ...more,
});

test('one new task: the push names it and opens it', () => {
  assert.deepEqual(pushFor(new Set([1]), [waiting(1, 'shop'), waiting(12, 'shop', { title: 'Fix the login button' })]), {
    title: 'Plan desk',
    body: 'Read the plan: #12 Fix the login button (shop)',
    url: '/#/t/12',
    tag: 'pm-needs-you',
  });
  assert.equal(pushFor(new Set(), [waiting(3, 'blog', { status: 'needs_review', test_step_count: 4 })])!.body, 'Test 4 steps: #3 Task 3 (blog)');
  assert.equal(pushFor(new Set(), [waiting(3, 'blog', { status: 'needs_review' })])!.body, 'Review the work: #3 Task 3 (blog)');
  assert.equal(pushFor(new Set(), [waiting(3, 'blog', { revision_count: 2 })])!.body, 'Read plan revision 2: #3 Task 3 (blog)');
});

test('several new tasks: the push counts what waits and opens the home page', () => {
  const now = [waiting(1, 'shop'), waiting(2, 'shop'), waiting(3, 'blog')];
  assert.deepEqual(pushFor(new Set([1]), now), {
    title: 'Plan desk',
    body: '3 tasks need you: 2 in shop, 1 in blog.',
    url: '/#/',
    tag: 'pm-needs-you',
  });
  assert.equal(pushFor(new Set(), [waiting(1, 'shop'), waiting(2, 'shop')])!.body, '2 tasks need you in shop.');
});

test('nothing new: no push', () => {
  assert.equal(pushFor(new Set([1, 2]), [waiting(1, 'shop'), waiting(2, 'shop')]), null);
  assert.equal(pushFor(new Set([1, 2]), [waiting(2, 'shop')]), null, 'one was answered');
  assert.equal(pushFor(new Set(), []), null);
});

test('a very long title is cut, so the message always fits', () => {
  const long = pushFor(new Set(), [waiting(7, 'shop', { title: 'x'.repeat(5000) })])!;
  assert.ok(long.body.length <= 300, String(long.body.length));
  assert.match(long.body, /^Read the plan: #7 x+… \(shop\)$/);
});

// ---------- when a push goes out ----------

function world() {
  const db = openDb(':memory:');
  const domain = createDomain(db, { uploadsDir: mkdtempSync(join(tmpdir(), 'pm-push-')) });
  domain.registerProject('shop');
  const messages: PushMessage[] = [];
  const push = {
    count: () => 1,
    send: async (m: PushMessage) => {
      messages.push(m);
      return { sent: 1, failed: 0, removed: 0 };
    },
  };
  const plan = (title: string) => {
    const t = domain.createTask({ project: 'shop', kind: 'issue', title, body: '', released: true });
    domain.claimTask(t.id);
    domain.submitPlan(t.id, { plan: 'p' });
    return t;
  };
  return { domain, messages, push, plan };
}

test('a push goes out when a task starts to need the user, and not for what already did', async () => {
  const { domain, messages, push, plan } = world();
  const old = plan('Was waiting before the server started');
  const watch = watchNeedsYou(domain, push, { delayMs: 0 });
  await watch.flush();
  assert.equal(messages.length, 0);

  const t = plan('Fix the login button');
  await watch.flush();
  assert.deepEqual(messages.map((m) => m.body), [`Read the plan: #${t.id} Fix the login button (shop)`]);

  // The user's own moves don't push: answering one, editing another.
  domain.sendMessage(t.id, 'accept', domain.previewMessage(t.id, 'accept').hash);
  domain.setPriority(old.id, 'high');
  await watch.flush();
  assert.equal(messages.length, 1);

  // The same task needs the user again later: that is news.
  domain.startImplementation(t.id);
  domain.submitForReview(t.id, 'Fixed.');
  await watch.flush();
  assert.deepEqual(messages.map((m) => m.body).slice(1), [`Review the work: #${t.id} Fix the login button (shop)`]);
  watch.stop();
});

test('a review that cannot start is pushed once, and not before a browser asked for it', async () => {
  const waiting = [{ id: 7, title: 'Add the export', project: 'shop', hand_in: 3, reason: 'Every profile has reached its usage limit.' }];
  const messages: PushMessage[] = [];
  let browsers = 0;
  const watch = watchLateReviews(
    { lateReviews: () => waiting, toldOfLate: (h) => void waiting.splice(waiting.findIndex((w) => w.hand_in === h), 1) },
    { count: () => browsers, send: async (m) => (messages.push(m), { sent: 1, failed: 0, removed: 0 }) },
  );
  await watch.check();
  assert.deepEqual(messages, []);
  browsers = 1;
  await watch.check();
  await watch.check();
  watch.stop();
  assert.equal(messages.length, 1);
  const [told] = messages as PushMessage[];
  assert.deepEqual([told.body, told.url], ['The review waits: #7 Add the export (shop). Every profile has reached its usage limit.', '/#/t/7']);
  assert.notEqual(told.tag, PUSH_TAG, 'it does not take the place of what needs the owner');
});

test("reopening a task is the user's own move: no push for it, and Claude's next one still pushes", async () => {
  const { domain, messages, push, plan } = world();
  const watch = watchNeedsYou(domain, push, { delayMs: 0 });
  const t = plan('Fix the login button');
  domain.sendMessage(t.id, 'accept', domain.previewMessage(t.id, 'accept').hash);
  domain.startImplementation(t.id);
  domain.submitForReview(t.id, 'Fixed.');
  domain.markDone(t.id);
  await watch.flush();
  const before = messages.length;

  // Back to the user's own review: they know, they just did it.
  domain.reopenTask(t.id);
  assert.equal(domain.needsYou().some((x) => x.id === t.id), true);
  await watch.flush();
  assert.equal(messages.length, before);

  // Claude's work on another task at the same moment as a reopening is still news.
  domain.markDone(t.id);
  await watch.flush();
  domain.reopenTask(t.id);
  const other = plan('Another');
  await watch.flush();
  assert.deepEqual(messages.slice(before).map((m) => m.body), [`Read the plan: #${other.id} Another (shop)`]);
  watch.stop();
});

test('tasks that arrive together make one push', async () => {
  const { domain, messages, push, plan } = world();
  const watch = watchNeedsYou(domain, push, { delayMs: 0 });
  plan('One');
  plan('Two');
  await watch.flush();
  assert.deepEqual(messages.map((m) => m.body), ['2 tasks need you in shop.']);
  watch.stop();
  plan('After the watch stopped');
  await watch.flush();
  assert.equal(messages.length, 1);
});

test('with no browser subscribed nothing is sent, and the first subscriber is not told old news', async () => {
  const { domain, messages, push, plan } = world();
  let subscribed = 0;
  const watch = watchNeedsYou(domain, { ...push, count: () => subscribed }, { delayMs: 0 });
  plan('While nobody listens');
  await watch.flush();
  assert.deepEqual(messages, []);
  subscribed = 1;
  domain.setPriority(1, 'low');
  await watch.flush();
  assert.deepEqual(messages, [], 'it was already waiting');
  watch.stop();
});
