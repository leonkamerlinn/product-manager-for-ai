// The program behind the chat's own tool (close.ts). Each chat's CLI starts one and ends it. It asks
// the runner, which closes the tasks with its own sign-in and writes down in the chat what came of it.
import { request } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { ClosedTask } from '../../server/domain/types.ts';
import { CHAT_SERVER, CLOSE_TOOL, closedText, closeInput } from './close.ts';

const [socketPath, chat] = process.argv.slice(2);

const ask = (body: string) =>
  new Promise<{ tasks?: ClosedTask[]; message?: string }>((done, fail) => {
    const req = request({ socketPath, method: 'POST', path: `/chats/${chat}/close-tasks`, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, (res) => {
      let said = '';
      res.setEncoding('utf8');
      res.on('data', (part: string) => (said += part));
      res.on('error', fail);
      res.on('end', () => {
        try {
          done(JSON.parse(said));
        } catch {
          fail(new Error('The runner gave no answer.'));
        }
      });
    });
    req.on('error', fail);
    req.end(body);
  });

const server = new McpServer({ name: CHAT_SERVER, version: '1' });
server.registerTool(
  CLOSE_TOOL,
  {
    title: 'Close tasks',
    description:
      "Closes Plan desk tasks, in any project. Use it only when the owner asks you in this chat to close tasks, mark them done or tidy them up, and only for tasks you have looked at as they are now (peek_tasks). One that waits for the owner's review and is finished is marked done; any other is closed with your reason. The owner sees each on a card and can undo it. A task that an agent works on, or on which the owner has something they have not sent, is not closed: the answer says so.",
    inputSchema: closeInput,
    annotations: { destructiveHint: false, idempotentHint: true },
  },
  async ({ tasks }) => {
    const { tasks: closed, message } = await ask(JSON.stringify({ tasks })).catch((e: Error) => ({ tasks: undefined, message: e.message }));
    if (closed) return { content: [{ type: 'text', text: closedText(closed) }] };
    return { isError: true, content: [{ type: 'text', text: `It did not work: ${message} Look with peek_tasks how the tasks are before you try again.` }] };
  },
);
await server.connect(new StdioServerTransport());
