// Web Push with Node's own crypto: no library, no account, no bot. A browser that switched on
// Notify me gives the server a subscription; the server sends it a short encrypted message through
// the browser vendor's push service, which wakes the app's service worker even with no tab open.
// RFC 8030 (the request), RFC 8291 (the message encryption), RFC 8292 (VAPID: who is sending).
import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign } from 'node:crypto';
import { isIP } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { Router } from 'express';
import { DomainError, type ChangeEvent, type Domain } from './domain/tasks.ts';
import { askOf, needsYouText } from './domain/ask.ts';
import type { Status } from './domain/types.ts';
import type { Problems } from './problems.ts';
import { publicPost, type Post } from './publicPost.ts';

export interface VapidKeys {
  /** The P-256 public key, uncompressed (65 bytes), base64url. Browsers subscribe with it. */
  publicKey: string;
  /** The private scalar (32 bytes), base64url. */
  privateKey: string;
}

/** What the service worker shows. `url` is where a click on the notification goes. */
export interface PushMessage {
  title: string;
  body: string;
  url: string;
  tag: string;
}

/** A push service must take a 4096-byte body: 86 of header, 1 of padding and 16 of tag leave this much text. */
export const MAX_PLAINTEXT = 3993;
/** One person's browsers and phones. Past this the oldest subscription is dropped. */
export const MAX_SUBSCRIPTIONS = 20;
const RECORD_SIZE = 4096;
const TOKEN_HOURS = 12;
/** A push the phone couldn't take is kept by the push service for a day: by then the home page says it better. */
const TTL_SECONDS = 24 * 60 * 60;
const SEND_TIMEOUT_MS = 10_000;
/** One notification at a time: a newer one replaces the one before, on the phone and at the push service. */
export const PUSH_TAG = 'pm-needs-you';
const MAX_BODY = 300;

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');
const raw = (text: string) => Buffer.from(text, 'base64url');
const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

// ---------- RFC 8292: the sender's keys and signature ----------

export function generateVapidKeys(): VapidKeys {
  const pair = createECDH('prime256v1');
  pair.generateKeys();
  // The scalar comes without its leading zeros; a key is always 32 bytes.
  const d = pair.getPrivateKey();
  return { publicKey: b64(pair.getPublicKey()), privateKey: b64(Buffer.concat([Buffer.alloc(32 - d.length), d])) };
}

/**
 * The Authorization header for one push service: a token signed with the server's key, saying who
 * sends (`subject`, a contact URL) and to which service. The service checks it against the key the
 * browser subscribed with, so nobody else can push to that browser.
 */
export function vapidAuthorization(endpoint: string, keys: VapidKeys, subject: string, nowMs = Date.now()): string {
  const point = raw(keys.publicKey);
  const key = createPrivateKey({
    key: { kty: 'EC', crv: 'P-256', d: keys.privateKey, x: b64(point.subarray(1, 33)), y: b64(point.subarray(33)) },
    format: 'jwk',
  });
  const part = (o: object) => b64(Buffer.from(JSON.stringify(o)));
  const claims = { aud: new URL(endpoint).origin, exp: Math.floor(nowMs / 1000) + TOKEN_HOURS * 60 * 60, sub: subject };
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part(claims)}`;
  const signature = sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${unsigned}.${b64(signature)}, k=${keys.publicKey}`;
}

// ---------- RFC 8291: the message, readable only by the subscribed browser ----------

/**
 * One aes128gcm record. `fixed` pins the two random inputs, for checking against the RFC's example;
 * every real message gets a new salt and a new sender key pair.
 */
