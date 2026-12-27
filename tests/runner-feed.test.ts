// The runner's feed of a run: the CLI's events turned into entries for the Agents window,
// written beside the run's log. Whole texts within a bound; what secret files hold is never written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { entriesOf, type FeedState } from '../runner/feed.ts';
import { namesSecretFile } from '../runner/secretFiles.ts';
import { feedPath, watchRun } from '../runner/watch.ts';
import type { RunOutcome } from '../runner/run.ts';
import { tmp } from './support/git.ts';

const fresh = (): FeedState => ({ tools: new Map() });
const assistant = (...content: unknown[]) => ({ type: 'assistant', message: { role: 'assistant', content } });
const results = (...content: unknown[]) => ({ type: 'user', message: { role: 'user', content } });
const toolUse = (id: string, name: string, input: unknown) => ({ type: 'tool_use', id, name, input });
const toolResult = (id: string, content: unknown, is_error = false) => ({ type: 'tool_result', tool_use_id: id, content, is_error });

test('entriesOf turns a stream into short entries', () => {
  const s = fresh();
  const said = entriesOf(
    assistant(
      { type: 'thinking', thinking: 'The crosshair is synced through one store.', signature: 'x' },
      { type: 'thinking', thinking: '', signature: 'y' },
      { type: 'text', text: 'Starting.' },
      toolUse('t1', 'Bash', { command: 'npm test', description: 'Run the tests' }),
      toolUse('t2', 'Read', { file_path: '/w/src/sync.ts' }),
      toolUse('t3', 'Edit', { file_path: '/w/src/sync.ts', old_string: 'old', new_string: 'new' }),
      toolUse('t4', 'MultiEdit', { file_path: '/w/a.ts', edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'c', new_string: 'd\ne' }] }),
      toolUse('t5', 'Write', { file_path: '/w/new.ts', content: 'one\ntwo\nthree\n' }),
      toolUse('t6', 'mcp__pm__report_progress', { task_id: 7, note: 'Sync works' }),
    ),
    s,
  );
  assert.deepEqual(
    said.map((e) => e.kind),
    ['thinking', 'text', 'tool', 'tool', 'edit', 'edit', 'edit', 'tool'],
  );
  assert.deepEqual(said[0].data, { text: 'The crosshair is synced through one store.' });
  assert.equal(said[2].data.summary, 'npm test');
  assert.equal(said[3].data.summary, '/w/src/sync.ts');
  assert.deepEqual(said[4].data, { id: 't3', name: 'Edit', file: '/w/src/sync.ts', diff: '-old\n+new', added: 1, removed: 1 });
  assert.equal(said[5].data.added, 3);
  assert.equal(said[5].data.removed, 2);
  assert.deepEqual([said[6].data.diff, said[6].data.added, said[6].data.removed], ['+one\n+two\n+three', 3, 0]);
  assert.equal(said[7].data.name, 'mcp__pm__report_progress');
  assert.match(said[7].data.summary as string, /Sync works/);

  const back = entriesOf(
    results(
      toolResult('t1', Array.from({ length: 100 }, (_, i) => `line ${i}`).join('\n')),
      toolResult('t2', [{ type: 'image', source: {} }]),
      toolResult('t6', [{ type: 'text', text: 'Recorded.' }], true),
    ),
    s,
  );
  assert.deepEqual(back.map((e) => e.kind), ['result', 'result', 'result']);
  // The whole output, not its first lines.
  assert.equal((back[0].data.text as string).split('\n').length, 100);
  assert.deepEqual([back[1].data.image, back[1].data.text], [true, '[image]']);
  assert.equal(back[2].data.ok, false);
  // Events of other kinds say nothing here.
  assert.deepEqual(entriesOf({ type: 'system', subtype: 'init' }, s), []);
  assert.deepEqual(entriesOf({ type: 'user', tool: 'x', text: 'old shape' }, s), []);
});

test('a submit_for_review refusal and a pass give gate entries', () => {
  const s = fresh();
  entriesOf(assistant(toolUse('g1', 'mcp__pm__submit_for_review', { task_id: 7 }), toolUse('g2', 'mcp__pm__submit_for_review', { task_id: 7 })), s);
  const back = entriesOf(results(toolResult('g1', 'Blocked by a hook: the tests failed', true), toolResult('g2', 'Handed in.')), s);
  const gates = back.filter((e) => e.kind === 'gate').map((e) => e.data);
  assert.deepEqual(gates, [
    { passed: false, text: 'Blocked by a hook: the tests failed' },
    { passed: true, text: '' },
  ]);
});

test('a Write of 1 MB gives an edit entry cut at 512 000 characters, and says so', () => {
  const [e] = entriesOf(assistant(toolUse('w', 'Write', { file_path: '/w/big.json', content: 'x'.repeat(100) + '\n' + 'y'.repeat(1_000_000) })), fresh());
  assert.equal(e.kind, 'edit');
  assert.equal((e.data.diff as string).length, 512_000);
  assert.equal(e.data.cut, true);
});

