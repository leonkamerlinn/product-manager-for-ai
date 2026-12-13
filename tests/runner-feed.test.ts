// The runner's live feed of a run: the CLI's events turned into short entries, secrets blanked,
// and sent to Plan desk in batches that never make the run wait.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { entriesOf, type FeedState } from '../runner/feed.ts';
import { feedSender } from '../runner/feedSender.ts';
import { namesSecretFile, redact } from '../runner/redact.ts';
import { watchRun } from '../runner/watch.ts';
import type { RunnerClient } from '../runner/client.ts';
import type { AgentEntryIn } from '../server/domain/types.ts';
import { until } from './support/runner.ts';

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
  const lines = (back[0].data.text as string).split('\n');
  assert.equal(lines.length, 40);
  assert.ok((back[0].data.text as string).length <= 2048);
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

test('a Write of 1 MB gives an edit entry of at most 16 KB', () => {
  const [e] = entriesOf(assistant(toolUse('w', 'Write', { file_path: '/w/big.json', content: 'x'.repeat(100) + '\n'.repeat(1) + 'y'.repeat(1_000_000) })), fresh());
  assert.equal(e.kind, 'edit');
  assert.ok((e.data.diff as string).length <= 16 * 1024);
  assert.ok(JSON.stringify(e).length < 17 * 1024);
});

test('redact blanks the known secret shapes', () => {
  const cases = [
    'Authorization: Bearer abc.def-123',
    'key sk-abcdefghijklmnop',
    'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    'github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz',
    'AKIAABCDEFGHIJKLMNOP',
    '-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----',
    'password=hunter2',
    'token: abc123',
    'API_KEY="s3cr3t"',
    'DATABASE_PASSWORD=hunter2',
    '{"apiKey": "abc123"}',
    'git clone https://deploy:hunter2@github.com/acme/shop.git',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123signature',
    'xoxb-1234567890-abcdefghij',
    'AIzaSyABCDEFGHIJKLMNOPQRSTUVWXYZ012345678',
    'sk_live_ABCDEFGHIJKLMNOP',
    'npm_abcdefghijklmnopqrstuvwxyz0123456789',
  ];
  for (const c of cases) {
    const out = redact(c);
    assert.match(out, /\[redacted\]/, c);
    for (const secret of ['abc.def-123', 'abcdefghijklmnop', 'abcdefghijklmnopqrstuvwxyz0123456789', 'ABCDEFGHIJKLMNOP', 'MIIabc', 'hunter2', 'abc123', 's3cr3t', 'abcdefghij', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0'])
      if (c.includes(secret)) assert.ok(!out.includes(secret), `${c} → ${out}`);
  }
  assert.equal(redact('npm test passed: 4 tokens left'), 'npm test passed: 4 tokens left');
});

test('feedSender sends by time and by size, and never more than 200 KB a call', async () => {
  const calls: AgentEntryIn[][] = [];
  const sender = feedSender({ send: async (entries) => void calls.push(entries), everyMs: 20 });
  for (let i = 0; i < 60; i++) sender.push({ kind: 'text', data: { text: 'q'.repeat(8000) } });
  await until(() => calls.flat().length === 60, 'every entry sent');
  assert.ok(calls.length >= 3, `${calls.length} calls`);
  for (const c of calls) assert.ok(JSON.stringify(c).length <= 200_000);
  assert.deepEqual(calls.flat().map((e) => e.seq), Array.from({ length: 60 }, (_, i) => i + 1));
  await sender.close();
});

test('feedSender keeps entries while Plan desk is down, sends them in order later, and drops the oldest past 2 MB', async () => {
  let down = true;
  const got: AgentEntryIn[] = [];
  const sender = feedSender({
    send: async (entries) => {
      if (down) throw new Error('Plan desk does not answer');
      got.push(...entries);
    },
    everyMs: 10,
  });
  const started = Date.now();
  for (let i = 0; i < 300; i++) sender.push({ kind: 'text', data: { text: 'r'.repeat(8000) } });
  assert.ok(Date.now() - started < 1000, 'push never waits');
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(got.length, 0);
  assert.ok(sender.dropped() > 0, 'past 2 MB the oldest went');
  down = false;
  await until(() => got.length === 300 - sender.dropped(), 'the rest sent');
  const seqs = got.map((e) => e.seq);
  assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b));
  assert.equal(seqs[0], sender.dropped() + 1);
  await sender.close();
});

