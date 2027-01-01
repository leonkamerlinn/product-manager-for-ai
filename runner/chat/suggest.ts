// The chat's own tool: the agent names tasks that look done, and the owner gets a card with them.
// It changes nothing: what is ticked there is marked done by the owner's press, with their sign-in.
import { join } from 'node:path';
import { z } from 'zod';

/** The server that a chat's CLI starts beside Plan desk's own. */
export const CHAT_SERVER = 'plandesk-chat';
export const SUGGEST_TOOL = 'suggest_done';
/** As the agent calls it. */
export const SUGGEST = `mcp__${CHAT_SERVER}__${SUGGEST_TOOL}`;

/** A task the agent thinks is done. `why` is all of it that is the agent's word. */
export interface Suggested {
  id: number;
  why: string;
}

export const suggestInput = {
  tasks: z
    .array(
      z.object({
        id: z.number().int().positive().describe("The task's number"),
        why: z.string().trim().min(1).max(600).describe('What shows that it is done, in a sentence or two, for the owner'),
      }),
    )
    .min(1)
    .max(30)
    .describe('The tasks that look done'),
};
const shape = z.object(suggestInput);

/** How a CLI starts the server. */
export const chatTools = (): { command: string; args: string[] } => ({
  command: process.execPath,
  args: ['--disable-warning=ExperimentalWarning', join(import.meta.dirname, 'tools.ts')],
});

/** The tasks of such a call, each once; null for any other call, and for one that the tool refuses. */
export function suggestionOf(tool: string, input: unknown): Suggested[] | null {
  if (tool !== SUGGEST) return null;
  const read = shape.safeParse(input);
  if (!read.success) return null;
  const { tasks } = read.data;
  return tasks.filter((t, i) => tasks.findIndex((other) => other.id === t.id) === i);
}
