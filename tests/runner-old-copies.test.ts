// The project's folder was deleted and cloned again: the agents' copies of the old one must never
// touch the new one, and nothing that was only in them is lost or believed to be there.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ServerError } from '../runner/client.ts';
import { loadConfig } from '../runner/config.ts';
import { copyState, repairCopies, settleCopy } from '../runner/oldCopies.ts';
import { ensureWorktree, WorkGone, worktreePath } from '../runner/worktree.ts';
import { commit, isolateGit, makeRepoWithRemote, sh, tmp } from './support/git.ts';
import { starts, until } from './support/runner.ts';
import { world } from './support/world.ts';

isolateGit();

const today = () => new Date().toISOString().slice(0, 10);
const cloneAgain = (repo: string, remote: string) => {
  rmSync(repo, { recursive: true });
  sh(tmp('cwd'), 'clone', '-q', remote, repo);
};
const ask = (home: string, repoPath: string, more: Partial<Parameters<typeof ensureWorktree>[0]> = {}) =>
  ensureWorktree({ home, project: 'alpha', repoPath, taskId: 5, title: 'Add CSV export', recordedBranch: null, hasWork: false, ...more });
const refs = (repo: string) => sh(repo, 'for-each-ref', '--format=%(refname) %(objectname)');

test('a commit in a set-aside copy reaches no branch, and the files of the old copy are all there', async () => {
  const { repo, remote } = makeRepoWithRemote();
  const home = tmp('home');
  const old = await ask(home, repo);
  commit(old.path, 'done.txt', 'committed\n');
  writeFileSync(join(old.path, 'open.txt'), 'not committed\n');
  cloneAgain(repo, remote);
  assert.equal(await copyState(repo, old.path), 'foreign');

  const made = await ask(home, repo);
  const place = join(home, 'set-aside', `alpha-${today()}`, 'task-5');
  assert.deepEqual(made, { path: old.path, branch: 'pm/5-add-csv-export', created: true, setAside: place });
  assert.equal(await copyState(repo, made.path), 'ours');
  assert.equal(readFileSync(join(place, 'done.txt'), 'utf8'), 'committed\n');
  assert.equal(readFileSync(join(place, 'open.txt'), 'utf8'), 'not committed\n');
  assert.deepEqual(readdirSync(made.path).sort(), ['.git', 'README.md']);

  const before = refs(repo);
  writeFileSync(join(place, 'late.txt'), 'an agent that was still there\n');
  assert.throws(() => sh(place, 'commit', '-q', '-a', '-m', 'late'), /not a git repository/i);
  assert.equal(refs(repo), before);
  assert.equal(sh(made.path, 'status', '--porcelain'), '');
  assert.equal((await ask(home, repo)).setAside, null, 'once');
});

test('an old copy whose name a new one has in the new repository is told apart', async () => {
  const { repo, remote } = makeRepoWithRemote();
  const [home, other] = [tmp('home'), tmp('home')];
  const old = await ask(home, repo);
  cloneAgain(repo, remote);
  // Git calls both `task-5` inside the repository: a commit in the old one would land on the new one's branch.
  const mine = await ask(other, repo);
  assert.equal(sh(old.path, 'rev-parse', '--abbrev-ref', 'HEAD'), mine.branch, 'what makes it dangerous');
  assert.equal(await copyState(repo, old.path), 'foreign');
  assert.equal(await copyState(repo, mine.path), 'ours');
});

test('a second one of the same day gets a place of its own, and a move that was cut short is finished', async () => {
  const { repo, remote } = makeRepoWithRemote();
  const home = tmp('home');
  for (const n of ['one', 'two', 'three']) {
    const { path } = await ask(home, repo);
    writeFileSync(join(path, 'n.txt'), n);
    cloneAgain(repo, remote);
    // Cut between the two steps: git is off already, the folder still in its place.
    if (n === 'three') renameSync(join(path, '.git'), join(path, '.git-of-the-deleted-folder'));
    await ask(home, repo);
  }
  const day = join(home, 'set-aside', `alpha-${today()}`);
  assert.deepEqual(['task-5', 'task-5-2', 'task-5-3'].map((name) => readFileSync(join(day, name, 'n.txt'), 'utf8')), ['one', 'two', 'three']);
});

