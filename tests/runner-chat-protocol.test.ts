// The CLI's two-way message format, in one file: what goes to it and what its lines mean. The lines
// here are as Claude Code 2.1.358 printed them, shortened.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerLine, cancelLine, chatArgs, initializeLine, interruptLine, readLine, reconnectLine, serversLine, userLine } from '../runner/chat/protocol.ts';

const driver = { command: 'claude', permission_mode: 'auto', mcp_server: 'pm', strict_mcp: false } as const;

test('the arguments: two-way, questions to the runner, its own settings and what the agent is told', () => {
  const args = chatArgs({ driver, session: 'abc', resume: false, model: 'opus', effort: 'high', settings: '/s.json', told: 'You are in a chat.', serverUrl: 'https://desk.example/', socket: '/home/runner.sock', chat: 7 });
  const of = (f: string) => args[args.indexOf(f) + 1];
  assert.equal(args[0], '-p');
  assert.equal(of('--input-format'), 'stream-json');
  assert.equal(of('--output-format'), 'stream-json');
  for (const f of ['--verbose', '--include-partial-messages', '--replay-user-messages']) assert.ok(args.includes(f), f);
  assert.equal(of('--session-id'), 'abc');
  assert.equal(of('--model'), 'opus');
  assert.equal(of('--effort'), 'high');
  assert.equal(of('--permission-mode'), 'auto');
  assert.equal(of('--permission-prompt-tool'), 'stdio');
  assert.equal(of('--settings'), '/s.json');
  assert.equal(of('--append-system-prompt'), 'You are in a chat.');
  assert.equal(args.includes('--strict-mcp-config'), false);
  // Plan desk's tools and the chat's own are used without a question.
  assert.equal(of('--allowedTools'), 'mcp__pm,mcp__plandesk-chat');
  const own = JSON.parse(of('--mcp-config')).mcpServers;
  assert.deepEqual(Object.keys(own), ['plandesk-chat'], "the account's own servers stay as they are");
  assert.equal(own['plandesk-chat'].command, process.execPath);
  assert.match(own['plandesk-chat'].args.at(-3), /runner\/chat\/tools\.ts$/);
  assert.deepEqual(own['plandesk-chat'].args.slice(-2), ['/home/runner.sock', '7']);

  const again = chatArgs({ driver: { ...driver, strict_mcp: true }, session: 'abc', resume: true, model: null, effort: null, settings: '/s.json', told: 'x', serverUrl: 'https://desk.example/', socket: '/home/runner.sock', chat: 7 });
  assert.equal(again[again.indexOf('--resume') + 1], 'abc');
  assert.equal(again.includes('--session-id') || again.includes('--model') || again.includes('--effort'), false);
  assert.ok(again.includes('--strict-mcp-config'));
  const only = JSON.parse(again[again.indexOf('--mcp-config') + 1]).mcpServers;
  assert.deepEqual(only.pm, { type: 'http', url: 'https://desk.example/mcp' });
  assert.deepEqual(Object.keys(only).sort(), ['plandesk-chat', 'pm']);
});

test('what is written to it: one JSON line each', () => {
  const parse = (line: string) => {
    assert.match(line, /^[^\n]+\n$/);
    return JSON.parse(line);
  };
  assert.deepEqual(parse(initializeLine('i1')), { type: 'control_request', request_id: 'i1', request: { subtype: 'initialize' } });
  assert.deepEqual(parse(serversLine('m1')), { type: 'control_request', request_id: 'm1', request: { subtype: 'mcp_status' } });
  assert.deepEqual(JSON.parse(reconnectLine('m2', 'pm')), { type: 'control_request', request_id: 'm2', request: { subtype: 'mcp_reconnect', serverName: 'pm' } });
  assert.deepEqual(parse(interruptLine('x1')), { type: 'control_request', request_id: 'x1', request: { subtype: 'interrupt' } });
  assert.deepEqual(parse(cancelLine('c1', 'u1')), { type: 'control_request', request_id: 'c1', request: { subtype: 'cancel_async_message', message_uuid: 'u1' } });
  assert.deepEqual(parse(userLine('u1', 'two\nlines', [{ media_type: 'image/png', data: 'AAAA' }])), {
    type: 'user',
    uuid: 'u1',
    message: { role: 'user', content: [{ type: 'text', text: 'two\nlines' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }] },
    parent_tool_use_id: null,
    session_id: '',
  });
  const q = { id: 'q1', tool: 'Bash', input: { command: 'ls' } };
  const said = (o: Parameters<typeof answerLine>[1]) => parse(answerLine(q, o));
  assert.deepEqual(said({ allow: true }), { type: 'control_response', response: { subtype: 'success', request_id: 'q1', response: { behavior: 'allow', updatedInput: { command: 'ls' } } } });
  assert.deepEqual(said({ allow: false, message: 'Not this one' }).response.response, { behavior: 'deny', message: 'The owner said no: Not this one' });
  assert.match(said({ allow: false }).response.response.message, /owner said no/i);
  assert.deepEqual(said({ allow: true, answers: { 'Tea or coffee?': 'Tea' } }).response.response.updatedInput, { command: 'ls', answers: { 'Tea or coffee?': 'Tea' } });
});

