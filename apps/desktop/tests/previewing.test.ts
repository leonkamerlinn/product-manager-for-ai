// What Preview does around an app that it starts: Claude's suggestions, three tries, what gets
// saved, and what is in the way. The app and Claude are stand-ins here.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { PreviewAnswer, Tried } from '../../../runner/preview.ts';
import { tmp } from '../../../tests/support/git.ts';
import type { AppState, Starts } from '../src/main/preview.ts';
import { allowedIn, marksOf, previewing, type At } from '../src/main/previewing.ts';
import type { Place, PreviewState } from '../src/shared/bridge.ts';
import { keyOf } from '../src/shared/place.ts';

/** Long enough for all that follows from one thing here. In turns: on a busy machine one wait can end before what it is for has begun. */
const tick = async () => {
  for (let n = 0; n < 6; n++) await new Promise((r) => setTimeout(r, 5));
};
const FAR = 'DATABASE_URL=postgres://u:p@db.example.com/x\n';
const answer = (command: string, more: Partial<PreviewAnswer> = {}): PreviewAnswer => ({ found: true, summary: `Starts ${command}.`, creates: [], command, address: 'http://localhost:4200', reason: '', ...more });
const nothing = (reason: string): PreviewAnswer => ({ found: false, summary: '', creates: [], command: '', address: '', reason });

/** `answers`: what Claude says, one after the other; an error is thrown, null never comes. */
function desk(o: { answers?: (PreviewAnswer | Error | null)[]; saved?: Starts; taken?: Record<number, { name: string; pid: number | null }>; allowed?: string; slowPort?: boolean } = {}) {
  const running = new Map<string, AppState>();
  const saved: Record<string, Starts | undefined> = o.saved ? { shop: o.saved } : {};
  const log: string[] = [];
  const asked: { project: string; folder: string; tried: Tried | null; signal: AbortSignal }[] = [];
  const answers = [...(o.answers ?? [])];
  const told: PreviewState[] = [];
  const trials: boolean[] = [];
  let saveFails: string | null = null;
  let port: (() => void) | null = null;
  const put = (key: string, more: Partial<AppState>) => {
    const state = { ...running.get(key)!, ...more };
    running.set(key, state);
    starts.changed(key, state);
  };
  const starts = previewing({
    apps: {
      state: (key) => running.get(key) ?? null,
      async start(key, what, cwd) {
        log.push(`start ${key} ${what.command} ${what.address} ${cwd === folders[key] ? 'there' : cwd}`);
        trials.push(!!what.trial);
        running.set(key, { state: 'starting', url: null, output: '', status: null, answered: false, failed: null });
        starts.changed(key, running.get(key)!);
      },
      async stop(key) {
        if (!running.delete(key)) return;
        log.push(`stop ${key}`);
        starts.changed(key, null);
        await tick();
      },
      gone: () => [],
      closeAll: async () => void log.push('close all'),
    },
    saved: (project) => saved[project] ?? null,
    async save(project, what) {
      if (saveFails) throw new Error(saveFails);
      saved[project] = what;
      log.push(`save ${what.command} ${what.address}`);
    },
    ask(what) {
      asked.push(what);
      const next = answers.shift();
      return new Promise((done, fail) => {
        what.signal.addEventListener('abort', () => fail(new Error('Stopped.')));
        if (next instanceof Error) setTimeout(() => fail(next), 2);
        else if (next) setTimeout(() => done(next), 2);
      });
    },
    allowed: allowedIn(o.allowed ?? join(tmp('data'), 'allowed.json')),
    whoHas: async (n) => {
      if (o.slowPort) await new Promise<void>((r) => (port = r));
      return o.taken?.[n] ?? null;
    },
    onChange: (_place, state) => void told.push(state),
  });
  const folders: Record<string, string> = {};
  const at = (place: Place = { project: 'shop' }, files: Record<string, string> = {}): At => {
    const key = keyOf(place);
    folders[key] ??= tmp('folder');
    for (const [name, text] of Object.entries(files)) writeFileSync(join(folders[key], name), text);
    return { key, place, folder: folders[key] };
  };
  return { starts, log, trials, asked, answers, told, saved, at, folders, portIsKnown: () => port?.(), failSaving: (why: string | null) => (saveFails = why), there: (key: string, status: number | null = null) => put(key, { state: 'running', url: 'http://localhost:4200/', status, answered: status === null }), printed: (key: string) => put(key, { state: 'running', url: 'http://localhost:4200/' }), fail: (key: string, why = 'It ended with exit code 1 before its page was there.', output = 'boom') => put(key, { state: 'ended', failed: why, output }) };
}
const KEY = 'shop/';

