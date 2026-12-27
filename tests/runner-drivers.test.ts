// The Claude driver: the command line it builds, what it reads from the CLI's event lines, and how
// it starts and stops the process.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { DriverConfig } from '../runner/config.ts';
import { ClaudeDriver, claudeArgs, readStream, sessionGone, streamReader, type RunSpec } from '../runner/drivers.ts';
import { alive, fakeClaudeCommand, starts, until } from './support/runner.ts';
import { tmp } from './support/git.ts';

const SID = '0b1e6a4e-6a0e-4c0a-9a53-3a1f3f0c1d11';
const SERVER = 'http://127.0.0.1:4317';
const driver = (more: Partial<DriverConfig> = {}): DriverConfig => ({ command: 'claude', permission_mode: 'auto', mcp_server: 'pm', strict_mcp: false, ...more });
const run = (more: Partial<RunSpec> = {}): RunSpec => ({ prompt: 'Do the step.', sessionId: SID, resume: false, model: null, effort: null, cwd: '/tmp', settings: null, logPath: '/tmp/x.jsonl', ...more });

async function* lines(...events: (Record<string, unknown> | string)[]) {
  for (const e of events) yield typeof e === 'string' ? e : JSON.stringify(e);
}

// Shapes copied from runs of Claude Code 2.1.341.
const HOOK = { type: 'system', subtype: 'hook_started', hook_name: 'SessionStart:startup', hook_event: 'SessionStart' };
const HOOK_DONE = { type: 'system', subtype: 'hook_response', hook_name: 'SessionStart:startup', exit_code: 0, outcome: 'success' };
const INIT = { type: 'system', subtype: 'init', cwd: '/x', mcp_servers: [{ name: 'pm', status: 'connected', source: 'dynamic' }], model: 'claude-sonnet-5-5', permissionMode: 'auto' };
const ALLOWED = { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', resetsAt: 1797447600, rateLimitType: 'seven_day', overageStatus: 'rejected', overageDisabledReason: 'org_level_disabled' } };
const DONE = { type: 'result', subtype: 'success', is_error: false, terminal_reason: 'completed', permission_denials: [], result: 'I submitted the plan.' };

test('the argument list: first run, resume, model, effort, strict_mcp; no --model when none is set', () => {
  const common = ['--permission-mode', 'auto', '--permission-prompts', 'none', '--allowedTools', 'mcp__pm', '--output-format', 'stream-json', '--verbose'];
  assert.deepEqual(claudeArgs(driver(), run(), SERVER), ['-p', 'Do the step.', '--session-id', SID, ...common]);
  assert.deepEqual(claudeArgs(driver(), run({ resume: true }), SERVER), ['-p', 'Do the step.', '--resume', SID, ...common]);
  assert.deepEqual(claudeArgs(driver(), run({ model: 'haiku', effort: 'low' }), SERVER), ['-p', 'Do the step.', '--session-id', SID, '--model', 'haiku', '--effort', 'low', ...common]);

  const plain = claudeArgs(driver(), run(), SERVER);
  for (const absent of ['--model', '--effort', '--settings', '--strict-mcp-config', '--mcp-config']) assert.equal(plain.includes(absent), false, absent);

  // The profile's own name for Plan desk's server, and its own permission mode.
  const other = claudeArgs(driver({ mcp_server: 'plandesk', permission_mode: 'acceptEdits' }), run(), SERVER);
  assert.equal(other[other.indexOf('--allowedTools') + 1], 'mcp__plandesk');
  assert.equal(other[other.indexOf('--permission-mode') + 1], 'acceptEdits');

  const strict = claudeArgs(driver({ strict_mcp: true }), run({ settings: '/home/x/hook.json' }), `${SERVER}/`);
  assert.equal(strict[strict.indexOf('--settings') + 1], '/home/x/hook.json');
  assert.ok(strict.includes('--strict-mcp-config'));
  assert.deepEqual(JSON.parse(strict[strict.indexOf('--mcp-config') + 1]), { mcpServers: { pm: { type: 'http', url: 'http://127.0.0.1:4317/mcp' } } });
  // The prompt is one argument, whatever is in it.
  const odd = claudeArgs(driver(), run({ prompt: '--resume "x"\nline two' }), SERVER);
  assert.deepEqual(odd.slice(0, 2), ['-p', '--resume "x"\nline two']);
});

test('a review: the fixed fields of the answer, nothing to edit with, and no tool server', async () => {
  const args = claudeArgs(driver({ strict_mcp: true }), run({ review: { schema: '{"type":"object"}' }, settings: '/s.json' }), SERVER);
  assert.deepEqual(args, ['-p', 'Do the step.', '--session-id', SID, '--permission-mode', 'auto', '--permission-prompts', 'none', '--disallowedTools', 'Edit,Write,NotebookEdit', '--json-schema', '{"type":"object"}', '--settings', '/s.json', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--output-format', 'stream-json', '--verbose']);
  const reader = streamReader(null);
  for (const e of [{ ...INIT, mcp_servers: [] }, { ...DONE, structured_output: { ok: true } }]) reader.line(JSON.stringify(e));
  assert.deepEqual([reader.facts().mcpConnected, reader.facts().structured], [null, { ok: true }]);
});

test('readStream finds system/init after hook events', async () => {
  const facts = await readStream(lines(HOOK, HOOK, HOOK_DONE, '', 'not json at all', INIT, ALLOWED, DONE));
  assert.deepEqual(facts, { init: true, mcpConnected: true, signedOut: false, limitedUntil: null, error: null, servers: ['pm'] });

  const failed = await readStream(lines(HOOK, { ...INIT, mcp_servers: [{ name: 'other', status: 'connected' }, { name: 'pm', status: 'failed' }] }, DONE));
  assert.equal(failed.mcpConnected, false);
  assert.equal((await readStream(lines({ ...INIT, mcp_servers: [] }, DONE))).mcpConnected, false, 'Plan desk is not among the servers');
  // The profile calls the server by another name.
  assert.equal((await readStream(lines({ ...INIT, mcp_servers: [{ name: 'plandesk', status: 'connected' }] }, DONE), 'plandesk')).mcpConnected, true);
  // Still connecting when the session started: not known, and not held against the profile.
  assert.equal((await readStream(lines({ ...INIT, mcp_servers: [{ name: 'pm', status: 'pending' }] }, DONE))).mcpConnected, null);
  assert.deepEqual(await readStream(lines()), { init: false, mcpConnected: null, signedOut: false, limitedUntil: null, error: null, servers: [] });
  // The servers the session loaded, by name, whatever their state: what the settings window offers.
  assert.deepEqual((await readStream(lines({ ...INIT, mcp_servers: [{ name: 'pm', status: 'connected' }, { name: 'playwright', status: 'failed' }] }, DONE))).servers, ['pm', 'playwright']);
});

test('a rejected rate limit gives the reset time in milliseconds', async () => {
  const rejected = { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1797447600, rateLimitType: 'five_hour' } };
  const facts = await readStream(lines(INIT, ALLOWED, rejected, { ...DONE, is_error: true, terminal_reason: 'api_error', result: "You've hit your limit." }));
  assert.equal(facts.limitedUntil, 1797447600_000);
  // Allowed, with only the paid overage refused, is not a limit.
  assert.equal((await readStream(lines(INIT, ALLOWED, DONE))).limitedUntil, null);
  // A rejection that does not say when it ends: an hour from now is assumed.
  const before = Date.now();
  const open = await readStream(lines(INIT, { type: 'rate_limit_event', rate_limit_info: { status: 'rejected' } }));
  assert.ok(open.limitedUntil! >= before + 3_600_000 && open.limitedUntil! <= Date.now() + 3_600_000);
});

test('authentication_failed and is_error are errors even with subtype success', async () => {
  const facts = await readStream(
    lines(
      HOOK,
      INIT,
      { type: 'assistant', error: 'authentication_failed', is_api_error_message: true, api_error_params: { login_expired: true } },
      { type: 'result', subtype: 'success', is_error: true, terminal_reason: 'api_error', result: 'Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in again.' },
    ),
  );
  assert.equal(facts.error, 'authentication_failed: Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in again.');
  assert.equal(facts.init, true);
  assert.equal(facts.signedOut, true, 'the profile is signed out: that is not the task\'s fault');

  assert.equal((await readStream(lines(INIT, DONE))).error, null, 'a clean run has no error, whatever it said');
  assert.equal((await readStream(lines(INIT, { type: 'assistant', error: 'rate_limit' }, DONE))).signedOut, false);
  const noAssistant = await readStream(lines(INIT, { type: 'result', subtype: 'success', is_error: true, terminal_reason: 'max_turns', result: '' }));
  assert.equal(noAssistant.error, 'max_turns');
  // A refused tool call is not a failed run.
  const denied = await readStream(lines(INIT, { ...DONE, permission_denials: [{ tool_name: 'mcp__pm__submit_for_review' }] }));
  assert.equal(denied.error, null);
  // A long error is cut.
  const long = await readStream(lines(INIT, { ...DONE, is_error: true, terminal_reason: 'error', result: 'x'.repeat(5000) }));
  assert.ok(long.error!.length <= 600);
});

test('no init after --resume means the session is gone', async () => {
  const facts = await readStream(lines({ type: 'result', subtype: 'error_during_execution', is_error: true, terminal_reason: 'error', result: `No conversation found with session ID: ${SID}` }));
  assert.equal(facts.init, false);
  assert.match(facts.error!, /No conversation found/);
  assert.equal(sessionGone(facts, true), true);
  assert.equal(sessionGone(facts, false), false, 'a first run that never got going is another failure');
  assert.equal(sessionGone(await readStream(lines(INIT, DONE)), true), false);
});

test('the config folder is set only when the driver has one, and standard input is closed', async () => {
  const dir = tmp('driver');
  const record = join(dir, 'starts.jsonl');
  const command = fakeClaudeCommand(dir);
  const env = { FAKE_CLAUDE: JSON.stringify({ mode: 'nothing', record }) };
  const was = process.env.CLAUDE_CONFIG_DIR;
  // As when the runner itself was started from a shell of the second profile.
  process.env.CLAUDE_CONFIG_DIR = '/somewhere/else';
  try {
    const plain = new ClaudeDriver('claude', driver({ command }), { serverUrl: SERVER, env });
    const logPath = join(dir, 'logs', 'run-1.jsonl');
    const first = plain.start(run({ cwd: dir, logPath }));
    assert.ok(first.pid > 0);
    const done = await first.done;
    assert.equal(done.exitCode, 0);
    assert.deepEqual(done.facts, { init: true, mcpConnected: true, signedOut: false, limitedUntil: null, error: null, servers: ['pm'] });

    const second = new ClaudeDriver('claude2', driver({ command, config_dir: '~/.claude-2' }), { serverUrl: SERVER, env });
    await second.start(run({ cwd: dir, logPath: join(dir, 'logs', 'run-2.jsonl'), resume: true })).done;

    const [a, b] = starts(record);
    assert.equal(a.configDir, null, 'unset for the default profile, even when the runner has it');
    assert.equal(b.configDir, join(homedir(), '.claude-2'));
    assert.equal(a.stdinClosed, true);
    assert.equal(a.cwd, dir);
    assert.deepEqual(a.args, claudeArgs(driver({ command }), run({ cwd: dir, logPath }), SERVER));
    assert.equal(b.resumed, true);
    // The CLI's output is in the log as it came.
    const log = readFileSync(logPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(log.map((e) => `${e.type}/${e.subtype ?? ''}`), ['system/hook_started', 'system/hook_response', 'system/init', 'result/success']);
  } finally {
    if (was === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = was;
  }
});

test('stop ends a run that is still going', async () => {
  const dir = tmp('driver');
  const record = join(dir, 'starts.jsonl');
  const d = new ClaudeDriver('claude', driver({ command: fakeClaudeCommand(dir) }), { serverUrl: SERVER, env: { FAKE_CLAUDE: JSON.stringify({ mode: 'hang', record }) } });
  const agent = d.start(run({ cwd: dir, logPath: join(dir, 'run.jsonl') }));
  const [started] = await until(() => (starts(record).length ? starts(record) : null), 'the fake CLI to start');
  assert.equal(alive(started.pid), true);
  agent.stop();
  const done = await agent.done;
  assert.notEqual(done.exitCode, 0);
  assert.equal(done.facts.init, true);
  await until(() => !alive(started.pid), 'the process to end');
});

test('a command that is not there is an error, not a crash', async () => {
  const dir = tmp('driver');
  const d = new ClaudeDriver('claude', driver({ command: join(dir, 'no-such-claude') }), { serverUrl: SERVER });
  const done = await d.start(run({ cwd: dir, logPath: join(dir, 'run.jsonl') })).done;
  assert.equal(done.exitCode, null);
  assert.match(done.facts.error!, /no-such-claude/);
  assert.deepEqual(await d.check(), { ok: false, detail: `${join(dir, 'no-such-claude')} is not installed or not on the PATH.` });

  const ok = new ClaudeDriver('claude', driver({ command: fakeClaudeCommand(dir) }), { serverUrl: SERVER });
  assert.deepEqual(await ok.check(), { ok: true, detail: '9.9.9 (fake Claude Code)' });
  assert.equal(existsSync(join(dir, 'run.jsonl')), true);
});
