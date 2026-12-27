// The runner's config file: defaults, what a wrong file says, saving, and reloading while it runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkConfig, defaultConfig, expandHome, loadConfig, plandeskHome, runnerId, saveConfig, watchConfig, type RunnerConfig } from '../runner/config.ts';

const home = () => mkdtempSync(join(tmpdir(), 'plandesk-config-'));
const write = (dir: string, value: unknown) => writeFileSync(join(dir, 'config.json'), typeof value === 'string' ? value : JSON.stringify(value));

async function until(check: () => boolean, ms = 4000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 20));
  }
}

test('defaults when no file exists', () => {
  const c = loadConfig(home());
  assert.equal(c.server, 'http://127.0.0.1:4317');
  assert.equal(c.max_active_tasks, 2);
  assert.equal(c.default_profile, 'claude');
  assert.equal(c.paused, false);
  assert.equal(c.run_timeout_minutes, 120);
  assert.deepEqual(c.repos, {});
  assert.deepEqual(c.orchestrator, { model: 'opus', effort: 'high', review: true });
  assert.deepEqual(c.antigravity, { on: false, command: 'agy' });
  assert.deepEqual(c.drivers.claude, { command: 'claude', permission_mode: 'auto', mcp_server: 'pm', strict_mcp: false });
  assert.deepEqual(c.drivers.claude2, { command: 'claude', config_dir: '~/.claude-2', permission_mode: 'auto', mcp_server: 'pm', strict_mcp: false });
});

test('a file states only what differs from the defaults', () => {
  const dir = home();
  write(dir, { max_active_tasks: 3, repos: { alpha: { path: '/tmp/alpha' } }, drivers: { claude: { command: '/opt/claude' } } });
  const c = loadConfig(dir);
  assert.equal(c.max_active_tasks, 3);
  assert.equal(c.server, 'http://127.0.0.1:4317');
  assert.deepEqual(c.repos, { alpha: { path: '/tmp/alpha' } });
  // A driver named in the file takes the place of the default of that name; the other default stays.
  assert.deepEqual(c.drivers.claude, { command: '/opt/claude', permission_mode: 'auto', mcp_server: 'pm', strict_mcp: false });
  assert.equal(c.drivers.claude2.config_dir, '~/.claude-2');
});

