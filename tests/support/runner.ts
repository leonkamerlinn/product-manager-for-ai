// Helpers shared by the runner's tests.
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Writes a `claude` command into `dir` that starts the fake CLI (`fake-chat.ts`: the one that talks both ways), and returns its path. */
export function fakeClaudeCommand(dir: string, fake: 'fake-claude.ts' | 'fake-chat.ts' = 'fake-claude.ts'): string {
  const path = join(dir, 'claude');
  writeFileSync(path, `#!/bin/sh\nexec "${process.execPath}" --disable-warning=ExperimentalWarning "${join(import.meta.dirname, fake)}" "$@"\n`);
  chmodSync(path, 0o755);
  return path;
}

/** The same for `agy` (`fake-agy.ts`). */
export function fakeAgyCommand(dir: string): string {
  const path = join(dir, 'agy');
  writeFileSync(path, `#!/bin/sh\nexec "${process.execPath}" --disable-warning=ExperimentalWarning "${join(import.meta.dirname, 'fake-agy.ts')}" "$@"\n`);
  chmodSync(path, 0o755);
  return path;
}

/** What the fake CLI wrote down about each of its starts. */
export function starts(record: string): { args: string[]; cwd: string; configDir: string | null; stdinClosed: boolean; sessionId: string; resumed: boolean; pid: number }[] {
  if (!existsSync(record)) return [];
  return readFileSync(record, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

export async function until<T>(check: () => T | Promise<T>, what = 'the condition', ms = 15_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await check();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

export const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
