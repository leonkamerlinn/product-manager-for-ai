// A stand-in for the `claude` CLI in the two-way mode a chat uses: messages come as JSON lines on
// standard input, events go out on standard output, with the shapes recorded from the real CLI
// (2.1.358). What it does is in the message itself, one command a line:
//   say <text> | write <file> <text> | remove <file> | run <command> (asks first) | choose | hang
//   both <command> | <command> (asks for the two at once)
//   recall (says every message of the session) | limit | auth | die
//   close <id> done|drop <why> (with the chat's own tool, as it was given; more of them after a |)
// FAKE_CHAT is a JSON object: `dir` (its sessions and a line for each start), `mute` (answers no
// initialize), `deaf` (takes no notice of an interrupt), `resetsAt`, `old` (knows no mcp_status),
// `lingers` (ends that many milliseconds after it is told to).
// How its tool servers are is in <dir>/servers.json, by name: {"pm": "needs-auth"}. Like the real one it
// keeps what it began with until it is asked to connect again. Of a list, each question takes the
// next, and the last one stays. Without the file all is connected.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('9.9.9 (fake Claude Code)');
  process.exit(0);
}
const spec = JSON.parse(process.env.FAKE_CHAT || '{}') as { dir: string; mute?: boolean; deaf?: boolean; resetsAt?: number; old?: boolean; lingers?: number };
const flag = (name: string) => (args.includes(name) ? (args[args.indexOf(name) + 1] ?? null) : null);
const resumed = flag('--resume');
const session = resumed ?? flag('--session-id') ?? 'none';
const store = join(spec.dir, `session-${(process.env.CLAUDE_CONFIG_DIR ?? 'default').replace(/\W/g, '_')}-${session}`);
// A look at how its tool servers are (runner/desks.ts) is no chat.
appendFileSync(join(spec.dir, args.includes('--no-session-persistence') ? 'looks.jsonl' : 'starts.jsonl'), `${JSON.stringify({ args, cwd: process.cwd(), pid: process.pid, session, resumed: resumed !== null, configDir: process.env.CLAUDE_CONFIG_DIR ?? null, branch: process.env.PLANDESK_TASK_BRANCH ?? null })}\n`);

if (spec.lingers) process.on('SIGTERM', () => setTimeout(() => process.exit(143), spec.lingers));

type Said = Record<string, string>;
const look = (): Said | Said[] => {
  const file = join(spec.dir, 'servers.json');
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Said | Said[]) : { pm: 'connected' };
};
let asked = 0;
let said = look();
function servers(): { name: string; status: string }[] {
  const now = Array.isArray(said) ? said[Math.min(asked++, said.length - 1)] : said;
  return Object.entries(now).map(([name, status]) => ({ name, status }));
}

let n = 0;
let cost = 0;
const say = (e: Record<string, unknown>) => process.stdout.write(`${JSON.stringify({ ...e, session_id: session, uuid: `e-${++n}` })}\n`);
const assistant = (content: unknown[]) => say({ type: 'assistant', message: { role: 'assistant', content }, parent_tool_use_id: null });
const text = (t: string) => {
  say({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }, parent_tool_use_id: null });
  for (const part of t.match(/.{1,8}/gs) ?? []) say({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: part } }, parent_tool_use_id: null });
  assistant([{ type: 'text', text: t }]);
};
const answer = (id: string, content: string, is_error = false) => say({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error }] }, parent_tool_use_id: null });
const result = (more: Record<string, unknown> = {}) => say({ type: 'result', subtype: 'success', is_error: false, terminal_reason: 'completed', result: 'Done.', total_cost_usd: (cost += 0.01), ...more });

interface Message {
  uuid?: string;
  content: { type: string; text?: string; source?: { media_type: string; data: string } }[];
}
const queue: Message[] = [];
let busy = false;
let closed = false;
let interrupted: (() => void) | null = null;
const waiting = new Map<string, (r: { behavior: string; message?: string; updatedInput?: Record<string, unknown> }) => void>();

const ask = (tool_name: string, input: Record<string, unknown>, tool_use_id: string) =>
  new Promise<{ behavior: string; message?: string; updatedInput?: Record<string, unknown> }>((done) => {
    const request_id = `q-${++n}`;
    waiting.set(request_id, done);
    say({ type: 'control_request', request_id, request: { subtype: 'can_use_tool', tool_name, display_name: tool_name, input, tool_use_id } });
  });

