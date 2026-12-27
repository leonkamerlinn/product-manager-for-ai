// What a change to the runner's settings may touch: one key or a patch, laid onto the config in use.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultConfig, type RunnerConfig } from '../runner/config.ts';
import { change, patchFor, withoutRepo, type Change } from '../runner/settings.ts';
import type { RunnerStatus } from '../runner/status.ts';

const FILE = '/Users/me/.plandesk/config.json';
const base = (): RunnerConfig => ({ ...defaultConfig(), repos: { shop: { path: '/code/shop', test_command: 'npm test' }, 'my.shop': { path: '/code/my.shop', deliver: 'branch' } } });
const set = (key: string, value: string | null, config = base()) => change(config, patchFor(key, value), FILE);
const keys = (r: { changed: Change[] }) => r.changed.map((c) => c.key);
const bypassed = () => {
  const c = base();
  c.drivers.claude.permission_mode = 'bypassPermissions';
  return c;
};
/** A third account, as somebody wrote it in the file by hand. */
const withWork = () => {
  const c = base();
  c.drivers.work = { command: 'claude', config_dir: '~/.claude-work', permission_mode: 'plan', mcp_server: 'pm', strict_mcp: false };
  return c;
};
const status = (project: string, updated_at: string) => ({ version: 1, updated_at, running: [{ task_id: 12, project }] }) as unknown as RunnerStatus;
const NOW = Date.parse('2026-12-12T10:00:00Z');

test('one key: a number, a boolean and text are read by the kind of the setting', () => {
  const four = set('max_active_tasks', '4');
  assert.equal(four.config.max_active_tasks, 4);
  assert.deepEqual(four.changed, [{ key: 'max_active_tasks', value: 4 }]);
  assert.equal(set('paused', 'true').config.paused, true);
  assert.equal(set('drivers.claude2.strict_mcp', 'true').config.drivers.claude2.strict_mcp, true);
  // A command may be any text, also one that reads like a number or a switch.
  assert.equal(set('repos.shop.test_command', 'true').config.repos.shop.test_command, 'true');
  assert.equal(set('default_profile', 'claude2').config.default_profile, 'claude2');
});

test('a name with a dot is everything between the group and the field', () => {
  const out = set('repos.my.shop.test_command', 'make check');
  assert.equal(out.config.repos['my.shop'].test_command, 'make check');
  assert.deepEqual(out.config.repos.shop, base().repos.shop);
  assert.deepEqual(keys(out), ['repos.my.shop.test_command']);
});

test('back to the default', () => {
  assert.equal(set('max_active_tasks', null, { ...base(), max_active_tasks: 7 }).config.max_active_tasks, 2);

  // A value that has no default is taken out.
  const none = set('repos.shop.test_command', null);
  assert.equal('test_command' in none.config.repos.shop, false);
  assert.deepEqual(none.changed, [{ key: 'repos.shop.test_command', value: undefined }]);
  assert.equal('deliver' in set('repos.my.shop.deliver', null).config.repos['my.shop'], false);

  // A ready account gets its own value back, not the one every account starts with.
  const moved = base();
  moved.drivers.claude2.config_dir = '/elsewhere';
  assert.equal(set('drivers.claude2.config_dir', null, moved).config.drivers.claude2.config_dir, '~/.claude-2');

  // A third account has no folder of its own to go back to; its other fields get the defaults.
  assert.equal('config_dir' in set('drivers.work.config_dir', null, withWork()).config.drivers.work, false);
  assert.equal(set('drivers.work.permission_mode', null, withWork()).config.drivers.work.permission_mode, 'auto');
});

test('a change is laid onto the loaded config: an account keeps what the patch does not name', () => {
  const out = change(defaultConfig(), { drivers: { claude2: { permission_mode: 'plan' } } }, FILE);
  assert.deepEqual(out.config.drivers.claude2, { command: 'claude', config_dir: '~/.claude-2', permission_mode: 'plan', mcp_server: 'pm', strict_mcp: false });
});

test('several settings in one patch, in the order given', () => {
  const out = change(base(), { server: 'https://desk.example/', repos: { shop: { deliver: 'pr', test_command: null } } }, FILE);
  assert.equal(out.config.server, 'https://desk.example');
  assert.equal(out.config.repos.shop.deliver, 'pr');
  assert.deepEqual(keys(out), ['server', 'repos.shop.deliver', 'repos.shop.test_command']);
});

