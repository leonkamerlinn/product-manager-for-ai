import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { createProblems, NOTIFY_EVERY_MS, redact } from '../server/problems.ts';
import { DomainError } from '../server/domain/tasks.ts';

const DAY = 24 * 60 * 60 * 1000;

function setup(opts: { now?: () => number; notifyEveryMs?: number } = {}) {
  const db = openDb(':memory:');
  return { db, p: createProblems(db, opts) };
}

const quiet = <T>(fn: () => T): T => {
  const err = console.error;
  const warn = console.warn;
  console.error = () => {};
  console.warn = () => {};
  try {
    return fn();
  } finally {
    console.error = err;
    console.warn = warn;
  }
};

test("repeats group into one row with a count; numbers in the message don't split a group", () => {
  const { p } = setup();
  quiet(() => {
    p.record({ level: 'warning', source: 'claude', where: 'start_implementation', message: 'Task 12 has no accepted plan.' });
    p.record({ level: 'warning', source: 'claude', where: 'start_implementation', message: 'Task 14 has no accepted plan.', context: { task: 14 } });
    p.record({ level: 'warning', source: 'claude', where: 'submit_plan', message: 'Task 12 has no accepted plan.' });
    p.record({ level: 'error', source: 'claude', where: 'start_implementation', message: 'Task 12 has no accepted plan.' });
  });
  const rows = p.list('open');
  assert.equal(rows.length, 3);
  const grouped = rows.find((r) => r.where === 'start_implementation' && r.level === 'warning')!;
  assert.equal(grouped.count, 2);
  assert.equal(grouped.title, 'Task 14 has no accepted plan.', 'the title shows the latest occurrence');
  assert.match(grouped.detail, /task: 14/);
  assert.equal(grouped.came_back, false);
  assert.equal(grouped.task_id, null);
  assert.ok(grouped.first_at <= grouped.last_at);
  assert.equal(rows[0].level, 'error', 'open lists errors first');
});

test('a resolved problem that happens again reopens and is flagged came back', () => {
  const { p } = setup();
  quiet(() => p.record({ level: 'error', source: 'server', where: 'GET /api/x', message: 'boom' }));
  const [row] = p.list('open');
  const resolved = p.resolve(row.id);
  assert.ok(resolved.resolved_at);
  assert.equal(p.list('open').length, 0);
  assert.equal(p.list('resolved').length, 1);

  quiet(() => p.record({ level: 'error', source: 'server', where: 'GET /api/x', message: 'boom' }));
  const back = p.get(row.id);
  assert.equal(back.resolved_at, null);
  assert.equal(back.came_back, true);
  assert.equal(back.count, 2);

  // Resolving again clears the flag; reopen brings it back without one.
  assert.equal(p.resolve(row.id).came_back, false);
  const reopened = p.reopen(row.id);
  assert.equal(reopened.resolved_at, null);
  assert.equal(reopened.came_back, false);
});

test('secrets are redacted and long messages and details are capped', () => {
  assert.equal(redact('Authorization: Bearer abc.DEF-123_x/y='), 'Authorization: Bearer [redacted]');
  assert.equal(redact('key sk-or-v1-0123456789abcdef failed'), 'key [redacted] failed');
  assert.equal(redact('task-12 is fine'), 'task-12 is fine');

  const { p } = setup();
  quiet(() =>
    p.record({
      level: 'error',
      source: 'helper',
      where: 'openrouter',
      message: `401 for sk-or-v1-0123456789abcdef ${'x'.repeat(500)}\nsecond line`,
      stack: `Error: Bearer secret-token-value\n${'    at frame\n'.repeat(3000)}`,
      context: { header: 'Bearer another-secret', model: 'gpt', empty: '', none: undefined },
    }),
  );
  const [row] = p.list('open');
  assert.ok(row.title.length <= 200, 'title is capped');
  assert.ok(!row.title.includes('\n'), 'title is the first line');
  assert.ok(!JSON.stringify(row).includes('sk-or-v1-0123456789abcdef'));
  assert.ok(!JSON.stringify(row).includes('secret-token-value'));
  assert.ok(!JSON.stringify(row).includes('another-secret'));
  assert.ok(row.detail.length <= 16384, 'detail is capped');
  assert.match(row.detail, /model: gpt/);
  assert.match(row.detail, /second line/, 'the full message is kept in the detail');
  assert.doesNotMatch(row.detail, /empty:|none:/, 'empty context values are left out');

  quiet(() => p.record({ level: 'warning', source: 'sign-in', message: 'forged', context: { app: 'Claude\nclient: 10.0.0.1\r\nx' } }));
  const forged = p.list('open').find((r) => r.title === 'forged')!;
  assert.equal(forged.detail, 'app: Claude client: 10.0.0.1 x', 'a context value stays on its own line');
});

