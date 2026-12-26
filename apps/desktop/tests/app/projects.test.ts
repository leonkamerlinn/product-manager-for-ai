// The real app, and projects whose folder is not there: they say so, and are cloned, found or
// deleted. Each test goes on where the one before it ended.
import { after, afterEach, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator } from 'playwright-core';
import { commit, sh } from '../../../../tests/support/git.ts';
import { drive, until, type Driven } from '../support/app.ts';
import { startDesk, type Desk } from '../support/desk.ts';

const PASSWORD = 'correct horse battery';
let desk: Desk;
let d: Driven;

before(async () => {
  desk = await startDesk({ password: PASSWORD, onGitHub: ['alpha', 'beta'], local: ['gamma'], elsewhere: ['web', 'someone/website'] });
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
  await mid().locator('.head').getByText('its work was only in the deleted folder').waitFor();
  await button('Build it again').click();
  await button('Stop the agent').waitFor();
});

test('a repository is chosen on GitHub, cloned and added', async () => {
  const from = join(desk.code, 'gamma');
  desk.gh.repository('someone/website', { from, private: false, pushed_at: '2026-12-20T00:00:00Z' });
  desk.gh.repository('team/tool', { from, pushed_at: '2026-12-24T00:00:00Z' });
  await d.go('#/new-project');
  await mid().getByRole('tab', { name: 'From GitHub' }).click();
  const rows = mid().getByRole('list', { name: 'Repositories' }).getByRole('listitem');
  await rows.first().waitFor();
  const shown = async () => (await rows.locator('b').allInnerTexts()).join();
  assert.equal(await shown(), 'team/tool,someone/website,someone/alpha,someone/beta');
  assert.match(await rows.nth(1).innerText(), /public, 20 Dec/);
  assert.match(await rows.nth(0).innerText(), /private/);
  await looks('from-github');
  await mid().getByLabel('Search').fill('WEB');
  assert.equal(await shown(), 'someone/website');
  await mid().getByLabel('Search').fill('beta');
  await rows.first().getByText('on this Mac').waitFor();
  await rows.first().getByRole('link').click();
  await until('its page', () => d.page.url().endsWith('#/p/beta'));
  await mid().getByRole('link', { name: 'New chat' }).waitFor();

  await d.go('#/new-project/github');
  await rows.nth(1).getByRole('button').click();
  await dialog().getByText(desk.code).waitFor();
  const name = dialog().getByLabel('Name');
  assert.equal(await name.inputValue(), 'website');
  await name.fill('gamma');
  await dialog().getByText('A project has this name already.').waitFor();
  assert.equal(await button('Clone and add', dialog()).isDisabled(), true);
  await name.fill('site');
  await looks('clone-dialog');
  desk.gh.clones('slow');
  await button('Clone and add', dialog()).click();
  await rows.nth(1).getByText('Cloning…').waitFor();
  await rows.nth(1).getByRole('button', { name: 'Cancel' }).click();
  await until('it can be chosen again', async () => (await rows.nth(1).getByRole('button', { name: 'Cancel' }).count()) === 0);
  assert.equal(existsSync(at('site')), false);
  desk.gh.clones(null);
  await rows.nth(1).getByRole('button').click();
  await dialog().getByLabel('Name').fill('site');
  await button('Clone and add', dialog()).click();
  await until('a chat with it can start', () => d.page.url().endsWith('#/new/site'));
  await until('it is offered', async () => (await offered()).includes('site'));
  assert.equal(settings().site.path, at('site'));
});

test('a project that was never here is cloned from the repository the owner chooses', async () => {
  // A name is no address, whatever it looks like: nothing is offered to be cloned.
  await d.go(`#/p/${encodeURIComponent('someone/website')}`);
  await mid().getByText('No repository of yours is called someone/website').waitFor();
  assert.equal(await button('Clone from GitHub').count(), 0);
  await d.go('#/p/web');
  await mid().getByText('No repository of yours is called web').waitFor();
  await mid().getByRole('link', { name: 'Choose it on GitHub…' }).click();
  await mid().getByRole('heading', { name: 'Clone web' }).waitFor();
  await mid().getByRole('listitem').filter({ hasText: 'team/tool' }).getByRole('button').click();
  assert.equal(await dialog().getByLabel('Name').count(), 0);
  await button('Clone', dialog()).click();
  await until('a chat with it can start', () => d.page.url().endsWith('#/new/web'));
  assert.equal(sh(at('web'), 'remote', 'get-url', 'origin'), 'git@github.com:team/tool.git');
});

test('Settings says who is signed in to GitHub, or what to do', async () => {
  await d.go('#/settings');
  await mid().getByText('Signed in as someone, with the GitHub CLI.').waitFor();
  await d.go('#/new-project/github');
  desk.gh.signOut();
  await mid().getByRole('list', { name: 'Repositories' }).waitFor();
  await d.go('#/settings');
  await mid().getByText('gh auth login').waitFor();
  await mid().getByText('gh auth login').scrollIntoViewIfNeeded();
  await looks('settings-signed-out');
  desk.gh.signIn();
  await button('Check again').click();
  await mid().getByText('Signed in as someone, with the GitHub CLI.').waitFor();
});

test('a project of this Mac only is published, and what would go out is said first', async () => {
  desk.gh.organizations(['team']);
  commit(at('gamma'), '.env', 'KEY=1\n');
  writeFileSync(join(at('gamma'), 'notes.txt'), 'not yet\n');
  await d.go('#/new/gamma');
  await right().getByRole('tab', { name: 'Changes' }).click();
  await button('Publish to GitHub…', right()).click();
  await dialog().getByText('Creates the private repository').waitFor();
  assert.deepEqual(await dialog().getByLabel('Owner').locator('option').allInnerTexts(), ['someone', 'team']);
  await dialog().getByText('pushes the branch main to it, with 2 commits.').waitFor();
  await dialog().getByText('1 file is not committed and stays on this Mac only.').waitFor();
  await dialog().getByText('agents hand in their work here as pull requests').waitFor();
  await dialog().getByText('.env', { exact: true }).waitFor();
  await looks('publish-dialog');
  await button('Go back', dialog()).click();

  await d.go('#/settings');
  const group = mid().locator('.group').filter({ has: d.page.getByRole('heading', { name: /^gamma/ }) });
  await button('Publish to GitHub…', group).click();
  await dialog().getByLabel('Owner').selectOption('team');
  desk.gh.pushes('ERROR: the connection was lost');
  await button('Publish anyway', dialog()).click();
  await dialog().getByRole('alert').getByText('The repository team/gamma was created, and the push failed').waitFor();
  desk.gh.pushes(null);
  await button('Try again', dialog()).click();
  await d.page.getByRole('status').getByText('gamma is on GitHub, as the private repository team/gamma.').waitFor();
  await until('the button is gone', async () => (await button('Publish to GitHub…', group).count()) === 0);
  assert.equal(sh(at('gamma'), 'remote', 'get-url', 'origin'), 'git@github.com:team/gamma.git');
  assert.equal(desk.gh.calls().filter((c) => c[1] === 'create').length, 1);
  await d.go('#/new/gamma');
  await right().getByText('Commit it in the terminal').waitFor();
  assert.equal(await button('Publish to GitHub…', right()).count(), 0);
});

test('nothing went wrong in the page meanwhile', () => assert.deepEqual(d.wrong, []));
