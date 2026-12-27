// The real app: what the owner sees of a build that was reviewed, and what they can do about it.
import { after, afterEach, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../../../../server/db.ts';
import { createDomain } from '../../../../server/domain/tasks.ts';
import { reviewedTasks } from '../../../../tests/support/reviewed.ts';
import { drive, until, type Driven } from '../support/app.ts';
import { startDesk, type Desk } from '../support/desk.ts';

const PASSWORD = 'correct horse battery';
let desk: Desk;
let d: Driven;
let tasks: ReturnType<typeof reviewedTasks>;

before(async () => {
  desk = await startDesk({ password: PASSWORD, runner: false });
  const db = openDb(join(desk.data, 'pm.db'));
  tasks = reviewedTasks(createDomain(db, { uploadsDir: join(desk.data, 'uploads') }), 'shop');
  db.close();
  d = await drive(desk, PASSWORD);
});
after(async () => {
  await d?.stop();
  await desk?.stop();
});
let failed = 0;
afterEach(async (t) => {
  if (!(t as { passed?: boolean }).passed) await d?.shot(`review-failed-${++failed}`);
});

const mid = () => d.page.locator('#mid');
const lines = async () => (await mid().locator('.hand-ins').last().locator('.hand-in-what').allInnerTexts());
const open = async (id: number) => {
  await d.go(`#/t/${id}`);
  await mid().getByRole('heading', { name: 'Building and review' }).waitFor();
};
const pick = (label: string) => mid().locator('label', { hasText: label }).locator('select');
const detail = (id: number) => desk.api('GET', `/api/tasks/${id}`);
/** Pictures to look at, light and dark, wide and narrow; only when they are asked for. */
async function looks(name: string): Promise<void> {
  if (!process.env.PLANDESK_SHOTS) return;
  for (const [theme, width] of [['light', 1500], ['dark', 900]] as const) {
    await d.page.emulateMedia({ colorScheme: theme });
    await d.app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 1000), width);
    await new Promise((r) => setTimeout(r, 300));
    await d.shot(`${name}-${theme}-${width}`);
  }
  await d.page.emulateMedia({ colorScheme: 'light' });
  await d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 1000));
}

test('what was sent back, and what the reviewer says to the owner', async () => {
  await open(tasks.passed);
  assert.deepEqual(await lines(), ['Built by', 'Review 1', 'Fixed by', 'Review 2', 'Ready for you to test']);
  await mid().getByRole('heading', { name: 'Reviewed by claude, opus' }).waitFor();
  await looks('passed');
  await mid().getByText('Show the problems').click();
  await mid().getByText('Go up to and with the last one.').waitFor();
  await looks('problems');
});

test('finished by Claude itself: it says that nobody checked it, and what was left', async () => {
  await open(tasks.finished);
  await mid().getByRole('heading', { name: 'Not independently checked: Claude finished this itself' }).waitFor();
  await mid().getByText('Show what it found').click();
  await mid().getByText('A public holiday counts as a working day').first().waitFor();
  await looks('finished');
});

test('a review that waits says for what, and the owner need not wait for it', async () => {
  await open(tasks.waiting);
  await mid().getByText('Every profile has reached its usage limit').first().waitFor();
  await looks('waiting');
  await mid().getByRole('button', { name: 'Show it to me now' }).click();
  await mid().getByRole('heading', { name: 'Not reviewed' }).waitFor();
  assert.equal((await detail(tasks.waiting)).task.status, 'needs_review');
  await looks('shown-now');
});

test('what did not get to GitHub is tried again, and the review of one task is switched off', async () => {
  await open(tasks.kept);
  await looks('kept');
  await mid().getByRole('button', { name: 'Try again' }).click();
  await mid().getByText('On its way to GitHub').waitFor();
  assert.equal((await detail(tasks.kept)).hand_ins.at(-1).next, 'deliver');

  await open(tasks.reviewing);
  const review = mid().locator('label', { hasText: /^Review/ }).locator('select');
  assert.equal(await review.locator('option').first().innerText(), 'Default (on)');
  await review.selectOption({ label: 'On, by claude2' });
  await until('it is kept', async () => (await detail(tasks.reviewing)).review.profile === 'claude2');
  await looks('reviewing');
  await review.selectOption({ label: 'Off' });
  await mid().getByRole('heading', { name: 'Not reviewed' }).waitFor();
});