test('resolved problems unseen for 30 days are pruned; at most 500 groups are kept, resolved and warnings first', () => {
  let t = Date.parse('2026-11-01T00:00:00Z');
  const { p } = setup({ now: () => t });
  quiet(() => {
    p.record({ level: 'error', source: 'server', message: 'old resolved' });
    p.record({ level: 'error', source: 'server', message: 'old open' });
  });
  const old = p.list('open').find((r) => r.title === 'old resolved')!;
  p.resolve(old.id);
  t += 31 * DAY;
  quiet(() => p.record({ level: 'warning', source: 'server', message: 'new one' }));
  const titles = [...p.list('open'), ...p.list('resolved')].map((r) => r.title).sort();
  assert.deepEqual(titles, ['new one', 'old open'], 'only the old resolved group is pruned');

  // Fill to the cap: 1 resolved, then warnings, then errors.
  const fresh = setup({ now: () => t });
  quiet(() => {
    fresh.p.record({ level: 'error', source: 'server', message: 'resolved error' });
    fresh.p.resolve(fresh.p.list('open')[0].id);
    for (let i = 0; i < 300; i++) {
      t += 1000;
      fresh.p.record({ level: 'error', source: 'server', where: `e${'x'.repeat(i % 7)}`, message: `error ${'y'.repeat(i)}` });
    }
    for (let i = 0; i < 205; i++) {
      t += 1000;
      fresh.p.record({ level: 'warning', source: 'server', message: `warning ${'z'.repeat(i)}` });
    }
  });
  const all = [...fresh.p.list('open'), ...fresh.p.list('resolved')];
  assert.equal(all.length, 500);
  assert.equal(fresh.p.list('resolved').length, 0, 'the resolved group went first');
  assert.equal(fresh.p.list('errors').length, 300, 'no error was dropped');
  assert.equal(fresh.p.list('warnings').length, 200, 'the oldest warnings were dropped');
  assert.ok(fresh.p.list('warnings').every((w) => w.title !== 'warning ' && w.title !== 'warning z'));
});

test('only new or returning problems notify, at most once every 5 seconds', async () => {
  const { p } = setup({ notifyEveryMs: 40 });
  let n = 0;
  p.events.on('problems', () => n++);
  const rec = (message: string) => quiet(() => p.record({ level: 'error', source: 'server', message }));

  rec('A');
  assert.equal(n, 1, 'a new group notifies at once');
  rec('B');
  assert.equal(n, 1, 'a second one within the window waits');
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(n, 2, 'the trailing notification arrives');

  await new Promise((r) => setTimeout(r, 50));
  rec('A');
  rec('A');
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(n, 2, 'a repeat of an open group does not notify');

  const a = p.list('open').find((r) => r.title === 'A')!;
  p.resolve(a.id);
  await new Promise((r) => setTimeout(r, 80));
  const before = n;
  rec('A');
  await new Promise((r) => setTimeout(r, 80));
  assert.ok(n > before, 'a group that came back notifies');
  assert.equal(NOTIFY_EVERY_MS, 5000);
});

test('recording never throws, even on a closed database', () => {
  const { db, p } = setup();
  db.close();
  quiet(() => {
    assert.doesNotThrow(() => p.record({ level: 'error', source: 'server', message: 'after close' }));
    assert.doesNotThrow(() => p.noteClaudeCall('tools/call list_tasks', 'demo'));
    assert.doesNotThrow(() => p.noteRefusedCall());
  });
});

