// The real app: the line that says which branch and which worktree it is, and the list of both. Each
// test goes on where the one before it ended.
import { after, afterEach, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { worktreePath } from '../../../../runner/worktree.ts';
import { commit, pushFromElsewhere, sh, tmp } from '../../../../tests/support/git.ts';
import { drive, until, type Driven } from '../support/app.ts';
import { startDesk, type Desk } from '../support/desk.ts';

const PASSWORD = 'correct horse battery';
const LONG = `feat/${'a-very-long-name-'.repeat(6)}end`;
let desk: Desk;
let d: Driven;
let repo = '';
let beside = '';

before(async () => {
  desk = await startDesk({ password: PASSWORD, local: ['gamma'] });
  repo = desk.repo;
  sh(repo, 'switch', '-q', '-c', 'feat/new-header');
  commit(repo, 'src/login.ts', 'export const header = "new";\n');
  commit(repo, 'header.txt', 'new\n');
  sh(repo, 'switch', '-q', 'main');
  sh(repo, 'branch', LONG);
  sh(repo, 'push', '-q', 'origin', 'main:feat/old-idea');
  beside = join(tmp('beside'), 'try-css');
  sh(repo, 'worktree', 'add', '-q', '-b', 'try-css', beside);
  beside = realpathSync(beside);
  commit(beside, 'only-here.css', 'body {}\n');
  sh(repo, 'worktree', 'add', '-q', '-b', `pm/${desk.tasks.review}-delivery-date`, worktreePath(desk.home, 'shop', desk.tasks.review));
  d = await drive(desk, PASSWORD);
});
after(async () => {
  await d?.stop();
  await desk?.stop();
});
let failed = 0;
afterEach(async (t) => {
  if (!(t as { passed?: boolean }).passed) await d?.shot(`branches-failed-${++failed}`);
});

const right = () => d.page.locator('#right');
const line = () => right().locator('.where');
const list = () => d.page.getByRole('dialog', { name: 'Branches and worktrees' });
const find = () => list().getByRole('combobox');
const group = (name: string) => list().getByRole('group', { name, exact: true });
const row = (name: string, within = list()) => within.getByRole('option').filter({ has: d.page.locator('.name', { hasText: new RegExp(`^${name.replace(/[/.]/g, '\\$&')}$`) }) });
const names = async (of: string) => group(of).locator('.name').allInnerTexts();
const note = (words: string | RegExp) => d.page.locator('.said').getByText(words);
const says = (words: RegExp) => until(`the line says ${words}`, async () => words.test((await line().innerText().catch(() => '')).replace(/\s+/g, ' ')));
const on = () => sh(repo, 'rev-parse', '--abbrev-ref', 'HEAD');
const tab = (name: string) => right().getByRole('tab', { name: new RegExp(`^${name}`) }).first().click();
const typed = async () => (await d.page.locator('.monaco-editor .view-lines').first().innerText().catch(() => '')).replace(/\u00a0/g, ' ');
const menu = (label: string) =>
  d.app.evaluate(({ Menu }, l) => {
    const item = Menu.getApplicationMenu()!.items.flatMap((m) => m.submenu?.items ?? []).find((i) => i.label === l);
    if (!item) throw new Error(`No "${l}" in the menu.`);
    item.click();
  }, label);
const openList = async () => {
  await line().click();
  await group('Worktrees').waitFor();
};
const closed = () => until('the list closes', async () => !(await list().count()));
const openFile = async (path: string) => {
  await tab('Files');
  const folder = path.split('/').slice(0, -1).join('/');
  const file = right().locator(`.tree button[title^="${path}"]`);
  if (folder && !(await file.count())) await right().locator(`.tree button[title^="${folder}"]`).first().click();
  await file.click();
};
/** Pictures to look at, light and dark, wide and narrow; only when they are asked for. */
async function looks(name: string): Promise<void> {
  if (!process.env.PLANDESK_SHOTS) return;
  for (const [theme, width] of [['light', 1500], ['dark', 1500], ['dark', 900]] as const) {
    await d.page.emulateMedia({ colorScheme: theme });
    if (width === 900) await d.page.evaluate(() => document.querySelector('#app')!.classList.add('wide'));
    await d.app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 860), width);
    await new Promise((r) => setTimeout(r, 400));
    await d.shot(`${name}-${theme}-${width}`);
  }
  await d.page.evaluate(() => document.querySelector('#app')!.classList.remove('wide'));
  await d.page.emulateMedia({ colorScheme: 'light' });
  await d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
}

