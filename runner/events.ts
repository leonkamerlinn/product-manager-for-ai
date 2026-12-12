// Plan desk's live stream of changes, read with fetch. The runner does not look at what changed:
// any event means "read the queue again". A lost stream is opened again, after a wait that grows.

/** How long to wait before try number `attempt` (from 1): 1 s, then doubling, 60 s at most, with jitter. `random`: 0 to 1. */
export function backoffMs(attempt: number, random: number): number {
  const n = Number.isFinite(attempt) && attempt >= 1 ? Math.floor(attempt) : 1;
  const full = Math.min(60_000, 1000 * 2 ** (n - 1));
  const r = Math.min(1, Math.max(0, Number.isFinite(random) ? random : 1));
  return Math.max(1000, Math.round(full / 2 + (r * full) / 2));
}

export interface Down {
  /** The HTTP status, when Plan desk answered and refused. */
  status?: number;
  message: string;
}

export interface FollowOptions {
  url: string;
  /** Asked at each try, so a renewed token is used. */
  headers: () => Promise<Record<string, string>>;
  onOpen: () => void;
  onEvent: (event: unknown) => void;
  /** The stream was lost or refused; it is tried again after a wait. */
  onDown: (why: Down) => void;
  /** Aborting it ends the following. */
  signal: AbortSignal;
  /** The wait before try number `attempt`, in milliseconds (tests make it short). */
  backoff?: (attempt: number) => number;
  /** A stream that says nothing for this long is opened again. The server pings every 25 s. */
  quietMs?: number;
  /** A stream that stayed up this long starts the count of failures again. Longer than a ping, by default. */
  steadyMs?: number;
}

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((done) => {
    if (signal.aborted) return done();
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      done();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once: true });
  });

/** Follows the stream until `signal` is aborted. Never rejects. */
export async function followEvents(opts: FollowOptions): Promise<void> {
  const { signal } = opts;
  const backoff = opts.backoff ?? ((attempt: number) => backoffMs(attempt, Math.random()));
  const quietMs = opts.quietMs ?? 70_000;
  const steadyMs = opts.steadyMs ?? 30_000;
  let failures = 0;

  const block = (text: string) => {
    const data = text
      .split('\n')
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).trimStart())
      .join('\n');
    if (!data) return; // a comment: the server's ping
    let event: unknown;
    try {
      event = JSON.parse(data);
    } catch {
      return;
    }
    opts.onEvent(event);
  };

  while (!signal.aborted) {
    const attempt = new AbortController();
    const stop = () => attempt.abort();
    signal.addEventListener('abort', stop, { once: true });
    let wentQuiet = false;
    let quiet: ReturnType<typeof setTimeout> | undefined;
    let steady: ReturnType<typeof setTimeout> | undefined;
    // Also bounds the time to connect.
    const heard = () => {
      clearTimeout(quiet);
      quiet = setTimeout(() => {
        wentQuiet = true;
        attempt.abort();
      }, quietMs);
    };
    let why: Down;
    try {
      heard();
      const res = await fetch(opts.url, { headers: { Accept: 'text/event-stream', ...(await opts.headers()) }, signal: attempt.signal });
      if (res.status !== 200 || !res.body) {
        await res.body?.cancel().catch(() => {});
        why = { status: res.status, message: `Plan desk answered ${res.status} to the runner's event stream.` };
      } else if (!/^text\/event-stream\b/i.test(res.headers.get('content-type') ?? '')) {
        // A web page: a Plan desk from before the runner answers every path it does not know with its app, and so does many a wrong address.
        const sent = (res.headers.get('content-type') ?? '').split(';')[0].trim();
        await res.body.cancel().catch(() => {});
        why = { message: `${new URL(opts.url).origin} answered, but not with Plan desk's event stream${sent ? ` (it sent ${sent})` : ''}. Is the Plan desk there older than this runner, or is the address wrong?` };
      } else {
        // Not at once: a stream that is cut again and again just after it opens would be asked for every second.
        steady = setTimeout(() => (failures = 0), steadyMs);
        opts.onOpen();
        const decoder = new TextDecoder();
        let rest = '';
        for await (const chunk of res.body) {
          heard();
          rest = (rest + decoder.decode(chunk, { stream: true })).replace(/\r\n/g, '\n');
          for (let cut = rest.indexOf('\n\n'); cut !== -1; cut = rest.indexOf('\n\n')) {
            block(rest.slice(0, cut));
            rest = rest.slice(cut + 2);
          }
        }
        why = { message: 'The connection to Plan desk was lost.' };
      }
    } catch (e) {
      // A sign-in that Plan desk no longer accepts is not a lost connection: it says so itself (status 401).
      const refused = (e as { status?: unknown }).status === 401;
      why = wentQuiet
        ? { message: 'Plan desk said nothing for a while.' }
        : refused
          ? { status: 401, message: (e as Error).message }
          : { message: `The connection to Plan desk was lost: ${(e as Error).message}.` };
    } finally {
      clearTimeout(quiet);
      clearTimeout(steady);
      signal.removeEventListener('abort', stop);
    }
    if (signal.aborted) return;
    opts.onDown(why);
    failures++;
    await wait(backoff(failures), signal);
  }
}
