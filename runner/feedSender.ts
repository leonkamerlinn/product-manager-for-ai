// Sends a run's feed to Plan desk in batches: at most one every `everyMs`, at most `maxBatch`
// bytes. A push never waits. While Plan desk does not answer, entries wait (at most `keep` bytes,
// the oldest going first) and are sent in order later. The full log stays on the Mac either way.
import type { AgentEntryIn } from '../server/domain/types.ts';

export interface FeedSender {
  /** Numbers the entry, stamps it, and queues it. */
  push(e: Omit<AgentEntryIn, 'seq' | 'at'>): void;
  /** Sends what waits, as far as Plan desk takes it within a few tries, and stops. */
  close(): Promise<void>;
  /** How many entries were dropped for want of room while Plan desk did not answer. */
  dropped(): number;
}

export function feedSender(o: {
  send: (entries: AgentEntryIn[]) => Promise<void>;
  everyMs?: number;
  /** Bytes of a batch's JSON (200 000). */
  maxBatch?: number;
  /** Entries of a batch: the server takes 2000 at most. */
  maxEntries?: number;
  keep?: number;
  now?: () => number;
}): FeedSender {
  const everyMs = o.everyMs ?? 2000;
  const maxBatch = o.maxBatch ?? 200_000;
  const maxEntries = o.maxEntries ?? 2000;
  const keep = o.keep ?? 2_000_000;
  const now = o.now ?? Date.now;
  const queue: { entry: AgentEntryIn; bytes: number }[] = [];
  let queued = 0;
  let seq = 0;
  let dropped = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let sending: Promise<boolean> | null = null;
  let closed = false;

  /** One batch from the front of the queue; false when Plan desk did not take it. */
  async function sendOne(): Promise<boolean> {
    let size = 2;
    let n = 0;
    while (n < queue.length && n < maxEntries && (n === 0 || size + queue[n].bytes + 1 <= maxBatch)) size += queue[n++].bytes + 1;
    if (n === 0) return true;
    const batch = queue.slice(0, n);
    try {
      await o.send(batch.map((q) => q.entry));
    } catch (e) {
      // Refused for good (4xx, but not "wait" or "too many"): sending it again would block everything behind it.
      const status = (e as { status?: unknown }).status;
      const refused = typeof status === 'number' && status >= 400 && status < 500 && status !== 408 && status !== 429;
      if (!refused) return false;
      dropped += batch.length;
    }
    // The queue is in order, and drops meanwhile took from its front: what was sent is whatever is left up to the batch's last.
    const last = batch[n - 1].entry.seq;
    while (queue.length && queue[0].entry.seq <= last) queued -= queue.shift()!.bytes;
    return true;
  }

  function schedule() {
    if (timer || closed || !queue.length) return;
    timer = setTimeout(() => {
      timer = null;
      if (sending) return schedule();
      sending = sendOne();
      void sending.finally(() => {
        sending = null;
        schedule();
      });
    }, everyMs);
    timer.unref?.();
  }

  return {
    push(e) {
      const entry: AgentEntryIn = { seq: ++seq, at: new Date(now()).toISOString(), ...e };
      const bytes = Buffer.byteLength(JSON.stringify(entry));
      queue.push({ entry, bytes });
      queued += bytes;
      while (queued > keep && queue.length > 1) {
        queued -= queue.shift()!.bytes;
        dropped++;
      }
      schedule();
    },
    async close() {
      closed = true;
      if (timer) clearTimeout(timer);
      timer = null;
      if (sending) await sending;
      for (let failures = 0; queue.length && failures < 3; ) if (!(await sendOne())) failures++;
    },
    dropped: () => dropped,
  };
}
