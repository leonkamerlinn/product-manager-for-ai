// The runner's sign-in to a hosted Plan desk. `login` is the owner's part, once, at a browser:
// the runner registers itself as a client, the owner gives the password on Plan desk's consent
// page, and the runner gets its own kind of token (the `runner` scope: it opens /runner and
// nothing else). `tokenSource` is the unattended part: it hands out the access token and renews
// it before it expires.
//
// A renewal replaces the refresh token, so it is one request at a time (in this process and across
// the runner's processes), and the new pair is on disk before anyone uses it: a runner that dies
// in between must still find a refresh token that works. An answer lost on the way is asked for
// again with the same refresh token; Plan desk allows that for a minute.
//
// A Plan desk in local mode has no sign-in: there is no credentials file and no token.
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { withFileLock } from './lock.ts';

export const RUNNER_SCOPE = 'runner';
/** The token is renewed when less than this is left of it. */
const EARLY_MS = 5 * 60_000;
/** A token with less than this left is not handed out: the call it is for would arrive with a dead one. */
const SPENT_MS = 30_000;
const CALL_TIMEOUT_MS = 15_000;
/** After a renewal that failed, how long until the next one is tried. Shorter than Plan desk's minute for a lost answer. */
const HOLD_AFTER_LOST_MS = 20_000;
/** The same, when Plan desk answered and said no for now (too many requests, a fault of its own). */
const HOLD_AFTER_REFUSED_MS = 60_000;

/** Nothing but the owner at a browser helps now. `status` reads like Plan desk's own refusal of a token. */
export class SignInNeeded extends Error {
  status = 401;
  constructor(why: string) {
    super(`${why} Sign in again: npm run runner -- login`);
    this.name = 'SignInNeeded';
  }
}

/** A renewal that did not work this time. */
class RenewFailed extends Error {
  holdMs: number;
  constructor(why: string, holdMs: number) {
    super(`The runner's sign-in could not be renewed: ${why} It is tried again shortly.`);
    this.holdMs = holdMs;
  }
}

const Stored = z.object({
  /** The Plan desk these are for (its origin). They are never sent to another. */
  server: z.string().min(1),
  client_id: z.string().min(1),
  token_endpoint: z.string().min(1),
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  /** When the access token ends, in epoch milliseconds. */
  expires_at: z.number(),
  scope: z.string(),
});
export type Credentials = z.infer<typeof Stored>;

export const credentialsPath = (home: string) => join(home, 'credentials.json');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const FORM = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };

function originOf(server: string): string | null {
  try {
    return new URL(server).origin;
  } catch {
    return null;
  }
}

