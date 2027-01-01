// A project whose folder is gone: its tasks wait, without an attempt and without a Problem, and go
// on when it is back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renameSync } from 'node:fs';
import { join } from 'node:path';
import { createChats } from '../runner/chat/chats.ts';
import { loadConfig } from '../runner/config.ts';
import { readPlaces } from '../runner/places.ts';
import { isolateGit, sh, tmp } from './support/git.ts';
import { starts, until } from './support/runner.ts';
import { world } from './support/world.ts';

isolateGit();

const AWAY = 'The folder of alpha is not on this Mac.';

for (const [what, from] of [
  ['is gone', (repo: string) => repo],
  ['has no git any more', (repo: string) => join(repo, '.git')],
] as const) {
  test(`a task of a project whose folder ${what} waits, uses no attempt and reports no problem`, async (t) => {
    const w = await world(t);
    const runner = w.make();
    await runner.start();
    renameSync(from(w.repo), `${from(w.repo)}-away`);
    const id = await w.newTask('Add CSV export');
    await until(async () => (await w.detail(id)).runtime?.state === 'waiting', 'the task to wait');
    await runner.sync();
    await runner.sync();
    const { runtime, task } = await w.detail(id);
    assert.deepEqual([runtime!.detail, runtime!.attempts, task.status], [AWAY, 0, 'draft']);
    assert.deepEqual(runner.status().skipped, [{ task_id: id, reason: AWAY }]);
    assert.equal(w.calls.runtime.filter((c) => c.state === 'waiting').length, 1, 'said once');
    assert.deepEqual(starts(w.record), []);
    assert.deepEqual(w.problems(), []);

    renameSync(`${from(w.repo)}-away`, from(w.repo));
    await runner.sync();
    const done = await w.settled(id, 'waiting_for_me');
    assert.equal(done.runtime!.attempts, 1);
  });
}

test('how the work is handed in is asked again, and stays as it was while the folder is gone', async (t) => {
  const w = await world(t);
  const runner = w.make();
  await runner.start();
  const deliver = async () => (await w.projectRunner()).projects[0].deliver;
  assert.equal(await deliver(), 'branch');
  // As after Publish: nothing in the settings changed.
  sh(w.repo, 'remote', 'set-url', 'origin', 'git@github.com:someone/alpha.git');
  await runner.sync();
  assert.equal(await deliver(), 'pr');
  renameSync(w.repo, `${w.repo}-away`);
  await runner.sync();
  assert.equal(await deliver(), 'pr');
  await runner.stop();
  const next = w.make();
  await next.start();
  assert.equal(await deliver(), 'pr', 'a runner that starts meanwhile knows it from its note');
});

test('the runner notes where its projects are', async (t) => {
  const w = await world(t);
  await w.make().start();
  await until(() => readPlaces(w.home).alpha, 'the note');
  assert.deepEqual(readPlaces(w.home), { alpha: { path: w.repo, github: null } });
});

test('a chat of such a project takes no message, and loses none', async (t) => {
  const w = await world(t);
  const chats = createChats({ home: w.home, config: () => loadConfig(w.home), limits: { until: () => 0, note: () => {} }, closeTasks: async () => [], socket: '/nowhere', onEvent: () => {}, env: { FAKE_CLAUDE: '{}' }, startMs: 200 });
  t.after(() => chats.stop());
  const chat = chats.create({ project: 'alpha', text: 'say Hello.' });
  await until(() => chats.list()[0].state === 'failed', 'the stand-in, which is none for chats, to end');
  renameSync(w.repo, `${w.repo}-away`);
  const before = JSON.stringify(chats.view(chat.id));
  assert.throws(() => chats.send(chat.id, { text: 'And this?' }), { message: AWAY });
  assert.throws(() => chats.create({ project: 'alpha', text: 'Another' }), { message: AWAY });
  assert.equal(JSON.stringify(chats.view(chat.id)), before);
  assert.equal(chats.list().length, 1);
});