test('the line says the branch and the folder, whatever is above it', async () => {
  await d.go('#/p/shop');
  for (const name of ['Changes', 'Files', 'Terminal', 'Preview']) {
    await tab(name);
    await says(/^main Your own folder$/);
    assert.equal(await line().isVisible(), true);
  }
  pushFromElsewhere(desk.remote, 'main', 'theirs.txt');
  sh(repo, 'fetch', '-q');
  sh(repo, 'switch', '-q', '--detach');
  await says(new RegExp(`^No branch, at ${sh(repo, 'rev-parse', 'HEAD').slice(0, 7)} Your own folder$`));
  sh(repo, 'switch', '-q', 'main');
  await says(/^main 1 behind Your own folder$/);
  assert.match((await line().getAttribute('title'))!, /1 commit behind of the branch it follows, as of the last fetch/);
});

test('the list has the worktrees with their titles, and the branches, the newest first', async () => {
  await openList();
  await row(`Task ${desk.tasks.review}`).getByText('Show the delivery date in the cart').waitFor();
  assert.deepEqual(await names('Worktrees'), ['Your own folder', `Task ${desk.tasks.review}`, 'try-css']);
  assert.deepEqual((await names('Branches'))[0], 'main');
  assert.deepEqual((await names('Branches')).slice(1).sort(), [LONG, 'feat/new-header', `pm/${desk.tasks.review}-delivery-date`, 'try-css'].sort());
  assert.deepEqual(await names('On the remote only'), ['feat/old-idea']);
  assert.equal(await list().locator('[aria-current=true]').count(), 2);
  assert.equal(await find().evaluate((el) => el === document.activeElement), true, 'letters go into the field');
  // It stays in the window, and beside what it is about.
  const [box, bar] = [(await list().boundingBox())!, (await line().boundingBox())!];
  assert.ok(box.y >= 0 && box.y + box.height <= bar.y && box.x >= bar.x && box.x + box.width <= bar.x + bar.width, JSON.stringify([box, bar]));
  assert.equal(await list().locator('.where-list').evaluate((el) => el.scrollWidth <= el.clientWidth), true);
  await looks('list');
  await find().press('Escape');
  await closed();
  assert.equal(await line().evaluate((el) => el === document.activeElement), true);
});

test('letters and keys: a branch is found and switched to without the mouse', async () => {
  await tab('Changes');
  await menu('Branches and worktrees…');
  await group('Branches').waitFor();
  await find().fill('hdr');
  assert.deepEqual(await names('Branches'), ['feat/new-header']);
  await find().fill('nothing like it');
  await list().getByText('No branch or worktree is called that.').waitFor();
  await find().press('Enter');
  await find().fill('');
  const chosen = () => list().locator('[aria-selected=true] .name').innerText();
  assert.equal(await chosen(), 'Your own folder');
  await find().press('ArrowDown');
  assert.equal(await chosen(), `Task ${desk.tasks.review}`);
  await find().press('ArrowUp');
  await find().press('ArrowUp');
  assert.equal(await chosen(), 'Your own folder');
  // The menu closes it too.
  await menu('Branches and worktrees…');
  await closed();
  await menu('Branches and worktrees…');
  await group('Branches').waitFor();
  await find().fill('new-header');
  await find().press('Enter');
  await note('You are on feat/new-header now.').waitFor();
  await closed();
  assert.equal(on(), 'feat/new-header');
  await says(/^feat\/new-header Your own folder$/);
});

test('an open file follows the branch, and what is not committed comes along', async () => {
  await openFile('src/login.ts');
  await until('the new header', async () => (await typed()).includes('header = "new"'));
  await openFile('header.txt');
  writeFileSync(join(repo, 'package.json'), '{}\n');
  writeFileSync(join(repo, 'more.txt'), 'mine\n');
  await right().getByRole('tab', { name: 'Changes 2' }).waitFor();
  await openList();
  await row('main', group('Branches')).click();
  await note('You are on main now. Your 2 uncommitted changes came along.').waitFor();
  assert.equal(on(), 'main');
  assert.equal(readFileSync(join(repo, 'package.json'), 'utf8'), '{}\n');
  await right().getByText('This file is not there now').waitFor();
  await right().getByRole('tab', { name: 'login.ts' }).click();
  await until('the old one', async () => (await typed()).includes('startSession(user)'));
  await right().locator('.tree').getByText('header.txt').waitFor({ state: 'detached' });
  sh(repo, 'checkout', '-q', 'package.json');
  rmSync(join(repo, 'more.txt'));
});