export function readCredentials(home: string): Credentials | null {
  try {
    const parsed = Stored.safeParse(JSON.parse(readFileSync(credentialsPath(home), 'utf8')));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Whole or not at all, and never readable by another user of the Mac, not even for a moment. */
function writeCredentials(home: string, c: Credentials): void {
  mkdirSync(home, { recursive: true });
  const tmp = join(home, `.credentials.json.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  writeFileSync(tmp, JSON.stringify(c, null, 2) + '\n', { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, credentialsPath(home));
}

// ---------- signing in ----------

export interface LoginOptions {
  server: string;
  home: string;
  /** Opens an address in the owner's browser. */
  open: (url: string) => void | Promise<void>;
  log?: (line: string) => void;
  /** How long the owner has at the browser. Default: five minutes. */
  timeoutMs?: number;
}

interface Metadata {
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint: string;
}

async function ask(url: string, init: RequestInit, server: string): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
  } catch (e) {
    throw new Error(`Plan desk at ${server} could not be reached: ${(e as Error).message}.`);
  }
}

const json = async (res: Response): Promise<Record<string, unknown> | null> => {
  try {
    const body: unknown = await res.json();
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

/** How to sign in to the Plan desk at `server`; null when it is one in local mode, which has no sign-in. */
async function metadata(server: string): Promise<Metadata | null> {
  const res = await ask(`${server}/.well-known/oauth-authorization-server`, { headers: { accept: 'application/json' } }, server);
  const meta = res.ok ? await json(res) : (await res.body?.cancel(), null);
  if (meta && [meta.authorization_endpoint, meta.token_endpoint, meta.registration_endpoint].every((v) => typeof v === 'string' && v)) {
    return meta as unknown as Metadata;
  }
  // No sign-in on offer. A Plan desk in local mode says that it is one (asking leaves no trace there).
  const probe = await ask(`${server}/api/config`, { headers: { accept: 'application/json' }, redirect: 'manual' }, server);
  const said = probe.status === 200 ? await json(probe) : (await probe.body?.cancel(), null);
  if (said?.publicMode === false) return null;
  if (said?.publicMode === true || probe.status === 401) throw new Error(`Plan desk at ${server} asks for a sign-in but does not say how to do one.`);
  throw new Error(`No Plan desk answers at ${server}. Check "server" in the runner's config.`);
}

/**
 * Whether the Plan desk at `server` has a runner side. One from before the runner signs in whoever
 * asks, for any scope, and its token opens the tasks themselves: the scope it names proves nothing.
 * The runner side refuses a call without a token the way OAuth says to, and nothing else there does.
 */
async function servesRunners(server: string): Promise<boolean> {
  const res = await ask(`${server}/runner/events`, { headers: { accept: 'text/event-stream' }, redirect: 'manual' }, server);
  await res.body?.cancel().catch(() => {});
  return res.status === 401 && /^bearer\b/i.test(res.headers.get('www-authenticate') ?? '');
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function page(res: ServerResponse, status: number, title: string, text: string): void {
  res
    .writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', connection: 'close' })
    .end(
      `<!doctype html><meta charset="utf-8"><title>${escapeHtml(title)}</title>` +
        `<body style="font: 16px/1.5 -apple-system, system-ui, sans-serif; margin: 15vh auto; max-width: 32rem; padding: 0 1rem">` +
        `<h1 style="font-size: 1.4rem">${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p>`,
    );
}

const span = (ms: number) => (ms >= 60_000 ? `${Math.round(ms / 60_000)} minutes` : `${Math.round(ms / 1000)} seconds`);

/**
 * Signs this Mac's runner in to a hosted Plan desk and stores the tokens. Resolves once they are
 * stored; rejects when the owner says no, nobody finishes in time, or Plan desk gives something
 * other than a runner's token. For a Plan desk in local mode it does nothing and says so.
 */
export async function login(opts: LoginOptions): Promise<void> {
  const log = opts.log ?? ((line: string) => console.log(line));
  const timeoutMs = opts.timeoutMs ?? 5 * 60_000;
  const server = originOf(opts.server);
  if (!server) throw new Error(`"${opts.server}" is not an address. Set "server" in the runner's config.`);
  const meta = await metadata(server);
  if (!meta) {
    log(`Plan desk at ${server} runs in local mode: it needs no sign-in.`);
    return;
  }
  // Before the browser opens: a token asked of an older Plan desk exists as soon as the owner says yes.
  if (!(await servesRunners(server))) {
    throw new Error(`Plan desk at ${server} is older than this runner: it has no runner side to sign in to. Update that Plan desk, then sign in again. Nothing was stored.`);
  }

  const state = randomBytes(16).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');

  // The browser comes back to this Mac, on a port that is free now.
  let arrived!: (got: { code: string; res: ServerResponse }) => void;
  let failed!: (e: Error) => void;
  const back = new Promise<{ code: string; res: ServerResponse }>((resolve, reject) => {
    arrived = resolve;
    failed = reject;
  });
  // Nobody may be waiting for it yet when it fails.
  back.catch(() => {});
  const listener = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method !== 'GET' || url.pathname !== '/callback') return void res.writeHead(404).end();
    // Anything on this Mac can call a local port: only the answer to this sign-in counts.
    if (url.searchParams.get('state') !== state) return page(res, 400, 'Not this sign-in', 'This is not the sign-in the runner is waiting for. Start it again from the runner.');
    const error = url.searchParams.get('error');
    const code = url.searchParams.get('code');
    if (error || !code) {
      page(res, 200, 'Not signed in', 'The sign-in was refused, so the runner is not signed in. You can close this window.');
      const more = url.searchParams.get('error_description');
      return failed(new Error(`The sign-in was refused (${error ?? 'no code came back'}${more ? `: ${more}` : ''}).`));
    }
    arrived({ code, res });
  });
  await new Promise<void>((resolve, reject) => listener.once('error', reject).listen(0, '127.0.0.1', resolve));
  const redirect = `http://127.0.0.1:${(listener.address() as AddressInfo).port}/callback`;
  let timer: NodeJS.Timeout | undefined;
  try {
    const registered = await ask(
      meta.registration_endpoint,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          client_name: `Plan desk runner (${hostname()})`,
          redirect_uris: [redirect],
          token_endpoint_auth_method: 'none',
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
        }),
      },
      server,
    );
    const client = await json(registered);
    if (!registered.ok || typeof client?.client_id !== 'string') {
      throw new Error(`Plan desk did not register the runner (${registered.status}${client?.error_description ? `: ${String(client.error_description)}` : ''}).`);
    }
    const clientId = client.client_id;

    const address = `${meta.authorization_endpoint}?${new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirect,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state,
      scope: RUNNER_SCOPE,
      resource: `${server}/mcp`,
    })}`;
    log(`Sign in to Plan desk in the browser that opens now. If none opens, go to:\n${address}`);
    Promise.resolve()
      .then(() => opts.open(address))
      .catch((e: Error) => log(`The browser could not be opened (${e.message}). Open the address above yourself.`));

    const { code, res } = await Promise.race([
      back,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Nobody finished the sign-in in the browser within ${span(timeoutMs)}. Start it again: npm run runner -- login`)), timeoutMs);
      }),
    ]);
    try {
      const answered = await ask(
        meta.token_endpoint,
        {
          method: 'POST',
          headers: FORM,
          body: new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, code, code_verifier: verifier, redirect_uri: redirect, resource: `${server}/mcp` }).toString(),
        },
        server,
      );
      const tokens = await json(answered);
      if (!answered.ok || typeof tokens?.access_token !== 'string' || typeof tokens.refresh_token !== 'string') {
        throw new Error(`Plan desk did not give the runner its tokens (${answered.status}${tokens?.error_description ? `: ${String(tokens.error_description)}` : ''}).`);
      }
      const scope = typeof tokens.scope === 'string' ? tokens.scope : '';
      // A token without the scope is a Claude session's token: it opens the tasks themselves. Not kept.
      if (!scope.split(' ').includes(RUNNER_SCOPE)) {
        throw new Error("Plan desk gave a sign-in that is not a runner's (this Plan desk may be older than the runner). Nothing was stored.");
      }
      writeCredentials(opts.home, {
        server,
        client_id: clientId,
        token_endpoint: meta.token_endpoint,
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        expires_at: Date.now() + (typeof tokens.expires_in === 'number' ? tokens.expires_in : 3600) * 1000,
        scope,
      });
      page(res, 200, 'Signed in', 'The runner on this Mac is signed in to Plan desk. You can close this window.');
      log(`Signed in to ${server}.`);
    } catch (e) {
      page(res, 200, 'Not signed in', `${(e as Error).message} You can close this window.`);
      throw e;
    }
  } finally {
    clearTimeout(timer);
    listener.close();
    listener.closeAllConnections();
  }
}

// ---------- the token, kept alive ----------

export interface TokenSourceOptions {
  now?: () => number;
  /** The pause before a renewal whose answer did not arrive is asked for again. */
  retryMs?: number;
}

/** One renewal: the new credentials, or why not. */
async function renew(c: Credentials, now: () => number, retryMs: number): Promise<Credentials> {
  let lost = '';
  // Twice: an answer lost once is the case Plan desk's minute of grace is for.
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await sleep(retryMs);
    let res: Response;
    try {
      res = await fetch(c.token_endpoint, {
        method: 'POST',
        headers: FORM,
        body: new URLSearchParams({ grant_type: 'refresh_token', client_id: c.client_id, refresh_token: c.refresh_token }).toString(),
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
    } catch (e) {
      lost = (e as Error).message;
      continue;
    }
    const body = await json(res);
    if (res.ok && typeof body?.access_token === 'string' && typeof body.refresh_token === 'string') {
      return {
        ...c,
        access_token: body.access_token,
        refresh_token: body.refresh_token,
        expires_at: now() + (typeof body.expires_in === 'number' ? body.expires_in : 3600) * 1000,
        scope: typeof body.scope === 'string' ? body.scope : c.scope,
      };
    }
    // Refused for good: the refresh token is too old, used up, or its client was removed.
    if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
      throw new SignInNeeded(`Plan desk no longer accepts this Mac's sign-in (${String(body?.error_description ?? body?.error ?? res.status)}).`);
    }
    const after = Number(res.headers.get('retry-after'));
    throw new RenewFailed(`Plan desk answered ${res.status}.`, Math.max(HOLD_AFTER_REFUSED_MS, Number.isFinite(after) ? Math.min(after, 900) * 1000 : 0));
  }
  throw new RenewFailed(`Plan desk could not be reached (${lost}).`, HOLD_AFTER_LOST_MS);
}

