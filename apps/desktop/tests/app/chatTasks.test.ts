// The real app: a chat that does not reach the owner's tasks says so, and the tasks an agent thinks
// are done are marked done by the owner, on a card in the chat.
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
const cards = () => mid().getByRole('region', { name: 'Tasks that look done' });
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

test('the card says how each task is, and marks done what is ticked', async () => {
  const { review, draft } = desk.tasks;
  await say(`suggest ${review} The cart shows the date, and you tested it. | ${draft} The search is fast now. | 99 It was merged.\nsay They are on the card.`);
  await row(review).getByRole('checkbox').waitFor();
  assert.equal(await row(review).getByRole('checkbox').isChecked(), true);
  await row(review).getByText('The cart shows the date, and you tested it.').waitFor();
  await row(draft).getByText('Draft: only a task that waits for your review can be marked done.').waitFor();
  await row(99).getByText('There is no such task in Plan desk.').waitFor();
  assert.deepEqual([await row(draft).getByRole('checkbox').count(), await row(99).getByRole('checkbox').count()], [0, 0]);
  await looks('card');
  const button = cards().last().getByRole('button', { name: 'Mark done', exact: true });
  await row(review).getByRole('checkbox').uncheck();
  assert.equal(await button.isDisabled(), true, 'nothing is ticked');
  assert.equal(await status(review), 'needs_review');

  // The owner reads the task before they decide: what they unticked stays so.
  const chat = await d.page.evaluate(() => location.hash);
  await row(review).getByRole('link', { name: 'Open' }).click();
  await mid().getByRole('heading', { name: 'Show the delivery date in the cart' }).first().waitFor();
  await d.go(chat);
  await row(review).getByRole('checkbox').waitFor();
  assert.equal(await row(review).getByRole('checkbox').isChecked(), false);

  // Something the owner wrote there and did not send: the card says so, and it is theirs to tick.
  const { id: comment } = await desk.api('POST', `/api/tasks/${review}/comments`, { body: 'The font is small.' });
  await row(review).getByText("You have 1 comment you haven't sent: Claude won't see it.").waitFor();
  await desk.api('DELETE', `/api/comments/${comment}`);
  await row(review).getByText('comment you').waitFor({ state: 'detached' });

  await row(review).getByRole('checkbox').check();
  await button.click();
  await until('it is done', async () => (await status(review)) === 'done');
  await mid().getByText(`You marked #${review} done.`).waitFor();
  await row(review).getByText('Done', { exact: true }).waitFor();
  assert.equal(await cards().getByRole('button').count(), 0, 'nothing is left to press');
  await looks('card-done');
  await say('recall');
  await mid().getByText(`The owner marked task #${review} done.`).first().waitFor();
});

test('a newer card takes the place of the older one, and its link opens the task', async () => {
  const { review } = desk.tasks;
  await desk.api('POST', `/api/tasks/${review}/reopen`);
  await say(`suggest ${review} It is fixed again.`);
  await row(review).getByRole('checkbox').waitFor();
  assert.equal(await cards().count(), 2);
  await row(review, cards().first()).getByText('You marked it done here.').waitFor();
  assert.equal(await cards().first().getByRole('checkbox').count(), 0);
  await row(review).getByRole('link', { name: 'Open' }).click();
  await mid().getByRole('heading', { name: 'Show the delivery date in the cart' }).first().waitFor();
  assert.match(await d.page.evaluate(() => location.hash), new RegExp(`/${review}$`));
});

test('nothing went wrong in the page meanwhile', () => assert.deepEqual(d.wrong, []));
