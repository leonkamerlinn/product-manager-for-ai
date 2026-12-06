// A POST that only ever connects to a public address. The server sends web push to an address a
// browser gave it. The address is checked by name when it is kept, but a public-looking name can
// resolve to this machine or a private network, and can change its answer later. So the check sits
// where the connection is made: the lookup that picks the address refuses a private one, and the
// connection goes to exactly the address that was checked.
import { lookup, type LookupAddress } from 'node:dns';
import type { ClientRequest, IncomingMessage, RequestOptions } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

/** One POST and what came back: the status, and the start of the answer's text. */
export type Post = (url: string, request: { headers: Record<string, string>; body: Uint8Array; timeoutMs: number }) => Promise<{ status: number; answer: string }>;

/** The name service: `dns.lookup` asked for every address of a name. */
export type Resolve = (
  hostname: string,
  options: { all: true; family?: number; hints?: number },
  callback: (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void,
) => void;

/** `https.request`, as far as it is used here. */
export type Request = (url: URL, options: RequestOptions, callback: (res: IncomingMessage) => void) => ClientRequest;

/** An answer is kept only this far: enough to say what the service objected to. */
const ANSWER_LIMIT = 2000;

const notPublic = new BlockList();
for (const [prefix, bits] of [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier NAT
  ['127.0.0.0', 8], // this machine
  ['169.254.0.0', 16], // link-local: cloud metadata lives here
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 3], // multicast, reserved, broadcast
] as const) {
  notPublic.addSubnet(prefix, bits, 'ipv4');
}
for (const [prefix, bits] of [
  ['::', 96], // unspecified, this machine, and IPv4 written as ::a.b.c.d
  ['64:ff9b::', 96], // IPv4 behind NAT64
  ['64:ff9b:1::', 48], // IPv4 behind local NAT64
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // IPv4 behind 6to4
  ['fc00::', 7], // private
  ['fe80::', 10], // link-local
  ['fec0::', 10], // site-local, the old private range
  ['ff00::', 8], // multicast
] as const) {
  notPublic.addSubnet(prefix, bits, 'ipv6');
}

/** True for an IP address on the public internet. An IPv4 address inside an IPv6 one (::ffff:a.b.c.d) is judged as IPv4. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  return family !== 0 && !notPublic.check(address, family === 6 ? 'ipv6' : 'ipv4');
}

// Never where the name points: that is the answer of what may be a private name service.
const refused = (host: string, why: string) => Object.assign(new Error(`${host} ${why}`), { code: 'ENOTPUBLIC' });

const system: Resolve = (hostname, options, callback) => lookup(hostname, options, callback);

/**
 * A `lookup` for a connection: the name's addresses, only when every one of them is public.
 * One private address among them refuses the name: which one gets used is not ours to pick.
 */
export function publicLookup(resolve: Resolve = system, isPublic: (address: string) => boolean = isPublicAddress): LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname, { family: options.family as number | undefined, hints: options.hints, all: true }, (err, addresses) => {
      if (err) return callback(err, []);
      if (addresses.length === 0 || !addresses.every((a) => isPublic(a.address))) {
        return callback(refused(hostname, 'does not resolve to a public address.'), []);
      }
      if (options.all) callback(null, addresses);
      else callback(null, addresses[0].address, addresses[0].family);
    });
  };
}

/**
 * The sender. Redirects are not followed, and the connection is not reused: every post makes its
 * own, through the checked lookup. `deps` are for tests.
 */
export function publicPost(deps: { request?: Request; resolve?: Resolve; isPublic?: (address: string) => boolean } = {}): Post {
  const request = deps.request ?? httpsRequest;
  const isPublic = deps.isPublic ?? isPublicAddress;
  const checkedLookup = publicLookup(deps.resolve, isPublic);
  return (url, { headers, body, timeoutMs }) =>
    new Promise((resolve, reject) => {
      const to = new URL(url);
      const host = to.hostname.replace(/^\[|\]$/g, '');
      // An address written out needs no lookup, so the lookup's check would never see it.
      if (isIP(host) && !isPublic(host)) return reject(refused(host, 'is not a public address.'));

      let timer: NodeJS.Timeout | undefined;
      const settle = <T>(finish: (value: T) => void) => (value: T) => {
        clearTimeout(timer);
        finish(value);
      };
      const done = settle(resolve);
      const failed = settle(reject);

      const req = request(to, { method: 'POST', headers: { ...headers, 'Content-Length': String(body.byteLength) }, lookup: checkedLookup, agent: false }, (res) => {
        let answer = '';
        const finish = () => done({ status: res.statusCode ?? 0, answer: answer.slice(0, ANSWER_LIMIT) });
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          answer += chunk;
          if (answer.length < ANSWER_LIMIT) return;
          finish();
          res.destroy();
        });
        res.on('end', finish);
        res.on('error', failed);
      });
      timer = setTimeout(() => req.destroy(new Error(`No answer in ${timeoutMs / 1000} seconds.`)), timeoutMs);
      req.on('error', failed);
      req.end(body);
    });
}