test('what a secret file holds is never sent: its reads, its edits, and a command that prints it', () => {
  const s = fresh();
  const said = entriesOf(
    assistant(
      toolUse('r1', 'Read', { file_path: '/w/.env' }),
      toolUse('r2', 'Read', { file_path: '/w/config/credentials.json' }),
      toolUse('r3', 'Read', { file_path: '/w/src/app.ts' }),
      toolUse('e1', 'Write', { file_path: '/w/.env.local', content: 'STRIPE=sk_live_x\n' }),
      toolUse('e2', 'Edit', { file_path: '/home/me/.ssh/id_ed25519', old_string: 'a', new_string: 'b' }),
      toolUse('b1', 'Bash', { command: 'cat .env.production | head' }),
      toolUse('b2', 'Bash', { command: 'cat server.pem' }),
    ),
    s,
  );
  const edits = said.filter((e) => e.kind === 'edit').map((e) => e.data);
  assert.deepEqual(edits.map((e) => [e.file, e.diff]), [['/w/.env.local', ''], ['/home/me/.ssh/id_ed25519', '']]);
  const back = entriesOf(
    results(toolResult('r1', 'A=1'), toolResult('r2', '{"k":1}'), toolResult('r3', 'export {}'), toolResult('b1', 'SECRET_THING=1'), toolResult('b2', 'BEGIN')),
    s,
  );
  assert.deepEqual(back.map((e) => e.data.text), ['[a secret file: not shown]', '[a secret file: not shown]', 'export {}', '[a secret file: not shown]', '[a secret file: not shown]']);
});

test('the secret-file check also covers wildcards, other path fields, environment dumps and long commands', () => {
  const s = fresh();
  const calls: [string, string, Record<string, unknown>][] = [
    ['w1', 'Bash', { command: 'cat .env*' }],
    ['w2', 'Bash', { command: 'printenv' }],
    ['w3', 'Bash', { command: 'env | sort' }],
    ['w4', 'Grep', { pattern: 'KEY', path: '.env.local' }],
    ['w5', 'Glob', { pattern: '**/*.pem' }],
    ['w6', 'Bash', { command: `echo ${'x'.repeat(5000)} && cat .env` }],
    ['ok1', 'Bash', { command: 'env FOO=1 npm test' }],
  ];
  entriesOf(assistant(...calls.map(([id, name, input]) => toolUse(id, name, input))), s);
  const back = entriesOf(results(...calls.map(([id]) => toolResult(id, 'out'))), s);
  assert.deepEqual(back.map((e) => e.data.text), [...Array(6).fill('[a secret file: not shown]'), 'out']);
});

test('a result that names a secret file anywhere is not sent at all', () => {
  const s = fresh();
  const searches = ['g1', 'g2', 'g3', 'ok'];
  entriesOf(assistant(...searches.map((id) => toolUse(id, 'Grep', { pattern: 'TOKEN', path: '.', output_mode: 'content' }))), s);
  const back = entriesOf(
    results(
      toolResult('g1', 'src/a.ts:3:findToken(text)\n.env:2:TOKEN=abc'),
      // grep's context lines: path-line-text
      toolResult('g2', 'src/a.ts-2-// before\nconfig/.env.prod-1-X=1'),
      toolResult('g3', 'deploy/secrets.json:4:"k"'),
      toolResult('ok', 'src/a.ts:3:findToken(text)'),
    ),
    s,
  );
  assert.deepEqual(back.map((e) => e.data.text), ['[a secret file: not shown]', '[a secret file: not shown]', '[a secret file: not shown]', 'src/a.ts:3:findToken(text)']);
});

test('a command that writes a secret file is sent without its text', () => {
  const s = fresh();
  const said = entriesOf(
    assistant(
      toolUse('h1', 'Bash', { command: "cat > .env <<'EOF'\nSESSION_KEY=9f8e7d\nDB_PASS=hunter2\nEOF" }),
      toolUse('h2', 'Bash', { command: 'echo "SENTRY_DSN=https://abc@sentry.io/1" >> .env.local' }),
    ),
    s,
  );
  for (const e of said) {
    const summary = e.data.summary as string;
    assert.ok(!/9f8e7d|hunter2|abc@sentry/.test(summary), summary);
    assert.match(summary, /^(cat|echo) /);
    assert.match(summary, /secret file/);
  }
});

