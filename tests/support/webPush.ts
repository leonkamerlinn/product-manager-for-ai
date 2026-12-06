// The other two parties of a web push, for tests: a browser that subscribed, and the push service
// between it and the server.
import assert from 'node:assert/strict';
import { createDecipheriv, createECDH, hkdfSync, randomBytes, type ECDH } from 'node:crypto';
import type { PushMessage } from '../../server/push.ts';
import type { Post } from '../../server/publicPost.ts';

/** What a browser does with a push message: RFC 8291 from the receiving side. */
export function open(body: Buffer, ua: ECDH, authSecret: Buffer): string {
  const salt = body.subarray(0, 16);
  const idLength = body[20];
  const asPublic = body.subarray(21, 21 + idLength);
  const sealed = body.subarray(21 + idLength);
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', ua.computeSecret(asPublic), authSecret, info, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(sealed.subarray(-16));
  const padded = Buffer.concat([d.update(sealed.subarray(0, -16)), d.final()]);
  // One record: the text, then 0x02, then zero padding.
  const end = padded.lastIndexOf(2);
  assert.ok(end >= 0 && padded.subarray(end + 1).every((x) => x === 0), 'the last record ends with 0x02');
  return padded.subarray(0, end).toString();
}

/** A browser's side of a subscription: its key pair and secret, and the JSON it gives the server. */
export function browser(endpoint = `https://push.example.net/send/${randomBytes(8).toString('hex')}`) {
  const ua = createECDH('prime256v1');
  ua.generateKeys();
  const auth = randomBytes(16);
  return {
    ua,
    auth,
    json: { endpoint, keys: { p256dh: ua.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } },
    read: (body: Buffer) => JSON.parse(open(body, ua, auth)) as PushMessage,
  };
}

export interface Sent {
  url: string;
  headers: Record<string, string>;
  body: Buffer;
}

/** A push service that records what it is sent and answers with the given status (201 unless told). */
export function service(answer: (url: string) => number | Error = () => 201) {
  const sent: Sent[] = [];
  const post: Post = async (url, request) => {
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(request.headers)) headers[k.toLowerCase()] = v;
    sent.push({ url, headers, body: Buffer.from(request.body) });
    const a = answer(url);
    if (a instanceof Error) throw a;
    return { status: a, answer: '' };
  };
  /** Waits until `count` requests have arrived. */
  const arrived = async (count: number, withinMs = 3000) => {
    const until = Date.now() + withinMs;
    while (sent.length < count && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
    assert.ok(sent.length >= count, `expected ${count} push request(s), got ${sent.length}`);
  };
  return { sent, post, arrived };
}

/** The claims of the token in a push request's Authorization header. */
export function claims(authorization: string): { aud: string; exp: number; sub: string } {
  const m = /^vapid t=[\w-]+\.([\w-]+)\.[\w-]+, k=[\w-]+$/.exec(authorization);
  assert.ok(m, authorization);
  return JSON.parse(Buffer.from(m[1], 'base64url').toString());
}
