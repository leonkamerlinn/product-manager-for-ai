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
  const body = read ? undefined : await request.arrayBuffer();
  const asked = new AbortController();
  request.signal.addEventListener('abort', () => asked.abort());
  let answer: Response;
  try {
    answer = await to.fetch(target.href, {
      method: request.method,
      headers: only(request.headers, OUT),
      body,
      // Plan desk's API never sends anyone elsewhere.
      redirect: 'error',
      signal: asked.signal,
    });
  } catch {
    return Response.error();
  }
  if (answer.status === 401) to.onSignedOut();
  const from = answer.body?.getReader();
  // By hand: a stream that is let go of here, as at a reload, is let go of at Plan desk too. A few that
  // are not, and it gets no more questions through.
  const rest = from
    ? new ReadableStream<Uint8Array>({
        async pull(page) {
          try {
            const { done, value } = await from.read();
            if (!done) return page.enqueue(value);
            page.close();
          } catch (e) {
            page.error(e);
          }
        },
        cancel: () => asked.abort(),
      })
    : null;
  return new Response(rest, { status: answer.status, headers: only(answer.headers, BACK) });
}