/** The hooks of --settings on a Bash command, as the CLI runs them. */
function refusedByHook(command: string): string | null {
  const settings = JSON.parse(readFileSync(flag('--settings')!, 'utf8')) as { hooks?: { PreToolUse?: { matcher: string; hooks: { command: string }[] }[] } };
  for (const entry of settings.hooks?.PreToolUse ?? []) {
    if (!new RegExp(entry.matcher).test('Bash')) continue;
    for (const hook of entry.hooks) {
      const ran = spawnSync('sh', ['-c', hook.command], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }), encoding: 'utf8' });
      if (ran.status !== 0) return ran.stderr.trim();
    }
  }
  return null;
}

async function turn(message: Message): Promise<void> {
  busy = true;
  say({ type: 'system', subtype: 'init', cwd: process.cwd(), mcp_servers: servers(), model: flag('--model') ?? 'default' });
  let over = false;
  const stopped = new Promise<'stopped'>((done) => (interrupted = () => ((over = true), done('stopped'))));
  const read = (m: Message) => {
    process.stdout.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: m.content }, uuid: m.uuid, isReplay: true, parent_tool_use_id: null, session_id: session })}\n`);
    const words = m.content.map((c) => c.text ?? `[${c.source?.media_type} ${c.source?.data.length}]`).join('\n');
    appendFileSync(store, `${JSON.stringify(words)}\n`);
    return words;
  };
  const lines = read(message).split('\n');
  let failed = false;
  while (lines.length && !over) {
    const line = lines.shift()!;
    const [word, ...more] = line.split(' ');
    const rest = more.join(' ');
    const id = `toolu_${++n}`;
    if (word === 'say') text(rest);
    else if (word === 'write') {
      const [file, ...content] = more;
      assistant([{ type: 'tool_use', id, name: 'Write', input: { file_path: join(process.cwd(), file), content: `${content.join(' ')}\n` } }]);
      writeFileSync(join(process.cwd(), file), `${content.join(' ')}\n`);
      answer(id, 'File written.');
    } else if (word === 'remove') rmSync(join(process.cwd(), rest));
    else if (word === 'recall') text(readFileSync(store, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string).join(' | '));
    else if (word === 'run') {
      assistant([{ type: 'tool_use', id, name: 'Bash', input: { command: rest } }]);
      const refused = refusedByHook(rest);
      if (refused) {
        answer(id, refused, true);
        continue;
      }
      const said = await Promise.race([ask('Bash', { command: rest }, id), stopped]);
      if (said === 'stopped') break;
      if (said.behavior !== 'allow') {
        answer(id, said.message ?? '', true);
        text(`Not allowed: ${said.message}`);
      } else {
        const ran = spawnSync('sh', ['-c', String(said.updatedInput?.command)], { encoding: 'utf8' });
        answer(id, `${ran.stdout}${ran.stderr}`, ran.status !== 0);
      }
    } else if (word === 'both') {
      const run = async (command: string, tool: string) => {
        assistant([{ type: 'tool_use', id: tool, name: 'Bash', input: { command } }]);
        const said = await Promise.race([ask('Bash', { command }, tool), stopped]);
        if (said === 'stopped') return;
        if (said.behavior === 'allow') spawnSync('sh', ['-c', command]);
        answer(tool, said.behavior === 'allow' ? '' : 'Not allowed.', said.behavior !== 'allow');
      };
      await Promise.all(rest.split(' | ').map((command, i) => run(command, `${id}-${i}`)));
    } else if (word === 'choose') {
      const input = { questions: [{ question: 'Tea or coffee?', header: 'Drink', options: [{ label: 'Tea', description: '' }, { label: 'Coffee', description: '' }], multiSelect: false }] };
      assistant([{ type: 'tool_use', id, name: 'AskUserQuestion', input }]);
      const said = await Promise.race([ask('AskUserQuestion', input, id), stopped]);
      if (said === 'stopped') break;
      answer(id, 'Answered.');
      text(`You chose ${(said.updatedInput?.answers as Record<string, string>)?.['Tea or coffee?']}`);
    } else if (word === 'close') {
      const tasks = rest.split(' | ').map((t) => t.split(' ')).map(([n, how, ...why]) => ({ id: Number(n), finished: how === 'done', why: why.join(' ') }));
      assistant([{ type: 'tool_use', id, name: 'mcp__plandesk-chat__close_tasks', input: { tasks } }]);
      const { command, args } = JSON.parse(flag('--mcp-config')!).mcpServers['plandesk-chat'];
      const client = new Client({ name: 'fake', version: '1' });
      await client.connect(new StdioClientTransport({ command, args }));
      const said = (await client.callTool({ name: 'close_tasks', arguments: { tasks } })) as { isError?: boolean; content: { text: string }[] };
      await client.close();
      answer(id, said.content[0].text, said.isError === true);
    } else if (word === 'hang') {
      // Works until it is stopped, or until another message corrects it.
      while (!over && !queue.length) await Promise.race([stopped, new Promise((r) => setTimeout(r, 10))]);
      if (!over) lines.unshift(...read(queue.shift()!).split('\n'));
    } else if (word === 'limit') {
      say({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: spec.resetsAt ?? Math.floor(Date.now() / 1000) + 3600 } });
      say({ type: 'assistant', error: 'rate_limit', message: { role: 'assistant', content: [{ type: 'text', text: "You've hit your limit." }] } });
      result({ is_error: true, terminal_reason: 'api_error', result: "You've hit your limit." });
      failed = true;
      break;
    } else if (word === 'auth') {
      say({ type: 'assistant', error: 'authentication_failed', message: { role: 'assistant', content: [] } });
      result({ is_error: true, terminal_reason: 'api_error', result: 'Failed to authenticate.' });
      failed = true;
      break;
    } else if (word === 'die') {
      process.stderr.write('Something broke inside.\n');
      process.exit(3);
    }
  }
  interrupted = null;
  busy = false;
  if (over) result({ subtype: 'error_during_execution', is_error: true, terminal_reason: 'aborted_tools', result: undefined });
  else if (!failed) result();
  next();
}
function next(): void {
  const m = queue.shift();
  if (m) void turn(m);
  else if (closed) process.exit(0);
}

if (resumed && !existsSync(store)) {
  result({ subtype: 'error_during_execution', is_error: true, result: `No conversation found with session ID: ${resumed}` });
  process.exit(1);
}

const input = createInterface({ input: process.stdin });
input.on('close', () => {
  closed = true;
  if (!busy) process.exit(0);
});
input.on('line', (line) => {
  const m = JSON.parse(line);
  if (m.type === 'control_request' && m.request.subtype === 'initialize') {
    if (!spec.mute) say({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { commands: [] } } });
  } else if (m.type === 'control_request' && m.request.subtype === 'mcp_status') {
    const response = spec.old ? { subtype: 'error', request_id: m.request_id, error: 'Unknown request' } : { subtype: 'success', request_id: m.request_id, response: { mcpServers: servers() } };
    say({ type: 'control_response', response });
  } else if (m.type === 'control_request' && m.request.subtype === 'mcp_reconnect') {
    said = look();
    const status = Object.fromEntries(servers().map((s) => [s.name, s.status]))[m.request.serverName];
    say({ type: 'control_response', response: status === 'connected' && !spec.old ? { subtype: 'success', request_id: m.request_id } : { subtype: 'error', request_id: m.request_id, error: `Server status: ${status}` } });
  } else if (m.type === 'control_request' && m.request.subtype === 'interrupt') {
    if (spec.deaf) return;
    say({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { still_queued: queue.map((q) => q.uuid) } } });
    interrupted?.();
  } else if (m.type === 'control_request' && m.request.subtype === 'cancel_async_message') {
    const at = queue.findIndex((q) => q.uuid === m.request.message_uuid);
    if (at >= 0) queue.splice(at, 1);
    say({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { cancelled: at >= 0, message_uuid: m.request.message_uuid } } });
  } else if (m.type === 'control_response') {
    waiting.get(m.response.request_id)?.(m.response.response);
    waiting.delete(m.response.request_id);
  } else if (m.type === 'user') {
    queue.push({ uuid: m.uuid, content: m.message.content });
    if (!busy) next();
  }
});
