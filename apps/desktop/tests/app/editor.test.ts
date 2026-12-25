// The real app, driven as the owner drives it: a Plan desk that asks for a password, a runner that
// is signed in to it, and a stand-in for `claude`. Each test goes on where the one before it ended.
import { after, afterEach, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, type ElectronApplication, type Page } from 'playwright-core';
import { sh } from '../../../../tests/support/git.ts';
import { startDesk, type Desk } from '../support/desk.ts';

const ROOT = join(import.meta.dirname, '../..');
const PASSWORD = 'correct horse battery';
let desk: Desk;
let app: ElectronApplication;
let page: Page;
const wrong: string[] = [];

/** Waits until it is so. */
async function until(what: string, is: () => unknown): Promise<void> {
  const end = Date.now() + 15_000;
  for (;;) {
    if (await is()) return;
    if (Date.now() > end) assert.fail(`It did not come to this: ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}
const menu = (label: string) =>
  app.evaluate(({ Menu }, l) => {
    const item = Menu.getApplicationMenu()!.items.flatMap((m) => m.submenu?.items ?? []).find((i) => i.label === l);
    if (!item) throw new Error(`No "${l}" in the menu.`);
    item.click();
  }, label);
const button = (name: string) => page.getByRole('button', { name, exact: true });
const say = async (text: string) => {
  await page.getByLabel('Message', { exact: true }).fill(text);
  await button('Send').click();
};
const copy = () => join(desk.home, 'worktrees/shop/chat-1');

before(async () => {
  desk = await startDesk({ password: PASSWORD });
  const own = mkdtempSync(join(tmpdir(), 'plandesk-app-'));
  // A shell without the settings of whoever runs the test.
  const shell = join(own, 'shell');
  writeFileSync(shell, '#!/bin/sh\ncase "$*" in *-c*) exec /bin/sh "$@" ;; esac\nPS1="ready> " exec /bin/sh -i\n');
  chmodSync(shell, 0o755);
  app = await _electron.launch({
    executablePath: createRequire(import.meta.url)('electron') as unknown as string,
    args: [ROOT],
    env: { ...(process.env as Record<string, string>), PLANDESK_HOME: desk.home, PLANDESK_DESKTOP_DATA: join(own, 'data'), SHELL: shell, ENV: '' },
  });
  page = await app.firstWindow();
  const watch = (p: Page) => {
    p.setDefaultTimeout(15_000);
    p.on('pageerror', (e) => wrong.push(e.message));
  };
  watch(page);
  app.on('window', watch);
});
after(async () => {
  // What is typed and not saved would hold it back with a question.
  await app?.evaluate(({ app }) => app.exit(0)).catch(() => {});
  await desk?.stop();
});

/** PLANDESK_SHOTS=<folder>: a picture of the window for each test that failed. */
let failed = 0;
afterEach(async (t) => {
  if (process.env.PLANDESK_SHOTS && !(t as { passed?: boolean }).passed) await page.screenshot({ path: join(process.env.PLANDESK_SHOTS, `failed-${++failed}.png`) }).catch(() => {});
});

test('it asks for the password in a window of its own, and the page never has the cookie', async () => {
  let signIn: Page | undefined;
  await until('a sign-in window', () => (signIn = app.windows().find((w) => w.url().includes('/login'))));
  if (page === signIn) page = app.windows().find((w) => w !== signIn)!;
  await signIn!.locator('input[type=password]').fill('wrong');
  await signIn!.getByRole('button', { name: 'Sign in' }).click();
  await signIn!.getByText('Wrong password.').waitFor();
  await signIn!.locator('input[type=password]').fill(PASSWORD);
  await signIn!.getByRole('button', { name: 'Sign in' }).click();
  await page.getByText('Login page loops on iPhone').first().waitFor();
  await until('the sign-in window closes', () => app.windows().length === 1);
  assert.equal(await page.evaluate(() => document.cookie), '');
  const answer = await page.evaluate(async () => {
    const res = await fetch('/api/tasks/1');
    return { status: res.status, cookie: res.headers.get('set-cookie') };
  });
  assert.deepEqual(answer, { status: 200, cookie: null });
});

test('a plan is read, its question answered, and accepted; the agent then works, and can be stopped', async () => {
  await page.getByText('Login page loops on iPhone').first().click();
  await page.getByText('Safari drops the session cookie').first().waitFor();
  assert.equal((await desk.api('GET', `/api/tasks/${desk.tasks.plan}`)).task.status, 'waiting_for_me');
  await page.getByRole('group', { name: 'Options' }).getByText('30 days').click();
  await button('Accept plan').first().click();
  await button('Accept and send').click();
  await until('the plan is accepted', async () => (await desk.api('GET', `/api/tasks/${desk.tasks.plan}`)).task.status !== 'waiting_for_me');
  await page.getByRole('tab', { name: "Agent's work" }).click();
  await page.getByLabel('Run', { exact: true }).getByText(/running/).waitFor({ state: 'attached' });
  await page.getByText('The agent has changed nothing yet').waitFor();
  await page.locator('#mid .col').getByText('Building the plan with claude2').waitFor();
  await button('Stop the agent').click();
  await button('Let it go on').waitFor();
});

test('a chat asks before a command, and what it changes is kept by the owner', async () => {
  await menu('New chat');
  await say('say The cookie is the problem.\nwrite src/session.ts export const sameSite = "lax";\nwrite notes.md Try it on an iPhone\nrun git status --short\nsay Ready.');
  await page.getByText('may it run this?').waitFor();
  assert.ok(await button('Keep all').isDisabled(), 'nothing is kept while it works');
  await button('Allow').click();
  await page.getByText('Ready.', { exact: true }).waitFor();
  await menu('Changes');
  const files = page.getByRole('list', { name: 'Changed files' });
  assert.equal(await files.getByRole('listitem').count(), 2);
  await files.getByRole('listitem').filter({ hasText: 'notes.md' }).getByRole('button', { name: 'Discard' }).click();
  const sure = page.locator('dialog[open]').getByRole('button', { name: /Discard/ });
  if (await sure.count()) await sure.click();
  await until('the new file is gone', () => !existsSync(join(copy(), 'notes.md')));
  await button('Keep all').click();
  await until('it is committed', () => sh(copy(), 'status', '--porcelain') === '');
  assert.match(sh(copy(), 'log', '-1', '--name-only', '--format=%s'), /src\/session\.ts/);
  assert.match(readFileSync(join(desk.repo, 'src/session.ts'), 'utf8'), /SameSite=Strict/, "the owner's own folder is as it was");
});

test('the agent asks a question, and is told the answer', async () => {
  await say('choose');
  await page.getByText('Tea or coffee?').waitFor();
  await page.getByRole('radio', { name: 'Coffee' }).check();
  await button('Answer').click();
  await page.getByText('You chose Coffee').waitFor();
});

test('a stopped message can be undone', async () => {
  await say('write src/login.ts broken\nhang');
  await until('it wrote the file', () => readFileSync(join(copy(), 'src/login.ts'), 'utf8') === 'broken\n');
  await button('Stop').click();
  await page.getByText('You stopped the agent.').waitFor();
  await button('Undo to before this message').last().click();
  await until('the file is back', () => /startSession/.test(readFileSync(join(copy(), 'src/login.ts'), 'utf8')));
});

test('a file is opened by a few letters, edited and saved; one that changed meanwhile asks first', async () => {
  const file = join(copy(), 'src/login.ts');
  await menu('Open file…');
  await page.getByLabel('Name of the file').fill('login');
  await page.locator('dialog[open]').getByRole('option').first().waitFor();
  await page.keyboard.press('Enter');
  await page.locator('.monaco-editor .view-line').first().waitFor();
  await page.locator('.monaco-editor .view-line').first().click();
  await page.keyboard.press('Home');
  await page.keyboard.type('// mine ');
  await menu('Save');
  // Enter opened the file, and pressed nothing else: the button used last was "Undo".
  assert.equal(await page.getByText('The files are back to how they were').count(), 1);
  await until('it is saved', () => readFileSync(file, 'utf8').startsWith('// mine import'));

  await page.keyboard.type('too ');
  writeFileSync(file, 'the agent was here\n');
  await page.getByText('This file was changed on the disk').waitFor();
  await menu('Save');
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(readFileSync(file, 'utf8'), 'the agent was here\n', 'nothing is written over without asking');
});

test('the project is searched', async () => {
  await menu('Search the project');
  await page.getByRole('textbox', { name: 'Search the project' }).fill('sameSite');
  await page.getByText(/ in 1 file/).waitFor();
});

test('the terminal is a shell in the chat’s copy', async () => {
  await menu('Terminal');
  const screen = page.locator('.xterm-rows').first();
  await until('a prompt', async () => /ready>/.test(await screen.innerText()));
  await page.keyboard.type('git branch --show-current\n');
  await until('it answers', async () => /pm\/chat-1-/.test(await screen.innerText()));
});

test('the preview runs the project’s own command, and its picture goes into the message', async () => {
  await menu('Preview');
  await button('Start the app').click();
  await page.getByLabel('Address').waitFor();
  await until('the page is shown beside', () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.some((v) => (v as Electron.WebContentsView).webContents?.getURL().startsWith('http://127.0.0.1:'))));
  await button('Picture to the chat').click();
  await page.getByAltText('Picture 1').waitFor();
  await button('Stop').last().click();
  await button('Start the app').waitFor();
});

test('nothing went wrong in the page meanwhile', () => assert.deepEqual(wrong, []));
