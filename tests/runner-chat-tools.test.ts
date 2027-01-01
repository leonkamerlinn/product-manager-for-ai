// The chat's own tool server: one tool, with which the agent closes tasks through the runner.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { ClosedTask } from '../server/domain/types.ts';
import { chatTools, CLOSE, closedText } from '../runner/chat/close.ts';
import { tmp } from './support/git.ts';

const closed = (id: number, o: Partial<ClosedTask> = {}): ClosedTask => ({ id, title: `Task ${id}`, project: 'shop', why: 'It is live.', status: 'done', refused: null, waiting: [], ...o });

/** The tool, and a runner that gives that answer. */
async function tool(t: TestContext, answer: { status: number; body: string } | null) {
  const socket = join(tmp('sock'), 's');
  const asked: { url: string; body: unknown }[] = [];
  if (answer) {
    const runner = createServer(async (req, res) => {
      let body = '';
      for await (const part of req) body += part;
      asked.push({ url: `${req.method} ${req.url}`, body: JSON.parse(body) });
      res.writeHead(answer.status).end(answer.body);
    });
    await new Promise<void>((r) => runner.listen(socket, r));
    t.after(() => void runner.close());
  }
  const { command, args } = chatTools(socket, 7);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StdioClientTransport({ command, args }));
  t.after(() => client.close());
  const call = async (input: Record<string, unknown>) => {
    const said = await client.callTool({ name: 'close_tasks', arguments: input });
    return { wrong: said.isError === true, text: (said.content as { text: string }[])[0].text };
  };
  return { client, asked, call };
}
const TASKS = [{ id: 26, finished: true, why: 'It is live.' }];

test('the program a chat starts has one tool, which asks the runner for that chat', async (t) => {
  const { client, asked, call } = await tool(t, { status: 200, body: JSON.stringify({ tasks: [closed(26)] }) });
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((x) => `mcp__plandesk-chat__${x.name}`), [CLOSE]);
  const said = await call({ tasks: TASKS });
  assert.deepEqual([said.wrong, asked], [false, [{ url: 'POST /chats/7/close-tasks', body: { tasks: TASKS } }]]);
  assert.match(said.text, /^#26 is marked done\./);
  for (const bad of [{ tasks: [] }, { tasks: [{ id: 26, finished: true }] }, { tasks: [{ id: 26, why: 'x' }] }, { tasks: [{ id: 0, finished: true, why: 'x' }] }]) assert.equal((await call(bad)).wrong, true, JSON.stringify(bad));
  assert.equal(asked.length, 1);
});

test('a refusal, and a runner that is not there, are errors in words', async (t) => {
  const refused = await (await tool(t, { status: 409, body: JSON.stringify({ error: 'refused', message: 'Plan desk does not answer.' }) })).call({ tasks: TASKS });
  assert.equal(refused.wrong, true);
  assert.match(refused.text, /^It did not work: Plan desk does not answer\. Look with peek_tasks/);
  const gone = await (await tool(t, null)).call({ tasks: TASKS });
  assert.equal(gone.wrong, true);
  assert.match(gone.text, /^It did not work: .*ENOENT/);
});

test('the agent hears what became of each, and what still waits for a closed one', () => {
  const text = closedText([closed(26), closed(22, { status: 'closed', waiting: [30, 31] }), closed(14, { status: null, refused: 'An agent is working on it. Stop it first.' })]);
  assert.deepEqual(text.split('\n').slice(0, 3), [
    '#26 is marked done.',
    '#22 is closed. #30, #31 are on hold until it is done, which it will not be now: take it out of that hold with set_hold, unless the owner wants it there.',
    '#14 is not closed. The owner is told: An agent is working on it. Stop it first.',
  ]);
});
