// The real app, and projects that nobody said how to start: Claude suggests a command, the owner
// starts it, and it is saved when its page is there. Each test goes on where the one before it ended.
import { after, afterEach, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { Locator } from 'playwright-core';
import { drive, until, type Driven } from '../support/app.ts';
import { startDesk, type Desk } from '../support/desk.ts';

const PASSWORD = 'correct horse battery';
const SERVE = `import { createServer } from 'node:http';
import { appendFileSync, statSync } from 'node:fs';
const [port, status = '200'] = process.argv.slice(2);
// An agent's copy has no such folder: only the starts in the owner's are counted.
if (statSync('.git').isDirectory()) appendFileSync('.git/started', process.argv.slice(2).join(' ') + '\\n');
createServer((_req, res) => res.writeHead(Number(status), { 'content-type': 'text/html' }).end('<title>Site</title><h1>Site</h1>')).listen(Number(port), '127.0.0.1', () => console.log('It is up.'));
`;
let desk: Desk;
let d: Driven;
let port = 0;

const freePort = async () => {
  const s = createServer().listen(0, '127.0.0.1');
  await new Promise((r) => s.once('listening', r));
  const { port } = s.address() as AddressInfo;
  await new Promise((r) => s.close(r));
  return port;
};

before(async () => {
  desk = await startDesk({ password: PASSWORD, bare: { site: { 'serve.mjs': SERVE }, notes: { 'PROMPT.md': 'Notes.\n' }, far: { 'serve.mjs': SERVE }, broken: { 'serve.mjs': SERVE }, taken: {}, helper: {}, proxy: {} } });
  d = await drive(desk, PASSWORD);
  port = await freePort();
});
after(async () => {
  await d?.stop();
  await desk?.stop();
});
let failed = 0;
afterEach(async (t) => {
  if (!(t as { passed?: boolean }).passed) await d?.shot(`preview-failed-${++failed}`);
});

const right = () => d.page.locator('#right');
const button = (name: string | RegExp, within: Locator = right()) => within.getByRole('button', { name, exact: typeof name === 'string' });
const text = (words: string | RegExp) => right().getByText(words).first();
const open = async (project: string) => {
  await d.go(`#/p/${project}`);
  await right().getByRole('tab', { name: 'Preview' }).click();
};
const settings = () => JSON.parse(readFileSync(join(desk.home, 'config.json'), 'utf8')).repos as Record<string, Record<string, string>>;
const started = (project: string) => {
  try {
    return readFileSync(join(desk.code, project, '.git/started'), 'utf8').trim().split('\n');
  } catch {
    return [];
  }
};
const page = () => right().getByLabel('Address', { exact: true });
const answer = (command: string, more: object = {}) => ({ command, address: `http://localhost:${port}`, summary: 'Starts the site.', ...more });
/** Pictures to look at, light and dark, wide and narrow; only when they are asked for. */
async function looks(name: string): Promise<void> {
  if (!process.env.PLANDESK_SHOTS) return;
  for (const [theme, width] of [['light', 1500], ['dark', 1500], ['dark', 900]] as const) {
    await d.page.emulateMedia({ colorScheme: theme });
    await d.app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 860), width);
    await new Promise((r) => setTimeout(r, 400));
    const code = d.page.locator('#mid').getByRole('button', { name: 'Code', exact: true });
    if (await code.isVisible()) await code.click();
    await d.shot(`preview-${name}-${theme}-${width}`);
  }
  const back = d.page.getByRole('button', { name: 'Show the conversation' });
  if (await back.isVisible()) await back.click();
  await d.page.emulateMedia({ colorScheme: 'light' });
  await d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
}

test('Claude sets it up, nothing runs before Start, and from then on it starts without Claude', async () => {
  const command = `set -e\nexport DATABASE_URL=postgres://localhost/site\nexec node serve.mjs ${port}`;
  desk.claudeSays([answer(command, { creates: ['a local database "site"', 'its tables'] })]);
  await open('site');
  await text('How does site start?').waitFor();
  await looks('none');
  await button('Let Claude set it up').click();
  await text('Claude found this').waitFor();
  await text('Starts the site.').waitFor();
  await text('a local database "site"').waitFor();
  await text(`http://localhost:${port}`).waitFor();
  assert.equal(await right().locator('pre.command').innerText(), command, 'the whole of it, line by line');
  await text("All copies of this project use this database, yours and the agents'.").waitFor();
  await looks('found');
  assert.deepEqual([started('site'), settings().site.dev_command], [[], undefined]);
  assert.match(desk.asked()[0].cwd, /\/site$/);

  await button('Start').click();
  await page().waitFor();
  await until('it is saved', () => settings().site.dev_command === command);
  assert.equal(settings().site.dev_address, `http://localhost:${port}`);
  await button('Stop').click();
  await text('The app is not running').waitFor();
  await looks('off');
  await button('Start the app').click();
  await page().waitFor();
  assert.deepEqual([started('site').length, desk.asked().length], [2, 1]);
  await button('Stop').click();
  await button('Set up again…').waitFor();
});

