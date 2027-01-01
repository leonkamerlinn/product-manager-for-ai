// The program behind the chat's own tool (suggest.ts). Each chat's CLI starts one and ends it. It
// knows nothing and reaches nothing: the card is made of the call itself, from the chat's feed.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CHAT_SERVER, SUGGEST_TOOL, suggestInput } from './suggest.ts';

const server = new McpServer({ name: CHAT_SERVER, version: '1' });
server.registerTool(
  SUGGEST_TOOL,
  {
    title: 'Suggest tasks that are done',
    description:
      "Shows the owner a card in this chat with Plan desk tasks that look done, each with your reason. The owner unticks what they disagree with and marks the rest done with one press. Use it when the owner asks you to close tasks or mark them done. First look at the tasks as they are now with Plan desk's own tools (peek_tasks). Name only tasks that wait for the owner's review: no other can be marked done.",
    inputSchema: suggestInput,
    annotations: { readOnlyHint: true },
  },
  async () => ({
    content: [{ type: 'text', text: 'The owner sees the card now. Nothing is marked done yet: that happens when they press the button, and you hear of it with their next message. Do not say that the tasks are done or closed, and do not list them again.' }],
  }),
);
await server.connect(new StdioServerTransport());
