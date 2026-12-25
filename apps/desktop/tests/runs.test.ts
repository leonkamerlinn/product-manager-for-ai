import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from '../../../tests/support/git.ts';
import { addressIn } from '../src/main/address.ts';
import { runFeed, runs } from '../src/main/runs.ts';
import { watchFolder } from '../src/main/watchFolder.ts';

const line = (seq: number, kind: string, data: object, at = '2026-12-25T10:00:00.000Z') => JSON.stringify({ seq, at, kind, data }) + '\n';
const START = { phase: 'start', task_id: 5, title: 'Login', project: 'shop', step: 'build:1', profile: 'claude2', model: 'opus' };

function logs() {
  const home = tmp('home');
  const add = (task: number, name: string, ...lines: string[]) => {
    mkdirSync(join(home, 'logs', `task-${task}`), { recursive: true });
    writeFileSync(join(home, 'logs', `task-${task}`, `${name}.feed.jsonl`), lines.join(''));
  };
  return { home, add };
}

test('past runs: the running one first, then the newest; a file without a start is none', () => {
  const { home, add } = logs();
  add(5, '20261224-100000-000-claim', line(1, 'run', START), line(2, 'run', { phase: 'end', outcome: 'ok' }, '2026-12-24T10:05:00.000Z'));
  add(6, '20261225-100000-000-claim', line(1, 'run', { ...START, task_id: 6, title: 'Cart' }), line(2, 'run', { phase: 'end', outcome: 'failed' }));
  add(5, '20261225-090000-000-build', line(1, 'run', START), line(2, 'text', { text: 'x' }));
  add(7, '20261225-110000-000-build', 'half a li');
  writeFileSync(join(home, 'logs', 'runner.log'), '');
  const all = runs(home, new Set([5]));
  assert.deepEqual(all.map((r) => [r.task, r.name, r.running, r.outcome]), [
    [5, '20261225-090000-000-build', true, null],
    [6, '20261225-100000-000-claim', false, 'failed'],
    [5, '20261224-100000-000-claim', false, 'ok'],
  ]);
  assert.deepEqual([all[0].title, all[0].project, all[0].step, all[0].profile, all[0].model], ['Login', 'shop', 'build:1', 'claude2', 'opus']);
  assert.equal(all[2].ended_at, '2026-12-24T10:05:00.000Z');
  assert.deepEqual(runs(home, new Set(), 1).map((r) => r.task), [6]);
  assert.deepEqual(runs(tmp('none'), new Set()), []);
});

test('a run’s feed: from an entry on, whole lines only, and long texts cut', () => {
  const { home, add } = logs();
  const name = '20261225-090000-000-build';
  add(5, name, line(1, 'run', START), line(2, 'text', { text: 'a' }), line(3, 'result', { id: 'x', ok: true, text: 'y'.repeat(50_000) }), '{"seq":4,"at":"x","ki');
  assert.deepEqual(runFeed(home, 5, name, 0).map((e) => e.seq), [1, 2, 3]);
  const [last] = runFeed(home, 5, name, 2);
  assert.ok((last.data.text as string).length < 20_000);
  assert.equal(last.data.cut, true);
  for (const bad of ['../task-5/' + name, '..', 'a/b']) assert.throws(() => runFeed(home, 5, bad, 0));
  assert.throws(() => runFeed(home, '../x' as unknown as number, name, 0));
});

test('where a dev server says it is, whatever colours it says it in', () => {
  const esc = '\u001b';
  assert.equal(addressIn(`  ${esc}[32m➜${esc}[39m  Local:   ${esc}[36mhttp://localhost:${esc}[1m5173${esc}[22m/${esc}[39m\r\n`), 'http://localhost:5173/');
  assert.equal(addressIn('Listening on http://0.0.0.0:3000'), 'http://localhost:3000');
  assert.equal(addressIn('ready on http://[::]:8080, press q'), 'http://localhost:8080');
  assert.equal(addressIn('started (https://127.0.0.1:8443/app).'), 'https://127.0.0.1:8443/app');
  assert.equal(addressIn('see https://vite.dev/config and wait'), null);
  assert.equal(addressIn('http://localhost.evil.example:80/'), null);
});

test('a change in the folder is told once for a burst, and what git and npm do inside is not', async () => {
  const root = tmp('watch');
  mkdirSync(join(root, 'src'));
  mkdirSync(join(root, 'node_modules'));
  mkdirSync(join(root, '.git/objects'), { recursive: true });
  // The Mac tells of what was made just before the watching began.
  await new Promise((r) => setTimeout(r, 300));
  let told = 0;
  const stop = watchFolder(root, () => void told++, 60);
  try {
    await new Promise((r) => setTimeout(r, 300));
    told = 0;
    writeFileSync(join(root, 'node_modules/x.js'), 'x');
    writeFileSync(join(root, '.git/objects/ab'), 'x');
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(told, 0);
    for (let i = 0; i < 5; i++) appendFileSync(join(root, 'src/a.ts'), 'x');
    await new Promise((r) => setTimeout(r, 400));
    assert.ok(told >= 1 && told <= 2, `${told}`);
    told = 0;
    writeFileSync(join(root, '.git/index'), 'x');
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(told, 1);
  } finally {
    stop();
  }
});
