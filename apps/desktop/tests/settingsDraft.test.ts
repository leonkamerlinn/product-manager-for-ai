// What Settings sends: only what was changed, and "back to the usual" as null.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { patchOf } from '../src/renderer/settingsDraft.ts';

const config = {
  server: 'https://desk.example',
  max_active_tasks: 3,
  drivers: { claude2: { permission_mode: 'auto', mcp_servers: ['a'] }, claude: { permission_mode: 'auto' } },
  repos: { 'my.shop': { path: '/r/shop', test_command: 'npm test' } },
};

test('nothing changed, nothing sent', () => {
  assert.equal(patchOf(config, structuredClone(config)), null);
});

test('one patch with every change; what was emptied goes back to the usual', () => {
  const next = structuredClone(config) as any;
  next.max_active_tasks = 4;
  delete next.drivers.claude2.mcp_servers;
  next.drivers.claude.mcp_servers = [];
  next.repos['my.shop'].test_command = undefined;
  next.repos['my.shop'].dev_command = 'npm run dev';
  assert.deepEqual(patchOf(config, next), {
    max_active_tasks: 4,
    drivers: { claude2: { mcp_servers: null }, claude: { mcp_servers: [] } },
    repos: { 'my.shop': { test_command: null, dev_command: 'npm run dev' } },
  });
});

test('a repository added or removed meanwhile is not a change of a setting', () => {
  const next = structuredClone(config) as any;
  delete next.repos['my.shop'];
  next.server = 'https://other.example';
  assert.deepEqual(patchOf(config, next), { server: 'https://other.example' });
});

test('Antigravity: only what was changed of it', () => {
  const was = { ...config, antigravity: { on: false, command: 'agy' } };
  const next = structuredClone(was) as any;
  next.antigravity.on = true;
  next.antigravity.model = 'gemini-4-neon-low';
  assert.deepEqual(patchOf(was, next), { antigravity: { on: true, model: 'gemini-4-neon-low' } });
});

test('the Senior Orchestrator: one field at a time, and the account back to the usual one', () => {
  const was = { ...config, orchestrator: { profile: 'claude2', model: 'opus', effort: 'high', review: true } };
  const next = structuredClone(was) as any;
  next.orchestrator.review = false;
  next.orchestrator.profile = undefined;
  assert.deepEqual(patchOf(was, next), { orchestrator: { profile: null, review: false } });
  assert.equal(patchOf(was, structuredClone(was)), null);
});