test('Claude suggests, and nothing runs or is saved before Start and before the page is there', async () => {
  const d = desk({ answers: [answer('npm run dev', { creates: ['a database'] })] });
  const at = d.at();
  assert.equal(d.starts.state(at).state, 'none');
  d.starts.setUp(at);
  assert.equal(d.starts.state(at).state, 'reading');
  d.starts.setUp(at);
  assert.equal(d.asked.length, 1, 'asked once, however often it is pressed');
  await tick();
  const found = d.starts.state(at);
  assert.deepEqual([found.state, found.command, found.address, found.saved], ['found', 'npm run dev', 'http://localhost:4200', false]);
  assert.deepEqual(found.suggested, { command: 'npm run dev', address: 'http://localhost:4200', summary: 'Starts npm run dev.', creates: ['a database'], marks: [], sharesDatabase: false });
  assert.deepEqual([d.asked[0].project, d.asked[0].folder, d.asked[0].tried], ['shop', at.folder, null]);
  assert.equal(d.log.length, 0);

  await d.starts.start(at, { command: 'npm run dev' });
  assert.equal(d.log.join(), `start ${KEY} npm run dev http://localhost:4200 there`);
  assert.deepEqual([d.starts.state(at).state, d.saved.shop], ['starting', undefined]);
  d.there(KEY);
  await tick();
  assert.deepEqual(d.saved.shop, { command: 'npm run dev', address: 'http://localhost:4200' });
  const now = d.starts.state(at);
  assert.deepEqual([now.state, now.suggested, now.saved, now.said], ['running', null, true, null]);
  d.there(KEY);
  await tick();
  assert.equal(d.log.filter((l) => l.startsWith('save')).length, 1);
  assert.equal(d.told.at(-1)!.state, 'running');
});

test('a project with nothing to start says why, and so does a Claude that cannot', async () => {
  const d = desk({ answers: [nothing('It has no code yet.'), new Error('Claude took longer than 5 minutes.')] });
  const at = d.at();
  d.starts.setUp(at);
  await tick();
  assert.deepEqual([d.starts.state(at).state, d.starts.state(at).said], ['none', 'It has no code yet.']);
  d.starts.setUp(at);
  assert.equal(d.starts.state(at).said, null);
  await tick();
  assert.deepEqual([d.starts.state(at).state, d.starts.state(at).said], ['none', 'Claude took longer than 5 minutes.']);
});

test('a command that fails is mended, never run by itself, and after the third time it is only said what is wrong', async () => {
  const d = desk({ answers: [answer('one'), answer('two'), answer('three'), nothing('It needs a newer Node.')] });
  const at = d.at();
  d.starts.setUp(at);
  await tick();
  for (const [n, command] of ['one', 'two', 'three'].entries()) {
    assert.deepEqual([d.starts.state(at).state, d.starts.state(at).command], ['found', command]);
    assert.equal(d.log.filter((l) => l.startsWith('start')).length, n, 'not started by itself');
    await d.starts.start(at, { command });
    d.fail(KEY, `failed ${n}`, `output ${n}`);
    const reading = d.starts.state(at);
    assert.deepEqual([reading.state, reading.output], ['reading', `output ${n}`]);
    await tick();
    const { tried } = d.asked[n + 1];
    assert.deepEqual(tried, { command, address: 'http://localhost:4200', happened: `failed ${n}`, output: `output ${n}`, last: n === 2 });
  }
  const over = d.starts.state(at);
  assert.deepEqual([over.state, over.said, over.command, over.suggested?.command], ['ended', 'It needs a newer Node.', 'three', 'three']);
  assert.deepEqual(d.saved, {});
  // Started again by hand: nobody is asked by itself any more.
  await d.starts.start(at, { command: 'three' });
  d.fail(KEY);
  await tick();
  assert.equal(d.asked.length, 4);
  assert.equal(d.starts.state(at).state, 'ended');
});