test('in Settings a command keeps its lines, and its page can be changed', async () => {
  const before = settings().site.dev_command;
  await d.go('#/settings');
  const group = d.page.locator('.group').filter({ has: d.page.locator('h3', { hasText: /^site / }) });
  assert.equal(await group.getByLabel('Starts the app').inputValue(), before);
  await group.getByLabel('Its page').fill(`http://127.0.0.1:${port}/`);
  await d.page.locator('.bar').getByRole('button', { name: 'Save' }).click();
  await until('it is saved', () => settings().site.dev_address === `http://127.0.0.1:${port}/`);
  assert.equal(settings().site.dev_command, before);
  await d.page.locator('.bar').waitFor({ state: 'hidden' });
  await group.getByLabel('Starts the app').fill(`${before}\n`);
  await group.getByLabel('Its page').fill('https://example.com');
  await d.page.locator('.bar').getByRole('button', { name: 'Save' }).click();
  await d.page.getByText(/must be the address of a page on this Mac/).first().waitFor();
  await d.page.locator('.bar').getByRole('button', { name: 'Revert' }).click();
});

test('a command that fails is mended three times at most, and never runs by itself', async () => {
  desk.claudeSays([answer('echo first; exit 3'), answer('echo second; exit 4', { summary: 'It lacked a file. The command no longer needs it.' }), answer('echo third; exit 5'), { found: false, reason: 'The server needs a newer Node. Install it, then set it up again.' }]);
  await open('broken');
  await button('Let Claude set it up').click();
  await button('Start').click();
  await until('Claude hears of it', () => desk.asked().length === 2);
  assert.match(desk.asked()[1].prompt, /exit code 3[\s\S]*first/);
  await text('It lacked a file. The command no longer needs it.').waitFor();
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(desk.asked().length, 2, 'the changed one waits');
  await button('Start').click();
  await until('Claude hears of the second', () => desk.asked().length === 3);
  await right().locator('pre.command', { hasText: 'third' }).waitFor();
  await button('Start').click();
  await text('The server needs a newer Node.').waitFor();
  await right().locator('.term', { hasText: 'third' }).waitFor();
  await looks('given-up');
  assert.equal(settings().broken.dev_command, undefined);

  // By hand from there. A second address in the output is not gone to.
  await button('Change').click();
  await right().getByLabel('Command', { exact: true }).fill(`echo http://localhost:1/; node serve.mjs ${port} 500`);
  await right().getByLabel('Its page').fill(`http://localhost:${port}/`);
  await looks('change');
  await button('Use it').click();
  await button('Start').click();
  await text('The page answers with an error (500).').waitFor({ timeout: 20_000 });
  await looks('error-page');
  assert.equal(settings().broken.dev_command, undefined, 'the owner says whether it is kept');
  await button('Keep this command').click();
  await until('it is saved', () => /500$/.test(settings().broken.dev_command ?? ''));
  await right().getByText('The page answers with an error').waitFor({ state: 'hidden' });
  await button('Stop').click();
});

test('Stop ends the reading, and a project without code says so', async () => {
  desk.claudeSays([{ wait: true }, { found: false, reason: 'notes has no code yet, only README.md and PROMPT.md.' }]);
  await open('notes');
  await button('Let Claude set it up').click();
  await text('Claude is reading the project').waitFor();
  await until('it is asked', () => desk.asked().length === 1);
  await looks('reading');
  await button('Stop').click();
  await button('Let Claude set it up').click();
  await text('notes has no code yet, only README.md and PROMPT.md.').waitFor();
  // In the page, and not drawn as one of the messages that lie over it.
  assert.equal(await text('notes has no code yet').evaluate((e) => getComputedStyle(e).position), 'static');
  await looks('nothing');
});

