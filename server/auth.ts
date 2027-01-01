// Public mode (PM_PUBLIC_URL set): one owner, one password.
// - Browser: a login page sets an HttpOnly session cookie for the UI and /api.
// - MCP clients (claude.ai connectors, Claude Code): OAuth 2.1 with dynamic client registration
//   and PKCE, served by the MCP SDK's router. Our part is storage and the consent page, which
//   always asks for the owner password.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import express, { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { getOAuthProtectedResourceMetadataUrl, mcpAuthRouter } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import type { OAuthServerProvider, AuthorizationParams } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import { InvalidGrantError, InvalidScopeError, InvalidTargetError, InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { OAuthClientInformationFull, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { Problems } from './problems.ts';

export const ACCESS_TOKEN_TTL_S = 60 * 60;
export const REFRESH_TOKEN_TTL_S = 90 * 24 * 60 * 60;
export const CODE_TTL_S = 5 * 60;
export const SESSION_TTL_S = 30 * 24 * 60 * 60;
/** How long a refresh token that was exchanged can be used once more, should the answer have been lost. */
export const REFRESH_GRACE_S = 60;
const PENDING_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING = 50;
const MAX_FAILURES = 10;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const MAX_TRACKED_CLIENTS = 10_000;
const FAILURE_DELAY_MS = 400;
const SESSION_COOKIE = 'pm_session';
/**
 * The one scope there is: a runner's token. It opens /runner and nothing else, and a token without
 * it never opens /runner. It is not advertised in the metadata: an MCP client asks for every scope
 * listed there, which would hand it to every Claude session. The runner asks for it by name.
 */
export const RUNNER_SCOPE = 'runner';

const now = () => Math.floor(Date.now() / 1000);
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const newSecret = () => randomBytes(32).toString('base64url');

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function cookies(req: Request): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

