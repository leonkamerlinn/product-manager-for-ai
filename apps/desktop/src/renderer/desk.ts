// The page's side of the bridge, and the few things every part of the window knows.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Desk, DeskEvent, Place, RunnerView } from '../shared/bridge.ts';

declare global {
  interface Window {
    desk: Desk;
  }
}

export const desk = window.desk;

const listeners = new Set<(e: DeskEvent) => void>();
desk.on((e) => listeners.forEach((l) => l(e)));

export function onDesk(listener: (e: DeskEvent) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function useDesk(listener: (e: DeskEvent) => void): void {
  const ref = useRef(listener);
  ref.current = listener;
  useEffect(() => onDesk((e) => ref.current(e)), []);
}

/** False for a moment after `key` changed: a second click meant for what was there before hits nothing. */
export function useSettled(key: string, ms = 600): boolean {
  const [settled, setSettled] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(key), ms);
    return () => clearTimeout(timer);
  }, [key, ms]);
  return settled === key;
}

export interface Store<T> {
  get(): T;
  set(value: T | ((was: T) => T)): void;
  use(): T;
}

export function store<T>(first: T): Store<T> {
  let value = first;
  const heard = new Set<() => void>();
  const subscribe = (fn: () => void) => {
    heard.add(fn);
    return () => void heard.delete(fn);
  };
  return {
    get: () => value,
    set(next) {
      const now = typeof next === 'function' ? (next as (was: T) => T)(value) : next;
      if (Object.is(now, value)) return;
      value = now;
      heard.forEach((fn) => fn());
    },
    use: () => useSyncExternalStore(subscribe, () => value),
  };
}

/** Calls that come close together are one. */
export function soon(fn: () => void, ms: number): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return () => {
    timer ??= setTimeout(() => {
      timer = undefined;
      fn();
    }, ms);
  };
}

// ---------- the runner ----------

export const runner = store<RunnerView | null>(null);
/** Files each chat changed and did not keep. */
export const drafts = store<Record<number, number>>({});

const lookAtDrafts = soon(() => {
  const chats = runner.get()?.chats ?? [];
  if (!chats.length) return drafts.set({});
  desk.drafts(chats.map((c) => c.id)).then((d) => drafts.set(d), () => {});
}, 200);

export const lookAtRunner = soon(() => {
  desk.runner().then(
    (view) => {
      runner.set(view);
      lookAtDrafts();
    },
    (e: Error) => tell(e.message, true),
  );
}, 40);

onDesk((e) => {
  if (e.type === 'state' || e.type === 'chat' || e.type === 'link') lookAtRunner();
  if (e.type === 'files') lookAtDrafts();
});
lookAtRunner();
// The accounts' limits run out, and a runner can go without a word.
setInterval(lookAtRunner, 30_000);

// ---------- what the window says ----------

export interface Said {
  text: string;
  wrong: boolean;
  key: number;
}
export const said = store<Said | null>(null);
let count = 0;
export function tell(text: string, wrong = false): void {
  said.set({ text, wrong, key: ++count });
}

/** Does it, and says what went wrong when it did not go through. */
export async function attempt<T>(what: () => Promise<T>): Promise<T | undefined> {
  try {
    return await what();
  } catch (e) {
    tell((e as Error).message, true);
    return undefined;
  }
}

export const keyOf = (p: Place | null): string => (p ? `${p.project}/${p.chat !== undefined ? `chat-${p.chat}` : p.task !== undefined ? `task-${p.task}` : ''}` : '');
export const samePlace = (a: Place | null, b: Place | null) => keyOf(a) === keyOf(b);

/** Something kept from one start of the app to the next. */
export function remember(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(`desk.${key}`);
    else localStorage.setItem(`desk.${key}`, value);
  } catch {
    // No room: it is not remembered.
  }
}
export function remembered(key: string): string | null {
  try {
    return localStorage.getItem(`desk.${key}`);
  } catch {
    return null;
  }
}
