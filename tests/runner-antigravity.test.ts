// Antigravity's CLI as the runner starts it: closed off from the owner's tool servers, the web, and
// whatever would start a program outside of its sandbox; and what is read from its output.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AntigravityDriver, antigravityArgs, antigravityReader, BUILD_SCHEMA, closedPaths } from '../runner/antigravity.ts';
import type { RunSpec } from '../runner/drivers.ts';
import { entriesOf, type FeedState } from '../runner/feed.ts';
import { fakeAgyCommand } from './support/runner.ts';
import { tmp } from './support/git.ts';

const NAMES = ['.agents', '.agent', '_agents', '_agent', '.gemini', '.git'];

function cli(more: Record<string, unknown> = {}) {
  const dir = tmp('agy');
  const file = join(dir, 'spec.json');
  const set = (spec: Record<string, unknown>) => writeFileSync(file, JSON.stringify({ record: join(dir, 'starts.jsonl'), sessions: join(dir, 'sessions'), ...spec }));
  set(more);
  const copy = realpathSync(tmp('copy'));
  const driver = new AntigravityDriver({ on: true, command: fakeAgyCommand(dir) }, { env: { FAKE_AGY: file } });
  const start = (run: Partial<RunSpec> = {}) => driver.start({ prompt: 'Build it.', sessionId: '', resume: false, model: null, effort: null, cwd: copy, settings: null, logPath: join(dir, 'log.jsonl'), readable: ['/code/shop/.git'], ...run });
  const starts = () => readFileSync(join(dir, 'starts.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  return { copy, driver, start, starts, set, log: join(dir, 'log.jsonl') };
}
const settingsOf = (args: string[]) => JSON.parse(args[args.indexOf('--settings') + 1]) as { permissions: { deny: string[]; allow: string[] } };

test('it is always started in its sandbox, for one run, with the ways out closed', () => {
  const copy = realpathSync(tmp('copy'));
  const args = antigravityArgs({ prompt: 'Build it.', resume: false, sessionId: '', model: 'gemini-4-carbon-high', cwd: copy, readable: ['/code/shop/.git'] });
  assert.deepEqual(args.slice(0, 9), ['-p', 'Build it.', '--output-format', 'stream-json', '--json-schema', BUILD_SCHEMA, '--sandbox', '--mode', 'auto']);
  assert.ok(args.includes('--no-server'));
  assert.deepEqual(args.slice(args.indexOf('--model')), ['--model', 'gemini-4-carbon-high']);
  assert.ok(!args.some((a) => /dangerously|resume|add-dir/.test(a)));
  const { deny, allow } = settingsOf(args).permissions;
  assert.deepEqual(deny, ['mcp(*)', 'read_url(*)', 'execute_url(*)', 'download_url(*)', ...NAMES.map((n) => `write_file(${join(copy, n)})`)]);
  assert.deepEqual(allow, ['read_file(/code/shop/.git)']);
  const again = antigravityArgs({ prompt: 'Go on.', resume: true, sessionId: 's-1', model: null, cwd: copy });
  assert.deepEqual(again.slice(again.indexOf('--resume')), ['--resume', 's-1']);
  assert.ok(again.includes('--sandbox') && !again.includes('--model'));
});

test('a link in those folders closes what it leads to in the copy', () => {
  const copy = realpathSync(tmp('copy'));
  mkdirSync(join(copy, 'tools', 'agents', 'plugins'), { recursive: true });
  mkdirSync(join(copy, 'shared', 'skills'), { recursive: true });
  mkdirSync(join(copy, '.gemini'));
  symlinkSync('tools/agents', join(copy, '.agents'));
  symlinkSync('../../../shared', join(copy, 'tools', 'agents', 'plugins', 'shared'));
  symlinkSync('/usr/share', join(copy, '.gemini', 'far'));
  symlinkSync('nowhere', join(copy, '.gemini', 'dead'));
  symlinkSync('..', join(copy, '.gemini', 'loop'));
  const closed = closedPaths(copy);
  for (const n of [...NAMES, 'tools/agents', 'shared']) assert.ok(closed.includes(join(copy, n)), n);
  assert.ok(!closed.some((p) => p.startsWith('/usr')), 'outside of the copy it cannot write anyway');
  assert.ok(!closed.includes(copy), 'the copy itself stays open');
  assert.ok(closed.includes(join(copy, '.gemini', 'dead')) || closed.includes(join(copy, '.gemini')));
});

test('a path with a rule\'s own signs in it is not made a rule', () => {
  assert.throws(() => closedPaths('/code/a)b'), /folder's name/);
});

test('a run: its session, its answer, and a feed the app can show', async () => {
  const events: Record<string, unknown>[] = [];
  const answer = { outcome: 'done', summary: 'Added it.', test_steps: [], why: '' };
  const c = cli({ runs: [{ do: 'echo hi > a.txt; echo said', answer }] });
  const end = await c.start({ onEvent: (e) => events.push(e) }).done;
  assert.equal(end.exitCode, 0);
  const [s] = c.starts();
  assert.deepEqual({ ...end.facts, structured: undefined }, { init: true, mcpConnected: null, signedOut: false, limitedUntil: null, error: null, servers: [], session: s.sessionId, structured: undefined });
  assert.deepEqual(end.facts.structured, answer);
  assert.equal(s.cwd, c.copy);
  assert.match(readFileSync(c.log, 'utf8'), /"event":"init"/, 'the log is as it came');
  const state: FeedState = { tools: new Map() };
  const feed = events.flatMap((e) => entriesOf(e, state));
  assert.deepEqual(feed.map((e) => [e.kind, e.data.name ?? e.data.text]), [['tool', 'Bash'], ['result', 'said'], ['text', 'Added it.']]);
  assert.equal(feed[0].data.summary, 'echo hi > a.txt; echo said');
});

test('its tools by the names the feed knows, and nothing of a secret file', () => {
  const events: Record<string, unknown>[] = [];
  const r = antigravityReader((e) => events.push(e));
  const tool = (index: number, name: string, parameters: Record<string, unknown>, output: string, state = 'DONE') => r.line(JSON.stringify({ event: 'step_update', step_update: { step_index: index, state, step_type: 'tool', tool_name: name, tool_info: { name, parameters, ...(state === 'ERROR' ? { error: { type: 'TOOL_ERROR', message: output } } : { output }) } } }));
  tool(1, 'read_file', { Path: '/w/.env' }, 'KEY=abc');
  tool(2, 'edit_file', { Path: '/w/src/a.ts' }, '');
  tool(3, 'run_command', { CommandLine: 'cat .env' }, 'Command exited with code 0.\n\nCommand output:\nKEY=abc');
  tool(4, 'grep_search', { Query: 'x', SearchPath: '/w' }, 'permission denied', 'ERROR');
  const state: FeedState = { tools: new Map() };
  const feed = events.flatMap((e) => entriesOf(e, state));
  assert.doesNotMatch(JSON.stringify(feed), /KEY=abc/);
  assert.deepEqual(feed.filter((e) => e.kind !== 'result').map((e) => [e.kind, e.data.name]), [['tool', 'Read'], ['edit', 'Edit'], ['tool', 'Bash'], ['tool', 'Grep']]);
  assert.equal(feed.at(-1)!.data.ok, false);
});

test('signed out, a session that is gone, an error, and output that is none', async () => {
  const out = cli({ out: true });
  const a = (await out.start().done).facts;
  assert.deepEqual([a.init, a.signedOut], [false, true]);
  const gone = (await cli().start({ resume: true, sessionId: 'old' }).done).facts;
  assert.deepEqual([gone.init, gone.signedOut], [false, false]);
  assert.match(gone.error!, /not found/);
  const failed = (await cli({ runs: [{ error: 'the model is overloaded' }] }).start().done).facts;
  assert.deepEqual([failed.init, failed.limitedUntil, failed.error], [true, null, 'the model is overloaded']);
  const r = antigravityReader();
  for (const line of ['', 'not json', '{"event":"result"}', '{"event":"init"}', '[]', 'null']) r.line(line);
  assert.equal(r.facts().init, true);
});

test('at its limit: until when, for the group of its model', async () => {
  const resets = new Date(Math.ceil(Date.now() / 1000) * 1000 + 3_600_000).toISOString();
  const c = cli({ runs: [{ error: 'RESOURCE_EXHAUSTED' }], left: 0, resets });
  assert.equal((await c.start().done).facts.limitedUntil, Date.parse(resets));
  assert.equal(await c.driver.limitedUntil('gemini-4-carbon-high'), Date.parse(resets));
  assert.equal(await c.driver.limitedUntil('claude-sonnet-5-5-low'), null, 'another limit');
  assert.equal(await cli({ left: 0.4, resets }).driver.limitedUntil(null), null);
  assert.equal(await cli({ left: 0, resets: '2020-01-01T00:00:00Z' }).driver.limitedUntil(null), null, 'over by now');
});

test('is it there: its version, never who is signed in', async () => {
  const c = cli();
  assert.deepEqual(await c.driver.check(), { ok: true, detail: '9.9.9' });
  assert.deepEqual(await c.driver.models(), ['gemini-4-carbon-high', 'claude-sonnet-5-5-low']);
  c.set({ out: true });
  const said = await c.driver.check();
  assert.equal(said.ok, false);
  assert.match(said.detail, /signed out.*agy login/);
  assert.doesNotMatch(said.detail, /@/);
  const none = new AntigravityDriver({ on: true, command: '/nowhere/agy' }, {});
  assert.match((await none.check()).detail, /not installed/);
  assert.deepEqual(await none.models(), []);
});

test('a stop ends it', { timeout: 20_000 }, async () => {
  const c = cli({ runs: [{ do: 'true', wait: true }] });
  const agent = c.start({ onEvent: () => agent.stop() });
  const end = await agent.done;
  assert.deepEqual([end.exitCode, end.facts.limitedUntil], [null, null]);
});
