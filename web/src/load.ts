// What the API calls need that isn't React: how a failed request is put into words, when to try a
// failed load again, and a small cache of the last results, so a page you have already seen opens at
// once while its fresh copy loads.

/** A request that failed. `status` 0: no answer came at all (offline, the server down). */
export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * fetch() threw: nothing came back. The browser's own text for that ("Failed to fetch", "Load failed")
 * says little, so the error carries ours. A cancelled request stays the cancellation it is.
 */
export function fetchFailure(e: unknown, online: boolean): Error {
  if (e instanceof Error && e.name === 'AbortError') return e;
  return new ApiError(
    0,
    'unreachable',
    online ? "Can't reach Plan desk. Check your connection and try again." : "You're offline. Try again when you're back online.",
  );
}

/**
 * The words for an answer that isn't OK. `message`: the server's own, when the answer was its JSON.
 * Without one, a gateway status means the proxy answered for an app that is restarting; its page
 * is never shown.
 */
export function failureMessage(status: number, message: string | null): string {
  if (message) return message;
  if (status >= 502 && status <= 504) return "Plan desk isn't answering right now. Try again in a moment.";
  return `Request failed (${status}).`;
}

/** A load worth trying again by itself: the network or the server failed, not a refusal. */
export function worthRetrying(e: unknown): boolean {
  return !(e instanceof ApiError) || e.status === 0 || e.status >= 500;
}

/** How long to wait before retry number `attempt` (from 0): 3 s, 10 s, then 30 s every time. */
export function retryDelay(attempt: number): number {
  return attempt <= 0 ? 3000 : attempt === 1 ? 10_000 : 30_000;
}

/** Keeps the `max` most recently used entries. Reading or setting an entry makes it the newest. */
export class Lru<T> {
  private readonly max: number;
  private readonly entries = new Map<string, T>();

  constructor(max: number) {
    this.max = max;
  }

  get(key: string): T | undefined {
    if (!this.entries.has(key)) return undefined;
    const value = this.entries.get(key) as T;
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  set(key: string, value: T): void {
    this.entries.delete(key);
    this.entries.set(key, value);
    while (this.entries.size > this.max) {
      this.entries.delete(this.entries.keys().next().value as string);
    }
  }

  delete(key: string): void {
    this.entries.delete(key);
  }
}
