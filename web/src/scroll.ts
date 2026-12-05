// Scroll position per history entry. A page you open starts at the top; Back and Forward return to
// where you were. The browser can't do this for us: it restores the position before React has
// rendered the page it belongs to.
import { useEffect, useLayoutEffect } from 'react';

/** Brings an element into view: smoothly, unless the user asked for less motion. */
export function reveal(el: Element | null | undefined, block: ScrollLogicalPosition = 'start') {
  const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  el?.scrollIntoView({ block, behavior: calm ? 'auto' : 'smooth' });
}

/** Scroll positions by history entry id. Lives until the page is reloaded. */
const saved = new Map<number, number>();
const MAX_SAVED = 200;
let current: number | null = null;
let serial = 0;

/** Unique across reloads too: entries from before a reload keep their id in history.state. */
function newId(): number {
  serial += 1;
  return Date.now() * 1000 + (serial % 1000);
}

function remember() {
  if (current === null) return;
  saved.delete(current);
  saved.set(current, window.scrollY);
  if (saved.size > MAX_SAVED) saved.delete(saved.keys().next().value as number);
}

/**
 * Call once, in the app shell, with a value that changes on every navigation.
 * A restored position may need the page's data first, so it is tried each frame for up to 2 s,
 * and given up as soon as the user scrolls, taps or types.
 */
export function useScrollRestoration(routeKey: string) {
  useEffect(() => {
    try {
      history.scrollRestoration = 'manual';
    } catch {
      // not supported: the browser's own restoring stays on
    }
    window.addEventListener('scroll', remember, { passive: true });
    return () => window.removeEventListener('scroll', remember);
  }, []);

  useLayoutEffect(() => {
    const state = history.state as { idx?: unknown } | null;
    let target = 0;
    if (typeof state?.idx === 'number') {
      current = state.idx;
      target = saved.get(current) ?? 0;
    } else {
      current = newId();
      try {
        history.replaceState({ ...(state ?? {}), idx: current }, '');
      } catch {
        // history unavailable: every page opens at the top
      }
    }

    let frame = 0;
    const deadline = performance.now() + 2000;
    const stop = () => {
      cancelAnimationFrame(frame);
      INPUTS.forEach((e) => window.removeEventListener(e, stop));
    };
    const attempt = () => {
      window.scrollTo(0, target);
      const reachable = document.documentElement.scrollHeight - window.innerHeight >= target - 1;
      if (reachable || performance.now() > deadline) stop();
      else frame = requestAnimationFrame(attempt);
    };
    INPUTS.forEach((e) => window.addEventListener(e, stop, { passive: true }));
    attempt();
    return stop;
  }, [routeKey]);
}

const INPUTS = ['wheel', 'touchstart', 'keydown', 'mousedown'] as const;