test('ordinary code that says key or credentials is sent; secret files and folders are not', () => {
  const s = fresh();
  const ordinary = ["if (event.key === 'Enter') submit();", "fetch(url, { credentials: 'include' });", 'const item = { key: 1 }; use(item.key);'];
  const secret = ['config/credentials.json:1:{}', '.aws/credentials', 'certs/server.key', 'deploy/secrets/prod.yaml:2:db: x', 'secrets.json:3:"k"', '.env:2:X=1'];
  const all = [...ordinary, ...secret];
  entriesOf(assistant(...all.map((_, i) => toolUse(`r${i}`, 'Read', { file_path: `/w/src/file${i}.ts` }))), s);
  const back = entriesOf(results(...all.map((text, i) => toolResult(`r${i}`, text))), s);
  assert.deepEqual(back.map((e) => e.data.text), [...ordinary, ...secret.map(() => '[a secret file: not shown]')]);
  assert.equal(namesSecretFile('/w/src/handler.ts'), false);
  for (const p of ['/w/certs/server.key', '/home/me/.aws/credentials', '/w/config/credentials.json', '/w/secrets/prod.yaml']) assert.ok(namesSecretFile(p), p);
});

test("a tool that names a secret file shows its name and that file, never its input", () => {
  const s = fresh();
  const [e] = entriesOf(assistant(toolUse('m1', 'mcp__fs__write_file', { path: '/w/.env', content: 'DB_URL=postgres://u@h/db\nSIGNING=7c1e9d0b' })), s);
  const summary = e.data.summary as string;
  assert.ok(!/7c1e9d0b|postgres/.test(summary), summary);
  assert.match(summary, /secret file/);
  // A read keeps showing the path it read.
  const [r] = entriesOf(assistant(toolUse('m2', 'Read', { file_path: '/w/.env' })), s);
  assert.equal(r.data.summary, '/w/.env');
});

test('an ordinary output is shown as it is: secret shapes are not blanked on the Mac', () => {
  const s = fresh();
  entriesOf(assistant(toolUse('p', 'Bash', { command: 'cat config.txt' })), s);
  const [r] = entriesOf(results(toolResult('p', 'password=hunter2')), s);
  assert.equal(r.data.text, 'password=hunter2');
});

const OUTCOME: RunOutcome = { exitCode: 0, facts: { init: true, mcpConnected: true, signedOut: false, limitedUntil: null, error: null, servers: [] }, timedOut: false, gatePassed: false, sessionId: 's', logPath: '', started: true, failure: null, worktree: '/w', branch: 'pm/7', fresh: null, workGone: null, result: null, built: null, late: false };
const runOf = (home: string) =>
  watchRun({ home, taskId: 7, runId: 'r1', step: 'build:2', profile: 'claude2', model: 'opus', effort: 'high', resumed: true, title: 'Fix the chart', project: 'shop', taskUrl: 'https://desk.example/#/t/7' });

test("watchRun writes a start, the entries and an end to the run's feed file", async () => {
  const home = tmp('home');
  const w = runOf(home);
  w.started({ worktree: '/w/task-7', branch: 'pm/7-fix', base: 'origin/main' });
  w.event(assistant({ type: 'text', text: 'Working.' }));
  w.event({ type: 'result', is_error: false, total_cost_usd: 0.42, usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 0 } });
  await w.ended(OUTCOME);
  const lines = readFileSync(feedPath(home, 7, 'r1'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l) => l.kind), ['run', 'text', 'run']);
  assert.deepEqual(lines.map((l) => l.seq), [1, 2, 3]);
  const start = lines[0].data;
  assert.deepEqual(
    [start.phase, start.task_id, start.title, start.project, start.task_url, start.worktree, start.branch, start.base, start.step, start.profile, start.resumed],
    ['start', 7, 'Fix the chart', 'shop', 'https://desk.example/#/t/7', '/w/task-7', 'pm/7-fix', 'origin/main', 'build:2', 'claude2', true],
  );
  const end = lines[2].data;
  assert.deepEqual([end.phase, end.outcome, end.cost_usd, end.tokens], ['end', 'ok', 0.42, 115]);
});

test('a write that fails never reaches the run', async () => {
  const home = join(tmp('home'), 'not-a-folder');
  writeFileSync(home, 'a file where the home should be');
  const w = runOf(home);
  w.started({ worktree: '/w', branch: 'pm/7', base: 'origin/main' });
  w.event(assistant({ type: 'text', text: 'Working.' }));
  await w.ended(OUTCOME);
});

test('a secret file named past the first 64 KB of an answer or a command is still hidden', () => {
  const s = fresh();
  const long = 'x'.repeat(70_000);
  entriesOf(assistant(toolUse('g', 'Grep', { pattern: 'API', path: '.', output_mode: 'content' }), toolUse('c', 'Bash', { command: `echo ${long} && cat .env` })), s);
  const back = entriesOf(results(toolResult('g', `${'src/a.ts:1:ok\n'.repeat(12_000)}./.env:3:API_SECRET=abc`), toolResult('c', 'API_SECRET=abc')), s);
  assert.deepEqual(back.map((e) => e.data.text), ['[a secret file: not shown]', '[a secret file: not shown]']);
});