test('a database that is not on this Mac is said by name before a start, once', async () => {
  desk.claudeSays([]);
  const env = join(desk.code, 'far/.env');
  writeFileSync(env, 'DATABASE_URL=postgres://u:hunter2@db.example.com/far\n');
  await open('far');
  await right().getByLabel('Command', { exact: true }).fill(`node serve.mjs ${port} & echo Listening on http://127.0.0.1:${port}; wait`);
  await button('Start').click();
  await text(/\.env sets DATABASE_URL to a database that is not on this Mac/).waitFor();
  assert.doesNotMatch(await right().innerText(), /hunter2|example\.com/);
  await looks('elsewhere');
  assert.deepEqual(started('far'), []);
  await button('Start anyway').click();
  await page().waitFor();
  await until('it is saved', () => /serve\.mjs/.test(settings().far.dev_command ?? ''));
  assert.equal(settings().far.dev_address, undefined);
  await button('Stop').click();
  await button('Start the app').waitFor();
  writeFileSync(env, 'DATABASE_URL=postgres://u:hunter2@db.example.com/far\nPORT=1\n');
  await button('Start anyway').waitFor();
  assert.equal(desk.asked().length, 0);
});

/** Types a command for a project that has none, and starts it. */
async function type(project: string, command: string, address = ''): Promise<void> {
  await open(project);
  await right().getByLabel('Command', { exact: true }).fill(command);
  await right().getByLabel('Its page').fill(address);
  await button('Start').click();
}

test('an address in the output is no page: a command that ends then is not saved', async () => {
  // What Django says when somebody has its port.
  await type('taken', `echo Starting at http://127.0.0.1:1/; sleep 1; echo That port is in use.; exit 1`);
  await text('It ended with exit code 1 before its page was there.').waitFor();
  assert.equal(settings().taken.dev_command, undefined);
});

test('what a command leaves in the background ends with it', async () => {
  const pid = join(desk.code, 'helper-pid');
  // It does not mind losing its terminal.
  await type('helper', `node -e "process.on('SIGHUP', () => {}); require('fs').writeFileSync('${pid}', String(process.pid)); setInterval(() => {}, 1000)" & sleep 1.5; exit 3`);
  await right().locator('.ended').waitFor();
  const helper = Number(readFileSync(pid, 'utf8'));
  const alive = () => {
    try {
      return process.kill(helper, 0);
    } catch {
      return false;
    }
  };
  try {
    await until('the helper ended with it', () => !alive(), 5000);
  } finally {
    if (alive()) process.kill(helper, 'SIGKILL');
  }
});

test('a page that answers with an error for long, and then does not, is there', async () => {
  // A proxy that is up long before what it stands for.
  const late = await freePort();
  await type('proxy', `node -e "const at = Date.now(); require('http').createServer((q, r) => r.writeHead(Date.now() - at < 13000 ? 502 : 200, { 'content-type': 'text/html' }).end('<title>Late</title>')).listen(${late}, '127.0.0.1')"`, `http://localhost:${late}/`);
  await text('The page answers with an error (502).').waitFor({ timeout: 20_000 });
  assert.equal(settings().proxy.dev_command, undefined);
  await until('it is saved when it answers', () => /13000/.test(settings().proxy.dev_command ?? ''), 10_000);
  await right().getByText('The page answers with an error').waitFor({ state: 'hidden' });
  await button('Stop').click();
});

test('a port that another preview has is said, and that one can be stopped for this', async () => {
  await d.go('#/new/site');
  await d.page.getByLabel('Message', { exact: true }).fill('say: hello');
  await d.page.locator('#mid').getByRole('button', { name: 'Send' }).click();
  await until('a chat', () => d.page.url().includes('#/c/'));
  const chat = new URL(d.page.url()).hash;
  await until('the agent is done', async () => (await d.page.evaluate(() => window.desk.runner())).chats[0]?.state === 'idle');

  await open('site');
  await button('Start the app').click();
  await page().waitFor();
  const before = started('site').length;
  await d.go(chat);
  await button('Start the app').click();
  await text(`The preview of your own folder has port ${port}.`).waitFor();
  await looks('in-the-way');
  assert.equal(started('site').length, before);
  await button('Stop that one and start this').click();
  await page().waitFor();
  await open('site');
  await button('Start the app').waitFor();

  // A program that is no preview is named, and left alone.
  await d.go(chat);
  await button('Stop').click();
  const own = createServer().listen(port, '127.0.0.1');
  await new Promise((r) => own.once('listening', r));
  await button('Start the app').click();
  await text(new RegExp(`Port ${port} is taken by .+, so nothing was started`)).waitFor();
  assert.equal(own.listening, true);
  await new Promise((r) => own.close(r));
});

test('nothing went wrong in the page', () => assert.deepEqual(d.wrong, []));