test('a repository that was only moved keeps its copies', async () => {
  const { repo } = makeRepoWithRemote();
  const home = tmp('home');
  const { path, branch } = await ask(home, repo);
  const other = await ask(home, repo, { taskId: 6, title: 'Other' });
  writeFileSync(join(path, 'open.txt'), 'not committed\n');
  const moved = join(tmp('elsewhere'), 'alpha');
  renameSync(repo, moved);
  assert.equal(await copyState(moved, path), 'moved');
  assert.deepEqual(await ask(home, moved), { path, branch, created: false, setAside: null });
  assert.equal(sh(path, 'status', '--porcelain'), '?? open.txt');
  assert.equal(await copyState(moved, other.path), 'moved');
  await repairCopies(home, 'alpha', moved);
  assert.equal(sh(other.path, 'rev-parse', '--abbrev-ref', 'HEAD'), 'pm/6-other');
});

test('a copy whose .git an agent made into a link or a folder is set aside, and what it leads to is not written', async () => {
  const { repo } = makeRepoWithRemote();
  const home = tmp('home');
  const mine = join(tmp('mine'), 'settings');
  writeFileSync(mine, 'the owner’s\n');
  const { path } = await ask(home, repo);
  const moved = join(tmp('elsewhere'), 'alpha');
  renameSync(repo, moved);
  rmSync(join(path, '.git'));
  symlinkSync(mine, join(path, '.git'));
  assert.equal(await copyState(moved, path), 'foreign');
  await repairCopies(home, 'alpha', moved);
  assert.ok((await ask(home, moved)).setAside);
  assert.equal(readFileSync(mine, 'utf8'), 'the owner’s\n');

  rmSync(join(path, '.git'));
  symlinkSync(join(home, 'nowhere'), join(path, '.git'));
  assert.equal(await copyState(moved, path), 'foreign', 'a link that leads nowhere');
  unlinkSync(join(path, '.git'));
  mkdirSync(join(path, '.git'));
  assert.equal(await copyState(moved, path), 'foreign');
});

test('a copy whose folder is a link: the link is moved, and the repository it leads to is not touched', async () => {
  const { repo } = makeRepoWithRemote();
  const mine = makeRepoWithRemote().repo;
  const home = tmp('home');
  const { path } = await ask(home, repo);
  rmSync(path, { recursive: true });
  symlinkSync(mine, path);
  assert.equal(await copyState(repo, path), 'foreign');
  await repairCopies(home, 'alpha', repo);
  const { setAside } = await ask(home, repo);
  assert.equal(readlinkSync(setAside!), mine);
  assert.equal(lstatSync(path).isSymbolicLink(), false);
  assert.equal(sh(mine, 'status', '--porcelain'), '', 'still a repository, and nothing new in it');
  // Also one that leads to a copy of this repository: only its own folder is the task's.
  const other = await ask(home, repo, { taskId: 6 });
  rmSync(path, { recursive: true });
  symlinkSync(other.path, path);
  assert.equal(await copyState(repo, path), 'foreign');
});

test('a copy that another repository still has is not taken from it', async () => {
  const { repo, remote } = makeRepoWithRemote();
  const home = tmp('home');
  const { path } = await ask(home, repo);
  // Moved away, and cloned again where it was: the copy is the new clone's. Then the settings name the old one.
  const away = `${repo}-old`;
  renameSync(repo, away);
  sh(tmp('cwd'), 'clone', '-q', remote, repo);
  await ask(home, repo);
  assert.equal(await copyState(away, path), 'foreign');
});

test('a disk that comes back changes nothing, and while it is away nothing is moved', async () => {
  const { repo } = makeRepoWithRemote();
  const home = tmp('home');
  const { path } = await ask(home, repo);
  renameSync(repo, `${repo}-away`);
  await assert.rejects(settleCopy({ home, project: 'alpha', repoPath: repo, copy: path }));
  await assert.rejects(ask(home, repo));
  mkdirSync(repo);
  await assert.rejects(ask(home, repo), 'an empty folder, as a disk leaves one');
  rmSync(repo, { recursive: true });
  renameSync(`${repo}-away`, repo);
  assert.equal((await ask(home, repo)).created, false);
  assert.equal(existsSync(join(home, 'set-aside')), false);
});