/**
 * Gives the function the runner's client asks for a token before each call. It answers null when
 * this Mac has no sign-in for `server` (a Plan desk in local mode needs none; a hosted one then
 * refuses the call, which the runner shows as "sign-in needed"), and throws `SignInNeeded` when
 * Plan desk no longer accepts the sign-in it has.
 *
 * The file is read at each call: a sign-in made by another process (the menu bar's "Sign in
 * again", a `login` at a terminal) is used at once.
 */
export function tokenSource(home: string, server: string, opts: TokenSourceOptions = {}): () => Promise<string | null> {
  const now = opts.now ?? Date.now;
  const retryMs = opts.retryMs ?? 1500;
  const origin = originOf(server);
  let renewing: Promise<string> | null = null;
  let holdUntil = 0;
  let lastFailure: Error | null = null;
  /** The refresh token Plan desk refused for good, and its answer: not asked with again. A new sign-in puts another one in the file. */
  let refused: { token: string; error: SignInNeeded } | null = null;

  const mine = (): Credentials | null => {
    const c = readCredentials(home);
    return c && origin !== null && originOf(c.server) === origin ? c : null;
  };
  const left = (c: Credentials) => c.expires_at - now();

  const renewed = (): Promise<string> =>
    // The lock is across processes: two of them renewing at once would each use up the other's token.
    withFileLock(
      join(home, 'locks', 'credentials.lock'),
      "The runner's sign-in",
      async () => {
        const c = mine();
        if (!c) throw new SignInNeeded('The sign-in on this Mac is gone.');
        // Another process renewed it while this one waited.
        if (left(c) > EARLY_MS) return c.access_token;
        if (refused?.token === c.refresh_token) throw refused.error;
        const next = await renew(c, now, retryMs).catch((e: Error) => {
          if (e instanceof SignInNeeded) refused = { token: c.refresh_token, error: e };
          throw e;
        });
        // On disk first. Used first and lost in a crash, the refresh token in the file would be a dead one.
        writeCredentials(home, next);
        return next.access_token;
      },
      { waitMs: 90_000, staleMs: 2 * 60_000 },
    );

  return async () => {
    const c = mine();
    if (!c) return null;
    if (left(c) > EARLY_MS) return c.access_token;
    // Plan desk counts the requests to its token endpoint: a runner that asked at every call would soon be refused there too.
    if (refused?.token === c.refresh_token) throw refused.error;
    if (now() >= holdUntil) {
      renewing ??= renewed().finally(() => {
        renewing = null;
      });
      try {
        return await renewing;
      } catch (e) {
        if (e instanceof SignInNeeded) throw e;
        lastFailure = e as Error;
        holdUntil = now() + (e instanceof RenewFailed ? e.holdMs : HOLD_AFTER_LOST_MS);
      }
    }
    // Not renewed this time. What is left of the token is still good for a call.
    if (left(c) > SPENT_MS) return c.access_token;
    throw lastFailure ?? new Error("The runner's sign-in could not be renewed.");
  };
}
