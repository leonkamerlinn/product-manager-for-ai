// The page's way to Plan desk: it asks `app://plandesk/api/…`, and the main process asks the server
// in its place, with the owner's cookie. The page never sees the cookie, and Plan desk never sees
// where the page is from.

export interface PlanDesk {
  /** Plan desk's address. */
  server(): string;
  /** Asks with the owner's cookie. */
  fetch(url: string, init: RequestInit): Promise<Response>;
  /** The session ended: only a new sign-in helps. */
  onSignedOut(): void;
}

/** What of a request goes out, and what of an answer comes back. Everything else stays where it is. */
const OUT = ['accept', 'content-type', 'x-filename', 'last-event-id'];
const BACK = ['content-type', 'cache-control', 'content-disposition', 'x-content-type-options'];

function only(headers: Headers, names: string[]): Headers {
  const kept = new Headers();
  for (const name of names) {
    const value = headers.get(name);
    if (value !== null) kept.set(name, value);
  }
  return kept;
}

export async function forward(request: Request, to: PlanDesk): Promise<Response> {
  const url = new URL(request.url);
  if (url.host !== 'plandesk' || !url.pathname.startsWith('/api/')) return new Response('Not found', { status: 404 });
  const server = new URL(to.server());
  const target = new URL(url.pathname + url.search, server);
  if (target.origin !== server.origin) return new Response('Not found', { status: 404 });
  const read = request.method === 'GET' || request.method === 'HEAD';
  let answer: Response;
  try {
    answer = await to.fetch(target.href, {
      method: request.method,
      headers: only(request.headers, OUT),
      body: read ? undefined : await request.arrayBuffer(),
      // Plan desk's API never sends anyone elsewhere.
      redirect: 'error',
      signal: request.signal,
    });
  } catch {
    return Response.error();
  }
  if (answer.status === 401) to.onSignedOut();
  return new Response(answer.body, { status: answer.status, headers: only(answer.headers, BACK) });
}