test('what its lines mean', () => {
  const line = (o: object) => readLine(JSON.stringify(o));
  assert.deepEqual(line({ type: 'control_response', response: { subtype: 'success', request_id: 'i1', response: { commands: [] } } }), { is: 'answered', id: 'i1', ok: true });
  assert.deepEqual(line({ type: 'control_response', response: { subtype: 'error', request_id: 'i1', error: 'no' } }), { is: 'answered', id: 'i1', ok: false });
  const cancelled = (yes: boolean) => line({ type: 'control_response', response: { subtype: 'success', request_id: 'c1', response: { cancelled: yes, message_uuid: 'u1' } } });
  assert.deepEqual(cancelled(true), { is: 'answered', id: 'c1', ok: true });
  assert.deepEqual(cancelled(false), { is: 'answered', id: 'c1', ok: false }, 'it was read already');
  const status = (mcpServers: unknown) => line({ type: 'control_response', response: { subtype: 'success', request_id: 'm1', response: { mcpServers } } });
  assert.deepEqual(status([{ name: 'pm', status: 'needs-auth', scope: 'user' }, { name: 'plandesk-chat', status: 'connected' }, { status: 'connected' }]), { is: 'answered', id: 'm1', ok: true, servers: { pm: 'needs-auth', 'plandesk-chat': 'connected' } });
  assert.deepEqual(line({ type: 'system', subtype: 'init', mcp_servers: [{ name: 'pm', status: 'pending', source: 'user' }] }), { is: 'turn', servers: { pm: 'pending' } });
  assert.deepEqual(line({ type: 'system', subtype: 'init' }), { is: 'turn' }, 'a CLI that says nothing of its servers');
  assert.deepEqual(line({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1798657200 } }), { is: 'limit', until: 1798657200000 });
  assert.equal(line({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', resetsAt: 1798657200, overageStatus: 'rejected' } }), null);
  assert.deepEqual(line({ type: 'user', uuid: 'u1', isReplay: true, message: { role: 'user', content: [{ type: 'text', text: 'hi' }] } }), { is: 'read', uuid: 'u1' });
  const delta = (d: object, parent: string | null = null) => line({ type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: d }, parent_tool_use_id: parent });
  assert.deepEqual(delta({ type: 'text_delta', text: 'The word' }), { is: 'delta', kind: 'text', text: 'The word' });
  assert.deepEqual(delta({ type: 'thinking_delta', thinking: 'Hm', estimated_tokens: null }), { is: 'delta', kind: 'thinking', text: 'Hm' });
  assert.equal(delta({ type: 'text_delta', text: 'x' }, 'toolu_1'), null, 'a helper agent the agent started does not write into its answer');
  assert.equal(delta({ type: 'input_json_delta', partial_json: '{' }), null);
  assert.deepEqual(line({ type: 'control_request', request_id: 'q1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' }, tool_use_id: 't' } }), { is: 'question', question: { id: 'q1', tool: 'Bash', input: { command: 'ls' } } });
  assert.deepEqual(line({ type: 'control_request', request_id: 'h1', request: { subtype: 'hook_callback' } }), { is: 'unknown-request', id: 'h1' });
  assert.deepEqual(line({ type: 'control_cancel_request', request_id: 'q1' }), { is: 'question-gone', id: 'q1' });
  const end = (o: object) => line({ type: 'result', total_cost_usd: 0.5, ...o });
  assert.deepEqual(end({ subtype: 'success', is_error: false, result: 'Hi' }), { is: 'turn-end', failed: false, said: 'Hi', cost: 0.5 });
  assert.deepEqual(end({ subtype: 'error_during_execution', is_error: true, terminal_reason: 'aborted_tools' }), { is: 'turn-end', failed: true, said: 'aborted_tools', cost: 0.5 });
  const event = { type: 'assistant', message: { content: [{ type: 'text', text: 'Hi' }] } };
  assert.deepEqual(line(event), { is: 'event', event });
  for (const nothing of ['', 'Warning: x', '{"type":', '[]', '{"type":"system","subtype":"status"}', '{"type":"stream_event"}']) assert.equal(readLine(nothing), null, nothing);
});
