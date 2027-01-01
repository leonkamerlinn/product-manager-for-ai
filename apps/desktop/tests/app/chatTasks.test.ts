// The real app: whether an account reaches the owner's tasks is on the window, and the tasks that
// the owner asks an agent to close are closed, each with a way back on a card in the chat.
import { after, afterEach, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { drive, until, type Driven } from '../support/app.ts';
import { startDesk, type Desk } from '../support/desk.ts';

const PASSWORD = 'correct horse battery';
let desk: Desk;
let d: Driven;

before(async () => {
  desk = await startDesk({ password: PASSWORD });
  d = await drive(desk, PASSWORD);
});
after(async () => {
  await d?.stop();
  await desk?.stop();
});
let failed = 0;
afterEach(async (t) => {
  if (!(t as { passed?: boolean }).passed) await d?.shot(`chat-tasks-failed-${++failed}`);
});

const mid = () => d.page.locator('#mid');
const say = async (text: string) => {
  await d.page.getByLabel('Message', { exact: true }).fill(text);
  await d.page.getByRole('button', { name: 'Send', exact: true }).click();
};
/** The agent's own words, and its turn is over: the message that asked for them holds them too. */
const answered = async (text: string) => {
  await mid().getByText(text, { exact: true }).waitFor();
  await mid().getByRole('button', { name: 'Stop', exact: true }).waitFor({ state: 'detached' });
};
const cards = () => mid().getByRole('region', { name: 'Closed tasks' });
const row = (id: number, card = cards().last()) => card.locator('.opt', { hasText: `#${id} ` });
const status = async (id: number) => (await desk.api('GET', `/api/tasks/${id}`)).task.status;
async function looks(name: string): Promise<void> {
  if (!process.env.PLANDESK_SHOTS) return;
  for (const [theme, width] of [['light', 1440], ['dark', 900]] as const) {
    await d.page.emulateMedia({ colorScheme: theme });
    await d.app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 1000), width);
    await new Promise((r) => setTimeout(r, 300));
    await d.shot(`${name}-${theme}-${width}`);
  }
  await d.page.emulateMedia({ colorScheme: 'light' });
  await d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 1000));
}

const flag = (words: string) => mid().locator('.reach', { hasText: new RegExp(`^${words}$`) });
const foot = () => d.page.locator('.foot');

test('before any message the app says whether the account is connected to Plan desk', async () => {
  await d.go('#/new/shop');
  await flag('Connected to Plan desk').waitFor();
  await foot().getByText('claude2 ready, connected to Plan desk', { exact: true }).waitFor();
  await looks('connected');
});

test('a chat whose account is not signed in to Plan desk says so, with the command that helps', async () => {
  desk.chatServers({ pm: 'needs-auth', 'plandesk-chat': 'connected' });
  await d.go('#/new/shop');
  await say('say I cannot see your tasks from here.');
  const note = mid().locator('.note', { hasText: 'account is not signed in to Plan desk' });
  await note.waitFor();
  assert.match(await note.locator('code').innerText(), /^CLAUDE_CONFIG_DIR=\S+ \S+ mcp login pm$/);
  await answered('I cannot see your tasks from here.');
  await flag('Not signed in to Plan desk').waitFor();
  await foot().getByText('claude2 ready, not signed in to Plan desk', { exact: true }).waitFor();
  await foot().getByText('claude ready, connected to Plan desk', { exact: true }).waitFor();
  await looks('not-connected');

  desk.chatServers({ pm: 'connected', 'plandesk-chat': 'connected' });
  await say('say Now I can.');
  await mid().getByText('The claude2 account is connected to Plan desk now.').waitFor();
  await flag('Connected to Plan desk').waitFor();
});

test('asked to close tasks, the agent closes them, and the card takes each back', async () => {
  const { review, draft, plan } = desk.tasks;
  const { id: old } = await desk.api('POST', '/api/tasks', { project: 'shop', kind: 'feature', title: 'A page for the fax number', body: '' });
  // By hand: the runner would start on it, and a task that an agent works on is not closed.
  await desk.api('PUT', `/api/tasks/${old}/execution`, { agent_profile: 'manual' });
  await desk.api('POST', `/api/tasks/${old}/release`);
  await say(`close ${review} done The cart shows the date, and it is live. | ${old} drop Nobody sends a fax. | ${draft} done It is fast now.\nsay Two are closed.`);
  await row(review).getByText('Done.', { exact: true }).waitFor();
  await row(review).getByText('The cart shows the date, and it is live.').waitFor();
  await row(old).getByText('Closed.', { exact: true }).waitFor();
  await cards().last().getByText(`Not closed. Task ${draft} has not been released to Claude yet.`).waitFor();
  await cards().last().getByText('Claude closed 2 tasks, as you asked').waitFor();
  assert.deepEqual([await status(review), await status(old), await status(draft), await status(plan)], ['done', 'closed', 'draft', 'waiting_for_me']);
  await answered('Two are closed.');
  await looks('closed');

  await cards().last().getByRole('button', { name: `Undo: reopen #${old}` }).click();
  await mid().getByText(`You reopened #${old}.`).waitFor();
  await row(old).getByText('You reopened it.').waitFor();
  assert.deepEqual([await status(old), await status(review)], ['draft', 'done']);
  await looks('closed-undone');
  await say('recall');
  await mid().getByText(`The owner reopened task #${old}: leave it open.`).first().waitFor();

  // Closed once more: the card before it stays as it was left, and all of the new one goes back at once.
  await desk.api('POST', `/api/tasks/${review}/reopen`);
  await row(review, cards().first()).getByText('Open again: Needs review').waitFor();
  await say(`close ${review} done It is live. | ${old} drop No fax.`);
  await cards().last().getByRole('button', { name: 'Undo all 2' }).click();
  await until('both are open', async () => (await status(review)) === 'needs_review' && (await status(old)) === 'draft');
  await mid().getByText(`You reopened #${review} and #${old}.`).waitFor();
  assert.equal(await cards().getByRole('button').count(), 0, 'nothing is left to take back');
  await row(review).getByRole('link').click();
  await mid().getByRole('heading', { name: 'Show the delivery date in the cart' }).first().waitFor();
});

test('nothing went wrong in the page meanwhile', () => assert.deepEqual(d.wrong, []));