test('work that was only in the old folder is not taken for there', async () => {
  const { repo, remote } = makeRepoWithRemote();
  const home = tmp('home');
  const old = await ask(home, repo);
  commit(old.path, 'done.txt', 'committed\n');
  sh(old.path, 'push', '-q', 'origin', old.branch);
  cloneAgain(repo, remote);
  // Its branch is on the remote, and only the runner's own note knows the name.
  const on = await ask(home, repo, { hasWork: true });
  assert.equal(readFileSync(join(on.path, 'done.txt'), 'utf8'), 'committed\n');

  cloneAgain(repo, remote);
  sh(remote, 'branch', '-D', old.branch);
  sh(repo, 'fetch', '-q', '--prune');
  // The remote cannot be asked: nothing is decided, so nothing is moved.
  renameSync(remote, `${remote}-away`);
  await assert.rejects(ask(home, repo, { hasWork: true }), (e: Error) => !(e instanceof WorkGone));
  assert.equal(await copyState(repo, old.path), 'foreign');
  renameSync(`${remote}-away`, remote);
  await assert.rejects(ask(home, repo, { hasWork: true, recordedBranch: old.branch }), (e: Error) => {
    assert.ok(e instanceof WorkGone);
    assert.equal(readFileSync(join(e.setAside, 'done.txt'), 'utf8'), 'committed\n');
    return true;
  });
});

type World = Awaited<ReturnType<typeof world>>;
/** What the task's page has under its notes. */
const notes = async (w: World, id: number) => (await w.detail(id)).progress.filter((p) => p.kind === 'task_note').map((p) => p.text);
/** A built task that the owner sent back, with the runner stopped: its session and its copy are of the folder that is there now. */
async function sentBack(t: TestContext): Promise<{ w: World; id: number; session: string; branch: string }> {
  const w = await world(t);
  const runner = w.make();
  await runner.start();
  const id = await w.newTask('Add CSV export');
  await w.settled(id, 'waiting_for_me');
  await w.accept(id);
  const built = await w.settled(id, 'needs_review');
  await runner.stop();
  assert.equal((await w.api('POST', `/api/tasks/${id}/comments`, { body: 'Not yet.' })).status, 201);
  const { hash } = (await w.api('GET', `/api/tasks/${id}/preview?kind=review_changes`)).data;
  assert.equal((await w.api('POST', `/api/tasks/${id}/send`, { kind: 'review_changes', hash })).status, 200);
  writeFileSync(w.modeFile, 'hang');
  return { w, id, session: built.runtime!.session_id!, branch: built.git!.branch! };
}

test('a task with its branch on the remote goes on in a new session', async (t) => {
  const { w, id, session, branch } = await sentBack(t);
  sh(w.repo, 'push', '-q', 'origin', branch);
  cloneAgain(w.repo, w.remote);
  const before = starts(w.record).length;
  await w.make().start();
  const run = await until(() => starts(w.record)[before], 'the agent to start');
  assert.equal(run.resumed, false);
  assert.notEqual(run.sessionId, session);
  assert.equal(existsSync(join(w.worktree(id), `task-${id}.txt`)), true, 'with the work');
  assert.equal((await w.detail(id)).runtime!.attempts, 1, 'setting the old copy aside was no attempt');
  assert.deepEqual(w.problems(), []);
  assert.match(w.lines.join('\n'), /set-aside/);
  // The owner sees it on the task, and the agent that goes on reads it there. It stays.
  const place = join(w.home, 'set-aside', `alpha-${today()}`, `task-${id}`);
  assert.deepEqual(await notes(w, id), [`From the runner: the folder of alpha is another clone now, and this task's old copy was set aside. Commits that were not pushed and files that were not committed are only there: ${place}`]);
});

