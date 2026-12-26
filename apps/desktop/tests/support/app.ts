// The real app for a test to drive, signed in to a Plan desk, with a chooser of folders and a Trash
// that are the test's own.
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync, chmodSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';
import { _electron, type ElectronApplication, type Page } from 'playwright-core';
import type { Desk } from './desk.ts';

const ROOT = join(import.meta.dirname, '../..');

/** Waits until it is so. */
export async function until(what: string, is: () => unknown, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  for (;;) {
    if (await is()) return;
    if (Date.now() > end) assert.fail(`It did not come to this: ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

export interface Driven {
  app: ElectronApplication;
  page: Page;
  /** What went wrong in the page. */
  wrong: string[];
  /** The next folder that is asked for is this one; null: the owner chooses none. */
  choose(path: string | null): Promise<void>;
  /** What was put into the Trash, by name. */
  trashed(): string[];
  go(hash: string): Promise<void>;
  /** A picture of the window, when PLANDESK_SHOTS names a folder. */
  shot(name: string): Promise<void>;
  stop(): Promise<void>;
}

export async function drive(desk: Desk, password: string): Promise<Driven> {
  const own = mkdtempSync(join(tmpdir(), 'plandesk-app-'));
  const trash = join(own, 'trash');
  mkdirSync(trash);
  // A shell without the settings of whoever runs the test. Asked for its environment, it knows node and nothing else of this Mac.
  const shell = join(own, 'shell');
  writeFileSync(shell, `#!/bin/sh\ncase "$*" in "-l -c env") exec echo "PATH=${dirname(process.execPath)}" ;; esac\n` + 'case "$*" in *-c*) exec /bin/sh "$@" ;; esac\nPS1="ready> " exec /bin/sh -i\n');
  chmodSync(shell, 0o755);
  const app = await _electron.launch({
    executablePath: createRequire(import.meta.url)('electron') as unknown as string,
    args: [ROOT],
    env: { ...(process.env as Record<string, string>), ...desk.env, PLANDESK_HOME: desk.home, PLANDESK_DESKTOP_DATA: join(own, 'data'), SHELL: shell, ENV: '' },
  });
  const wrong: string[] = [];
  const watch = (p: Page) => {
    p.setDefaultTimeout(15_000);
    p.on('pageerror', (e) => wrong.push(e.message));
  };
  watch(await app.firstWindow());
  app.on('window', watch);
  await app.evaluate(({ shell: system, dialog }, dir) => {
    const fs = process.getBuiltinModule('node:fs');
    system.trashItem = async (path) => fs.renameSync(path, `${dir}/${path.split('/').at(-1)}`);
    dialog.showOpenDialog = (async () => ({ canceled: true, filePaths: [] })) as typeof dialog.showOpenDialog;
  }, trash);

  let signIn: Page | undefined;
  await until('a sign-in window', () => (signIn = app.windows().find((w) => w.url().includes('/login'))));
  const page = app.windows().find((w) => w !== signIn)!;
  await signIn!.locator('input[type=password]').fill(password);
  await signIn!.getByRole('button', { name: 'Sign in' }).click();
  await until('the sign-in window closes', () => app.windows().length === 1);

  return {
    app,
    page,
    wrong,
    choose: (path) =>
      app.evaluate(({ dialog }, p) => {
        dialog.showOpenDialog = (async () => ({ canceled: p === null, filePaths: p === null ? [] : [p] })) as typeof dialog.showOpenDialog;
      }, path),
    trashed: () => readdirSync(trash).sort(),
    go: (hash) => page.evaluate((h) => void (location.hash = h), hash),
    async shot(name) {
      if (process.env.PLANDESK_SHOTS) await page.screenshot({ path: join(process.env.PLANDESK_SHOTS, `${name}.png`) }).catch(() => {});
    },
    // What is typed and not saved would hold it back with a question.
    stop: () => app.evaluate(({ app: a }) => a.exit(0)).catch(() => {}),
  };
}