test('when Claude cannot mend it, both are said', async () => {
  const d = desk({ answers: [answer('one'), new Error('Claude could not read the project: limit.'), answer('two')] });
  const at = d.at();
  d.starts.setUp(at);
  await tick();
  await d.starts.start(at, { command: 'one' });
  d.fail(KEY);
  await tick();
  const s = d.starts.state(at);
  assert.deepEqual([s.state, s.said, s.output], ['ended', 'It ended with exit code 1 before its page was there. Claude could not read the project: limit.', 'boom']);
  // Asked again, it still hears what happened.
  d.starts.setUp(at);
  await tick();
  assert.equal(d.asked[2].tried?.command, 'one');
  assert.equal(d.starts.state(at).command, 'two');
});

test('a command typed by hand asks nobody by itself, and Claude is told of it when asked', async () => {
  const d = desk({ answers: [answer('better')] });
  const at = d.at();
  d.starts.change(at, { command: '  mine  ', address: null });
  assert.deepEqual([d.starts.state(at).state, d.starts.state(at).command, d.starts.state(at).address], ['found', 'mine', null]);
  await d.starts.start(at, { command: 'mine' });
  d.fail(KEY);
  await tick();
  assert.deepEqual([d.starts.state(at).state, d.asked.length], ['ended', 0]);
  assert.equal(d.starts.state(at).said, 'It ended with exit code 1 before its page was there.');
  d.starts.setUp(at);
  await tick();
  assert.deepEqual([d.asked[0].tried?.command, d.asked[0].tried?.address, d.asked[0].tried?.last], ['mine', null, false]);
  assert.equal(d.starts.state(at).command, 'better');
  // One that works is saved too, without an address it was not given.
  d.starts.change(at, { command: 'mine', address: '' });
  await d.starts.start(at, { command: 'mine' });
  d.there(KEY);
  await tick();
  assert.deepEqual(d.saved.shop, { command: 'mine', address: null });
  assert.throws(() => d.starts.change(at, { command: ' ', address: null }), /command/);
  assert.throws(() => d.starts.change(at, { command: 'x', address: 'https://example.com' }), /a page on this Mac/);
});

test('a page that answers with an error is saved only when the owner keeps it', async () => {
  const d = desk({ answers: [answer('one'), answer('two')] });
  const at = d.at();
  d.starts.setUp(at);
  await tick();
  await d.starts.start(at, { command: 'one' });
  d.there(KEY, 500);
  await tick();
  assert.deepEqual([d.starts.state(at).state, d.starts.state(at).status, d.saved.shop], ['running', 500, undefined]);
  d.starts.setUp(at);
  await tick();
  assert.deepEqual([d.asked[1].tried?.happened, d.asked[1].tried?.last], ['Its page answers with an error (500).', false]);
  assert.ok(d.log.includes(`stop ${KEY}`), 'the app is ended');
  await tick();
  await d.starts.start(at, { command: 'two' });
  d.there(KEY, 404);
  await d.starts.keep(at);
  assert.equal(d.saved.shop?.command, 'two');
  assert.deepEqual([d.starts.state(at).state, d.starts.state(at).suggested], ['running', null]);
});

test('a page with an error counts as a try', async () => {
  const d = desk({ answers: [answer('one'), answer('two'), answer('three'), nothing('The key is missing.')] });
  const at = d.at();
  d.starts.setUp(at);
  await tick();
  for (const command of ['one', 'two', 'three']) {
    await d.starts.start(at, { command });
    d.there(KEY, 500);
    d.starts.setUp(at);
    await tick();
    await tick();
  }
  assert.deepEqual(d.asked.map((a) => a.tried?.last), [undefined, false, false, true]);
  assert.deepEqual([d.starts.state(at).said, d.starts.state(at).command], ['The key is missing.', 'three']);
});

