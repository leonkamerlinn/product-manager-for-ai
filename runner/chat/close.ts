// The chat's own tool: the agent closes tasks that the owner asked it to close. Plan desk's own tools
// have none for that, as every Claude session and every task's agent would see it there.
import { join } from 'node:path';
import { z } from 'zod';
import { CLOSE_MAX, type ClosedTask } from '../../server/domain/types.ts';

/** The server that a chat's CLI starts beside Plan desk's own. */
export const CHAT_SERVER = 'plandesk-chat';
export const CLOSE_TOOL = 'close_tasks';
/** As the agent calls it. */
export const CLOSE = `mcp__${CHAT_SERVER}__${CLOSE_TOOL}`;

export const closeInput = {
  tasks: z
    .array(
      z.object({
        id: z.number().int().positive().describe("The task's number"),
        finished: z.boolean().describe('true: what it asks for is there. false: it is not needed any more'),
        why: z.string().trim().min(1).max(600).describe('What shows that, in a sentence or two, for the owner'),
      }),
    )
    .min(1)
    .max(CLOSE_MAX)
    .describe('The tasks to close'),
};

/** How a CLI starts the server. It reaches the runner on `socket`. */
export const chatTools = (socket: string, chat: number): { command: string; args: string[] } => ({
  command: process.execPath,
  args: ['--disable-warning=ExperimentalWarning', join(import.meta.dirname, 'tools.ts'), socket, String(chat)],
});

/** What came of it, for the agent. The owner sees a card. */
export function closedText(tasks: ClosedTask[]): string {
  const numbers = (ids: number[]) => ids.map((id) => `#${id}`).join(', ');
  const lines = tasks.map((t) => {
    if (!t.status) return `#${t.id} is not closed. The owner is told: ${t.refused}`;
    const waits = t.waiting.length ? ` ${numbers(t.waiting)} ${t.waiting.length > 1 ? 'are' : 'is'} on hold until it is done, which it will not be now: take it out of that hold with set_hold, unless the owner wants it there.` : '';
    return `#${t.id} is ${t.status === 'done' ? 'marked done' : 'closed'}.${waits}`;
  });
  return `${lines.join('\n')}\n\nThe owner sees this on a card in the chat, with your reasons, and can undo it there. Do not list it again.`;
}