/** The rate-limit key of a client: its IPv4 address, or its IPv6 /64 (one host usually holds a whole /64). */
export function clientKey(ip: string | undefined): string {
  if (!ip) return 'unknown';
  const v4 = ip.match(/^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/i);
  if (v4) return v4[1];
  if (!ip.includes(':')) return ip;
  const [head, tail = ''] = ip.toLowerCase().split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** "Claude (abc123…)": the app's own name plus the start of its id, for the Problems page. */
function clientLabel(client: OAuthClientInformationFull): string {
  return `${safeName(client.client_name)} (${client.client_id.slice(0, 8)}…)`;
}

/** A name any client can register: one line of plain text, capped. */
function safeName(name: string | undefined): string {
  // eslint-disable-next-line no-control-regex
  return (name ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 100) || 'An MCP client';
}

/** A same-site path to return to after login; anything else goes home. */
function safeNext(value: unknown): string {
  const s = typeof value === 'string' ? value : '';
  return s.startsWith('/') && !s.startsWith('//') && !s.startsWith('/\\') ? s : '/';
}

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer"><title>${escapeHtml(title)} · Plan desk</title>
<style>
:root{--bg:#f3f5f8;--surface:#fff;--ink:#1a1f26;--muted:#5d6673;--line:#d9dee6;--accent:#2346d8;--accent-ink:#fff;--danger:#b4232f;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--bg:#111317;--surface:#191c21;--ink:#e6e9ee;--muted:#98a1ad;--line:#2b3038;--accent:#7d98ff;--accent-ink:#0d1020;--danger:#ff7b85;color-scheme:dark}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,-apple-system,'Segoe UI',sans-serif;padding:16px}
main{width:100%;max-width:380px;background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:24px}
h1{font-size:1.2rem;margin:0 0 6px}p{margin:0 0 14px;color:var(--muted)}strong{color:var(--ink)}
label{display:block;font-weight:600;margin-bottom:6px}
input{width:100%;font:inherit;padding:8px 10px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--ink)}
.row{display:flex;gap:8px;margin-top:14px}
button{font:inherit;font-weight:600;padding:8px 14px;border-radius:6px;border:1px solid var(--accent);background:var(--accent);color:var(--accent-ink);cursor:pointer}
button.secondary{background:transparent;color:var(--ink);border-color:var(--line)}
.error{color:var(--danger);margin-top:10px}
</style></head><body><main>${body}</main></body></html>`;
}

export interface AuthOptions {
  db: DatabaseSync;
  publicUrl: URL;
  ownerPassword: string;
  /** Wrong passwords, lockouts and rejected grants go onto the Problems page (never the password). */
  problems?: Problems;
}

export interface Auth {
  /** Mount at the app root before everything else that needs auth. */
  router: Router;
  /** For POST /mcp: a valid OAuth access token that is not a runner's. */
  requireBearer: RequestHandler;
  /** For /runner: a valid OAuth access token with the runner scope. */
  requireRunner: RequestHandler;
  /** For the UI and /api: the owner's session cookie. */
  requireOwner: RequestHandler;
  provider: OAuthServerProvider;
  mcpUrl: URL;
}

interface Pending {
  clientId: string;
  clientName: string;
  params: AuthorizationParams;
  expires: number;
}

export function createAuth({ db, publicUrl, ownerPassword, problems }: AuthOptions): Auth {
  const warn = (where: 'sign-in' | 'connect' | 'token', message: string, context: Record<string, string>) =>
    problems?.record({ level: 'warning', source: 'sign-in', where, message, context });
  if (ownerPassword.length < 12) throw new Error('PM_OWNER_PASSWORD must be at least 12 characters.');
  const origin = publicUrl.origin;
  const mcpUrl = new URL('/mcp', origin);
  const secure = publicUrl.protocol === 'https:';
  const passwordDigest = createHash('sha256').update(ownerPassword).digest();

  // ---------- password checks, with a failure limit per client (IPv4 address or IPv6 /64) ----------
  const failures = new Map<string, { count: number; reset: number }>();
  function blocked(key: string): boolean {
    const f = failures.get(key);
    if (!f || f.reset < Date.now()) return false;
    return f.count >= MAX_FAILURES;
  }
  /** Bounded without ever lifting a lockout early: expired entries go first, then the oldest unlocked ones. */
  function trim() {
    if (failures.size <= MAX_TRACKED_CLIENTS) return;
    const t = Date.now();
    for (const [k, f] of failures) if (f.reset < t) failures.delete(k);
    for (const [k, f] of failures) {
      if (failures.size <= MAX_TRACKED_CLIENTS) break;
      if (f.count < MAX_FAILURES) failures.delete(k);
    }
  }
  /** Checks the password; a wrong one counts against the client and answers after a short delay. */
  async function checkPassword(key: string, candidate: unknown): Promise<boolean> {
    const ok = timingSafeEqual(createHash('sha256').update(String(candidate ?? '')).digest(), passwordDigest);
    if (ok) {
      failures.delete(key);
      return true;
    }
    const f = failures.get(key);
    if (!f || f.reset < Date.now()) failures.set(key, { count: 1, reset: Date.now() + FAILURE_WINDOW_MS });
    else f.count++;
    trim();
    await sleep(FAILURE_DELAY_MS);
    return false;
  }

  // ---------- storage ----------
  const sweep = () => {
    const t = now();
    db.prepare('DELETE FROM oauth_codes WHERE expires_at < ?').run(t);
    db.prepare('DELETE FROM oauth_tokens WHERE expires_at < ?').run(t);
    db.prepare('DELETE FROM owner_sessions WHERE expires_at < ?').run(t);
    // Exchanged refresh tokens whose minute of grace is over.
    db.prepare('DELETE FROM oauth_tokens WHERE token_hash IN (SELECT old_token_hash FROM oauth_refresh_grace WHERE until < ?)').run(t);
    db.prepare('DELETE FROM oauth_refresh_grace WHERE until < ?').run(t);
  };

  /**
   * A token issued by a refresh was used, so its answer did arrive: the refresh token it replaced
   * is no longer needed and stops working.
   */
  function confirmReceived(tokenHash: string) {
    const rows = db
      .prepare('SELECT old_token_hash FROM oauth_refresh_grace WHERE new_access_hash = ? OR new_refresh_hash = ?')
      .all(tokenHash, tokenHash) as { old_token_hash: string }[];
    for (const { old_token_hash } of rows) {
      db.prepare('DELETE FROM oauth_tokens WHERE token_hash = ?').run(old_token_hash);
      db.prepare('DELETE FROM oauth_refresh_grace WHERE old_token_hash = ?').run(old_token_hash);
    }
  }

  const clientsStore: OAuthRegisteredClientsStore = {
    getClient(clientId) {
      const row = db.prepare('SELECT info FROM oauth_clients WHERE client_id = ?').get(clientId) as { info: string } | undefined;
      return row ? (JSON.parse(row.info) as OAuthClientInformationFull) : undefined;
    },
    registerClient(client) {
      const full = client as OAuthClientInformationFull;
      db.prepare('INSERT INTO oauth_clients (client_id, info, created_at) VALUES (?, ?, ?)').run(
        full.client_id,
        JSON.stringify(full),
        new Date().toISOString(),
      );
      return full;
    },
  };

  function issueTokens(clientId: string, scopes: string[]): OAuthTokens {
    sweep();
    const access = newSecret();
    const refresh = newSecret();
    const insert = db.prepare('INSERT INTO oauth_tokens (token_hash, kind, client_id, scopes, expires_at) VALUES (?, ?, ?, ?, ?)');
    insert.run(sha256(access), 'access', clientId, scopes.join(' '), now() + ACCESS_TOKEN_TTL_S);
    insert.run(sha256(refresh), 'refresh', clientId, scopes.join(' '), now() + REFRESH_TOKEN_TTL_S);
    return {
      access_token: access,
      token_type: 'bearer',
      expires_in: ACCESS_TOKEN_TTL_S,
      refresh_token: refresh,
      ...(scopes.length ? { scope: scopes.join(' ') } : {}),
    };
  }

  function checkResource(resource?: URL) {
    if (resource && resource.href !== mcpUrl.href) throw new InvalidTargetError(`This server only issues tokens for ${mcpUrl.href}.`);
  }

  // Authorization requests waiting for the owner's password, by a random id in the form.
  const pending = new Map<string, Pending>();

  const provider: OAuthServerProvider = {
    get clientsStore() {
      return clientsStore;
    },

    async authorize(client, params, res) {
      checkResource(params.resource);
      const t = Date.now();
      for (const [k, p] of pending) if (p.expires < t) pending.delete(k);
      if (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value!);
      const id = newSecret();
      const clientName = client.client_name?.trim() || 'An MCP client';
      pending.set(id, { clientId: client.client_id, clientName, params, expires: t + PENDING_TTL_MS });
      res.status(200).type('html').set('Cache-Control', 'no-store').send(consentPage(id, clientName, params));
    },

    async challengeForAuthorizationCode(client, code) {
      const row = db
        .prepare('SELECT challenge FROM oauth_codes WHERE code_hash = ? AND client_id = ? AND expires_at >= ?')
        .get(sha256(code), client.client_id, now()) as { challenge: string } | undefined;
      if (!row) {
        warn('token', 'A connector used an authorization code that is invalid, used or expired.', { app: clientLabel(client) });
        throw new InvalidGrantError('The authorization code is invalid or expired.');
      }
      return row.challenge;
    },

    async exchangeAuthorizationCode(client, code, _verifier, redirectUri, resource) {
      checkResource(resource);
      const hash = sha256(code);
      const row = db
        .prepare('SELECT client_id, redirect_uri, scopes, expires_at FROM oauth_codes WHERE code_hash = ?')
        .get(hash) as { client_id: string; redirect_uri: string; scopes: string; expires_at: number } | undefined;
      // One use only, whatever happens next.
      db.prepare('DELETE FROM oauth_codes WHERE code_hash = ?').run(hash);
      if (!row || row.client_id !== client.client_id || row.expires_at < now()) {
        warn('token', 'A connector used an authorization code that is invalid, used or expired.', { app: clientLabel(client) });
        throw new InvalidGrantError('The authorization code is invalid or expired.');
      }
      if (redirectUri !== undefined && redirectUri !== row.redirect_uri) {
        throw new InvalidGrantError('redirect_uri does not match the authorization request.');
      }
      return issueTokens(client.client_id, row.scopes ? row.scopes.split(' ') : []);
    },

    async exchangeRefreshToken(client, refreshToken, scopes, resource) {
      checkResource(resource);
      const hash = sha256(refreshToken);
      const row = db
        .prepare("SELECT client_id, scopes, expires_at FROM oauth_tokens WHERE token_hash = ? AND kind = 'refresh'")
        .get(hash) as { client_id: string; scopes: string; expires_at: number } | undefined;
      if (!row || row.client_id !== client.client_id || row.expires_at < now()) {
        warn('token', "A connector's refresh token was refused (invalid or expired): it must connect again with /mcp.", { app: clientLabel(client) });
        throw new InvalidGrantError('The refresh token is invalid or expired.');
      }
      // A refresh never changes what a token may do. Dropping a scope is not a lesser token here:
      // one without the runner scope opens /mcp. Checked before anything is used up.
      const granted = row.scopes ? row.scopes.split(' ') : [];
      if (scopes?.some((s) => !granted.includes(s)) || (scopes?.length && granted.some((s) => !scopes.includes(s)))) {
        throw new InvalidScopeError('A refresh keeps the scopes the token was granted.');
      }
      confirmReceived(hash);
      // Rotate, with a minute of grace. An answer lost on the way would otherwise sign the client
      // out for good, and nobody sits at an unattended runner to sign it in again. So the token
      // stays usable until its minute is over or a token issued in its place is used, whichever
      // comes first. Used again in that minute, it cancels the pair nobody received and gets
      // another; the minute is not extended.
      const grace = db.prepare('SELECT new_access_hash, new_refresh_hash, until FROM oauth_refresh_grace WHERE old_token_hash = ?').get(hash) as
        | { new_access_hash: string; new_refresh_hash: string; until: number }
        | undefined;
      if (grace && grace.until < now()) {
        db.prepare('DELETE FROM oauth_tokens WHERE token_hash = ?').run(hash);
        db.prepare('DELETE FROM oauth_refresh_grace WHERE old_token_hash = ?').run(hash);
        warn('token', "A connector's refresh token was refused (invalid or expired): it must connect again with /mcp.", { app: clientLabel(client) });
        throw new InvalidGrantError('The refresh token is invalid or expired.');
      }
      if (grace) {
        db.prepare('DELETE FROM oauth_tokens WHERE token_hash IN (?, ?)').run(grace.new_access_hash, grace.new_refresh_hash);
        // A lost answer looks the same as a copied token being tried, so the owner hears of each one.
        warn('token', "A connector's refresh token was used a second time within a minute. Its first answer was probably lost on the way; if this keeps happening, connect that app again.", {
          app: clientLabel(client),
        });
      }
      const tokens = issueTokens(client.client_id, granted);
      db.prepare(
        `INSERT INTO oauth_refresh_grace (old_token_hash, new_access_hash, new_refresh_hash, until) VALUES (?, ?, ?, ?)
         ON CONFLICT(old_token_hash) DO UPDATE SET new_access_hash = excluded.new_access_hash, new_refresh_hash = excluded.new_refresh_hash`,
      ).run(hash, sha256(tokens.access_token), sha256(tokens.refresh_token!), now() + REFRESH_GRACE_S);
      return tokens;
    },

    async verifyAccessToken(token): Promise<AuthInfo> {
      const row = db
        .prepare("SELECT client_id, scopes, expires_at FROM oauth_tokens WHERE token_hash = ? AND kind = 'access'")
        .get(sha256(token)) as { client_id: string; scopes: string; expires_at: number } | undefined;
      if (!row || row.expires_at < now()) throw new InvalidTokenError('Invalid or expired access token.');
      confirmReceived(sha256(token));
      return {
        token,
        clientId: row.client_id,
        scopes: row.scopes ? row.scopes.split(' ') : [],
        expiresAt: row.expires_at,
        resource: mcpUrl,
      };
    },

    async revokeToken(client, { token }) {
      db.prepare('DELETE FROM oauth_tokens WHERE token_hash = ? AND client_id = ?').run(sha256(token), client.client_id);
    },
  };

  /** What the owner allows depends on what was asked for: a runner's token, or a Claude session's. */
  function consentPage(id: string, clientName: string, params: AuthorizationParams, error?: string): string {
    const wants = params.scopes?.includes(RUNNER_SCOPE)
      ? 'wants to run agents for your tasks. It can read the work queue, report run status, and close tasks when you ask for that in a chat. It cannot answer questions or accept plans.'
      : 'wants to read and plan your tasks.';
    return page(
      'Connect',
      `<h1>Connect to Plan desk</h1>
<p><strong>${escapeHtml(clientName)}</strong> ${wants}</p>
<p>After you allow it, you go back to <strong style="word-break:break-all">${escapeHtml(params.redirectUri)}</strong>. Only continue if you started this connection yourself.</p>
<form method="post" action="/oauth/approve">
<input type="hidden" name="request" value="${escapeHtml(id)}">
<label for="password">Owner password</label>
<input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
${error ? `<p class="error">${escapeHtml(error)}</p>` : ''}
<div class="row"><button type="submit" name="decision" value="allow">Allow</button>
<button type="submit" name="decision" value="deny" class="secondary" formnovalidate>Deny</button></div>
</form>`,
    );
  }

  function loginPage(next: string, error?: string): string {
    return page(
      'Sign in',
      `<h1>Plan desk</h1>
<p>Sign in to plan work with Claude.</p>
<form method="post" action="/login">
<input type="hidden" name="next" value="${escapeHtml(next)}">
<label for="password">Owner password</label>
<input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
${error ? `<p class="error">${escapeHtml(error)}</p>` : ''}
<div class="row"><button type="submit">Sign in</button></div>
</form>`,
    );
  }

  // ---------- browser sessions ----------
  function sessionValid(req: Request): boolean {
    const id = cookies(req)[SESSION_COOKIE];
    if (!id) return false;
    const row = db.prepare('SELECT expires_at FROM owner_sessions WHERE id_hash = ?').get(sha256(id)) as
      | { expires_at: number }
      | undefined;
    return !!row && row.expires_at >= now();
  }

  function cookie(value: string, maxAge: number): string {
    return `${SESSION_COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
  }

  const requireOwner: RequestHandler = (req, res, next) => {
    if (sessionValid(req)) return next();
    if (req.path.startsWith('/api/')) {
      res.status(401).json({ error: 'unauthorized', message: 'Sign in again.' });
      return;
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      res.redirect(302, `/login?next=${encodeURIComponent(safeNext(req.originalUrl))}`);
      return;
    }
    res.status(401).type('text').send('Sign in first.');
  };

  // ---------- routes ----------
  const router = Router();
  router.use(
    mcpAuthRouter({
      provider,
      issuerUrl: new URL(origin),
      resourceServerUrl: mcpUrl,
      resourceName: 'Plan desk',
    }),
  );

  const form = express.urlencoded({ extended: false, limit: '8kb' });
  const noStore = (_req: Request, res: Response, next: NextFunction) => {
    res.set('Cache-Control', 'no-store');
    next();
  };

  router.get('/login', noStore, (req, res) => {
    if (sessionValid(req)) return res.redirect(302, safeNext(req.query.next));
    res.type('html').send(loginPage(safeNext(req.query.next)));
  });

  router.post('/login', noStore, form, async (req, res) => {
    const next = safeNext(req.body?.next);
    const ip = clientKey(req.ip);
    if (blocked(ip)) {
      warn('sign-in', 'A client is locked out after too many wrong passwords.', { client: ip });
      res.status(429).type('html').send(loginPage(next, 'Too many wrong passwords. Try again in 15 minutes.'));
      return;
    }
    if (!(await checkPassword(ip, req.body?.password))) {
      warn('sign-in', 'Wrong password at sign-in.', { client: ip });
      res.status(401).type('html').send(loginPage(next, 'Wrong password.'));
      return;
    }
    sweep();
    const id = newSecret();
    db.prepare('INSERT INTO owner_sessions (id_hash, expires_at) VALUES (?, ?)').run(sha256(id), now() + SESSION_TTL_S);
    res.set('Set-Cookie', cookie(id, SESSION_TTL_S)).redirect(303, next);
  });

  router.post('/logout', (req, res) => {
    const id = cookies(req)[SESSION_COOKIE];
    if (id) db.prepare('DELETE FROM owner_sessions WHERE id_hash = ?').run(sha256(id));
    res.set('Set-Cookie', cookie('', 0)).redirect(303, '/login');
  });

  router.post('/oauth/approve', noStore, form, async (req, res) => {
    const id = String(req.body?.request ?? '');
    const p = pending.get(id);
    if (!p || p.expires < Date.now()) {
      pending.delete(id);
      res.status(400).type('html').send(page('Expired', '<h1>This request expired</h1><p>Start connecting again from your app.</p>'));
      return;
    }
    const back = new URL(p.params.redirectUri);
    if (p.params.state !== undefined) back.searchParams.set('state', p.params.state);

    if (req.body?.decision === 'deny') {
      pending.delete(id);
      back.searchParams.set('error', 'access_denied');
      res.redirect(302, back.href);
      return;
    }
    const ip = clientKey(req.ip);
    if (blocked(ip)) {
      warn('connect', 'A client is locked out after too many wrong passwords.', { client: ip, app: safeName(p.clientName) });
      res.status(429).type('html').send(consentPage(id, p.clientName, p.params, 'Too many wrong passwords. Try again in 15 minutes.'));
      return;
    }
    if (!(await checkPassword(ip, req.body?.password))) {
      warn('connect', 'Wrong password while connecting an app.', { client: ip, app: safeName(p.clientName) });
      // The request may have expired or been used while we waited.
      if (!pending.has(id)) {
        res.status(400).type('html').send(page('Expired', '<h1>This request expired</h1><p>Start connecting again from your app.</p>'));
        return;
      }
      res.status(401).type('html').send(consentPage(id, p.clientName, p.params, 'Wrong password.'));
      return;
    }
    // One code per request, even if the form is sent twice.
    if (pending.get(id) !== p) {
      res.status(400).type('html').send(page('Expired', '<h1>This request expired</h1><p>Start connecting again from your app.</p>'));
      return;
    }
    pending.delete(id);
    sweep();
    const code = newSecret();
    // Only the scope this server knows is granted; anything else a client asked for is dropped.
    const scopes = p.params.scopes?.includes(RUNNER_SCOPE) ? RUNNER_SCOPE : '';
    db.prepare(
      'INSERT INTO oauth_codes (code_hash, client_id, challenge, redirect_uri, scopes, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(sha256(code), p.clientId, p.params.codeChallenge, p.params.redirectUri, scopes, now() + CODE_TTL_S);
    back.searchParams.set('code', code);
    res.redirect(302, back.href);
  });

  const resourceMetadataUrl = getOAuthProtectedResourceMetadataUrl(mcpUrl);
  const anyBearer = requireBearerAuth({ verifier: provider, resourceMetadataUrl });
  // The two kinds of token do not overlap: a runner's token is no key to the tools Claude has.
  const requireBearer: RequestHandler = (req, res, next) =>
    anyBearer(req, res, (err?: unknown) => {
      if (err) return next(err);
      if (req.auth?.scopes.includes(RUNNER_SCOPE)) {
        res.status(403).json({ error: 'insufficient_scope', error_description: "A runner's token opens /runner only." });
        return;
      }
      next();
    });
  const requireRunner = requireBearerAuth({ verifier: provider, requiredScopes: [RUNNER_SCOPE], resourceMetadataUrl });

  return { router, requireBearer, requireRunner, requireOwner, provider, mcpUrl };
}