test('filters, resolve, reopen and resolve all', () => {
  const { p } = setup();
  quiet(() => {
    p.record({ level: 'error', source: 'server', message: 'e1' });
    p.record({ level: 'error', source: 'browser', message: 'e2' });
    p.record({ level: 'warning', source: 'sign-in', message: 'w1' });
  });
  assert.equal(p.list('errors').length, 2);
  assert.equal(p.list('warnings').length, 1);
  assert.equal(p.list('open').length, 3);
  assert.equal(p.resolveAll('warnings'), 1);
  assert.equal(p.list('open').length, 2);
  assert.equal(p.resolveAll('open'), 2);
  assert.equal(p.list('resolved').length, 3);
  assert.throws(() => p.list('nope' as never), (e) => e instanceof DomainError && e.code === 'invalid_input');
  assert.throws(() => p.resolveAll('resolved'), (e) => e instanceof DomainError && e.code === 'invalid_input');
  assert.throws(() => p.get(999), (e) => e instanceof DomainError && e.code === 'not_found');
  assert.throws(() => p.resolve(999), (e) => e instanceof DomainError && e.code === 'not_found');
});

test("claude's last call is also stamped per project", () => {
  let t = Date.parse('2026-12-01T10:00:00Z');
  const { p } = setup({ now: () => t });
  assert.equal(p.lastCallAt('demo'), null);
  p.noteClaudeCall('x', 'demo');
  assert.equal(p.lastCallAt('demo'), '2026-12-01T10:00:00.000Z');
  assert.equal(p.lastCallAt('other'), null, 'a call for one project says nothing about another');
  t += 60_000;
  p.noteClaudeCall('tools/list');
  assert.equal(p.lastCallAt('demo'), '2026-12-01T10:00:00.000Z', 'a call without a project moves no project stamp');
  p.noteClaudeCall('y', 'demo');
  assert.equal(p.lastCallAt('demo'), '2026-12-01T10:01:00.000Z');
});

test("claude's calls are stamped without notifying; the summary counts open errors and warnings", () => {
  let t = Date.parse('2026-12-01T10:00:00Z');
  const { p } = setup({ now: () => t });
  let n = 0;
  p.events.on('problems', () => n++);
  const s0 = p.summary();
  assert.equal(s0.claude_last_call, null);
  assert.equal(s0.claude_last_refused, null);
  assert.equal(s0.open_errors, 0);
  assert.ok(s0.server_started_at);

  p.noteClaudeCall('wait_for_activity', 'trading-algorithms');
  t += 60_000;
  p.noteRefusedCall();
  assert.equal(n, 0, 'stamping never notifies');
  const s = p.summary();
  assert.deepEqual(s.claude_last_call, { at: '2026-12-01T10:00:00.000Z', what: 'wait_for_activity', project: 'trading-algorithms' });
  assert.deepEqual(s.claude_last_refused, { at: '2026-12-01T10:01:00.000Z' });

  quiet(() => {
    p.record({ level: 'error', source: 'server', message: 'e' });
    p.record({ level: 'warning', source: 'server', message: 'w' });
    p.record({ level: 'warning', source: 'server', message: 'w2' });
  });
  const s2 = p.summary();
  assert.equal(s2.open_errors, 1);
  assert.equal(s2.open_warnings, 2);
});

test('an unclean previous run is reported once, a clean one is not', () => {
  const db = openDb(':memory:');
  const first = createProblems(db);
  first.markRunning();
  assert.equal(first.list('open').length, 0, 'the very first start is clean');
  // Crash: no markStopped.
  const second = createProblems(db);
  quiet(() => second.markRunning());
  const rows = second.list('warnings');
  assert.equal(rows.length, 1);
  assert.match(rows[0].title, /without shutting down cleanly/);
  second.markStopped();
  const third = createProblems(db);
  third.markRunning();
  assert.equal(third.list('warnings')[0].count, 1, 'a clean stop is not reported');
});
