import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { workPrompt } from '../server/mcp.ts';

const root = new URL('../', import.meta.url);
const readJson = (path: string) => JSON.parse(readFileSync(new URL(path, root), 'utf8'));

test('the repo is a plugin marketplace that offers the pm plugin', () => {
  const market = readJson('.claude-plugin/marketplace.json');
  const entry = market.plugins.find((p: { name: string }) => p.name === 'pm');
  assert.ok(entry, 'marketplace lists a plugin named pm');
  assert.equal(entry.source, './plugin');
  assert.equal(readJson('plugin/.claude-plugin/plugin.json').name, 'pm', 'the plugin name gives the /pm: prefix');
});

test('/pm:work from the plugin says exactly what the MCP work prompt says', () => {
  const file = readFileSync(new URL('plugin/commands/work.md', root), 'utf8');
  const body = file.replace(/^---\n[\s\S]*?\n---\n\n/, '');
  assert.notEqual(body, file, 'work.md starts with frontmatter');
  assert.equal(body, `${workPrompt()}\n`, 'plugin/commands/work.md must match workPrompt() in server/mcp.ts');
});

test('the work prompt does not assume the MCP server is named pm', () => {
  assert.doesNotMatch(workPrompt(), /MCP server "pm"/);
});
