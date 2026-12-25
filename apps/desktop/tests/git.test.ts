// What the Changes tab shows, and the owner's own buttons: a pull request, or a merge into main.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chatWorktreePath, ensureChatWorktree } from '../../../runner/worktree.ts';
import { fakeGh } from '../../../tests/support/fake-gh.ts';
import { commit, isolateGit, makeRepo, makeRepoWithRemote, sh, tmp } from '../../../tests/support/git.ts';
import type { Folder } from '../src/main/folders.ts';
import { ownersGit } from '../src/main/git.ts';

isolateGit();

/** A repository on GitHub as far as git can tell, with a chat's copy of it. */
async function onGitHub() {
  const { repo, remote } = makeRepoWithRemote();
  commit(repo, 'old.txt', 'old\n');
  commit(repo, 'keep.txt', 'one\n');
  sh(repo, 'push', '-q', 'origin', 'main');
  const made = await chatOf(repo);
  // Only now: nothing here may ask the real GitHub. A push goes to the folder.
  sh(repo, 'remote', 'set-url', 'origin', 'https://github.com/ana/shop.git');
  sh(repo, 'remote', 'set-url', '--push', 'origin', remote);
  return { ...made, remote };
}

async function chatOf(repo: string) {
  const home = tmp('home');
  const { branch } = await ensureChatWorktree({ home, project: 'shop', repoPath: repo, chatId: 7, title: 'Login loops', branch: null });
  const path = chatWorktreePath(home, 'shop', 7);
  const gh = fakeGh(tmp('gh'));
  const folder: Folder = { place: { project: 'shop', chat: 7 }, path, repo };
  return { repo, path, branch, folder, gh, git: ownersGit({ gh: gh.command }) };
}

test('a copy’s changes: drafts and what is kept, against the branch it was cut from', async () => {
  const { path, folder, git } = await onGitHub();
  assert.deepEqual((await git.changes(folder))?.files, []);
  commit(path, 'keep.txt', 'two\n');
  writeFileSync(join(path, 'new.txt'), 'new\n');
  rmSync(join(path, 'old.txt'));
  const view = (await git.changes(folder))!;
  assert.deepEqual(view.files.map((f) => [f.path, f.status, f.uncommitted]), [['keep.txt', 'M', false], ['old.txt', 'D', true], ['new.txt', 'A', true]]);
  assert.equal(view.ahead, 1);
  assert.deepEqual(await git.pair(folder, 'keep.txt'), { before: 'one\n', after: 'two\n' });
  assert.deepEqual(await git.pair(folder, 'new.txt'), { before: null, after: 'new\n' });
  assert.deepEqual(await git.pair(folder, 'old.txt'), { before: 'old\n', after: null });
  await assert.rejects(git.pair(folder, '../x'));
});

test('main moving on does not show in a copy’s changes', async () => {
  const { repo, path, folder, git } = await chatOf(makeRepo());
  commit(path, 'mine.txt', 'mine\n');
  commit(repo, 'README.md', 'moved on\n');
  assert.deepEqual((await git.changes(folder))!.files.map((f) => f.path), ['mine.txt']);
  assert.deepEqual(await git.pair(folder, 'README.md'), { before: '# test\n', after: '# test\n' });
});

test('the project’s own folder shows what is not committed; a folder without git or a commit shows nothing', async () => {
  const repo = makeRepo();
  const git = ownersGit({});
  const own = (path: string): Folder => ({ place: { project: 'x' }, path, repo: path });
  commit(repo, 'a.txt', 'a\n');
  writeFileSync(join(repo, 'a.txt'), 'b\n');
  assert.deepEqual((await git.changes(own(repo)))!.files.map((f) => f.path), ['a.txt']);
  assert.deepEqual(await git.pair(own(repo), 'a.txt'), { before: 'a\n', after: 'b\n' });
  assert.equal(await git.changes(own(tmp('plain'))), null);
  const empty = tmp('empty');
  sh(empty, 'init', '-q');
  assert.equal(await git.changes(own(empty)), null);
});

