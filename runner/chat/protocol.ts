// The Claude CLI's two-way mode: JSON lines in on standard input, JSON lines out on standard
// output. The format is not documented, so all that knows it is here. Recorded from Claude Code
// 2.1.358, and what the recordings showed:
//
//   - A message sent while the agent works waits in the CLI and is read at the agent's next step,
//     inside the same turn. The CLI repeats a message when it reads it (--replay-user-messages).
//   - An interrupt ends the turn with a `result` that says it is an error. A message that still
//     waits then starts the next turn by itself; `cancel_async_message` takes it back before that.
//   - A `system/init` line comes before every turn, not only the first.
//   - `mcp_status` says how its tool servers are before any message: `connected`, `pending`,
//     `needs-auth`, `failed`. Those that the settings do not allow are not in the list.
//   - It keeps the connections it began with. `mcp_reconnect` has it look again: a sign-in made in
//     another terminal meanwhile, or a server added there, is found without a new process.
import type { DriverConfig } from '../config.ts';
import { CHAT_SERVER, chatTools } from './close.ts';

export interface Image {
  media_type: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
  /** base64 */
  data: string;
}

/** Something the agent may not do, or decide, without the owner. */
export interface ChatQuestion {
  id: string;
  tool: string;
  input: Record<string, unknown>;
}

/** The CLI's arguments for a chat: like a task's run (`claudeArgs`), but its questions come to the runner. */
export function chatArgs(o: {
  driver: Pick<DriverConfig, 'permission_mode' | 'mcp_server' | 'strict_mcp'>;
  session: string;
  /** Go on in that session instead of starting it. */
  resume: boolean;
  model: string | null;
  effort: string | null;
  /** The settings file. */
  settings: string;
  /** What the agent is told besides the messages. */
  told: string;
  serverUrl: string;
  /** The runner's socket, and the chat's number: its own tool goes there. */
  socket: string;
  chat: number;
}): string[] {
  const { driver } = o;
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--replay-user-messages'];
  args.push(o.resume ? '--resume' : '--session-id', o.session);
  if (o.model) args.push('--model', o.model);
  if (o.effort) args.push('--effort', o.effort);
  args.push('--permission-mode', driver.permission_mode, '--permission-prompt-tool', 'stdio', '--allowedTools', `mcp__${driver.mcp_server},mcp__${CHAT_SERVER}`);
  args.push('--settings', o.settings, '--append-system-prompt', o.told);
  const servers: Record<string, object> = { [CHAT_SERVER]: { type: 'stdio', ...chatTools(o.socket, o.chat) } };
  if (driver.strict_mcp) {
    args.push('--strict-mcp-config');
    servers[driver.mcp_server] = { type: 'http', url: `${o.serverUrl.replace(/\/+$/, '')}/mcp` };
  }
  args.push('--mcp-config', JSON.stringify({ mcpServers: servers }));
  return args;
}

const line = (o: object) => `${JSON.stringify(o)}\n`;
const request = (request_id: string, body: object) => line({ type: 'control_request', request_id, request: body });

/** The first line to write: the CLI answers it once it is ready. */
export const initializeLine = (id: string) => request(id, { subtype: 'initialize' });
/** Asks how the tool servers are; it answers before the first message too. */
export const serversLine = (id: string) => request(id, { subtype: 'mcp_status' });
/** Has it connect to a tool server again. */
export const reconnectLine = (id: string, server: string) => request(id, { subtype: 'mcp_reconnect', serverName: server });
export const interruptLine = (id: string) => request(id, { subtype: 'interrupt' });
/** Takes back a message that was not read yet. The answer says whether it was in time. */
export const cancelLine = (id: string, uuid: string) => request(id, { subtype: 'cancel_async_message', message_uuid: uuid });

export function userLine(uuid: string, text: string, images: Image[] = []): string {
  const content = [{ type: 'text', text }, ...images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.media_type, data: i.data } }))];
  return line({ type: 'user', uuid, message: { role: 'user', content }, parent_tool_use_id: null, session_id: '' });
}

/** The owner's answer to a question. `answers`: what they chose, by question, for the tool that asks them something. */
export function answerLine(question: ChatQuestion, o: { allow: boolean; message?: string; answers?: Record<string, string> }): string {
  const response = o.allow
    ? { behavior: 'allow', updatedInput: o.answers ? { ...question.input, answers: o.answers } : question.input }
    : { behavior: 'deny', message: o.message?.trim() ? `The owner said no: ${o.message.trim()}` : 'The owner said no. Do not try it another way; ask what they want instead.' };
  return line({ type: 'control_response', response: { subtype: 'success', request_id: question.id, response } });
}

