// One git operation at a time per repository, across processes, and never locked for good by a crash.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { lockPath, withRepoLock } from '../runner/lock.ts';

const TAKER = join(import.meta.dirname, 'support', 'lock-taker.ts');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function places() {
  const home = mkdtempSync(join(tmpdir(), 'plandesk-lock-'));
  const repo = mkdtempSync(join(tmpdir(), 'plandesk-lock-repo-'));
  return { home, repo, file: lockPath(home, repo) };
}

/** The id of a process that has ended. */
function deadPid(): number {
  const r = spawnSync(process.execPath, ['-e', '']);
  assert.equal(r.status, 0);
  return r.pid;
}

function leave(file: string, lock: { pid: number; at: number }) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ ...lock, token: 'left-behind' }));
}

test('one holder at a time', async () => {
  const { home, repo, file } = places();
  const other = mkdtempSync(join(tmpdir(), 'plandesk-lock-other-'));
  const log: string[] = [];
  const hold = (name: string, ms: number) => async () => {
    log.push(`start ${name}`);
    assert.ok(existsSync(file), 'the lock file exists while it is held');
    await sleep(ms);
    log.push(`end ${name}`);
    return name;
  };
  const [a, b, c] = await Promise.all([
    withRepoLock(home, repo, hold('a', 120)),
    withRepoLock(home, repo, hold('b', 10)),
    // Another repository is not held up.
    withRepoLock(home, other, async () => {
      log.push('other');
      return 'c';
    }),
  ]);
  assert.deepEqual([a, b, c], ['a', 'b', 'c']);
  assert.deepEqual(log.filter((l) => l !== 'other'), ['start a', 'end a', 'start b', 'end b']);
  assert.ok(log.indexOf('other') < log.indexOf('end a'), log.join(', '));
  assert.equal(existsSync(file), false, 'released');
});

test('a lock left by a dead process is taken over', async () => {
  const { home, repo, file } = places();
  leave(file, { pid: deadPid(), at: Date.now() - 1000 });
  const started = Date.now();
  assert.equal(await withRepoLock(home, repo, async () => 'ran'), 'ran');
  assert.ok(Date.now() - started < 2000, 'without waiting for the lock to grow old');
  assert.equal(existsSync(file), false);
});

test('a lock older than 10 minutes is taken over even when its process id is alive', async () => {
  const { home, repo, file } = places();
  // This process is alive, but nothing holds a lock for eleven minutes: the id was given to another program.
  leave(file, { pid: process.pid, at: Date.now() - 11 * 60_000 });
  assert.equal(await withRepoLock(home, repo, async () => 'ran'), 'ran');

  // Nine minutes with a live process is a holder at work: it is waited for, not pushed aside.
  leave(file, { pid: process.pid, at: Date.now() - 9 * 60_000 });
  await assert.rejects(
    withRepoLock(home, repo, async () => 'ran', { waitMs: 300 }),
    (e: Error) => e.message.includes(String(process.pid)) && /locked/.test(e.message),
  );
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).token, 'left-behind', 'the holder still has it');
});

test('two takers of a stale lock: exactly one wins', async () => {
  const { home, repo, file } = places();
  const log = join(home, 'order.log');
  for (let round = 0; round < 3; round++) {
    writeFileSync(log, '');
    leave(file, { pid: deadPid(), at: Date.now() - 5000 });
    const startAt = Date.now() + 600;
    const takers = Array.from({ length: 4 }, () =>
      spawn(process.execPath, ['--disable-warning=ExperimentalWarning', TAKER, home, repo, log, '60', String(startAt)], { stdio: ['ignore', 'ignore', 'pipe'] }),
    );
    const results = await Promise.all(
      takers.map(
        (t) =>
          new Promise<{ code: number | null; err: string }>((resolve) => {
            let err = '';
            t.stderr.on('data', (d) => (err += d));
            t.on('close', (code) => resolve({ code, err }));
          }),
      ),
    );
    for (const r of results) assert.equal(r.code, 0, r.err);
    const lines = readFileSync(log, 'utf8').trim().split('\n');
    assert.equal(lines.length, 8, lines.join(' | '));
    // Each start is followed by its own end: nobody was inside together with another.
    for (let i = 0; i < lines.length; i += 2) {
      const [, pid] = lines[i].split(' ');
      assert.equal(lines[i], `start ${pid}`, lines.join(' | '));
      assert.equal(lines[i + 1], `end ${pid}`, lines.join(' | '));
    }
    assert.equal(new Set(lines.map((l) => l.split(' ')[1])).size, 4, 'and everyone got a turn');
    assert.equal(existsSync(file), false);
  }
});

test('the lock is released when the function throws', async () => {
  const { home, repo, file } = places();
  await assert.rejects(
    withRepoLock(home, repo, async () => {
      throw new Error('git failed');
    }),
    /git failed/,
  );
  assert.equal(existsSync(file), false);
  assert.equal(await withRepoLock(home, repo, async () => 'next'), 'next');
});

test('half a lock file is not a holder for long', async () => {
  const { home, repo, file } = places();
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, '{"pid": 12');
  // Just written: its owner may be about to finish writing it. A few seconds old: nobody is.
  await assert.rejects(withRepoLock(home, repo, async () => 'ran', { waitMs: 200 }), /locked/);
  assert.equal(await withRepoLock(home, repo, async () => 'ran', { waitMs: 200, now: () => Date.now() + 10_000 }), 'ran');
});