test('the settings of the Senior Orchestrator, one by one, and back to their defaults', () => {
  const out = change(base(), { orchestrator: { profile: 'claude2', review: false } }, FILE);
  assert.deepEqual(out.config.orchestrator, { profile: 'claude2', model: 'opus', effort: 'high', review: false });
  assert.deepEqual(keys(out), ['orchestrator.profile', 'orchestrator.review']);
  assert.equal(set('orchestrator.effort', 'xhigh').config.orchestrator.effort, 'xhigh');
  assert.equal(set('orchestrator.review', 'false').config.orchestrator.review, false);
  assert.deepEqual(set('orchestrator.profile', null, out.config).config.orchestrator, { model: 'opus', effort: 'high', review: false });
  assert.throws(() => set('orchestrator.model', 'gpt'), /orchestrator\.model must be one of/);
  assert.throws(() => set('orchestrator.name', 'x'), /^Error: orchestrator\.name is not a setting/);
  assert.throws(() => change(base(), { orchestrator: { name: 'x' } }, FILE), /^Error: orchestrator\.name is not a setting/);
  assert.throws(() => change(base(), { orchestrator: null }, FILE), /is not a setting/);
});

test('Antigravity: its own switch, command and model', () => {
  const on = set('antigravity.on', 'true');
  assert.deepEqual(on.config.antigravity, { on: true, command: 'agy' });
  assert.deepEqual(keys(on), ['antigravity.on']);
  const model = set('antigravity.model', 'gemini-4-carbon-high', on.config);
  assert.deepEqual(model.config.antigravity, { on: true, command: 'agy', model: 'gemini-4-carbon-high' });
  assert.deepEqual(set('antigravity.model', null, model.config).config.antigravity, { on: true, command: 'agy' });
  assert.throws(() => set('antigravity.on', 'maybe'), /antigravity\.on must be true or false/);
  assert.throws(() => set('antigravity.name', 'x'), /^Error: antigravity\.name is not a setting/);
  assert.throws(() => change(base(), { antigravity: null }, FILE), /is not a setting/);
});

test('what already is so is not a change', () => {
  assert.deepEqual(set('max_active_tasks', '2').changed, []);
  assert.deepEqual(set('server', ' http://127.0.0.1:4317/ ').changed, []);
  assert.deepEqual(change(base(), {}, FILE).changed, []);
});

test('a key that is not a setting is refused, with the settings there are', () => {
  const attempts: [string, () => unknown][] = [
    ['max_tasks', () => set('max_tasks', '3')],
    ['repos.shop', () => set('repos.shop', 'x')],
    ['drivers.claude.model', () => set('drivers.claude.model', 'opus')],
    ['repos.shop.branch', () => set('repos.shop.branch', 'x')],
    ['repos.shop.branch', () => change(base(), { repos: { shop: { branch: 'x' } } }, FILE)],
  ];
  for (const [key, attempt] of attempts) {
    assert.throws(attempt, (e: Error) => {
      assert.match(e.message, /is not a setting\. The settings are: server, max_active_tasks, default_profile, paused, run_timeout_minutes, drivers\.<name>\.<field>/);
      assert.ok(e.message.startsWith(`${key} `), e.message);
      return true;
    });
  }
});

test('an unknown account or repository is refused, with the names there are', () => {
  assert.throws(() => set('drivers.cluade2.permission_mode', 'plan'), /No account named "cluade2" is in the config\. There are: claude, claude2\./);
  assert.throws(() => set('repos.shp.deliver', 'pr'), /No repository named "shp" is in the config\. There are: shop, my\.shop\./);
  assert.throws(() => set('repos.shp.deliver', 'pr', defaultConfig()), /No repository named "shp" is in the config\. There are none/);
});

test('set makes no account and no repository, and takes none out', () => {
  for (const patch of [{ repos: { shop: null } }, { repos: null }, { drivers: null }, { drivers: { claude2: null } }, { repos: { shop: 'x' } }, { drivers: [] }]) {
    assert.throws(() => change(base(), patch, FILE), /set takes no account and no repository out, and makes none/, JSON.stringify(patch));
  }
  assert.throws(() => set('repos.shop.path', '/elsewhere'), /repos\.shop\.path is not changed by set: remove the repository and add it again/);
});

test('bypassPermissions is not chosen by set; an account that has it keeps it, and set can take it away', () => {
  assert.throws(
    () => set('drivers.claude.permission_mode', 'bypassPermissions'),
    (e: Error) => /bypassPermissions is chosen only by hand/.test(e.message) && e.message.includes(FILE),
  );
  // One account that has it does not let another one in.
  assert.throws(() => change(bypassed(), { drivers: { claude2: { permission_mode: 'bypassPermissions' } } }, FILE), /bypassPermissions is chosen only by hand/);

  assert.equal(set('max_active_tasks', '3', bypassed()).config.drivers.claude.permission_mode, 'bypassPermissions');
  assert.deepEqual(keys(change(bypassed(), { drivers: { claude: { permission_mode: 'bypassPermissions', strict_mcp: true } } }, FILE)), ['drivers.claude.strict_mcp']);
  assert.equal(set('drivers.claude.permission_mode', 'auto', bypassed()).config.drivers.claude.permission_mode, 'auto');
});

