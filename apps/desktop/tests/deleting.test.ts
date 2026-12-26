// Deleting a project: in an order that loses nothing, and that goes on or back after a crash.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultConfig, loadConfig, saveConfig, type RepoConfig } from '../../../runner/config.ts';
import { withoutRepo } from '../../../runner/settings.ts';
import { notePlace, readPlaces } from '../../../runner/places.ts';
import { deleter, type Ways } from '../src/main/deleting.ts';
import { planDesk } from '../src/main/server.ts';
import type { Chat } from '../src/shared/bridge.ts';
import { sh, tmp } from '../../../tests/support/git.ts';

const SHOP: RepoConfig = { path: '/gone/shop', test_command: 'npm test', dev_command: 'npm start', copy_files: ['.env'] };

/** A Plan desk with `shop` in it, and what was done, in order. */
function desk(o: { chats?: Partial<Chat>[] } = {}) {
  const home = tmp('home');
  saveConfig(home, { ...defaultConfig(), repos: { one: { path: '/one' }, shop: SHOP, two: { path: '/two' } } });
  // As the runner writes it, in the order it reads things.
  saveConfig(home, loadConfig(home));
  const did: string[] = [];
  const server = { projects: new Map([['shop', 3]]), served: 'this-mac' as string | null, look: null as string | null, remove: null as string | null };
  let chats = (o.chats ?? []) as Chat[];
  const trash = tmp('trash');
  const ways: Ways = {
    home,
    host: () => 'this-mac',
    running: () => null,
    server: {
      async look(name) {
        did.push('look');
        if (server.look) throw new Error(server.look);
        const tasks = server.projects.get(name);
        return { exists: tasks !== undefined, tasks: tasks ?? 0, unfinished: tasks ? 1 : 0, served_by: server.served };
      },
      async remove(name, tasks) {
        did.push(`delete ${name} ${tasks}`);
        if (server.remove) throw new Error(server.remove);
        server.projects.delete(name);
      },
    },
    async takeOut(name) {
      did.push(`take out ${name}`);
      saveConfig(home, withoutRepo(loadConfig(home), name, null, 0));
      setTimeout(() => server.served === 'this-mac' && (server.served = null), 30);
    },
    chats: async () => chats,
    async closeChat(id) {
      did.push(`close ${id}`);
      chats = chats.filter((c) => c.id !== id);
    },
    async trash(path) {
      did.push(`trash ${path.slice(home.length + 1)}`);
      const { renameSync } = await import('node:fs');
      renameSync(path, join(trash, `${readdirSync(trash).length}`));
    },
    waitMs: 1000,
    everyMs: 10,
  };
  /** The steps, each once: the server is looked at more than once. */
  const steps = () => did.filter((d, i) => d !== did[i - 1]);
  const copy = (...path: string[]) => {
    const at = join(home, ...path);
    mkdirSync(at, { recursive: true });
    writeFileSync(join(at, 'work.txt'), 'work');
    return at;
  };
  const journal = () => (existsSync(join(home, 'deleting.json')) ? JSON.parse(readFileSync(join(home, 'deleting.json'), 'utf8')) : []);
  return { home, did, steps, server, ways, copy, journal, file: () => readFileSync(join(home, 'config.json'), 'utf8'), make: (more: Partial<Ways> = {}) => deleter({ ...ways, ...more }) };
}
const chat = (id: number, project = 'shop', state: Chat['state'] = 'idle') => ({ id, project, state });

test('first it looks, then takes it out here, deletes it there, and tidies up last', async () => {
  const d = desk({ chats: [chat(1), chat(2, 'one'), chat(3)] });
  const away = [d.copy('worktrees', 'shop', 'task-5'), d.copy('set-aside', 'shop-2026-12-26', 'task-4')];
  // Names that begin alike, and one that ends like a day.
  const stay = [
    d.copy('worktrees', 'shop-2', 'task-6'),
    d.copy('worktrees', 'shop-2026-01-01', 'task-7'),
    d.copy('set-aside', 'shop-2-2026-12-26', 'task-6'),
    d.copy('set-aside', 'shop-2026-01-01-2026-12-26', 'task-7'),
  ];
  notePlace(d.home, 'shop', { path: '/gone/shop', github: 'someone/shop' });
  assert.deepEqual(await d.make().look('shop'), { tasks: 3, unfinished: 1, chats: 2, copies: true, problem: null });
  d.did.length = 0;
  assert.equal(await d.make().delete('shop', 3), 'shop is deleted from Plan desk.');
  assert.deepEqual(d.steps(), ['look', 'take out shop', 'look', 'delete shop 3', 'close 1', 'close 3', 'trash worktrees/shop', 'trash set-aside/shop-2026-12-26']);
  assert.deepEqual(Object.keys(loadConfig(d.home).repos), ['one', 'two']);
  assert.deepEqual([away.map(existsSync), stay.map(existsSync)], [[false, false], [true, true, true, true]]);
  assert.deepEqual([readPlaces(d.home), d.journal()], [{}, []]);
});