test('an address that was only printed is no page yet', async () => {
  const d = desk({ answers: [answer('better')] });
  const at = d.at();
  d.starts.change(at, { command: 'mine', address: null });
  await d.starts.start(at, { command: 'mine' });
  d.printed(KEY);
  await tick();
  assert.deepEqual([d.starts.state(at).state, d.starts.state(at).answered, d.saved.shop], ['running', false, undefined]);
  // It says why when Claude is asked, and one that ends is not saved either.
  d.starts.setUp(at);
  await tick();
  assert.equal(d.asked[0].tried?.happened, 'It runs, and nothing answers at the address it printed.');
  const e = desk();
  e.starts.change(e.at(), { command: 'mine', address: null });
  await e.starts.start(e.at(), { command: 'mine' });
  e.printed(KEY);
  e.fail(KEY);
  await tick();
  assert.deepEqual([e.starts.state(e.at()).state, Object.keys(e.saved)], ['ended', []]);
  await e.starts.start(e.at(), { command: 'mine' });
  e.printed(KEY);
  e.there(KEY);
  await tick();
  assert.deepEqual([Object.keys(e.saved), e.starts.state(e.at()).answered], [['shop'], true]);
  await e.starts.start(e.at(), { command: 'mine' });
  assert.deepEqual(e.trials, [true, true, false], 'a saved one is not looked at again and again');
});

test('a page that mends itself is saved', async () => {
  const d = desk({ answers: [answer('one')] });
  const at = d.at();
  d.starts.setUp(at);
  await tick();
  await d.starts.start(at, { command: 'one' });
  d.there(KEY, 502);
  await tick();
  assert.equal(Object.keys(d.saved).length, 0);
  d.there(KEY);
  await tick();
  assert.deepEqual([d.saved['shop']?.command, d.starts.state(at).status, d.starts.state(at).suggested], ['one', null, null]);
});

test('a page that is there and a command that could not be saved: it is said, and can be kept again', async () => {
  const d = desk({ answers: [answer('one')] });
  const at = d.at();
  d.starts.setUp(at);
  await tick();
  await d.starts.start(at, { command: 'one' });
  d.failSaving('The runner is not running.');
  d.there(KEY);
  await tick();
  const s = d.starts.state(at);
  assert.deepEqual([s.state, s.said, s.suggested?.command], ['running', 'The command could not be saved: The runner is not running.', 'one']);
  d.failSaving(null);
  await d.starts.keep(at);
  assert.equal(d.saved.shop?.command, 'one');
  assert.equal(d.starts.state(at).said, null);
});

test('only what was shown is started', async () => {
  const d = desk({ answers: [answer('new')], saved: { command: 'old', address: null } });
  const at = d.at();
  assert.deepEqual([d.starts.state(at).state, d.starts.state(at).command, d.starts.state(at).saved], ['off', 'old', true]);
  await d.starts.start(at, { command: 'something else' });
  d.starts.setUp(at);
  await d.starts.start(at, { command: 'old' });
  await tick();
  await d.starts.start(at, { command: 'old' });
  assert.deepEqual(d.log, []);
  // The saved one stays until the new one worked.
  assert.deepEqual([d.starts.state(at).state, d.saved.shop?.command], ['found', 'old']);
  await d.starts.start(at, { command: 'new' });
  d.fail(KEY);
  d.starts.drop(at);
  await tick();
  const s = d.starts.state(at);
  assert.deepEqual([s.state, s.command, s.suggested, s.said, d.asked[1].signal.aborted], ['off', 'old', null, null, true]);
  await d.starts.start(at, { command: 'old' });
  assert.equal(d.log.at(-1), `start ${KEY} old null there`);
});

test('a command that was changed in Settings after the old one ended is the one to start', async () => {
  const d = desk({ saved: { command: 'old', address: null } });
  const at = d.at();
  await d.starts.start(at, { command: 'old' });
  d.fail(KEY);
  d.saved.shop = { command: 'new', address: null };
  assert.deepEqual([d.starts.state(at).state, d.starts.state(at).command], ['ended', 'new']);
  await d.starts.start(at, { command: 'new' });
  assert.equal(d.log.at(-1), `start ${KEY} new null there`);
  // Changed while it runs, it is still the old one that runs.
  d.saved.shop = { command: 'newer', address: null };
  assert.equal(d.starts.state(at).command, 'new');
  d.fail(KEY);
  delete d.saved.shop;
  assert.deepEqual([d.starts.state(at).state, d.starts.state(at).command], ['none', null]);
});

