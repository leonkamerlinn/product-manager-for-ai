import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keepStreamOpen, STREAM_CLOSED, type StreamLike } from '../web/src/liveStream.ts';

/** An EventSource stand-in the test drives by hand. */
function fakeStream(): StreamLike & { closed: boolean } {
  return { readyState: 0, onmessage: null, onerror: null, onopen: null, closed: false, close() { this.closed = true; this.readyState = STREAM_CLOSED; } };
}

function harness() {
  const streams: ReturnType<typeof fakeStream>[] = [];
  const states: boolean[] = [];
  const messages: string[] = [];
  const timers: { fn: () => void; ms: number; cancelled: boolean }[] = [];
  const live = keepStreamOpen({
    open: () => {
      const s = fakeStream();
      streams.push(s);
      return s;
    },
    onMessage: (data) => messages.push(data),
    onState: (up) => states.push(up),
    retryMs: 5000,
    setTimer: (fn, ms) => {
      const t = { fn, ms, cancelled: false };
      timers.push(t);
      return t;
    },
    clearTimer: (t) => {
      (t as { cancelled: boolean }).cancelled = true;
    },
  });
  const pending = () => timers.filter((t) => !t.cancelled);
  return { live, streams, states, messages, timers, pending };
}

test('a stream the browser gave up on is opened again', () => {
  const h = harness();
  assert.equal(h.streams.length, 1);
  h.streams[0].readyState = 1;
  h.streams[0].onopen?.();
  // The proxy answers 502 while the app restarts: the browser closes the stream for good.
  h.streams[0].readyState = STREAM_CLOSED;
  h.streams[0].onerror?.();
  assert.deepEqual(h.states, [true, false]);
  assert.equal(h.pending().length, 1);
  assert.equal(h.pending()[0].ms, 5000);
  h.pending()[0].fn();
  assert.equal(h.streams.length, 2, 'a new stream');
  // Still down: it fails again, and is tried again.
  h.streams[1].readyState = STREAM_CLOSED;
  h.streams[1].onerror?.();
  h.timers.at(-1)!.fn();
  assert.equal(h.streams.length, 3);
  h.streams[2].readyState = 1;
  h.streams[2].onopen?.();
  assert.deepEqual(h.states, [true, false, false, true]);
  h.streams[2].onmessage?.({ data: '{"type":"tasks"}' });
  assert.deepEqual(h.messages, ['{"type":"tasks"}']);
});

test('a stream the browser is retrying by itself is left alone', () => {
  const h = harness();
  h.streams[0].readyState = 0; // CONNECTING: the browser's own retry
  h.streams[0].onerror?.();
  assert.deepEqual(h.states, [false]);
  assert.equal(h.pending().length, 0);
  assert.equal(h.streams.length, 1);
});

test('repeated errors on a closed stream set one retry, and stop cancels it', () => {
  const h = harness();
  h.streams[0].readyState = STREAM_CLOSED;
  h.streams[0].onerror?.();
  h.streams[0].onerror?.();
  assert.equal(h.pending().length, 1);
  h.live.stop();
  assert.equal(h.pending().length, 0);
  h.timers[0].fn();
  assert.equal(h.streams.length, 1, 'nothing opens after stop');
});