test('a switch that would write over something says what, and the list stays', async () => {
  writeFileSync(join(repo, 'src/login.ts'), 'export const mine = 1;\n');
  await openList();
  await row('feat/new-header').click();
  await list().getByRole('alert').getByText('feat/new-header has another version of what you changed and did not commit: src/login.ts. Commit it or put it away first.').waitFor();
  assert.equal(await list().isVisible(), true);
  await looks('refused');
  assert.equal(on(), 'main');
  await find().fill('m');
  assert.equal(await list().getByRole('alert').count(), 0, 'it goes with the next letter');
  await find().press('Escape');
  sh(repo, 'checkout', '-q', 'src/login.ts');
});

test('what is typed and not saved is asked about first', async () => {
  await openFile('test/login.test.ts');
  await until('the file', async () => (await typed()).includes('a wrong password'));
  await d.page.locator('.monaco-editor .view-lines').first().click();
  await d.page.keyboard.type('// mine ');
  await right().getByText('not saved').waitFor();
  await openList();
  await row('feat/new-header').click();
  await list().getByRole('heading', { name: 'Save login.test.ts first?' }).waitFor();
  await looks('unsaved');
  assert.equal(on(), 'main');
  await list().getByRole('button', { name: 'Go back' }).click();
  await group('Branches').waitFor();
  assert.equal(on(), 'main');
  await row('feat/new-header').click();
  await list().getByRole('button', { name: 'Save and switch' }).click();
  await note('You are on feat/new-header now.').waitFor();
  assert.match(readFileSync(join(repo, 'test/login.test.ts'), 'utf8'), /\/\/ mine /);
  await until('nothing is unsaved', async () => !(await right().getByText('not saved').count()));
  await closed();
  sh(repo, 'checkout', '-q', '.');
});

test('the question about what is not saved is not answered by the click or the key that brought it up', async () => {
  await openFile('test/login.test.ts');
  await until('it is as it was', async () => !(await typed()).includes('// mine'));
  await d.page.locator('.monaco-editor .view-lines').first().click();
  await d.page.keyboard.type('// again ');
  await right().getByText('not saved').waitFor();
  await openList();
  await find().fill('main');
  const press = (repeat: boolean) => d.page.evaluate((again) => {
    const el = document.activeElement!;
    if (el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, repeat: again })) && el instanceof HTMLButtonElement) el.click();
  }, repeat);
  await press(false);
  const save = list().getByRole('button', { name: 'Save and switch' });
  await save.waitFor();
  await press(true);
  await save.click({ force: true, noWaitAfter: true, timeout: 300 }).catch(() => {});
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(on(), 'feat/new-header');
  assert.equal(await save.isVisible(), true);
  assert.doesNotMatch(readFileSync(join(repo, 'test/login.test.ts'), 'utf8'), /again/);
  // What is saved now is not committed either, and comes along.
  await save.click();
  await note('You are on main now. Your uncommitted change came along.').waitFor();
  await closed();
  sh(repo, 'checkout', '-q', '.');
  sh(repo, 'switch', '-q', 'feat/new-header');
  await says(/^feat\/new-header/);
});

test('two quick clicks on two branches: one switch', async () => {
  await openList();
  const started = await d.page.evaluate(async () => {
    const all = [...document.querySelectorAll<HTMLElement>('.branches [aria-label=Branches] .spot')];
    const [main, long] = [all.find((e) => e.querySelector('.name')!.textContent === 'main')!, all.find((e) => e.querySelector('.name')!.textContent!.startsWith('feat/a-very'))!];
    main.click();
    await new Promise((r) => requestAnimationFrame(r));
    long.click();
    return true;
  });
  assert.equal(started, true);
  await note('You are on main now.').waitFor();
  await closed();
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(on(), 'main');
  assert.equal(sh(repo, 'reflog', '-1', '--format=%gs'), 'checkout: moving from feat/new-header to main');
});

test('a branch that only the remote has gets one here that follows it', async () => {
  await openList();
  await row('feat/old-idea', group('On the remote only')).click();
  await note('You are on feat/old-idea now.').waitFor();
  assert.equal(sh(repo, 'rev-parse', '--abbrev-ref', '@{upstream}'), 'origin/feat/old-idea');
  await closed();
  await openList();
  assert.equal(await group('On the remote only').count(), 0);
  await row('main', group('Branches')).click();
  await closed();
});