test('a wrong field is named in the error', () => {
  const cases: [unknown, RegExp][] = [
    [{ max_active_tasks: 0 }, /max_active_tasks/],
    [{ max_active_tasks: 'two' }, /max_active_tasks/],
    [{ run_timeout_minutes: -5 }, /run_timeout_minutes/],
    [{ server: 'not a url' }, /server/],
    [{ paused: 'yes' }, /paused/],
    [{ repos: { alpha: {} } }, /repos\.alpha\.path/],
    [{ repos: { alpha: { path: '/x', deliver: 'email' } } }, /repos\.alpha\.deliver/],
    [{ drivers: { claude: { permission_mode: 'anything' } } }, /drivers\.claude\.permission_mode/],
    [{ default_profile: 'codex' }, /default_profile/],
    [{ default_profile: 'manual' }, /default_profile/],
    [{ orchestrator: { profile: 'codex' } }, /orchestrator\.profile must name one of the drivers \(claude, claude2\)/],
    [{ orchestrator: { model: 'gpt' } }, /orchestrator\.model must be one of: fable, opus/],
    [{ orchestrator: { review: 'yes' } }, /orchestrator\.review must be true or false/],
    [{ antigravity: { on: 1 } }, /antigravity\.on must be true or false/],
    [{ antigravity: { model: 'a b' } }, /antigravity\.model must be one of Antigravity's models/],
    [{ drivers: { antigravity: {} } }, /drivers\.antigravity cannot be a driver/],
    [{ default_profile: 'antigravity' }, /default_profile must name one of the drivers/],
    [{ orchestrator: { profile: 'antigravity' } }, /orchestrator\.profile must name one of the drivers/],
  ];
  for (const [value, pattern] of cases) {
    const dir = home();
    write(dir, value);
    assert.throws(() => loadConfig(dir), (e: Error) => pattern.test(e.message) && /config\.json/.test(e.message), JSON.stringify(value));
  }
  const dir = home();
  write(dir, '{ "server": ');
  assert.throws(() => loadConfig(dir), /config\.json is not valid JSON/);
});

test('save then load round-trips, and the file is replaced atomically', () => {
  const dir = home();
  const c = loadConfig(dir);
  c.paused = true;
  c.repos.alpha = { path: '/tmp/alpha', deliver: 'pr', test_command: 'npm test' };
  saveConfig(dir, c);
  assert.deepEqual(loadConfig(dir), c);
  // Written beside the file and renamed over it: nothing is left behind, and a reader never sees half a file.
  assert.deepEqual(readdirSync(dir), ['config.json']);
  const before = statSync(join(dir, 'config.json')).ino;
  saveConfig(dir, { ...c, paused: false });
  assert.notEqual(statSync(join(dir, 'config.json')).ino, before, 'a new file took its place');
  assert.equal(readFileSync(join(dir, 'config.json'), 'utf8').endsWith('\n'), true);
});

test('keys the runner does not know survive a load and a save', () => {
  const dir = home();
  write(dir, { paused: true, menu_bar: { start_at_login: true } });
  saveConfig(dir, loadConfig(dir));
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')).menu_bar, { start_at_login: true });
});

test('watching: a broken file keeps the last good config and reports what is wrong', async () => {
  const dir = home();
  write(dir, { max_active_tasks: 1 });
  let good: RunnerConfig = loadConfig(dir);
  const bad: string[] = [];
  let goods = 0;
  const stop = watchConfig(
    dir,
    (c) => {
      good = c;
      goods++;
    },
    (message) => bad.push(message),
  );
  try {
    // Half a file, as when another program is still writing it.
    write(dir, '{ "max_active_tasks": 4, "pau');
    await until(() => bad.length > 0);
    assert.match(bad[0], /not valid JSON/);
    assert.equal(good.max_active_tasks, 1, 'the last good config is still the one in use');

    write(dir, { max_active_tasks: 0 });
    await until(() => bad.some((m) => /max_active_tasks/.test(m)));
    assert.equal(good.max_active_tasks, 1);

    saveConfig(dir, { ...good, max_active_tasks: 4 });
    await until(() => good.max_active_tasks === 4);
    assert.ok(goods >= 1);
  } finally {
    stop();
  }
  // After stop, nothing more is reported.
  const seen = goods;
  saveConfig(dir, { ...good, max_active_tasks: 5 });
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(goods, seen);
});

test('watching: a change made between loading the file and watching it is not lost', async () => {
  const dir = home();
  write(dir, { max_active_tasks: 1 });
  const loaded = loadConfig(dir);
  // The menu bar app saves just as the runner starts.
  write(dir, { max_active_tasks: 3 });
  let good = loaded;
  let calls = 0;
  const stop = watchConfig(dir, (c) => ((good = c), calls++), () => calls++, loaded);
  try {
    await until(() => good.max_active_tasks === 3);
  } finally {
    stop();
  }

  // A file that still says what was loaded is no news.
  const same = home();
  write(same, { max_active_tasks: 2 });
  let news = 0;
  const stopSame = watchConfig(same, () => news++, () => news++, loadConfig(same));
  await new Promise((r) => setTimeout(r, 1300));
  stopSame();
  assert.equal(news, 0);
});

test('bypassPermissions is accepted only when written by hand, never a default', () => {
  const defaults = loadConfig(home());
  for (const d of Object.values(defaults.drivers)) assert.equal(d.permission_mode, 'auto');
  const dir = home();
  write(dir, { drivers: { claude: { permission_mode: 'bypassPermissions' }, extra: { command: 'claude' } } });
  const c = loadConfig(dir);
  assert.equal(c.drivers.claude.permission_mode, 'bypassPermissions');
  assert.equal(c.drivers.extra.permission_mode, 'auto', 'a driver that says nothing gets auto');
  assert.equal(c.drivers.claude2.permission_mode, 'auto');
});

test('the home folder and ~', () => {
  const was = process.env.PLANDESK_HOME;
  try {
    delete process.env.PLANDESK_HOME;
    assert.equal(plandeskHome(), join(homedir(), '.plandesk'));
    process.env.PLANDESK_HOME = '/tmp/elsewhere';
    assert.equal(plandeskHome(), '/tmp/elsewhere');
  } finally {
    if (was === undefined) delete process.env.PLANDESK_HOME;
    else process.env.PLANDESK_HOME = was;
  }
  assert.equal(expandHome('~/.claude-2'), join(homedir(), '.claude-2'));
  assert.equal(expandHome('~'), homedir());
  assert.equal(expandHome('/abs/path'), '/abs/path');
  assert.equal(expandHome('~other/x'), '~other/x');
});

test("the runner's id is made once and kept", () => {
  const dir = home();
  const id = runnerId(dir);
  assert.match(id, /^runner-[0-9a-f]{12}$/);
  assert.equal(runnerId(dir), id, 'the same at every start');
  assert.notEqual(runnerId(home()), id, 'another folder is another runner');
  // A file somebody emptied or broke gets a new id, not a crash.
  writeFileSync(join(dir, 'runner-id'), 'not an id!\n');
  const again = runnerId(dir);
  assert.match(again, /^runner-[0-9a-f]{12}$/);
  assert.equal(readFileSync(join(dir, 'runner-id'), 'utf8').trim(), again);
});

test('the defaults are what a folder with no file gives', () => {
  assert.deepEqual(defaultConfig(), loadConfig(home()));
});

test('an object is checked with the same rules, and the sentence has no file in front', () => {
  assert.equal(checkConfig({}).drivers.claude2.config_dir, '~/.claude-2');
  assert.throws(() => checkConfig({ max_active_tasks: 'many' }), { message: 'max_active_tasks must be a whole number from 1 to 64.' });
  assert.throws(() => checkConfig({ drivers: { manual: {} } }), { message: /^drivers\.manual cannot be a driver/ });
  assert.throws(() => checkConfig([]), /must be one JSON object/);
});

test('an account may list the tool servers its runs load', () => {
  const dir = home();
  write(dir, { drivers: { claude: { mcp_servers: ['playwright', 'plugin:context7:context7'] }, claude2: { mcp_servers: [] } } });
  const config = loadConfig(dir);
  assert.deepEqual(config.drivers.claude.mcp_servers, ['playwright', 'plugin:context7:context7']);
  assert.deepEqual(config.drivers.claude2.mcp_servers, []);
  // Left out: every server the account has, as before.
  assert.equal(loadConfig(home()).drivers.claude.mcp_servers, undefined);
  for (const wrong of ['playwright', [''], ['x'.repeat(101)], Array.from({ length: 51 }, (_, i) => `s${i}`)]) {
    const bad = home();
    write(bad, { drivers: { claude: { mcp_servers: wrong } } });
    assert.throws(() => loadConfig(bad), /drivers\.claude\.mcp_servers/, JSON.stringify(wrong).slice(0, 40));
  }
});

test('a repository may say how a new copy is set up, how its app is started, and which ignored files a copy gets', () => {
  const repo = (more: object) => checkConfig({ repos: { shop: { path: '/code/shop', ...more } } }).repos.shop;
  const full = { setup_command: 'npm ci', dev_command: 'npm run dev', copy_files: ['.env', 'config/local.json'] };
  assert.deepEqual(repo(full), { path: '/code/shop', ...full });
  assert.deepEqual(repo({}), { path: '/code/shop' }, 'none of them unless asked for');
  // Only files of the repository itself: a copy must not become a way to hand an agent something else.
  for (const wrong of ['../other/.env', '/etc/passwd', 'a/../../b', '~/x', '.', '.git/config', '']) {
    assert.throws(() => repo({ copy_files: [wrong] }), /copy_files.*(inside the repository|must)/, JSON.stringify(wrong));
  }
  assert.throws(() => repo({ copy_files: Array.from({ length: 51 }, (_, i) => `f${i}`) }), /50/);
});

test("the address of a project's page is one on this Mac", () => {
  const repo = (dev_address: unknown) => checkConfig({ repos: { shop: { path: '/code/shop', dev_address } } }).repos.shop.dev_address;
  for (const good of ['http://localhost:4200', 'http://127.0.0.1:8079/', 'https://shop.localhost:3000/en?x=1', 'http://[::1]:5173']) assert.equal(repo(good), good);
  for (const wrong of ['https://example.com', 'http://localhost.example.com', 'http://localhost@example.com', 'http://127.example.com', 'localhost:4200', 'file:///etc/hosts', 'http://', '', 4200]) {
    assert.throws(() => repo(wrong), /repos\.shop\.dev_address must be the address of a page on this Mac, like http:\/\/localhost:3000\./, JSON.stringify(wrong));
  }
});