test('a project that is not on this Mac is deleted the same way', async () => {
  const d = desk();
  d.server.projects.set('web', 0);
  d.server.served = null;
  assert.deepEqual(await d.make().look('web'), { tasks: 0, unfinished: 0, chats: 0, copies: false, problem: null });
  await d.make().delete('web', 0);
  assert.deepEqual(d.steps(), ['look', 'delete web 0']);
});

test('what is in the way is said, and nothing is changed', async () => {
  const cases: [string, (d: ReturnType<typeof desk>) => Partial<Ways> | void, RegExp][] = [
    ['an old server', (d) => void (d.server.look = "Update Plan desk's server first."), /Update Plan desk's server first\.$/],
    ['another Mac', (d) => void (d.server.served = 'mac-mini'), /mac-mini works on shop too/],
    ['a chat at work', () => ({ chats: async () => [chat(1, 'shop', 'working')] as Chat[] }), /agent works in one of its chats/],
    ['a step at work', () => ({ running: () => 5 }), /agent works on task #5/],
  ];
  for (const [what, set, words] of cases) {
    const d = desk();
    const before = d.file();
    const it = d.make(set(d) ?? {});
    assert.match((await it.look('shop')).problem!, words, what);
    await assert.rejects(it.delete('shop', 3), words);
    assert.deepEqual([d.file(), d.steps(), d.journal()], [before, ['look'], []], what);
  }
  // A disk that was plugged in while the owner read the question.
  const back = desk();
  const path = tmp('shop');
  sh(path, 'init', '-q');
  saveConfig(back.home, { ...loadConfig(back.home), repos: { shop: { path } } });
  assert.equal((await back.make().look('shop')).problem, 'The folder of shop is on this Mac. Only a project whose folder is gone is deleted here.');
  await assert.rejects(back.make().delete('shop', 3), /is on this Mac/);
  assert.deepEqual(back.steps(), ['look']);
  const d = desk();
  await assert.rejects(d.make().delete('shop', 2), { message: 'shop has 3 tasks now, not 2. Look again before you delete it.' });
  assert.deepEqual(d.steps(), ['look']);
});

test('a delete that the server does not do puts everything back, in its old place', async () => {
  for (const set of [
    (d: ReturnType<typeof desk>) => void (d.server.remove = 'shop has 4 tasks now.'),
    (d: ReturnType<typeof desk>) => ({
      takeOut: async (name: string) => {
        await d.ways.takeOut(name);
        d.server.look = 'Plan desk could not be reached.';
      },
    }),
    // It never hears that this Mac let go.
    (d: ReturnType<typeof desk>) => ({ takeOut: async (name: string) => saveConfig(d.home, withoutRepo(loadConfig(d.home), name, null, 0)), waitMs: 50 }),
    // Another Mac took it up meanwhile.
    (d: ReturnType<typeof desk>) => ({
      takeOut: async (name: string) => {
        await d.ways.takeOut(name);
        d.server.served = 'mac-mini';
      },
    }),
  ]) {
    const d = desk({ chats: [chat(1)] });
    const copy = d.copy('worktrees', 'shop', 'task-5');
    const before = d.file();
    await assert.rejects(d.make(set(d) ?? {}).delete('shop', 3));
    assert.equal(d.file(), before);
    assert.deepEqual(d.journal(), []);
    assert.equal(existsSync(copy), true);
    assert.equal(d.did.some((x) => x.startsWith('close')), false);
  }
});

test('a take-out that is refused, and an answer that was lost on the way', async () => {
  const d = desk();
  const before = d.file();
  await assert.rejects(d.make({ takeOut: async () => Promise.reject(new Error('Task #5 is running.')) }).delete('shop', 3), /Task #5/);
  assert.deepEqual([d.file(), d.journal()], [before, []]);

  // The server did it, and nobody heard.
  await d.make({
    server: {
      look: d.ways.server.look,
      remove: async (name) => {
        d.server.projects.delete(name);
        throw new Error('Plan desk could not be reached.');
      },
    },
  }).delete('shop', 3);
  assert.deepEqual(Object.keys(loadConfig(d.home).repos), ['one', 'two']);
});

test('after a crash the next start puts it back, or finishes', async () => {
  // Between the two: out of the settings, and the server still has it.
  const d = desk({ chats: [chat(1)] });
  const before = d.file();
  const cut = d.make({ server: { look: d.ways.server.look, remove: () => new Promise(() => {}) } });
  void cut.delete('shop', 3);
  while (d.steps().at(-1) !== 'look' || d.steps().length < 3 || d.server.served) await new Promise((r) => setTimeout(r, 10));
  await new Promise((r) => setTimeout(r, 50));
  assert.notEqual(d.file(), before);
  assert.equal(d.journal().length, 1);
  // Without the server nothing is known, and nothing is done.
  d.server.look = 'Plan desk could not be reached.';
  await d.make().finish();
  assert.equal(d.journal().length, 1);
  d.server.look = null;
  await d.make().finish();
  assert.deepEqual([d.file(), d.journal()], [before, []]);

  // And once the server has deleted it.
  await d.ways.takeOut('shop');
  writeFileSync(join(d.home, 'deleting.json'), JSON.stringify([{ name: 'shop', at: 1, repo: SHOP, tasks: 3, step: 'server' }]));
  d.server.projects.delete('shop');
  const copy = d.copy('worktrees', 'shop', 'task-5');
  await d.make().finish();
  assert.deepEqual([existsSync(copy), d.journal(), Object.keys(loadConfig(d.home).repos)], [false, [], ['one', 'two']]);
  assert.ok(d.did.includes('close 1'));
});

test('what cannot be tidied up now is done at the next start', async () => {
  const d = desk({ chats: [chat(1)] });
  const copy = d.copy('worktrees', 'shop', 'task-5');
  const said = await d.make({ closeChat: async () => Promise.reject(new Error('The runner is not running.')) }).delete('shop', 3);
  assert.match(said, /^shop is deleted from Plan desk\. .*next time/);
  assert.equal(existsSync(copy), true, 'a chat may still be in it');
  assert.equal(d.journal()[0].step, 'clean');
  await d.make({ trash: async () => Promise.reject(new Error('no')) }).finish();
  assert.equal(d.journal().length, 1);
  await d.make().finish();
  assert.deepEqual([existsSync(copy), d.journal()], [false, []]);
  writeFileSync(join(d.home, 'deleting.json'), 'broken');
  await d.make().finish();
});

test('a project that is here again keeps what is its own now', async () => {
  const d = desk({ chats: [chat(1)] });
  const copy = d.copy('worktrees', 'shop', 'task-5');
  for (const step of ['clean', 'server']) {
    writeFileSync(join(d.home, 'deleting.json'), JSON.stringify([{ name: 'shop', at: 1, repo: { path: '/old' }, tasks: 3, step }]));
    await d.make().finish();
    assert.deepEqual([existsSync(copy), d.journal(), d.did, loadConfig(d.home).repos.shop.path], [true, [], [], '/gone/shop']);
  }
});

test('one that the server does not know is only tidied up here', async () => {
  const d = desk();
  d.server.projects.clear();
  d.server.served = null;
  await d.make().delete('shop', 0);
  assert.deepEqual(d.steps(), ['look', 'take out shop']);
});

test('copies in a folder that another project shares stay', async () => {
  // Both are `my_app` on the disk, and `Shop` and `shop` are one folder on a Mac.
  const others: ((d: ReturnType<typeof desk>) => Partial<Ways> | void)[] = [
    (d) => saveConfig(d.home, { ...loadConfig(d.home), repos: { MY_app: { path: '/other' } } }),
    (d) => notePlace(d.home, 'my_app', { path: '/other', github: null }),
    () => ({ chats: async () => [chat(1, 'my_app')] as Chat[] }),
  ];
  for (const other of others) {
    const d = desk();
    d.server.projects.set('my app', 0);
    d.server.served = null;
    const copies = [d.copy('worktrees', 'my_app', 'task-6'), d.copy('set-aside', 'my_app-2026-12-26', 'task-4')];
    const it = d.make(other(d) ?? {});
    assert.equal((await it.look('my app')).copies, false);
    await it.delete('my app', 0);
    assert.deepEqual(copies.map(existsSync), [true, true]);
  }
});

test('what the server answers, in words', async () => {
  const at = (status: number, body: unknown, type = 'application/json') =>
    planDesk({ server: () => 'https://desk.example', fetch: async (url, init) => (asked.push(`${init?.method ?? 'GET'} ${url}`), new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': type } })) });
  const asked: string[] = [];
  const found = { exists: true, tasks: 3, unfinished: 1, served_by: null };
  assert.deepEqual(await at(200, found).look('my shop'), found);
  await at(200, { deleted: 3 }).remove('my shop', 3);
  assert.deepEqual(asked, ['GET https://desk.example/api/projects/my%20shop/deletion', 'DELETE https://desk.example/api/projects/my%20shop?tasks=3']);
  await assert.rejects(at(404, '<h1>Cannot GET</h1>', 'text/html').look('shop'), { message: "Update Plan desk's server first." });
  await assert.rejects(at(401, { error: 'unauthorized', message: 'Sign in again.' }).look('shop'), { message: 'Sign in to Plan desk first.' });
  await assert.rejects(at(409, { error: 'invalid_state', message: 'shop has 4 tasks now.' }).remove('shop', 3), { message: 'shop has 4 tasks now.' });
  await assert.rejects(at(502, 'Bad gateway', 'text/plain').look('shop'), { message: 'Plan desk answered with an error (502). Try again in a moment.' });
  const off = planDesk({ server: () => 'https://desk.example', fetch: async () => Promise.reject(new TypeError('net::ERR_INTERNET_DISCONNECTED')) });
  await assert.rejects(off.look('shop'), { message: 'Plan desk could not be reached. Check the network, then try again.' });
});