test('the list says which part it is, and Settings has the reviewer', async () => {
  const db = openDb(join(desk.data, 'pm.db'));
  reviewedTasks(createDomain(db, { uploadsDir: join(desk.data, 'uploads') }), 'shop');
  db.close();
  await d.go('#/p/shop');
  await mid().getByText('In review').first().waitFor();
  await looks('list');

  await d.go('#/settings');
  const senior = mid().locator('section').filter({ has: d.page.getByRole('heading', { name: 'Senior Orchestrator' }) });
  await senior.scrollIntoViewIfNeeded();
  await looks('settings');
  await senior.getByLabel(/^Review finished work before I see it/).uncheck();
  await senior.getByLabel(/^Account/).selectOption('claude');
  await senior.getByLabel(/^Effort/).selectOption('xhigh');
  await mid().getByRole('button', { name: 'Save', exact: true }).click();
  const kept = () => JSON.parse(readFileSync(join(desk.home, 'config.json'), 'utf8')).orchestrator;
  await until('it is kept', () => kept()?.review === false);
  assert.deepEqual([kept().profile, kept().effort], ['claude', 'xhigh']);
  assert.deepEqual(d.wrong, []);
});

test('Antigravity is switched on in Settings, and what is changed while an answer is on its way stays', async () => {
  // The window's answers about the settings come half a second late.
  await d.app.evaluate(({ ipcMain }) => {
    type Handler = (event: unknown, name: string, args: unknown[]) => Promise<unknown>;
    const answer = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })._invokeHandlers.get('desk')!;
    ipcMain.removeHandler('desk');
    ipcMain.handle('desk', async (event, name: string, args: unknown[]) => {
      const said = await answer(event, name, args);
      if (name === 'settings' || name === 'changeSettings') await new Promise((r) => setTimeout(r, 500));
      return said;
    });
  });
  await d.go('#/settings');
  const agy = mid().locator('section').filter({ has: d.page.getByRole('heading', { name: /^Antigravity/ }) });
  const [on, command] = [agy.getByLabel(/^Let Antigravity build/), agy.getByLabel(/^Command/)];
  const kept = () => JSON.parse(readFileSync(join(desk.home, 'config.json'), 'utf8')).antigravity;
  const save = mid().getByRole('button', { name: 'Save', exact: true });
  await on.waitFor();
  await new Promise((r) => setTimeout(r, 700));
  // Something changed at the runner: the settings are read again.
  await d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('desk', { type: 'state' }));
  await on.check();
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(await on.isChecked(), true);
  await agy.scrollIntoViewIfNeeded();
  await looks('settings-antigravity');
  await save.click();
  await command.fill('/opt/agy');
  await until('it is saved', () => kept()?.on === true);
  await d.page.getByText('Not saved yet').waitFor();
  assert.equal(await command.inputValue(), '/opt/agy');
  await save.click();
  await until('that too', () => kept()?.command === '/opt/agy');
  assert.equal(kept().on, true);
  assert.deepEqual(d.wrong, []);
});

test('the plan suggests Antigravity: why stands above Accept, and it can be changed there and then', async () => {
  await d.go(`#/t/${tasks.suggested}`);
  await d.page.getByText('Antigravity will build this').waitFor();
  await d.page.getByText('It is one more column in a list that has three').waitFor();
  await looks('suggested');
  await pick('Built by').selectOption('claude');
  await d.page.getByText('Claude will build this. The plan suggests Antigravity').waitFor();
  await until('the choice to be kept', async () => (await detail(tasks.suggested)).builds.by === 'claude');
  await pick('Built by').selectOption('antigravity');
  await pick('Its model').selectOption('gemini-4-neon-low');
  await until('the model', async () => (await detail(tasks.suggested)).builds.model === 'gemini-4-neon-low');
});

test('at its limit it waits, and one click gives the work to Claude', async () => {
  await d.go(`#/t/${tasks.limited}`);
  await mid().getByText('Antigravity has reached its usage limit').waitFor();
  await looks('limited');
  await mid().getByRole('button', { name: 'Let Claude build it' }).click();
  await until('Claude to have it', async () => (await detail(tasks.limited)).builds.by === 'claude');
  await mid().getByRole('button', { name: 'Let Claude build it' }).waitFor({ state: 'detached' });
});

test('what it could not finish, with the reason, and who goes on', async () => {
  await open(tasks.gaveUp);
  assert.deepEqual(await lines(), ['Built by', 'Being finished by']);
  await mid().getByText('could not finish it', { exact: true }).waitFor();
  await mid().getByText('The names of the countries come from a package').waitFor();
  await looks('gave-up');
});
