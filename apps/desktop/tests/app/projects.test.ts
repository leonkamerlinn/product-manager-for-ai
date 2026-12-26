// The real app, and projects whose folder is not there: they say so, and are cloned, found or
// deleted. Each test goes on where the one before it ended.
import { after, afterEach, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator } from 'playwright-core';
import { sh } from '../../../../tests/support/git.ts';
import { drive, until, type Driven } from '../support/app.ts';
import { startDesk, type Desk } from '../support/desk.ts';

const PASSWORD = 'correct horse battery';
let desk: Desk;
let d: Driven;

before(async () => {
  desk = await startDesk({ password: PASSWORD, onGitHub: ['alpha', 'beta'], local: ['gamma'] });
  d = await drive(desk, PASSWORD);
});
after(async () => {
  await d?.stop();
  await desk?.stop();
});
let failed = 0;
afterEach(async (t) => {
  if (!(t as { passed?: boolean }).passed) await d?.shot(`projects-failed-${++failed}`);
});

const mid = () => d.page.locator('#mid');
const right = () => d.page.locator('#right');
const dialog = () => d.page.getByRole('dialog');
const button = (name: string | RegExp, within: Locator = mid()) => within.getByRole('button', { name, exact: typeof name === 'string' });
const row = (name: string) => d.page.locator('#left a.item').filter({ has: d.page.locator('b', { hasText: new RegExp(`^${name}$`) }) }).last();
const at = (name: string) => join(desk.code, name);
/** Pictures to look at, light and dark, wide and narrow; only when they are asked for. */
async function looks(name: string): Promise<void> {
  if (!process.env.PLANDESK_SHOTS) return;
  for (const [theme, width] of [['light', 1500], ['dark', 1500], ['dark', 900]] as const) {
    await d.page.emulateMedia({ colorScheme: theme });
    await d.app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 860), width);
    await new Promise((r) => setTimeout(r, 400));
    await d.shot(`${name}-${theme}-${width}`);
  }
  await d.page.emulateMedia({ colorScheme: 'light' });
  await d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
}
const settings = () => JSON.parse(readFileSync(join(desk.home, 'config.json'), 'utf8')).repos as Record<string, Record<string, string>>;
const offered = async () => (await mid().locator('fieldset .opt span').allInnerTexts()).sort();
const add = async (project: string, title: string) => (await desk.api('POST', '/api/tasks', { project, kind: 'issue', title, body: '', released: false })).id as number;
const names = async () => ((await desk.api('GET', '/api/projects')) as { name: string }[]).map((p) => p.name).sort();

test('a folder that goes away is said where the project is, and nothing that needs it can start', async () => {
  await add('alpha', 'Something to do');
  await d.go('#/new/alpha');
  await d.page.getByLabel('Message', { exact: true }).fill('say: hello');
  await button('Send').click();
  await until('a chat', () => d.page.url().includes('#/c/'));
  const chat = new URL(d.page.url()).hash;
  await d.page.getByLabel('Message', { exact: true }).waitFor();
  await until('the agent is done', async () => (await d.page.evaluate(() => window.desk.runner())).chats[0]?.state === 'idle');

  renameSync(at('alpha'), at('elsewhere'));
  await row('alpha').getByText('Folder not found').waitFor({ timeout: 10_000 });
  await until('the message box is off', () => d.page.getByLabel('Message', { exact: true }).isDisabled());
  await mid().getByText('The folder of alpha is not on this Mac').waitFor();
  for (const tab of ['Changes', 'Files', 'Terminal', 'Preview']) {
    await right().getByRole('tab', { name: tab }).click();
    await right().getByText("alpha isn't on this Mac").waitFor();
  }
  await d.go('#/new/alpha');
  await until('alpha is not offered', async () => (await offered()).join() === 'beta,gamma,shop');

  // Its tasks are there to be read all the same.
  await d.go('#/p/alpha');
  await mid().getByText('Something to do').waitFor();
  await looks('away-strip');
  for (const name of ['Clone from GitHub', 'Choose its folder…', 'Delete from Plan desk…']) await button(name).waitFor();
  await mid().getByText('someone/alpha, private').waitFor();
  assert.equal(await mid().getByRole('link', { name: 'New chat' }).count(), 0);

  renameSync(at('elsewhere'), at('alpha'));
  await until('alpha is back in the list', async () => !(await row('alpha').innerText()).includes('Folder not found'));
  await mid().getByRole('link', { name: 'New chat' }).waitFor();
  assert.equal(await button('Clone from GitHub').count(), 0);
  await d.go(chat);
  await until('the message box is on', () => d.page.getByLabel('Message', { exact: true }).isEnabled());
  await right().getByRole('tab', { name: 'Files' }).click();
  await right().getByText('README.md').first().waitFor();
});

test('a project is cloned again where it was; a clone that is cancelled leaves nothing', async () => {
  rmSync(at('beta'), { recursive: true });
  await row('beta').getByText('Folder not found').waitFor({ timeout: 10_000 });
  await d.go('#/p/beta');
  await mid().getByRole('heading', { name: "beta isn't on this Mac" }).waitFor();
  await mid().getByText('someone/beta, private').waitFor();
  await looks('away-page');
  desk.gh.clones('slow');
  await button('Clone from GitHub').click();
  await mid().getByText('Cloning…').waitFor();
  await row('beta').getByText('Cloning…').waitFor();
  await button('Cancel').click();
  await button('Clone from GitHub').waitFor();
  assert.deepEqual(readdirSync(desk.code).sort(), ['alpha', 'gamma']);

  desk.gh.clones({ breaks: 'fatal: the connection was lost' });
  await button('Clone from GitHub').click();
  await d.page.getByRole('alert').getByText('the connection was lost').waitFor();
  desk.gh.clones(null);
  await button('Clone from GitHub').click();
  await mid().getByRole('link', { name: 'New chat' }).waitFor();
  assert.deepEqual(settings().beta, { path: at('beta'), test_command: 'test beta', dev_command: 'start beta' });
  assert.equal(existsSync(join(at('beta'), 'README.md')), true);
});

