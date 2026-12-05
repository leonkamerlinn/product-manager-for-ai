// Keeps the live-update stream open. An EventSource retries a dropped connection by itself, but
// it gives up for good when the server answers with an error: a proxy's 502 while the app
// restarts, for one. Then it is CLOSED, and a new one has to be opened.

/** What this needs from an EventSource. */
export interface StreamLike {
  readyState: number;
  onmessage: ((e: { data: string }) => void) | null;
  onerror: (() => void) | null;
  onopen: (() => void) | null;
  close(): void;
}

/** EventSource.CLOSED: the browser stopped retrying. */
export const STREAM_CLOSED = 2;

export interface LiveStream {
  stop(): void;
}

export function keepStreamOpen(opts: {
  open: () => StreamLike;
  onMessage: (data: string) => void;
  /** True when the stream opens, false on every error. */
  onState: (connected: boolean) => void;
  /** How long to wait before opening a new stream after the browser gave up on one. */
  retryMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}): LiveStream {
  const retryMs = opts.retryMs ?? 5000;
  const setTimer = opts.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>));
  let stream: StreamLike | null = null;
  let timer: unknown = null;
  let stopped = false;

  function start() {
    timer = null;
    if (stopped) return;
    const s = opts.open();
    stream = s;
    s.onmessage = (e) => opts.onMessage(e.data);
    s.onopen = () => opts.onState(true);
    s.onerror = () => {
      opts.onState(false);
      // Still CONNECTING: the browser is retrying by itself.
      if (stopped || s !== stream || s.readyState !== STREAM_CLOSED || timer !== null) return;
      timer = setTimer(start, retryMs);
    };
  }

  start();
  return {
    stop() {
      stopped = true;
      if (timer !== null) clearTimer(timer);
      timer = null;
      stream?.close();
      stream = null;
    },
  };
}
