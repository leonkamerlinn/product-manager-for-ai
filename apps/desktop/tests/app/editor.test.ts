// The real app, driven as the owner drives it: a Plan desk that asks for a password, a runner that
// is signed in to it, and a stand-in for `claude`. Each test goes on where the one before it ended.
import { after, afterEach, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, type ElectronApplication, type Locator, type Page } from 'playwright-core';
import { withRepoLock } from '../../../../runner/lock.ts';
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
const copy = (chat = 1) => join(desk.home, `worktrees/shop/chat-${chat}`);
const go = (hash: string) => page.evaluate((h) => void (location.hash = h), hash);
/** Git takes a file away for a moment while it puts another in its place. */
const text = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : '');
/** Something only this load of the page knows. */
const mark = () => page.evaluate(() => void ((window as unknown as { mark: boolean }).mark = true));
const marked = () => page.evaluate(() => (window as unknown as { mark?: boolean }).mark === true && location.pathname === '/');
const editor = () => page.locator('.monaco-editor .view-lines').first();
/** Both draw a space as one that does not break. */
const words = async (of: Locator) => (await of.innerText().catch(() => '')).replace(/\u00a0/g, ' ');
const typed = () => words(editor());
const screen = () => words(page.locator('.xterm-rows').first());
/** Two clicks on the same spot, as an impatient hand does. */
async function twice(name: string, between: () => Promise<unknown>, within = page.locator('body')): Promise<void> {
  const box = (await within.getByRole('button', { name, exact: true }).first().boundingBox())!;
  const at = [box.x + box.width / 2, box.y + box.height / 2] as const;
  await page.mouse.click(...at);
  await between();
  await page.mouse.click(...at);
}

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
  // It comes forward when it is asked for, and not with each call that is refused meanwhile.
  await app.evaluate(({ BrowserWindow }) => {
    const all = globalThis as unknown as { focused: number };
    all.focused = 0;
    for (const w of BrowserWindow.getAllWindows()) if (w.getTitle().includes('Sign in') || w.webContents.getURL().includes('/login')) w.focus = () => void all.focused++;
  });
  assert.equal(await page.evaluate(async () => (await fetch('/api/projects')).status), 401);
  assert.equal(await app.evaluate(() => (globalThis as unknown as { focused: number }).focused), 0);
  await page.evaluate(() => window.desk.signIn());
  await until('it comes forward', () => app.evaluate(() => (globalThis as unknown as { focused: number }).focused > 0));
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
  await page.getByRole('heading', { name: 'New chat' }).waitFor();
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

test('what is typed as a message goes out is the next one; what the agent had not read comes back', async () => {
  const box = page.getByLabel('Message', { exact: true });
  await box.fill('say One.\nhang');
  await page.keyboard.press('Enter');
  await page.keyboard.type('a second thought');
  await page.getByText('One.', { exact: true }).waitFor();
  assert.equal(await box.inputValue(), 'a second thought');
  await page.keyboard.press('Enter');
  await page.getByText('The agent reads this at its next step.').waitFor();
  // The owner is elsewhere by the time the agent has stopped.
  await button('Stop').click();
  await go('#/new/shop');
  await page.getByText('Which project?').waitFor();
  await until('it has stopped', async () => (await page.evaluate(() => window.desk.chat(1))).chat.state === 'stopped');
  await go('#/c/1');
  await page.getByText('You stopped the agent.').waitFor();
  await until('the words are in the box', async () => (await box.inputValue()) === 'a second thought');
  await box.fill('');
});

test('a stopped message can be undone', async () => {
  await say('write src/login.ts broken\nhang');
  await until('it wrote the file', () => text(join(copy(), 'src/login.ts')) === 'broken\n');
  await button('Stop').click();
  await page.getByText('You stopped the agent.').nth(1).waitFor();
  await button('Undo to before this message').last().click();
  await until('the file is back', () => /startSession/.test(text(join(copy(), 'src/login.ts'))));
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
  await until('it is saved', () => text(file).startsWith('// mine import'));

  await page.keyboard.type('too ');
  writeFileSync(file, 'the agent was here\n');
  await page.getByText('This file was changed on the disk').waitFor();
  await menu('Save');
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(readFileSync(file, 'utf8'), 'the agent was here\n', 'nothing is written over without asking');
});