test('without a sign-in to GitHub it says what to do', async () => {
  renameSync(at('beta'), at('moved'));
  desk.gh.signOut();
  await d.go('#/p/beta');
  await mid().getByText('gh auth login').waitFor();
  assert.equal(await button('Clone from GitHub').isDisabled(), true);
  desk.gh.signIn();
  await button('Check again').click();
  await mid().getByText('someone/beta, private').waitFor();
  assert.equal(await button('Clone from GitHub').isDisabled(), false);
});

test('a folder that was only moved is chosen; another repository’s is asked about', async () => {
  await d.choose(null);
  await button('Choose its folder…').click();
  sh(desk.code, 'clone', '-q', at('gamma'), at('other'));
  sh(at('other'), 'remote', 'set-url', 'origin', 'git@github.com:someone/other.git');
  await d.choose(at('other'));
  await button('Choose its folder…').click();
  await dialog().getByText('This folder is someone/other, and the project was someone/beta.').waitFor();
  await button('Go back', dialog()).click();
  assert.equal(settings().beta.path, at('beta'));

  await d.choose(at('moved'));
  await button('Choose its folder…').click();
  await mid().getByRole('link', { name: 'New chat' }).waitFor();
  await d.page.getByRole('status').getByText('An agent that you start there by hand').waitFor();
  assert.deepEqual([settings().beta.path.endsWith('/code/moved') || settings().beta.path.endsWith('moved'), settings().beta.test_command], [true, 'test beta']);
});

test('a project that was taken out is added again with a click', async () => {
  await d.page.evaluate(() => window.desk.removeRepository('beta'));
  await mid().getByText('You took this project out of Plan desk on this Mac.').waitFor();
  assert.equal(await button('Delete from Plan desk…').count(), 0);
  await button('Add it again').click();
  await mid().getByRole('link', { name: 'New chat' }).waitFor();
  assert.ok(settings().beta);
});

test('a project is deleted with what the owner was told of, and nothing before that', async () => {
  const first = settings();
  rmSync(at('alpha'), { recursive: true });
  await row('alpha').getByText('Folder not found').waitFor({ timeout: 10_000 });
  await d.go('#/p/alpha');
  await button('Delete from Plan desk…').click();
  await dialog().getByText('1 task with its plans, messages and pictures is deleted for good, here and in the web app.').waitFor();
  await dialog().getByText('It is not finished.').waitFor();
  await dialog().getByText('Its chat goes too.').waitFor();
  await dialog().getByText('The repository on GitHub stays.').waitFor();
  await looks('delete-dialog');
  await button('Go back', dialog()).click();
  assert.deepEqual([settings(), (await names()).includes('alpha')], [first, true]);

  await button('Delete from Plan desk…').click();
  await button('Delete 1 task', dialog()).waitFor();
  await add('alpha', 'Something new');
  await button('Delete 1 task', dialog()).click();
  await dialog().getByRole('alert').getByText('alpha has 2 tasks now, not 1.').waitFor();
  assert.deepEqual([settings(), (await names()).includes('alpha')], [first, true]);
  await button('Delete 2 tasks', dialog()).click();

  await until('it is off the server', async () => !(await names()).includes('alpha'), 30_000);
  await d.page.getByRole('status').getByText('alpha is deleted from Plan desk.').waitFor();
  await until('it is out of the list', async () => (await row('alpha').count()) === 0);
  assert.deepEqual(Object.keys(settings()), Object.keys(first).filter((n) => n !== 'alpha'));
  assert.deepEqual(d.trashed(), ['alpha']);
  assert.equal((await d.page.evaluate(() => window.desk.runner())).chats.length, 0);
  assert.equal(existsSync(join(desk.home, 'worktrees', 'alpha')), false);
  // The runner does not bring it back.
  await d.page.evaluate(() => window.desk.sync());
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal((await names()).includes('alpha'), false);
});

test('a task whose work was in the deleted folder is built again when the owner says so', async () => {
  const task = desk.tasks.review;
  // Built on this Mac, and its branch is nowhere else.
  const copy = join(desk.home, `worktrees/shop/task-${task}`);
  sh(desk.repo, 'worktree', 'add', '-q', '-b', `pm/${task}-delivery-date`, copy);
  rmSync(desk.repo, { recursive: true });
  sh(desk.code, 'clone', '-q', desk.remote, desk.repo);
  await desk.api('PUT', `/api/tasks/${task}/execution`, { agent_profile: 'claude2' });
  await desk.api('POST', `/api/tasks/${task}/comments`, { body: 'The date is wrong.' });
  const { hash } = await desk.api('GET', `/api/tasks/${task}/preview?kind=review_changes`);
  await desk.api('POST', `/api/tasks/${task}/send`, { kind: 'review_changes', hash });
  await d.go(`#/t/${task}`);
  await button('Build it again').waitFor({ timeout: 30_000 });
  await mid().getByText('its work was only in the deleted folder').waitFor();
  await button('Build it again').click();
  await button('Stop the agent').waitFor();
});

test('nothing went wrong in the page meanwhile', () => assert.deepEqual(d.wrong, []));
