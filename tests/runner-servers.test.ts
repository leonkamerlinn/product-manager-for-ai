// Which tool servers a run may load, and the names the runner has seen per account: what the
// settings window offers to choose from.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultConfig } from '../runner/config.ts';
import { allowedServersOf, runSettings } from '../runner/runSettings.ts';
import { noteServers, serversSeen } from '../runner/servers.ts';
import { tmp } from './support/git.ts';

test('allowedServersOf: every server when the account lists none; Plan desk always among a list', () => {
  const claude = defaultConfig().drivers.claude;
  assert.equal(allowedServersOf(claude), null);
  assert.deepEqual(allowedServersOf({ ...claude, mcp_servers: [] }), ['pm']);
  assert.deepEqual(allowedServersOf({ ...claude, mcp_servers: ['playwright', 'pm'] }), ['pm', 'playwright']);
  assert.deepEqual(allowedServersOf({ ...claude, mcp_server: 'desk', mcp_servers: ['playwright'] }), ['desk', 'playwright']);
});

test("a run's settings name the allowed servers when there is a list", () => {
  const gate = { home: '/h', repo: '/r', worktree: '/w', branch: 'pm/1', base: 'origin/main', deliver: 'pr' as const, handsIn: 'agent' as const, marker: '/m', test: null };
  const listed = JSON.parse(runSettings({ gate, allowedServers: ['pm', 'playwright'] })) as { allowedMcpServers?: unknown };
  assert.deepEqual(listed.allowedMcpServers, [{ serverName: 'pm' }, { serverName: 'playwright' }]);
  assert.equal('allowedMcpServers' in JSON.parse(runSettings({ gate, allowedServers: null })), false);
});

test('the names seen are kept per account, every one, sorted; a broken file reads as none', () => {
  const home = tmp('home');
  assert.deepEqual(serversSeen(home), {});
  noteServers(home, 'claude2', ['pm', 'playwright', 'tradingview']);
  // A run limited to a list reports only what it loaded: the others stay.
  noteServers(home, 'claude2', ['pm', 'playwright']);
  noteServers(home, 'claude', ['pm']);
  assert.deepEqual(serversSeen(home), { claude: ['pm'], claude2: ['playwright', 'pm', 'tradingview'] });
  writeFileSync(join(home, 'servers.json'), '{ not json');
  assert.deepEqual(serversSeen(home), {});
  noteServers(home, 'claude', ['cloudflare']);
  assert.deepEqual(serversSeen(home), { claude: ['cloudflare'] });
});