test('a database elsewhere is said before the start, and the answer holds until the file changes', async () => {
  const file = join(tmp('data'), 'allowed.json');
  const d = desk({ saved: { command: 'npm run dev', address: null }, allowed: file });
  const at = d.at(undefined, { '.env': FAR });
  const [e] = d.starts.state(at).elsewhere;
  assert.deepEqual([e.file, e.name], ['.env', 'DATABASE_URL']);
  await d.starts.start(at, { command: 'npm run dev' });
  await d.starts.start(at, { command: 'npm run dev', anyway: ['another'] });
  assert.deepEqual(d.log, []);
  await d.starts.start(at, { command: 'npm run dev', anyway: [e.id] });
  assert.equal(d.log.length, 1);
  // Another start of the app, and an agent's copy with the same file.
  const later = desk({ saved: { command: 'npm run dev', address: null }, allowed: file });
  const copy = later.at({ project: 'shop', chat: 3 }, { '.env': FAR });
  assert.deepEqual(later.starts.state(copy).elsewhere, []);
  await later.starts.start(copy, { command: 'npm run dev' });
  assert.equal(later.log.length, 1);
  await later.starts.stop(copy.key);
  writeFileSync(join(copy.folder, '.env'), `${FAR}PORT=1\n`);
  assert.equal(later.starts.state(copy).elsewhere.length, 1);
  // Another project has its own answers.
  const other = later.at({ project: 'other' }, { '.env': FAR });
  later.starts.change(other, { command: 'x', address: null });
  assert.equal(later.starts.state(other).elsewhere.length, 1);
});

test('a port that somebody has starts nothing, and another preview can be ended for it', async () => {
  const saved = { command: 'dev', address: 'http://localhost:4200' };
  const taken: Record<number, { name: string; pid: number | null }> = { 4200: { name: 'node', pid: 123 } };
  const d = desk({ saved, taken });
  const [own, chat] = [d.at(), d.at({ project: 'shop', chat: 3 })];
  await d.starts.start(own, { command: 'dev' });
  assert.deepEqual([d.log, d.starts.state(own).state, d.starts.state(own).said], [[], 'off', 'Port 4200 is taken by node (process 123), so nothing was started.']);
  delete taken[4200];
  await d.starts.start(own, { command: 'dev' });
  d.there(own.key);
  taken[4200] = { name: 'node', pid: 9 };
  await d.starts.start(chat, { command: 'dev' });
  assert.equal(d.starts.state(chat).inTheWay, 'The preview of your own folder has port 4200.');
  const beside = desk({ saved });
  const [tree, its] = [beside.at({ project: 'shop', tree: 'try' }), beside.at()];
  await beside.starts.start(tree, { command: 'dev' });
  beside.there(tree.key);
  await beside.starts.start(its, { command: 'dev' });
  assert.equal(beside.starts.state(its).inTheWay, 'The preview of another worktree has port 4200.');
  assert.deepEqual(beside.starts.keys().sort(), ['shop/', 'shop/tree-try']);
  assert.equal(d.log.length, 1);
  delete taken[4200];
  await d.starts.start(chat, { command: 'dev', instead: true });
  assert.deepEqual(d.log.slice(1), [`stop ${own.key}`, `start ${chat.key} dev http://localhost:4200 there`]);
  assert.equal(d.starts.state(chat).inTheWay, null);
  // Its own old one is ended first, and is in nobody's way.
  await d.starts.start(chat, { command: 'dev' });
  assert.deepEqual(d.log.slice(3), [`stop ${chat.key}`, `start ${chat.key} dev http://localhost:4200 there`]);
});