test('a wrong value is refused with the sentence that names the key', () => {
  // The whole sentence, with no file in front.
  assert.throws(() => set('run_timeout_minutes', '0'), { message: 'run_timeout_minutes must be a whole number of minutes from 1 to 1440.' });
  assert.throws(() => set('max_active_tasks', 'many'), /max_active_tasks must be a whole number from 1 to 64\./);
  assert.throws(() => set('server', 'desk.example'), /server must be the address of Plan desk, starting with http:\/\/ or https:\/\//);
  assert.throws(() => set('default_profile', 'claude3'), /default_profile must name one of the drivers \(claude, claude2\)/);
  assert.throws(() => set('repos.shop.deliver', 'merge'), /repos\.shop\.deliver must be pr or branch\./);
  assert.throws(() => set('paused', 'yes'), /paused must be true or false\./);
  assert.throws(() => set('repos.shop.test_command', '   '), /repos\.shop\.test_command must be a command, or left out\./);
  for (const patch of ['paused', [], null]) assert.throws(() => change(base(), patch, FILE), /A change is one JSON object of settings/);
});

test('the config given is not changed, and keys the runner does not know stay', () => {
  const c = { ...base(), note: 'mine' } as RunnerConfig;
  const before = structuredClone(c);
  const out = set('paused', 'true', c);
  assert.deepEqual(c, before);
  assert.equal((out.config as RunnerConfig & { note?: string }).note, 'mine');
  assert.equal(out.config.paused, true);
});

test('a repository is taken out, but not one a step runs in', () => {
  const given = base();
  assert.deepEqual(Object.keys(withoutRepo(given, 'shop', null, NOW).repos), ['my.shop']);
  assert.deepEqual(given, base());

  assert.throws(() => withoutRepo(base(), 'shp', null, NOW), /No repository named "shp" is in the config\. There are: shop, my\.shop\./);
  assert.throws(
    () => withoutRepo(base(), 'shop', status('shop', '2026-12-12T09:59:50Z'), NOW),
    /Task #12 of "shop" is running a step now\. Remove the repository when the step is over/,
  );
  // A status file nobody writes any more is of a runner that is gone: what it lists does not run.
  assert.equal('shop' in withoutRepo(base(), 'shop', status('shop', '2026-12-12T09:58:00Z'), NOW).repos, false);
  // And a step of another project is not in the way.
  assert.equal('shop' in withoutRepo(base(), 'shop', status('my.shop', '2026-12-12T09:59:50Z'), NOW).repos, false);
});

test('the tool servers of an account: a list from the command line, empty for Plan desk only, back to every server', () => {
  assert.deepEqual(patchFor('drivers.claude.mcp_servers', 'playwright, cloudflare'), { drivers: { claude: { mcp_servers: ['playwright', 'cloudflare'] } } });
  assert.deepEqual(patchFor('drivers.claude.mcp_servers', ''), { drivers: { claude: { mcp_servers: [] } } });
  const listed = set('drivers.claude.mcp_servers', 'playwright');
  assert.deepEqual(listed.config.drivers.claude.mcp_servers, ['playwright']);
  assert.deepEqual(keys(listed), ['drivers.claude.mcp_servers']);
  const back = change(listed.config, { drivers: { claude: { mcp_servers: null } } }, FILE);
  assert.equal('mcp_servers' in back.config.drivers.claude, false);
  assert.deepEqual(keys(back), ['drivers.claude.mcp_servers']);
});

test('how a new copy is set up, from the command line and back', () => {
  assert.equal(set('repos.shop.setup_command', 'npm ci').config.repos.shop.setup_command, 'npm ci');
  assert.equal(set('repos.my.shop.dev_command', 'npm run dev').config.repos['my.shop'].dev_command, 'npm run dev');
  const listed = set('repos.shop.copy_files', '.env, config/local.json');
  assert.deepEqual(listed.config.repos.shop.copy_files, ['.env', 'config/local.json']);
  assert.equal('copy_files' in set('repos.shop.copy_files', null, listed.config).config.repos.shop, false);
  assert.throws(() => set('repos.shop.copy_files', '../secrets'), /inside the repository/);
});

test('where the page of a project is can be set and taken out', () => {
  const set1 = set('repos.shop.dev_address', 'http://localhost:4200');
  assert.equal(set1.config.repos.shop.dev_address, 'http://localhost:4200');
  assert.equal('dev_address' in set('repos.shop.dev_address', null, set1.config).config.repos.shop, false);
  assert.throws(() => set('repos.shop.dev_address', 'https://example.com'), /a page on this Mac/);
});