test('a task whose work is gone waits for the owner', async (t) => {
  const { w, id } = await sentBack(t);
  cloneAgain(w.repo, w.remote);
  const before = starts(w.record).length;
  const first = w.make();
  await first.start();
  const { runtime } = await until(async () => {
    const d = await w.detail(id);
    return d.runtime?.state === 'waiting' ? d : null;
  }, 'the task to wait');
  const place = join(w.home, 'set-aside', `alpha-${today()}`, `task-${id}`);
  assert.equal(runtime!.detail, `Its work was only in the deleted folder. The files are in ${place}. Start it to build it again.`);
  assert.equal(existsSync(join(place, `task-${id}.txt`)), true);
  assert.deepEqual([runtime!.attempts, runtime!.session_id], [0, null]);
  assert.deepEqual([first.stoppedByOwner(), first.lostWork()], [[id], [id]]);
  assert.deepEqual(w.problems(), []);
  // The note comes just after the word that it waits.
  await until(async () => (await notes(w, id)).length > 0, 'the note');
  assert.deepEqual(await notes(w, id), [`From the runner: the work on this task was only in the deleted folder of alpha. Its branch is in no repository. The files are in ${place}`]);
  await first.sync();
  // Something else to read is no Start: the agent would look for work that is not there.
  await w.api('POST', `/api/tasks/${id}/comments`, { body: 'How is it going?' });
  await first.sync();
  await first.stop();

  // The project is taken out for a while: its tasks are in no queue, and that is no Start either.
  const without = w.make({ config: { ...loadConfig(w.home), repos: {} } });
  await without.start();
  await without.sync();
  await without.stop();

  const second = w.make();
  await second.start();
  await second.sync();
  assert.equal(starts(w.record).length, before, 'still waiting');
  assert.deepEqual(second.lostWork(), [id]);
  await second.startRun(id);
  const run = await until(() => starts(w.record)[before], 'it to start');
  assert.equal(run.resumed, false);
  assert.deepEqual([second.stoppedByOwner(), second.lostWork()], [[], []]);
});

/** A task whose build is in review, with the runner stopped. */
async function inReview(t: TestContext, more: Parameters<typeof world>[1] = {}): Promise<{ w: World; id: number; branch: string; place: string }> {
  const w = await world(t, more);
  const runner = w.make();
  await runner.start();
  const id = await w.newTask('Add CSV export');
  await w.settled(id, 'waiting_for_me');
  await w.accept(id);
  const built = await w.settled(id, 'needs_review');
  await runner.stop();
  return { w, id, branch: built.git!.branch!, place: join(w.home, 'set-aside', `alpha-${today()}`, `task-${id}`) };
}
async function sendBack(w: World, id: number): Promise<void> {
  await w.api('POST', `/api/tasks/${id}/comments`, { body: 'Not yet.' });
  const { hash } = (await w.api('GET', `/api/tasks/${id}/preview?kind=review_changes`)).data;
  assert.equal((await w.api('POST', `/api/tasks/${id}/send`, { kind: 'review_changes', hash })).status, 200);
}

test('work in review that is in no repository any more is said before the owner takes it for done', async (t) => {
  const { w, id, place } = await inReview(t);
  cloneAgain(w.repo, w.remote);
  const before = starts(w.record).length;
  const runner = w.make();
  await runner.start();
  await until(async () => (await notes(w, id)).length > 0, 'the note');
  assert.match((await notes(w, id))[0], /Its branch is in no repository\. The files are in /);
  assert.equal(existsSync(join(place, `task-${id}.txt`)), true);
  assert.deepEqual(runner.lostWork(), [], 'nothing to build while it is in review');
  // Sent back, it waits for the owner like any other whose work is gone.
  await sendBack(w, id);
  await runner.sync();
  await runner.sync();
  assert.deepEqual(runner.lostWork(), [id]);
  assert.equal(starts(w.record).length, before);
  assert.equal((await notes(w, id)).length, 1, 'said once');
  await runner.startRun(id);
  await until(() => starts(w.record)[before], 'it to start');
});