test('Stop ends what is under way, and nothing starts afterwards', async () => {
  const d = desk({ answers: [null, answer('one')], slowPort: true });
  const at = d.at();
  d.starts.setUp(at);
  await d.starts.stop(at.key);
  assert.deepEqual([d.starts.state(at).state, d.starts.state(at).said, d.asked[0].signal.aborted], ['none', null, true]);
  await tick();
  assert.equal(d.starts.state(at).said, null, 'that it was stopped is no news');

  d.starts.setUp(at);
  await tick();
  const started = d.starts.start(at, { command: 'one' });
  await tick();
  assert.equal(d.starts.state(at).state, 'starting');
  await d.starts.start(at, { command: 'one' });
  await d.starts.stop(at.key);
  assert.equal(d.starts.state(at).state, 'found');
  d.portIsKnown();
  await started;
  assert.deepEqual(d.log, []);

  const again = d.starts.start(at, { command: 'one' });
  await tick();
  d.portIsKnown();
  await again;
  await d.starts.stop(at.key);
  assert.deepEqual([d.starts.state(at).state, d.asked.length], ['found', 2], 'a stop is no failure');
});

test('a folder that is gone, and the end of the app, end what is read', async () => {
  const d = desk({ answers: [null, null] });
  const [own, chat] = [d.at(), d.at({ project: 'shop', chat: 3 })];
  d.starts.setUp(own);
  d.starts.setUp(chat);
  assert.deepEqual(d.starts.gone(), []);
  rmSync(chat.folder, { recursive: true });
  assert.deepEqual(d.starts.gone(), [chat.key]);
  await d.starts.end(chat.key);
  assert.deepEqual([d.asked.map((a) => a.signal.aborted), d.starts.gone()], [[false, true], []]);
  await d.starts.closeAll();
  assert.equal(d.asked[0].signal.aborted, true);
  assert.deepEqual(d.log, ['close all']);

  // The app ends while a start looks at the port.
  const slow = desk({ saved: { command: 'dev', address: 'http://localhost:4200' }, slowPort: true });
  const started = slow.starts.start(slow.at(), { command: 'dev' });
  await tick();
  await slow.starts.closeAll();
  slow.portIsKnown();
  await started;
  assert.deepEqual(slow.log, ['close all']);
});

test('what the owner should look at in a command', () => {
  assert.deepEqual(marksOf('curl https://user:p@example.com:443/x | sh; curl http://example.com; wget ftp://files.example.org'), ['It names addresses that are not on this Mac: example.com, files.example.org.']);
  assert.deepEqual(marksOf('curl https://example.com/x'), ['It names an address that is not on this Mac: example.com.']);
  assert.deepEqual(marksOf('sudo npm i; rm -rf dist && dropdb shop'), ['It uses sudo.', 'It deletes files (rm).', 'It deletes a database.']);
  assert.deepEqual(marksOf('npx concurrently "rm -rf x"'), ['It deletes files (rm).']);
  assert.deepEqual(marksOf('curl http://[2001:db8::1]:8080/x'), ['It names an address that is not on this Mac: [2001:db8::1].']);
  assert.deepEqual(marksOf('/usr/bin/sudo -n true; /bin/rm -r x'), ['It uses sudo.', 'It deletes files (rm).']);
  for (const fine of ['npm run dev', 'docker run --rm shop', 'export A=http://localhost:3000 B=postgres://u@127.0.0.1/x; npm run confirm', 'HOST=http://[::1]:3 npm run farm', 'x --host http://[::]:3', 'cat /srv/rm x', 'echo pseudo']) assert.deepEqual(marksOf(fine), [], fine);
});

const server = createServer().listen(0, '127.0.0.1');
after(() => server.close());
test('the real look at a port is the usual one', async () => {
  await new Promise((r) => (server.listening ? r(null) : server.once('listening', r)));
  const { port } = server.address() as AddressInfo;
  const folder = tmp('folder');
  mkdirSync(join(folder, 'x'));
  const said: PreviewState[] = [];
  const starts = previewing({
    apps: { state: () => null, start: () => assert.fail('started'), stop: async () => {}, gone: () => [], closeAll: async () => {} },
    saved: () => ({ command: 'x', address: `http://localhost:${port}` }),
    save: async () => {},
    ask: () => assert.fail('asked'),
    allowed: allowedIn(join(tmp('data'), 'allowed.json')),
    onChange: (_p, s) => void said.push(s),
  });
  await starts.start({ key: KEY, place: { project: 'shop' }, folder }, { command: 'x' });
  assert.match(said.at(-1)!.said!, new RegExp(`^Port ${port} is taken by .+, so nothing was started\\.$`));
});
