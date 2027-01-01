// Whether each account's agents reach the owner's tasks: asked of its CLI without a message, and
// known before the owner starts a chat.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultConfig, type DriverConfig, type RunnerConfig } from '../runner/config.ts';
import { askDesk, createDesks, type DeskState } from '../runner/desks.ts';
import { tmp } from './support/git.ts';
import { alive, fakeClaudeCommand, until } from './support/runner.ts';

function account(o: { servers?: object; fake?: object; driver?: Partial<DriverConfig> } = {}) {
  const dir = tmp('fake');
  if (o.servers) writeFileSync(join(dir, 'servers.json'), JSON.stringify(o.servers));
  const driver: DriverConfig = { ...defaultConfig().drivers.claude, command: fakeClaudeCommand(dir, 'fake-chat.ts'), ...o.driver };
  const looks = (): { args: string[]; pid: number; configDir: string | null }[] => (existsSync(join(dir, 'looks.jsonl')) ? readFileSync(join(dir, 'looks.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  const ask = (ms = 5000) => askDesk('claude', driver, { serverUrl: 'https://desk.example/', cwd: dir, env: { FAKE_CHAT: JSON.stringify({ dir, ...o.fake }) }, ms, everyMs: 20 });
  return { dir, driver, looks, ask };
}

test('an account says how it is with Plan desk, and its process ends', async () => {
  for (const [servers, want] of [
    [{ pm: 'connected' }, 'connected'],
    [{ pm: 'needs-auth' }, 'signed-out'],
    [{ other: 'connected' }, 'missing'],
    [{ pm: 'failed' }, 'failed'],
    [[{ pm: 'pending' }, { pm: 'pending' }, { pm: 'connected' }], 'connected'],
  ] as const) {
    const a = account({ servers });
    assert.equal(await a.ask(), want, JSON.stringify(servers));
    const [{ pid }] = a.looks();
    await until(() => !alive(pid), 'its process to end');
  }
  assert.equal(await account({ servers: { pm: 'pending' } }).ask(700), 'failed', 'it never came to an end');
});

test('a CLI that cannot say it leaves it unknown', async () => {
  assert.equal(await account({ fake: { old: true } }).ask(), null);
  assert.equal(await account({ driver: { command: '/nowhere/claude' } }).ask(), null);
});

test("the look starts Plan desk's server only, runs none of the owner's hooks and keeps no session", async () => {
  const a = account({ driver: { config_dir: '/somewhere/two' } });
  await a.ask();
  const [look] = a.looks();
  const value = (args: string[], name: string) => args[args.indexOf(name) + 1];
  assert.deepEqual(JSON.parse(value(look.args, '--settings')), { disableAllHooks: true, allowedMcpServers: [{ serverName: 'pm' }] });
  assert.ok(look.args.includes('--no-session-persistence'));
  assert.equal(look.configDir, '/somewhere/two');
  assert.ok(!look.args.includes('--mcp-config'));

  const strict = account({ driver: { strict_mcp: true } });
  await strict.ask();
  assert.deepEqual(JSON.parse(value(strict.looks()[0].args, '--mcp-config')), { mcpServers: { pm: { type: 'http', url: 'https://desk.example/mcp' } } });
});

function desks(t: TestContext, said: Record<string, DeskState | null>) {
  const config: RunnerConfig = { ...defaultConfig(), drivers: { one: defaultConfig().drivers.claude, two: defaultConfig().drivers.claude } };
  const asked: string[] = [];
  let time = 0;
  let changes = 0;
  let held: Promise<void> | null = null;
  const d = createDesks({
    home: tmp('home'),
    config: () => config,
    onChange: () => void changes++,
    now: () => time,
    ask: async (name) => {
      asked.push(name);
      const answer = said[name];
      await held;
      return answer;
    },
  });
  t.after(() => d.stop());
  return {
    d,
    config,
    said,
    changes: () => changes,
    /** Who was asked since. */
    asked: () => asked.splice(0).sort(),
    later: (minutes: number) => ((time += minutes * 60_000), d.look()),
    hold() {
      let go!: () => void;
      held = new Promise((r) => (go = r));
      return () => ((held = null), go());
    },
  };
}

test('one that is not connected is asked again each minute, one that is every five', async (t) => {
  const w = desks(t, { one: 'connected', two: 'signed-out' });
  await w.later(0);
  assert.deepEqual([w.asked(), w.d.of('one'), w.d.of('two')], [['one', 'two'], 'connected', 'signed-out']);
  assert.equal(w.changes(), 2);

  await w.later(1);
  assert.deepEqual(w.asked(), ['two']);
  assert.equal(w.changes(), 2, 'nothing is new');
  w.said.two = 'connected';
  await w.later(1);
  assert.deepEqual([w.asked(), w.d.of('two'), w.changes()], [['two'], 'connected', 3], 'signed in meanwhile');

  await w.later(1);
  assert.deepEqual(w.asked(), []);
  await w.later(2);
  assert.deepEqual(w.asked(), ['one'], 'five minutes after it was asked');
});

test('what a chat finds counts at once, also against a look that began before it', async (t) => {
  const w = desks(t, { one: 'signed-out', two: null });
  const go = w.hold();
  const looking = w.later(0);
  w.d.told('one', 'connected');
  assert.equal(w.d.of('one'), 'connected');
  go();
  await looking;
  assert.equal(w.d.of('one'), 'connected');
  assert.equal(w.d.of('two'), undefined, 'it cannot say');
});

test('an account with other settings is asked again, and what was known of it is not said of it', async (t) => {
  const w = desks(t, { one: 'connected', two: 'connected' });
  await w.later(0);
  w.asked();
  w.config.drivers = { one: { ...w.config.drivers.one, config_dir: '/another' } };
  assert.deepEqual([w.d.of('one'), w.d.of('two')], [undefined, undefined]);
  w.said.one = 'signed-out';
  await w.later(0);
  assert.deepEqual([w.asked(), w.d.of('one')], [['one'], 'signed-out']);
});