test('work in review whose branch is on the remote goes on from there', async (t) => {
  const { w, id, branch, place } = await inReview(t);
  sh(w.repo, 'push', '-q', 'origin', branch);
  writeFileSync(join(w.worktree(id), 'not-pushed.txt'), 'mine\n');
  cloneAgain(w.repo, w.remote);
  // The remote has news, and a hook of the repository's own would run when it is asked.
  const ran = join(tmp('hook'), 'ran');
  writeFileSync(join(w.repo, '.git', 'hooks', 'reference-transaction'), `#!/bin/sh\ntouch '${ran}'\n`, { mode: 0o755 });
  sh(w.remote, 'branch', 'news', branch);
  const before = starts(w.record).length;
  const runner = w.make();
  await runner.start();
  await until(async () => (await notes(w, id)).length > 0, 'the note');
  assert.match((await notes(w, id))[0], /another clone now/);
  assert.equal(readFileSync(join(place, 'not-pushed.txt'), 'utf8'), 'mine\n');
  assert.deepEqual(runner.lostWork(), []);
  assert.equal(existsSync(ran), false, 'no hook ran');
  await sendBack(w, id);
  await until(() => starts(w.record)[before], 'it to start');
  assert.equal(sh(w.worktree(id), 'branch', '--show-current'), branch);
  assert.equal(existsSync(join(w.worktree(id), `task-${id}.txt`)), true);
});

test('what Plan desk could not be told is told later, also by the next runner', async (t) => {
  const { w, id } = await inReview(t);
  cloneAgain(w.repo, w.remote);
  const tried: number[] = [];
  const deaf = { ...w.client, addNote: async (task: number) => (tried.push(task), Promise.reject(new Error('Plan desk does not answer.'))) };
  const first = w.make({ client: deaf });
  await first.start();
  await until(() => tried.length > 0, 'a try');
  await first.stop();
  assert.deepEqual(await notes(w, id), []);
  const second = w.make();
  await second.start();
  await until(async () => (await notes(w, id)).length > 0, 'the note');
  await second.sync();
  assert.equal((await notes(w, id)).length, 1);
});

test('a Plan desk that takes no notes from a runner gets a problem instead', async (t) => {
  const { w, id } = await inReview(t);
  cloneAgain(w.repo, w.remote);
  const old = { ...w.client, addNote: async () => Promise.reject(new ServerError(404, 'not_found', 'No such runner route.')) };
  const runner = w.make({ client: old });
  await runner.start();
  const [said] = await until(() => (w.problems().length ? w.problems() : null), 'the problem');
  assert.match(JSON.stringify(said), new RegExp(`Task #${id}: the work on this task was only in the deleted folder of alpha`));
  await runner.sync();
  assert.equal(w.problems().length, 1);
});

test('a task that was only planned goes on', async (t) => {
  const w = await world(t);
  const first = w.make();
  await first.start();
  const id = await w.newTask('Add CSV export');
  await w.settled(id, 'waiting_for_me');
  await first.stop();
  cloneAgain(w.repo, w.remote);
  await w.accept(id);
  await w.make().start();
  await w.settled(id, 'needs_review');
  assert.deepEqual(starts(w.record).map((s) => s.resumed), [false, false]);
});

test('the old copy of a finished task is set aside, not tried again and again', async (t) => {
  const w = await world(t, { deps: { tidyMs: 0 } });
  const runner = w.make();
  await runner.start();
  const id = await w.newTask('Add CSV export');
  await w.settled(id, 'waiting_for_me');
  cloneAgain(w.repo, w.remote);
  assert.equal((await w.api('POST', `/api/tasks/${id}/close`, {})).status, 200);
  await runner.sync();
  await until(() => !existsSync(w.worktree(id)), 'the old copy to be moved');
  assert.deepEqual(readdirSync(join(w.home, 'set-aside', `alpha-${today()}`)), [`task-${id}`]);
  assert.equal(existsSync(`${worktreePath(w.home, 'alpha', id)}.branch`), false);
  assert.match((await notes(w, id)).join('\n'), /old copy was set aside/);
});