test('watchRun sends a run start, the entries and a run end with the outcome', async () => {
  const sent: AgentEntryIn[] = [];
  const client = { addActivity: async (_id: number, b: { entries: AgentEntryIn[] }) => void sent.push(...b.entries), setGitView: async () => {} } as unknown as RunnerClient;
  const w = watchRun({ client, runnerId: 'runner-x-00000001', taskId: 7, runId: 'r1', step: 'build:2', profile: 'claude2', model: 'opus', effort: 'high', resumed: true });
  w.event(assistant({ type: 'text', text: 'Working.' }));
  w.event({ type: 'result', is_error: false, total_cost_usd: 0.42, usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 0 } });
  await w.ended({ exitCode: 0, facts: { init: true, mcpConnected: true, signedOut: false, limitedUntil: null, error: null, servers: [] }, timedOut: false, gatePassed: false, sessionId: 's', logPath: '', started: true, failure: null, worktree: '/w', branch: 'pm/7' });
  assert.deepEqual(sent.map((e) => e.kind), ['run', 'text', 'run']);
  assert.deepEqual(sent[0].data, { phase: 'start', step: 'build:2', profile: 'claude2', model: 'opus', effort: 'high', resumed: true });
  const end = sent[2].data;
  assert.deepEqual([end.phase, end.outcome, end.cost_usd, end.tokens, end.dropped], ['end', 'ok', 0.42, 115, 0]);
  assert.equal(typeof end.duration_ms, 'number');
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
  assert.deepEqual(back.map((e) => e.data.text), ['[a secret file: not sent]', '[a secret file: not sent]', 'export {}', '[a secret file: not sent]', '[a secret file: not sent]']);
});

test('cleaning 64 KB of one long word is quick (the git view cleans diffs that long)', () => {
  const started = Date.now();
  redact('a'.repeat(64_000));
  redact(`password${'b'.repeat(64_000)}`);
  assert.ok(Date.now() - started < 500, `${Date.now() - started} ms`);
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
  assert.deepEqual(back.map((e) => e.data.text), [...Array(6).fill('[a secret file: not sent]'), 'out']);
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
  assert.deepEqual(back.map((e) => e.data.text), ['[a secret file: not sent]', '[a secret file: not sent]', '[a secret file: not sent]', 'src/a.ts:3:findToken(text)']);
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
  assert.deepEqual(back.map((e) => e.data.text), [...ordinary, ...secret.map(() => '[a secret file: not sent]')]);
  assert.equal(namesSecretFile('/w/src/handler.ts'), false);
  for (const p of ['/w/certs/server.key', '/home/me/.aws/credentials', '/w/config/credentials.json', '/w/secrets/prod.yaml']) assert.ok(namesSecretFile(p), p);
});

test('redact also blanks passwords on command lines, Basic auth, session keys and form fills', () => {
  const cases: [string, string][] = [
    ['curl -u admin:hunter2 https://x', 'hunter2'],
    ['mysql -uroot -phunter2 shop', 'hunter2'],
    ['psql --password hunter2', 'hunter2'],
    ['Authorization: Basic YWRtaW46aHVudGVyMg==', 'YWRtaW46aHVudGVyMg=='],
    ['SESSION_KEY=9f8e7d6c', '9f8e7d6c'],
    ['db_pass: hunter2', 'hunter2'],
    ['{"name":"Password","value":"hunter2"}', 'hunter2'],
  ];
  for (const [text, secret] of cases) assert.ok(!redact(text).includes(secret), `${text} → ${redact(text)}`);
  for (const plain of ['mkdir -p build/out', 'ℹ pass 12', 'git push -u origin pm/7-fix']) assert.equal(redact(plain), plain);
});

test('feedSender counts bytes, sends at most 2000 entries a call, and drops a batch Plan desk refuses for good', async () => {
  const sizes: number[] = [];
  const counts: number[] = [];
  const wide = feedSender({ send: async (entries) => void (sizes.push(Buffer.byteLength(JSON.stringify(entries))), counts.push(entries.length)), everyMs: 10 });
  for (let i = 0; i < 40; i++) wide.push({ kind: 'text', data: { text: '漢'.repeat(8000) } });
  for (let i = 0; i < 5000; i++) wide.push({ kind: 'text', data: { text: 'a' } });
  await until(() => counts.reduce((a, b) => a + b, 0) === 5040, 'everything sent', 30_000);
  for (const size of sizes) assert.ok(size <= 200_000, `${size} bytes`);
  for (const n of counts) assert.ok(n <= 2000, `${n} entries`);
  await wide.close();

  const got: AgentEntryIn[] = [];
  let refused = 0;
  const strict = feedSender({
    send: async (entries) => {
      if (entries.some((e) => e.data.text === 'bad')) {
        refused++;
        throw Object.assign(new Error('refused'), { status: 400 });
      }
      got.push(...entries);
    },
    everyMs: 10,
    // One entry a batch: the refused one goes alone.
    maxBatch: 100,
  });
  strict.push({ kind: 'text', data: { text: 'bad' } });
  for (let i = 0; i < 5; i++) strict.push({ kind: 'text', data: { text: `ok ${i}` } });
  await until(() => got.length === 5, 'the later entries sent');
  assert.equal(refused, 1, 'a refused batch is not tried again');
  assert.equal(strict.dropped(), 1);
  await strict.close();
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