test('another worktree opens with its files, its terminal and its own open files', async () => {
  await openList();
  await row('try-css', group('Worktrees')).click();
  await says(/^try-css Worktree try-css$/);
  assert.match(d.page.url(), /#\/p\/shop$/, 'the page beside it stays');
  await openFile('only-here.css');
  await until('its file', async () => (await typed()).includes('body {}'));
  await d.page.locator('.monaco-editor .view-lines').first().click();
  await d.page.keyboard.type('/* mine */');
  await right().getByText('not saved').waitFor();
  await tab('Terminal');
  await right().locator('.xterm-rows').first().getByText('ready>').first().waitFor();
  // A long path takes more than one line there.
  const where = join(tmp('where'), 'pwd');
  await d.page.keyboard.type(`pwd -P > ${where}\n`);
  await until('the shell is in it', () => existsSync(where) && readFileSync(where, 'utf8').trim() === beside);
  await looks('worktree');

  // Its branch stays: somebody may be at work there.
  await openList();
  await group('Branches').getByText('This worktree stays on its branch. Open your own folder to switch.').waitFor();
  assert.equal(await row('feat/new-header').getAttribute('aria-disabled'), 'true');
  await row('feat/new-header').click({ force: true });
  await looks('worktree-list');
  // The branch of the owner's folder leads there.
  await row('main', group('Branches')).click();
  await says(/Your own folder$/);
  assert.deepEqual([on(), sh(beside, 'branch', '--show-current')], ['main', 'try-css']);
  await tab('Files');
  assert.equal(await right().getByRole('tab', { name: 'only-here.css' }).count(), 0);

  await openList();
  await row('try-css', group('Branches')).click();
  await says(/Worktree try-css$/);
  await until('what was typed is there', async () => (await typed()).includes('/* mine */'));
});

test('a task’s worktree opens the task, and the way back is the project', async () => {
  await openList();
  await row(`Task ${desk.tasks.review}`).click();
  await until('the task', () => d.page.url().endsWith(`#/t/${desk.tasks.review}`));
  await says(new RegExp(`^pm/${desk.tasks.review}-delivery-date Task ${desk.tasks.review}'s worktree$`));
  await openList();
  await row('Your own folder').click();
  await until('the project', () => d.page.url().endsWith('#/p/shop'));
  await says(/^main 1 behind Your own folder$/);
});

test('a task without a worktree shows the owner’s own folder, and the line follows a switch from there', async () => {
  await d.go(`#/t/${desk.tasks.plan}`);
  await says(/^main .*Your own folder$/);
  await openList();
  await row('feat/new-header', group('Branches')).click();
  await note('You are on feat/new-header now.').waitFor();
  await closed();
  await says(/^feat\/new-header Your own folder$/);
  sh(repo, 'switch', '-q', 'main');
  await says(/^main .*Your own folder$/);
  assert.match(d.page.url(), new RegExp(`#/t/${desk.tasks.plan}$`));
  await d.go('#/p/shop');
});

test('a switch that is refused after the list was closed is told all the same', async () => {
  writeFileSync(join(repo, 'src/login.ts'), 'export const mine = 1;\n');
  await right().getByRole('tab', { name: 'Changes 1' }).waitFor();
  await openList();
  await row('feat/new-header', group('Branches')).evaluate((el) => {
    (el as HTMLElement).click();
    document.querySelector('dialog.branches')!.dispatchEvent(new Event('cancel', { cancelable: true }));
  });
  await note(/^feat\/new-header has another version of what you changed/).waitFor();
  assert.equal(await list().count(), 0);
  sh(repo, 'checkout', '-q', '.');
});

test('a chat without its worktree shows the owner’s own folder and says so; with one, that', async () => {
  await d.go('#/new/shop');
  await d.page.getByLabel('Message', { exact: true }).fill('write notes.md From the chat\nsay Ready.');
  await d.page.locator('#mid').getByRole('button', { name: 'Send', exact: true }).click();
  await d.page.getByText('Ready.', { exact: true }).waitFor();
  await says(/^pm\/chat-1\S* This chat's worktree$/);
  await openList();
  await row('Chat').waitFor();
  assert.equal(await row('Chat').getAttribute('aria-current'), 'true');
  await row('main', group('Branches')).click();
  await until('the project', () => d.page.url().endsWith('#/p/shop'));
  assert.equal(on(), 'main');
});

test('from Settings and in a narrow window it comes up over the code; without code it does not come later', async () => {
  await d.go('#/settings');
  await menu('Branches and worktrees…');
  await group('Worktrees').waitFor();
  await find().press('Escape');
  await d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(700, 700));
  assert.equal(await line().isVisible(), false, 'the conversation has the window');
  await menu('Branches and worktrees…');
  await group('Worktrees').waitFor();
  const box = (await list().boundingBox())!;
  assert.ok(box.x >= 0 && box.x + box.width <= 700 && box.y >= 0, JSON.stringify(box));
  await find().press('Escape');
  await d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
  await menu('Fill the window with the code');
});

test('it lies over a running preview, which goes on', async () => {
  await d.go('#/p/shop');
  await tab('Preview');
  await right().getByRole('button', { name: 'Start the app', exact: true }).click();
  await right().getByLabel('Address', { exact: true }).waitFor();
  const shown = () => d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.filter((v) => v.getVisible() && v.getBounds().width > 0).length);
  const before = await shown();
  await openList();
  await until('its page makes room', async () => (await shown()) < before);
  await row('feat/new-header').click();
  await note('You are on feat/new-header now.').waitFor();
  await closed();
  await until('it is back', async () => (await shown()) === before);
  await openList();
  await row('main', group('Branches')).click();
  await closed();
  await right().getByRole('button', { name: 'Stop', exact: true }).click();
});