/** To a request of the CLI that the runner has no answer for: without one, it would wait for ever. */
export const refuseLine = (id: string) => line({ type: 'control_response', response: { subtype: 'error', request_id: id, error: 'Plan desk does not support this request.' } });

/** The tool servers by name, each with the CLI's word for how it is. */
export type Servers = Record<string, string>;

/** What one line of the CLI means to a chat. */
export type ChatLine =
  /** A request of ours was answered. */
  | { is: 'answered'; id: string; ok: boolean; servers?: Servers }
  /** A turn begins. */
  | { is: 'turn'; servers?: Servers }
  /** The agent has read that message. */
  | { is: 'read'; uuid: string }
  /** A piece of the text it is writing. */
  | { is: 'delta'; kind: 'text' | 'thinking'; text: string }
  | { is: 'question'; question: ChatQuestion }
  /** The CLI no longer waits for that answer. */
  | { is: 'question-gone'; id: string }
  | { is: 'unknown-request'; id: string }
  /** The account's usage limit refused it; `until` in ms. */
  | { is: 'limit'; until: number }
  /** The turn is over. `cost`: of the whole process so far. */
  | { is: 'turn-end'; failed: boolean; said: string; cost: number | null }
  /** Something for the feed (`entriesOf`). */
  | { is: 'event'; event: Record<string, unknown> };

const obj = (v: unknown): Record<string, any> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, any>) : {});
const str = (v: unknown) => (typeof v === 'string' ? v : '');
/** Nothing when the line has no such list. */
const serversIn = (list: unknown): { servers?: Servers } =>
  Array.isArray(list) ? { servers: Object.fromEntries(list.map(obj).filter((s) => str(s.name)).map((s) => [s.name, str(s.status)])) } : {};

/** null for a line that means nothing to a chat, and for one that is not JSON. */
export function readLine(raw: string, now: () => number = Date.now): ChatLine | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{')) return null;
  let e: Record<string, any>;
  try {
    e = obj(JSON.parse(trimmed));
  } catch {
    return null;
  }
  switch (e.type) {
    case 'control_response': {
      const r = obj(e.response);
      return { is: 'answered', id: str(r.request_id), ok: r.subtype === 'success' && obj(r.response).cancelled !== false, ...serversIn(obj(r.response).mcpServers) };
    }
    case 'control_request': {
      const r = obj(e.request);
      const id = str(e.request_id);
      return r.subtype === 'can_use_tool' ? { is: 'question', question: { id, tool: str(r.tool_name), input: obj(r.input) } } : { is: 'unknown-request', id };
    }
    case 'control_cancel_request':
      return { is: 'question-gone', id: str(e.request_id) };
    case 'system':
      return e.subtype === 'init' ? { is: 'turn', ...serversIn(e.mcp_servers) } : null;
    case 'stream_event': {
      // With a parent, it is a helper agent's text, not the answer.
      if (e.parent_tool_use_id) return null;
      const d = obj(obj(e.event).delta);
      if (d.type === 'text_delta' && str(d.text)) return { is: 'delta', kind: 'text', text: d.text };
      if (d.type === 'thinking_delta' && str(d.thinking)) return { is: 'delta', kind: 'thinking', text: d.thinking };
      return null;
    }
    case 'rate_limit_event': {
      // `allowed` with only the paid overage refused is not a limit.
      const info = obj(e.rate_limit_info);
      if (info.status !== 'rejected') return null;
      const resets = Number(info.resetsAt);
      return { is: 'limit', until: Number.isFinite(resets) && resets > 0 ? resets * 1000 : now() + 3_600_000 };
    }
    case 'result':
      // `subtype` says success even when signing in failed.
      return { is: 'turn-end', failed: e.is_error === true, said: str(e.result).trim() || str(e.terminal_reason) || str(e.subtype), cost: typeof e.total_cost_usd === 'number' ? e.total_cost_usd : null };
    case 'user':
      return e.isReplay === true ? { is: 'read', uuid: str(e.uuid) } : { is: 'event', event: e };
    case 'assistant':
      return { is: 'event', event: e };
    default:
      return null;
  }
}