test('what is typed outlives a key, a link and a look at something else', async () => {
  await button('Take the other version').click();
  await until('the other version', async () => /the agent was here/.test(await typed()));
  await editor().click();
  await page.keyboard.type('saved ');
  await menu('Save');
  await until('it is saved', () => text(join(copy(), 'src/login.ts')).includes('saved '));
  await page.keyboard.type('and more ');
  await page.getByText('not saved').first().waitFor();
  await mark();

  // Without a file on top it closes the window, which is not the end of it.
  await menu('Changes');
  await menu('Close file');
  await until('the window is hidden', () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every((w) => !w.isVisible())));
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
  await app.evaluate(({ app }) => void app.emit('activate'));
  await until('it is back', () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()));
  assert.ok(await marked());

  assert.deepEqual(await app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items.flatMap((m) => m.submenu?.items ?? []).filter((i) => /reload/i.test(i.role ?? '')).length), 0);
  await menu('Reload the preview');
  // Links as a plan has them: to a file beside it, and one that was emptied.
  for (const to of ['src/session.ts', '', 'index.html']) {
    await page.evaluate((href) => {
      const a = document.createElement('a');
      a.setAttribute('href', href);
      document.querySelector('#mid')!.append(a);
      a.click();
      a.remove();
    }, to);
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(await marked(), `a link to "${to}"`);
  }
  await say('say See [the code](test/login.test.ts#L5) and [the hosts](file:///etc/hosts).');
  await page.getByRole('link', { name: 'the hosts' }).or(page.getByText('the hosts')).last().click();
  await page.getByText('the code', { exact: true }).last().click();
  await until('the file it names', async () => /wrong password is refused/.test(await typed()));
  assert.ok(await marked());

  // Elsewhere for a moment, while the file goes on.
  await go('#/new/shop');
  await page.getByText('Which project?').waitFor();
  writeFileSync(join(copy(), 'test/login.test.ts'), 'written meanwhile\n');
  await new Promise((r) => setTimeout(r, 600));
  await go('#/c/1');
  await until('the file as it is now', async () => /written meanwhile/.test(await typed()));
  await page.locator('#right [role=tab][title="src/login.ts"]').click();
  await until('what was typed', async () => /and more/.test(await typed()));
  // And the caret is where it was, after the whole pane went away.
  await editor().click();
  await page.keyboard.press('End');
  await go('#/new/shop');
  await page.getByText('Which project?').waitFor();
  await go('#/c/1');
  await until('the file again', async () => /and more/.test(await typed()));
  await menu('Files');
  await page.keyboard.type(' at the end');
  await menu('Save');
  await until('it is saved', () => /^.*and more .* at the end$/m.test(text(join(copy(), 'src/login.ts'))));
  await until('nothing is unsaved', async () => (await page.getByText('not saved').count()) === 0);
});

test('a second click hits nothing the owner has not seen, and a discard can be undone', async () => {
  await say('write one.txt 1\nwrite two.txt 2\nwrite uno.txt 3\nsay Three files.');
  await page.getByText('Three files.', { exact: true }).waitFor();
  await menu('Changes');
  const rows = page.getByRole('list', { name: 'Changed files' }).getByRole('listitem');
  await until('they are listed', async () => (await rows.filter({ hasText: '.txt' }).count()) === 3);
  const before = await rows.count();
  const discard = rows.filter({ hasText: 'one.txt' });
  await until('it can be pressed', () => discard.getByRole('button', { name: 'Discard' }).isEnabled());
  // The second one comes as soon as the next file has moved up to where this one was.
  await twice('Discard', () => page.waitForFunction((n) => document.querySelectorAll('ul[aria-label="Changed files"] li').length === n, before - 1), discard);
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(await rows.count(), before - 1);
  assert.deepEqual(['one.txt', 'two.txt', 'uno.txt'].map((f) => existsSync(join(copy(), f))), [false, true, true]);
  await button('Discard all').click();
  await until('all of it is gone', () => sh(copy(), 'status', '--porcelain') === '');
  await button('Undo this').last().click();
  await until('it is back', () => existsSync(join(copy(), 'two.txt')) && /and more/.test(text(join(copy(), 'src/login.ts'))));

  await say('both echo 1 > first.txt | echo 2 > second.txt');
  await page.getByText('echo 1 > first.txt').last().waitFor();
  await button('Allow').waitFor();
  await until('it can be pressed', () => button('Allow').isEnabled());
  await twice('Allow', () => page.waitForFunction(() => document.querySelector('.ask')?.textContent?.includes('second.txt')));
  await until('the first ran', () => existsSync(join(copy(), 'first.txt')));
  await page.getByText('echo 2 > second.txt').last().waitFor();
  await new Promise((r) => setTimeout(r, 800));
  assert.equal(existsSync(join(copy(), 'second.txt')), false);
  await button('Don\'t allow…').click();
  await button('Don\'t allow').click();
  await button('Send').waitFor();
});