test('hundreds of branches: the first ones, and the rest by a few letters', async () => {
  const head = sh(repo, 'rev-parse', 'HEAD');
  writeFileSync(join(repo, '.git/packed-refs'), `# pack-refs with: peeled fully-peeled sorted \n${Array.from({ length: 200 }, (_, n) => `${head} refs/heads/many/${String(n).padStart(3, '0')}`).join('\n')}\n`);
  await openList();
  await list().getByText(/^\d+ more\. Type to see them\.$/).waitFor();
  assert.equal(await group('Branches').getByRole('option').count(), 60);
  await looks('many');
  await find().fill('many/199');
  assert.deepEqual(await names('Branches'), ['many/199']);
  await find().press('Escape');
});

test('a worktree that is removed while it is on screen gives way to the owner’s folder, and says what is lost', async () => {
  await openList();
  await row('try-css', group('Worktrees')).click();
  await says(/Worktree try-css$/);
  sh(repo, 'worktree', 'remove', '--force', beside);
  const lost = d.page.getByRole('dialog', { name: 'What you typed is not saved' });
  await lost.getByText('The worktree try-css is not there any more. You typed in only-here.css there and did not save.').waitFor();
  await looks('lost');
  // The Mac has one clipboard, and somebody uses it.
  await d.page.evaluate(() => void (navigator.clipboard.writeText = async (text) => void ((window as unknown as { copied: string }).copied = text)));
  await lost.getByRole('button', { name: 'Copy the text' }).click();
  await note('Copied.').waitFor();
  assert.match(await d.page.evaluate(() => (window as unknown as { copied: string }).copied), /^body \{\}\n?\/\* mine \*\//);
  await lost.waitFor({ state: 'detached' });
  await says(/^main .*Your own folder$/);
  await openList();
  assert.equal(await row('try-css', group('Worktrees')).count(), 0);
  await find().press('Escape');
});

test('taking a project out of Settings ends what runs in its other worktrees, and leaves them where they are', async () => {
  const other = join(tmp('beside'), 'gamma-try');
  sh(join(desk.code, 'gamma'), 'worktree', 'add', '-q', '-b', 'gamma-try', other);
  await d.go('#/p/gamma');
  await says(/^main Your own folder$/);
  await openList();
  await row('gamma-try', group('Worktrees')).click();
  await tab('Terminal');
  const pid = join(tmp('pid'), 'pid');
  await right().locator('.xterm-rows').first().getByText('ready>').first().waitFor();
  await d.page.keyboard.type(`echo $$ > ${pid}\n`);
  await until('its number', () => existsSync(pid) && readFileSync(pid, 'utf8').trim());
  const runs = () => {
    try {
      process.kill(Number(readFileSync(pid, 'utf8')), 0);
      return true;
    } catch {
      return false;
    }
  };
  assert.equal(runs(), true);
  await d.page.evaluate(() => window.desk.removeRepository('gamma'));
  await until('the shell ends', () => !runs());
  assert.equal(existsSync(join(other, '.git')), true);
});

test('nothing went wrong in the page meanwhile', () => assert.deepEqual(d.wrong, []));
