// Antigravity's CLI as the runner starts it: closed off from the owner's tool servers, the web, and
// whatever would start a program outside of its sandbox; and what is read from its output.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AntigravityDriver, antigravityArgs, antigravityReader, BUILD_SCHEMA, closedPaths, NotForAntigravity } from '../runner/antigravity.ts';
import type { RunSpec } from '../runner/drivers.ts';
import { entriesOf, type FeedState } from '../runner/feed.ts';
import { fakeAgyCommand } from './support/runner.ts';
import { tmp } from './support/git.ts';

const NAMES = ['.agents', '.agent', '_agents', '_agent', '.gemini', '.claude', '.mcp.json', '.git'];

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

test('a copy that is reached through a link is closed under both of its names', () => {
  const place = realpathSync(tmp('place'));
  mkdirSync(join(place, 'real', 'copy'), { recursive: true });
  symlinkSync('real', join(place, 'by-link'));
  const closed = closedPaths(join(place, 'by-link', 'copy'));
  for (const n of NAMES) for (const way of ['real', 'by-link']) assert.ok(closed.includes(join(place, way, 'copy', n)), `${way}/${n}`);
  symlinkSync('../src', (mkdirSync(join(place, 'real', 'copy', '.agents')), join(place, 'real', 'copy', '.agents', 'plugins')));
  assert.throws(() => closedPaths(join(place, 'by-link', 'copy')), NotForAntigravity);
  assert.throws(() => closedPaths(join(place, 'nowhere')), /ENOENT/);
});

test('links in those folders: to each other or out of the copy they are fine, into the open part of it they are not', () => {
  const make = (links: Record<string, string>) => {
    const copy = realpathSync(tmp('copy'));
    for (const folder of ['.agents/skills', '.gemini', 'src/agents', 'a']) mkdirSync(join(copy, folder), { recursive: true });
    for (const [at, to] of Object.entries(links)) symlinkSync(to, join(copy, at));
    return () => closedPaths(copy);
  };
  const outside = realpathSync(tmp('outside'));
  for (const fine of [{ '.agent': '.agents' }, { '.gemini/skills': '../.agents/skills' }, { '.agents/far': '/usr/share' }, { '.agents/gone': 'nothing' }, { 'src/x': '../.agents' }] as Record<string, string>[]) assert.doesNotThrow(make(fine), JSON.stringify(fine));
  symlinkSync(outside, join(outside, 'loop'));
  const back = make({ 'a/out': outside, '.agents/plugins': '../a/out' });
  for (const [links, what] of [
    [{ _agents: 'src/agents' }, 'the folder itself'],
    [{ '.agents/plugins': '../src/agents' }, 'one in it'],
    [{ '.agents/skills/deep': '../../later/x' }, 'to what is not there yet'],
    [{ '.agents/plugins': '..' }, 'to the copy itself'],
    [{ '.agents/plugins': '../..' }, 'to what the copy is in'],
    [{ '.agents/plugins': '../.gemini/on', '.gemini/on': '../a/two', 'a/two': '../src/agents' }, 'over several links'],
    [{ '.agents/round': 'round' }, 'in a circle'],
  ] as [Record<string, string>, string][]) assert.throws(make(links), (e: Error) => e instanceof NotForAntigravity && /leads? to/.test(e.message), what);
  // The way out goes over a link that the agent could lead elsewhere.
  assert.throws(back, NotForAntigravity);
});

test('a path with a rule\'s own signs in it is not made a rule', () => {
  const odd = join(realpathSync(tmp('odd')), 'a)b');
  mkdirSync(odd);
  assert.throws(() => closedPaths(odd), (e: Error) => e instanceof NotForAntigravity && /folder's name/.test(e.message));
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

test('a run that ends because it reached for something it may not do says so', () => {
  const reader = antigravityReader();
  reader.line(JSON.stringify({ event: 'init', conversation_id: 'c-1', init: {} }));
  reader.line(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: '', denied_actions: [{ action: 'write_file', display_name: 'Edit' }, { action: 'write_file', display_name: 'Edit' }] } }));
  assert.match(reader.facts().error!, /may not do \(Edit\).*ends its run/);
  const fine = antigravityReader();
  fine.line(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', structured_output: { outcome: 'done' }, denied_actions: [{ action: 'write_file', display_name: 'Edit' }] } }));
  assert.equal(fine.facts().error, null, 'it got over it');
});