test('the conversation stays at its end while the agent writes, and where the owner scrolled to', async () => {
  const left = () => page.evaluate(() => { const el = document.querySelector('.scroll:has(.col)')!; return Math.round(el.scrollHeight - el.scrollTop - el.clientHeight); });
  const send = (text: string) => page.evaluate((t) => window.desk.sendMessage(1, { text: t, images: [] }), text);
  await until('it is at the end', async () => (await left()) < 2);
  // What is drawn next can be there before the page hears of its own scrolling.
  await page.evaluate(async () => {
    const el = document.querySelector('.scroll:has(.col)')!;
    const more = document.createElement('div');
    more.id = 'more';
    more.style.height = '200px';
    el.querySelector('.col')!.append(more);
    el.scrollTop = el.scrollHeight;
    more.style.height = '600px';
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  await send('say It goes on.');
  await page.getByText('It goes on.', { exact: true }).waitFor();
  await until('it followed', async () => (await left()) < 2);

  await page.locator('.scroll:has(.col)').hover();
  await page.mouse.wheel(0, -300);
  await until('the owner reads further up', async () => (await left()) > 200);
  const at = await page.evaluate(() => document.querySelector('.scroll:has(.col)')!.scrollTop);
  await send('say And on.');
  await page.getByText('And on.', { exact: true }).waitFor();
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(await page.evaluate(() => document.querySelector('.scroll:has(.col)')!.scrollTop), at);
  await page.mouse.wheel(0, 5000);
  await until('the end again', async () => (await left()) < 2);
  await send('say Still here.');
  await page.getByText('Still here.', { exact: true }).waitFor();
  await until('it follows again', async () => (await left()) < 2);
  await page.evaluate(() => document.getElementById('more')!.remove());

  // A message being written takes room from the conversation.
  const box = page.getByLabel('Message', { exact: true });
  await box.fill('one\ntwo\nthree\nfour\nfive\nsix\nseven');
  await until('the end is over the message box', async () => (await left()) < 2);
  await box.fill('');

  // What the owner opens to read stays where it is.
  await send('run seq 1 200');
  await button('Allow').click();
  const step = page.getByRole('button', { name: /seq 1 200/ }).last();
  await until('it ran, and the end is in sight', async () => (await step.isVisible()) && (await left()) < 2 && (await button('Send').isVisible()));
  const top = async () => (await step.boundingBox())!.y;
  const was = await top();
  await step.click();
  await page.locator('pre.out', { hasText: /199\s+200/ }).waitFor();
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(await top(), was);
  await step.click();
});

test('the project is searched', async () => {
  await menu('Search the project');
  await until('its field has the keyboard', () => page.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Search the project'));
  await page.keyboard.type('sameSite');
  await page.getByText(/ in 1 file/).waitFor();
});

test('the terminal is a shell in the chat’s copy', async () => {
  await menu('Terminal');
  await until('a prompt', async () => /ready>/.test(await screen()));
  await page.keyboard.type('git branch --show-current\n');
  await until('it answers', async () => /pm\/chat-1-/.test(await screen()));
});

test('a terminal that is shown again types nothing by itself', async () => {
  // A program asks the terminal where the cursor is, and reads the answer.
  await page.keyboard.type("printf '\\033[6n'; IFS= read -rs -d R at; echo asked\n");
  await until('it was answered', async () => /^asked/m.test(await screen()));
  await go('#/new/shop');
  await page.getByText('Which project?').waitFor();
  await go('#/c/1');
  await until('its text is back', async () => /^asked/m.test(await screen()));
  await new Promise((r) => setTimeout(r, 400));
  await menu('Terminal');
  await page.keyboard.type('echo clean\n');
  await until('it answers', async () => /^clean/m.test(await screen()));
  assert.doesNotMatch(await screen(), /not found|\dR/);
});

test('what the owner types stays in the message box while a terminal or a file comes up beside it', async () => {
  const writing = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Message');
  const box = page.getByLabel('Message', { exact: true });
  const beside = (what: string) => page.evaluate((w) => !!document.activeElement?.closest(w), what);
  await go('#/c/1');
  await menu('Terminal');
  await until('the terminal has the keyboard', () => beside('.shell'));
  await menu('New chat');
  await page.getByRole('heading', { name: 'New chat' }).waitFor();
  await until('a terminal in the other folder', async () => /ready>/.test(await screen()));
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(await writing(), 'the terminal did not take it');

  // Turning to it does.
  await menu('Terminal');
  await until('it has the keyboard now', () => beside('.shell'));
  await box.click();

  await menu('Open file…');
  await page.getByLabel('Name of the file').fill('session');
  await page.locator('dialog[open]').getByRole('option').first().waitFor();
  await page.keyboard.press('Enter');
  await until('the editor has the keyboard', () => beside('.code'));
  await go('#/c/1');
  await page.getByRole('heading', { name: 'New chat' }).waitFor({ state: 'detached' });
  await menu('New chat');
  await page.getByRole('heading', { name: 'New chat' }).waitFor();
  await editor().waitFor();
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(await writing(), 'the editor did not take it');
  await page.keyboard.type('mine');
  assert.equal(await box.inputValue(), 'mine');
  await box.fill('');

  // The search as well: it is still the left part of Files here.
  await menu('Search the project');
  await until('its field has it', () => beside('.search'));
  await go('#/c/1');
  await page.getByRole('heading', { name: 'New chat' }).waitFor({ state: 'detached' });
  await menu('New chat');
  await page.getByRole('heading', { name: 'New chat' }).waitFor();
  await page.getByRole('textbox', { name: 'Search the project' }).waitFor();
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(await writing(), 'the search did not take it');
  // And a file on top takes it from the search when it is asked for.
  await page.locator('#right [role=tab][title="src/session.ts"]').click();
  await until('the editor has it', () => beside('.code'));
});

test('closing a chat: not while it works, not without a word about what is typed, and without moving the owner', async () => {
  await menu('New chat');
  await page.getByRole('heading', { name: 'New chat' }).waitFor();
  await say('write a.txt one\nhang');
  await until('it works', () => existsSync(join(copy(2), 'a.txt')));
  await menu('Terminal');
  await until('a prompt', async () => /ready>/.test(await screen()));
  await page.keyboard.type('sleep 1; echo still here\n');
  await button('Close this chat').click();
  await button('Close chat').click();
  await page.getByText('The agent is working').first().waitFor();
  await until('the terminal goes on', async () => /^still here/m.test(await screen()));
  await button('Stop').click();
  await page.getByText('You stopped the agent.').waitFor();

  await menu('Open file…');
  await page.getByLabel('Name of the file').fill('a.txt');
  await page.locator('dialog[open]').getByRole('option').first().waitFor();
  await page.keyboard.press('Enter');
  await until('the file', async () => /one/.test(await typed()));
  await editor().click();
  await page.keyboard.type('mine ');
  await button('Close this chat').click();
  await page.locator('dialog[open]').getByText('a.txt').waitFor();
  // Slow, because a task holds the repository. The owner goes on elsewhere.
  let free!: () => void;
  const held = withRepoLock(desk.home, desk.repo, () => new Promise<void>((r) => (free = r)));
  await button('Close chat').click();
  await go('#/c/1');
  await page.getByLabel('Message', { exact: true }).fill('half a sent');
  free();
  await held;
  await until('it is closed', () => !existsSync(copy(2)));
  await page.getByText('The chat is closed.').waitFor();
  assert.equal(await page.evaluate(() => location.hash), '#/c/1');
  assert.equal(await page.getByLabel('Message', { exact: true }).inputValue(), 'half a sent');
  await page.getByLabel('Message', { exact: true }).fill('');
});

test('the preview runs the project’s own command, and its picture goes into the message', async () => {
  await menu('Preview');
  await button('Start the app').click();
  await page.getByLabel('Address').waitFor();
  await until('the page is shown beside', () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.some((v) => (v as Electron.WebContentsView).webContents?.getURL().startsWith('http://127.0.0.1:'))));
  // Its page loads whenever the project's code changes, and the owner writes meanwhile.
  const withKeyboard = () => app.evaluate(({ webContents }) => webContents.getFocusedWebContents()?.getURL() ?? '');
  assert.doesNotMatch(await withKeyboard(), /127\.0\.0\.1/);
  await page.getByLabel('Message', { exact: true }).click();
  await app.evaluate(({ BrowserWindow }) => {
    const { webContents } = BrowserWindow.getAllWindows()[0].contentView.children.find((v) => (v as Electron.WebContentsView).webContents?.getURL().startsWith('http://127.0.0.1:')) as Electron.WebContentsView;
    return new Promise<void>((r) => (webContents.once('did-finish-load', () => r()), webContents.reload()));
  });
  assert.doesNotMatch(await withKeyboard(), /127\.0\.0\.1/);
  await button('Picture to the chat').click();
  await page.getByAltText('Picture 1').waitFor();
  await button('Stop').last().click();
  await button('Start the app').waitFor();
});

test('an app that takes its time to end is started again only after it', async () => {
  const taken = createServer().listen(0, '127.0.0.1');
  await new Promise((r) => taken.once('listening', r));
  const { port } = taken.address() as AddressInfo;
  await new Promise((r) => taken.close(r));
  writeFileSync(
    join(copy(), 'dev.mjs'),
    `import { createServer } from 'node:http';
createServer((req, res) => res.end('slow')).listen(${port}, '127.0.0.1', () => console.log('Listening on http://127.0.0.1:${port}'));
process.on('SIGTERM', () => setTimeout(() => process.exit(0), 700));
`,
  );
  for (let i = 0; i < 2; i++) {
    await button('Start the app').click();
    await page.getByLabel('Address').waitFor();
    await until('it answers', () => fetch(`http://127.0.0.1:${port}`).then((r) => r.ok, () => false));
    await button('Stop').last().click();
    // Once in some hundred runs "Start the app" did not come back. This says whose fault it is.
    await until('it is stopped, whatever the page shows', () => page.evaluate(() => window.desk.preview({ project: 'shop', chat: 1 }).then((p) => p.state === 'off')));
    await button('Start the app').waitFor();
  }
});

test('the app of a copy that is gone is ended', async () => {
  await go(`#/t/${desk.tasks.plan}`);
  await menu('Preview');
  await button('Start the app').click();
  const address = page.getByLabel('Address');
  await address.waitFor();
  const url = `http://${(await address.inputValue()).replace(/^http:\/\//, '')}`;
  await until('it answers', () => fetch(url).then((r) => r.ok, () => false));
  sh(desk.repo, 'worktree', 'remove', '--force', join(desk.home, 'worktrees/shop', `task-${desk.tasks.plan}`));
  await page.evaluate(() => void window.desk.runner());
  await until('it is ended', () => fetch(url).then(() => false, () => true));
});

test('a project’s tasks take the whole column, and a plan keeps a width that reads well', async () => {
  /** The page in the middle, and how much of the column is free at each side of it. */
  const measure = (part: string) =>
    page.locator(`#mid .web ${part}`).first().evaluate((el) => {
      const column = el.closest('.scroll')!;
      const [own, all] = [el.getBoundingClientRect(), column.getBoundingClientRect()];
      return { column: column.clientWidth, width: own.width, left: own.left - all.left, right: all.left + column.clientWidth - own.right };
    });
  // The code beside it as narrow as it gets: the column is then wider than a plan is.
  const share = await page.evaluate(() => {
    const app = document.querySelector<HTMLElement>('#app')!;
    const was = app.style.getPropertyValue('--share');
    app.style.setProperty('--share', '1');
    return was;
  });
  await go('#/p/shop');
  for (const view of ['Board', 'List']) {
    await button(view).click();
    const part = view === 'Board' ? '.board' : '.list-page';
    await page.locator(`#mid .web ${part}`).waitFor();
    const at = await measure(part);
    assert.ok(at.column > 1000, `the column is wide: ${JSON.stringify(at)}`);
    assert.ok(at.left <= 20 && at.right <= 20, `${view}: ${JSON.stringify(at)}`);
  }
  await go(`#/t/${desk.tasks.plan}`);
  await page.locator('#mid .web .main > *').first().waitFor();
  const plan = await measure('.main');
  assert.ok(plan.width <= 900, `a plan: ${JSON.stringify(plan)}`);
  await page.evaluate((was) => document.querySelector<HTMLElement>('#app')!.style.setProperty('--share', was), share);
});

test('the list is as wide as the owner makes it, on every page and the next time too', async () => {
  const edge = page.getByRole('separator', { name: 'Width of the list' });
  const width = () => page.locator('#left').evaluate((el) => Math.round(el.getBoundingClientRect().width));
  const beside = () => page.locator('#mid').evaluate((el) => Math.round(el.getBoundingClientRect().left));
  /** Takes the edge and lets go of it further on. */
  const drag = async (by: number) => {
    const box = (await edge.boundingBox())!;
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + by / 2, y);
    await page.mouse.move(x + by, y);
    await page.mouse.up();
  };
  await go('#/p/shop');
  const usual = await width();

  await drag(100);
  assert.equal(await width(), usual + 100);
  assert.equal(await beside(), usual + 100, 'the page begins where the list ends');
  // The mouse moves on without the button: nothing follows it.
  await page.mouse.move(700, 400);
  assert.equal(await width(), usual + 100);

  await app.evaluate(({ BrowserWindow }) => new Promise<void>((done) => {
    const page = BrowserWindow.getAllWindows()[0].webContents;
    page.once('did-finish-load', () => done());
    page.reload();
  }));
  await edge.waitFor();
  assert.equal(await width(), usual + 100, 'after the page is loaded again');
  await go('#/settings');
  await page.locator('#app.solo').waitFor();
  assert.equal(await width(), usual + 100, 'on a page without the code beside it');

  // It never goes away, and never takes the room of the rest.
  await drag(-1000);
  const least = await width();
  assert.ok(least >= 180 && least < usual, `the least: ${least}`);
  await drag(1000);
  const most = await width();
  assert.ok(most > usual + 100 && most <= 500, `the most: ${most}`);

  await edge.focus();
  await page.keyboard.press('ArrowLeft');
  assert.ok((await width()) < most, 'the arrow keys move it');
  await edge.dblclick();
  assert.equal(await width(), usual, 'a double click puts it back');
});

test('loading the page again leaves nothing open at Plan desk', async () => {
  for (let i = 0; i < 8; i++) {
    await app.evaluate(({ BrowserWindow }) => new Promise<void>((done) => {
      const page = BrowserWindow.getAllWindows()[0].webContents;
      page.once('did-finish-load', () => setTimeout(done, 300));
      page.reload();
    }));
  }
  const answer = await page.evaluate(() => Promise.race([fetch('/api/tasks/1').then((r) => r.status), new Promise((r) => setTimeout(() => r('no answer'), 5000))]));
  assert.equal(answer, 200);
});

test('without the runner the code beside a chat stays, and can be saved', async () => {
  await go('#/c/1');
  await menu('Changes');
  await page.getByRole('list', { name: 'Changed files' }).waitFor();
  await menu('Open file…');
  await page.getByLabel('Name of the file').fill('login.ts');
  await page.locator('dialog[open]').getByRole('option').first().waitFor();
  await page.keyboard.press('Enter');
  await until('the file', async () => /and more/.test(await typed()));
  await desk.stopRunner();
  await page.getByText('The runner is not running').first().waitFor();
  await editor().click();
  await page.keyboard.type('alone ');
  await menu('Save');
  await until('it is saved', () => text(join(copy(), 'src/login.ts')).includes('alone '));
});

test('without Plan desk the window says so, and a page that broke down is shown again', async () => {
  await desk.stopServer();
  await app.evaluate(({ BrowserWindow }) => new Promise<void>((done) => {
    const page = BrowserWindow.getAllWindows()[0].webContents;
    page.once('did-finish-load', () => done());
    page.reload();
  }));
  await page.getByText('Plan desk does not answer. Your chats work without it.').waitFor();
  await page.getByRole('link', { name: 'shop', exact: true }).waitFor();

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer());
  await until('the list is back', () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.executeJavaScript('document.querySelector("#left") !== null').catch(() => false)));
});

test('nothing went wrong in the page meanwhile', () => assert.deepEqual(wrong, []));

test('macOS asks it to quit while its window is hidden: it ends, and does not stay behind without a window', async () => {
  const ended = new Promise<boolean>((r) => app.process().once('exit', () => r(true)));
  const pid = await app.evaluate(({ BrowserWindow, dialog }) => {
    // What the tests before this one typed and did not save.
    dialog.showMessageBoxSync = () => 1;
    BrowserWindow.getAllWindows()[0].hide();
    return process.pid;
  });
  // As the Dock and a logout ask. The app's own menu takes another way, which never had this fault.
  execFileSync('osascript', ['-l', 'JavaScript', '-e', `ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid}).terminate`]);
  assert.ok(await Promise.race([ended, new Promise<boolean>((r) => setTimeout(() => r(false), 8000))]), 'it still runs');
});