test('a pull request: pushes the chat’s branch and opens it once; a second time pushes only', async () => {
  const { path, branch, folder, gh, git, remote } = await onGitHub();
  assert.equal(await git.delivery(folder), 'pr');
  assert.equal(await git.pullRequestOf(folder), null);
  await assert.rejects(git.openPullRequest(folder, { title: 'x', body: '' }), /Keep something first/);
  const first = commit(path, 'keep.txt', 'two\n');
  writeFileSync(join(path, 'draft.txt'), 'not kept\n');
  const opened = await git.openPullRequest(folder, { title: 'Fix “login”', body: 'From a chat.' });
  assert.deepEqual(opened, { url: 'https://github.com/ana/shop/pull/1', number: 1, state: 'OPEN' });
  assert.equal(sh(remote, 'rev-parse', branch), first);
  const create = gh.calls().find((c) => c[1] === 'create')!;
  assert.deepEqual(create, ['pr', 'create', '--repo', 'ana/shop', '--head', branch, '--base', 'main', '--title', 'Fix “login”', '--body', 'From a chat.']);
  const second = commit(path, 'keep.txt', 'three\n');
  assert.equal((await git.openPullRequest(folder, { title: 'x', body: '' })).number, 1);
  assert.equal(sh(remote, 'rev-parse', branch), second);
  assert.equal(gh.calls().filter((c) => c[1] === 'create').length, 1);
  assert.equal((await git.pullRequestOf(folder))?.number, 1);
});

test('only a chat’s own branch is pushed or merged', async () => {
  const { path, folder, git, repo, remote } = await onGitHub();
  const main = sh(remote, 'rev-parse', 'main');
  sh(path, 'switch', '-q', '-c', 'other');
  commit(path, 'keep.txt', 'two\n');
  await assert.rejects(git.openPullRequest(folder, { title: 'x', body: '' }), /pm\/chat-7/);
  await assert.rejects(git.openPullRequest({ place: { project: 'shop' }, path: repo, repo }, { title: 'x', body: '' }), /chat/);
  assert.equal(sh(remote, 'rev-parse', 'main'), main);
  assert.equal(sh(remote, 'branch', '--list', 'other'), '');
});

test('a push starts nothing the repository names', async () => {
  const { path, folder, git, repo } = await onGitHub();
  const trace = join(tmp('trace'), 'ran');
  mkdirSync(join(repo, '.git/hooks'), { recursive: true });
  writeFileSync(join(repo, '.git/hooks/pre-push'), `#!/bin/sh\ntouch '${trace}'\n`, { mode: 0o755 });
  commit(path, 'keep.txt', 'two\n');
  await git.openPullRequest(folder, { title: 'x', body: '' });
  assert.ok(!existsSync(trace));
});

test('without a remote: merged into main, in one commit that names the chat', async () => {
  const { repo, path, folder, git } = await chatOf(makeRepo());
  assert.equal(await git.delivery(folder), 'merge');
  await assert.rejects(git.mergeIntoMain(folder, 'x'), /Keep something first/);
  commit(path, 'new.txt', 'new\n');
  writeFileSync(join(repo, 'my-notes.txt'), 'untracked, in nobody’s way\n');
  await git.mergeIntoMain(folder, 'Login loops');
  assert.equal(readFileSync(join(repo, 'new.txt'), 'utf8'), 'new\n');
  assert.equal(sh(repo, 'log', '-1', '--format=%s'), 'Merge Login loops');
  assert.equal(sh(repo, 'log', '-1', '--format=%P').split(' ').length, 2);
  await assert.rejects(git.mergeIntoMain(folder, 'x'), /is in main already/);
});

test('a merge that cannot go through leaves the checkout as it was', async () => {
  const { repo, path, folder, git } = await chatOf(makeRepo());
  commit(path, 'README.md', 'theirs\n');
  const state = () => [sh(repo, 'rev-parse', 'HEAD'), sh(repo, 'status', '--porcelain'), readFileSync(join(repo, 'README.md'), 'utf8')];

  writeFileSync(join(repo, 'README.md'), 'being written\n');
  let before = state();
  await assert.rejects(git.mergeIntoMain(folder, 'x'), /not committed/);
  assert.deepEqual(state(), before);

  commit(repo, 'README.md', 'mine\n');
  before = state();
  await assert.rejects(git.mergeIntoMain(folder, 'x'), /README\.md/);
  assert.deepEqual(state(), before);
  assert.ok(!existsSync(join(repo, '.git/MERGE_HEAD')));

  sh(repo, 'switch', '-q', '-c', 'elsewhere');
  before = state();
  await assert.rejects(git.mergeIntoMain(folder, 'x'), /is on elsewhere/);
  assert.deepEqual(state(), before);
});

test('a merge starts no program the branch and the settings name', async () => {
  const { repo, path, folder, git } = await chatOf(makeRepo());
  const trace = join(tmp('trace'), 'ran');
  sh(repo, 'config', 'merge.mine.driver', `touch '${trace}'`);
  commit(repo, 'README.md', 'mine\n');
  mkdirSync(join(repo, '.git/info'), { recursive: true });
  writeFileSync(join(repo, '.git/info/attributes'), '* merge=mine\n');
  commit(path, 'README.md', 'theirs\n');
  await assert.rejects(git.mergeIntoMain(folder, 'x'), /README\.md/);
  assert.ok(!existsSync(trace));
});
