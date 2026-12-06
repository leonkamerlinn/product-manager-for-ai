// The image viewer's rules that need no page: which click opens it, where a key or a swipe leads.

/** An unmodified left click. Anything else (a new tab, a new window, a download) is the browser's. */
export function plainClick(e: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }): boolean {
  return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}

/** The image a key leads to, of `count`. The ends don't wrap. */
export function moveTo(index: number, count: number, key: string): number {
  if (key === 'ArrowRight') return Math.min(index + 1, count - 1);
  if (key === 'ArrowLeft') return Math.max(index - 1, 0);
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return index;
}

/** "2 of 5", or null when there is one image. */
export function position(index: number, count: number): string | null {
  return count > 1 ? `${index + 1} of ${count}` : null;
}

/** What a finger's move means: 1 for the next image, -1 for the previous, 0 for anything else. */
export function swipe(dx: number, dy: number): -1 | 0 | 1 {
  if (Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy) * 1.5) return 0;
  return dx < 0 ? 1 : -1;
}
