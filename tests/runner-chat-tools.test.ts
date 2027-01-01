// The chat's own tool server: one tool, which shows the owner a card and changes nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { entriesOf } from '../runner/feed.ts';
import { chatTools, suggestionOf, SUGGEST } from '../runner/chat/suggest.ts';

test('the program a chat starts has one tool, and its answer claims nothing', async (t) => {
  const { command, args } = chatTools();
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StdioClientTransport({ command, args }));
  t.after(() => client.close());
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((x) => `mcp__plandesk-chat__${x.name}`), [SUGGEST]);
  const said = async (input: Record<string, unknown>) => {
    const answer = await client.callTool({ name: 'suggest_done', arguments: input });
    return { wrong: answer.isError === true, text: (answer.content as { text: string }[])[0].text };
  };
  const good = await said({ tasks: [{ id: 26, why: 'It is merged.' }] });
  assert.equal(good.wrong, false);
  assert.match(good.text, /Nothing is marked done yet/);
  for (const bad of [{ tasks: [] }, { tasks: [{ id: 0, why: 'x' }] }, { tasks: [{ id: 26, why: ' ' }] }]) assert.equal((await said(bad)).wrong, true, JSON.stringify(bad));
});

test('what it was called with, as the card shows it: each task once; anything else is no card', () => {
  assert.deepEqual(suggestionOf(SUGGEST, { tasks: [{ id: 26, why: ' Merged. ' }, { id: 22, why: 'Cleaned.' }, { id: 26, why: 'Again.' }] }), [{ id: 26, why: 'Merged.' }, { id: 22, why: 'Cleaned.' }]);
  assert.equal(suggestionOf('mcp__pm__suggest_done', { tasks: [{ id: 26, why: 'x' }] }), null, "another server's tool");
  for (const bad of [{}, { tasks: [] }, { tasks: [{ id: '26', why: 'x' }] }, { tasks: 'all' }]) assert.equal(suggestionOf(SUGGEST, bad), null, JSON.stringify(bad));
});

test('the feed has it as an entry of its own, also when a reason names a file that holds secrets', () => {
  const call = (input: object) => entriesOf({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: SUGGEST, input }] } }, { tools: new Map() });
  assert.deepEqual(call({ tasks: [{ id: 26, why: 'The key is out of .env now.' }] }), [{ kind: 'suggest', data: { id: 't1', tasks: [{ id: 26, why: 'The key is out of .env now.' }] } }]);
  assert.equal(call({ tasks: [] })[0].kind, 'tool', 'a call the tool refuses is a step like any other');
});