export function encryptPayload(plaintext: Buffer, p256dh: string, auth: string, fixed?: { salt: Buffer; privateKey: Buffer }): Buffer {
  if (plaintext.length > MAX_PLAINTEXT) {
    throw new Error(`The push message is too long: ${plaintext.length} bytes, and a push service takes at most ${MAX_PLAINTEXT}.`);
  }
  const uaPublic = raw(p256dh);
  const sender = createECDH('prime256v1');
  if (fixed) sender.setPrivateKey(fixed.privateKey);
  else sender.generateKeys();
  const asPublic = sender.getPublicKey();
  const salt = fixed?.salt ?? randomBytes(16);
  const derive = (ikm: Buffer, withSalt: Buffer, info: Buffer, length: number) => Buffer.from(hkdfSync('sha256', ikm, withSalt, info, length));
  // The shared secret, mixed with the subscription's own secret and both public keys.
  const ikm = derive(sender.computeSecret(uaPublic), raw(auth), Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32);
  const cek = derive(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = derive(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12);
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  // 0x02 ends the last (here: only) record.
  const sealed = Buffer.concat([cipher.update(plaintext), cipher.update(Buffer.from([2])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header[20] = asPublic.length;
  return Buffer.concat([header, asPublic, sealed]);
}

// ---------- subscriptions and sending ----------

interface Subscription {
  endpoint: string;
  p256dh: string;
  auth: string;
}

const invalid = (message: string) => new DomainError('invalid_input', message);

/**
 * What a browser's PushSubscription.toJSON() gives. The server will POST to `endpoint`, so it must
 * be a public https address: never this machine or a private network.
 */
function checked(input: unknown): Subscription {
  const s = input as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null;
  if (!s || typeof s !== 'object' || typeof s.endpoint !== 'string' || !s.keys || typeof s.keys.p256dh !== 'string' || typeof s.keys.auth !== 'string') {
    throw invalid('That is not a push subscription.');
  }
  let url: URL;
  try {
    url = new URL(s.endpoint);
  } catch {
    throw invalid('The push address is not a URL.');
  }
  // "localhost." names the same host as "localhost".
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const privateName = !host.includes('.') || /\.(local|localhost|localdomain|internal|lan|home|arpa|corp|test|invalid)$/i.test(host);
  if (s.endpoint.length > 2048 || url.protocol !== 'https:' || url.username || url.password || isIP(host) || privateName) {
    throw invalid('The push address must be the https address of a push service.');
  }
  const point = raw(s.keys.p256dh);
  const secret = raw(s.keys.auth);
  if (secret.length !== 16) throw invalid("The subscription's secret must be 16 bytes.");
  try {
    if (point.length !== 65 || point[0] !== 4) throw new Error('not an uncompressed point');
    const probe = createECDH('prime256v1');
    probe.generateKeys();
    probe.computeSecret(point); // throws for a point that is not on the curve
  } catch {
    throw invalid("The subscription's key is not a P-256 public key.");
  }
  return { endpoint: s.endpoint, p256dh: b64(point), auth: b64(secret) };
}

export interface PushOptions {
  /** The `sub` of every token: a contact for the push service, as an https: or mailto: URL. */
  subject: string;
  problems?: Problems;
  /** For tests: stands in for the push services. Otherwise a POST that only reaches public addresses. */
  post?: Post;
}

export function createPush(db: DatabaseSync, opts: PushOptions) {
  const post = opts.post ?? publicPost();
  let keys: VapidKeys | null = null;

  /** Made on first use and kept for good: a new pair would orphan every subscription. */
  function vapid(): VapidKeys {
    if (keys) return keys;
    const read = () => (db.prepare("SELECT value FROM app_meta WHERE key = 'vapid_keys'").get() as { value: string } | undefined)?.value;
    // DO NOTHING: if two starts race, both end up with the pair that was written first.
    if (!read()) db.prepare("INSERT INTO app_meta (key, value) VALUES ('vapid_keys', ?) ON CONFLICT(key) DO NOTHING").run(JSON.stringify(generateVapidKeys()));
    keys = JSON.parse(read()!) as VapidKeys;
    return keys;
  }

  function subscribe(input: unknown): string {
    const s = checked(input);
    db.prepare(
      `INSERT INTO push_subscriptions (endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, created_at = excluded.created_at`,
    ).run(s.endpoint, s.p256dh, s.auth, new Date().toISOString());
    db.prepare(
      'DELETE FROM push_subscriptions WHERE endpoint NOT IN (SELECT endpoint FROM push_subscriptions ORDER BY created_at DESC, rowid DESC LIMIT ?)',
    ).run(MAX_SUBSCRIPTIONS);
    return s.endpoint;
  }

  function unsubscribe(endpoint: string): void {
    db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint);
  }

  function count(): number {
    return (db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').get() as { n: number }).n;
  }

  /** Never the endpoint itself: whoever has it can be sent to. The service's host says enough. */
  function warn(message: string, endpoint: string, more: Record<string, string | number> = {}) {
    opts.problems?.record({ level: 'warning', source: 'server', where: 'push', message, context: { service: new URL(endpoint).host, ...more } });
  }

  /** To every subscribed browser, or to the one at `only`. A failure is recorded, never thrown. */
  async function send(message: PushMessage, only?: string): Promise<{ sent: number; failed: number; removed: number }> {
    const rows = (
      only
        ? db.prepare('SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE endpoint = ?').all(only)
        : db.prepare('SELECT endpoint, p256dh, auth FROM push_subscriptions ORDER BY created_at').all()
    ) as unknown as Subscription[];
    const text = Buffer.from(JSON.stringify(message));
    const outcomes = await Promise.all(
      rows.map(async (s): Promise<'sent' | 'failed' | 'removed'> => {
        try {
          const res = await post(s.endpoint, {
            headers: {
              Authorization: vapidAuthorization(s.endpoint, vapid(), opts.subject),
              'Content-Encoding': 'aes128gcm',
              'Content-Type': 'application/octet-stream',
              TTL: String(TTL_SECONDS),
              Urgency: 'normal',
              // An undelivered push is replaced by the next one rather than queued behind it.
              Topic: PUSH_TAG,
            },
            body: new Uint8Array(encryptPayload(text, s.p256dh, s.auth)),
            timeoutMs: SEND_TIMEOUT_MS,
          });
          if ((res.status === 404 || res.status === 410) && only) {
            // The browser gave this subscription a moment ago, so "gone" is more likely the push
            // service catching up than the truth. It stays; the next push decides.
            warn(`The push service answered ${res.status} to the test notification. If none arrive, switch Notify me off and on again in that browser.`, s.endpoint);
            return 'failed';
          }
          if (res.status === 404 || res.status === 410) {
            // The browser unsubscribed, or the subscription expired: that is how one ends.
            unsubscribe(s.endpoint);
            return 'removed';
          }
          if (res.status >= 200 && res.status < 300) return 'sent';
          warn(`The push service answered ${res.status}.`, s.endpoint, { answer: res.answer.slice(0, 300) });
          return 'failed';
        } catch (e) {
          warn('Could not reach the push service.', s.endpoint, { error: e instanceof Error ? e.message : String(e) });
          return 'failed';
        }
      }),
    );
    const tally = { sent: 0, failed: 0, removed: 0 };
    for (const o of outcomes) tally[o] += 1;
    return tally;
  }

  return { publicKey: () => vapid().publicKey, subscribe, unsubscribe, count, send };
}

export type Push = ReturnType<typeof createPush>;

// ---------- what a push says, and when one goes out ----------

interface Waiting {
  id: number;
  project: string;
  title: string;
  status: Status;
  revision_count: number;
  test_step_count: number;
}

/**
 * The push for the tasks that need the user now and didn't before (`known`), or null without one.
 * One new task is named and a click opens it; several are counted and a click opens the home page.
 */
export function pushFor(known: ReadonlySet<number>, waiting: Waiting[]): PushMessage | null {
  const fresh = waiting.filter((t) => !known.has(t.id));
  if (!fresh.length) return null;
  if (fresh.length === 1) {
    const [t] = fresh;
    return { title: 'Plan desk', body: `${askOf(t)}: #${t.id} ${cut(t.title, 200)} (${cut(t.project, 60)})`, url: `/#/t/${t.id}`, tag: PUSH_TAG };
  }
  const projects = new Map<string, number>();
  for (const t of waiting) projects.set(t.project, (projects.get(t.project) ?? 0) + 1);
  const counts = [...projects].map(([name, needs_you]) => ({ name: cut(name, 60), needs_you }));
  return { title: 'Plan desk', body: cut(needsYouText(counts), MAX_BODY), url: '/#/', tag: PUSH_TAG };
}

/** Looked at this often. */
const LATE_EVERY_MS = 60_000;

/** Tells the owner of a review that cannot start: once each, when there is a browser to tell. */
export function watchLateReviews(
  domain: Pick<Domain, 'lateReviews' | 'toldOfLate'>,
  push: Pick<Push, 'count' | 'send'>,
  opts: { onError?: (e: unknown) => void } = {},
) {
  let running: Promise<void> = Promise.resolve();
  async function look() {
    if (!push.count()) return;
    for (const r of domain.lateReviews()) {
      domain.toldOfLate(r.hand_in);
      await push.send({ title: 'Plan desk', body: cut(`The review waits: #${r.id} ${cut(r.title, 120)} (${cut(r.project, 60)}). ${r.reason}`, MAX_BODY), url: `/#/t/${r.id}`, tag: 'pm-review-waits' });
    }
  }
  const check = () => (running = running.then(look).catch((e) => opts.onError?.(e)));
  const timer = setInterval(check, LATE_EVERY_MS);
  timer.unref();
  return { check, stop: () => clearInterval(timer) };
}

/**
 * Sends a push when a task starts to need the user. Changes that come together (Claude files three
 * tasks) make one push. What already waited when the server started, or while no browser was
 * subscribed, is not news. Neither is a task the user put in front of themselves (a reopening).
 */
export function watchNeedsYou(
  domain: Pick<Domain, 'events' | 'needsYou'>,
  push: Pick<Push, 'count' | 'send'>,
  opts: { delayMs?: number; onError?: (e: unknown) => void } = {},
) {
  let known = new Set(domain.needsYou().map((t) => t.id));
  const own = new Set<number>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending = false;
  let running: Promise<void> = Promise.resolve();

  async function check() {
    pending = false;
    const waiting = domain.needsYou();
    const seen = new Set([...known, ...own]);
    own.clear();
    const message = push.count() > 0 ? pushFor(seen, waiting) : null;
    known = new Set(waiting.map((t) => t.id));
    if (message) await push.send(message);
  }
  const run = () => {
    running = running.then(check).catch((e) => opts.onError?.(e));
    return running;
  };
  function onChange(e: ChangeEvent) {
    if (e.byUser && e.taskId !== null) own.add(e.taskId);
    if (pending) return;
    pending = true;
    timer = setTimeout(run, opts.delayMs ?? 400);
    timer.unref();
  }
  domain.events.on('change', onChange);

  return {
    stop() {
      domain.events.off('change', onChange);
      clearTimeout(timer);
      pending = false;
    },
    /** For tests: do the waiting check now and wait for its push. */
    async flush() {
      if (pending) {
        clearTimeout(timer);
        await run();
      }
      await running;
    },
  };
}

// ---------- the browser's side: /api/push ----------

const HELLO: PushMessage = {
  title: 'Plan desk',
  body: 'Notifications are on. You will hear here when a task needs you.',
  url: '/#/',
  tag: PUSH_TAG,
};

export function pushRouter(push: Push): Router {
  const r = Router();

  /** The key a browser subscribes with. */
  r.get('/key', (_req, res) => {
    res.json({ key: push.publicKey() });
  });

  /**
   * Keeps the browser's subscription. With `hello` (the user just switched Notify me on) a first
   * push goes to that browser, so they see at once that it works; `delivered` says whether the
   * push service took it.
   */
  r.post('/subscribe', async (req, res) => {
    const endpoint = push.subscribe(req.body?.subscription);
    const delivered = req.body?.hello === true ? (await push.send(HELLO, endpoint)).sent === 1 : null;
    res.json({ subscribed: true, delivered });
  });

  r.post('/unsubscribe', (req, res) => {
    push.unsubscribe(String(req.body?.endpoint ?? ''));
    res.json({ subscribed: false });
  });

  return r;
}
