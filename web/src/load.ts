// What useLoad needs that isn't React: when to try a failed load again, and a small cache of the
// last results, so a page you have already seen opens at once while its fresh copy loads.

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
