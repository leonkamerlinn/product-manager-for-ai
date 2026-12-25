// A chat's snapshots: what undo goes back to, and what keeping and discarding do to a copy's files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { changedPaths, discardFiles, keepFiles, restoreSnapshot, takeSnapshot } from '../runner/chat/snapshot.ts';
import { gitSnapshot } from '../runner/gitView.ts';
import { commit, isolateGit, makeRepo, sh, tmp } from './support/git.ts';

isolateGit();

/** A repository with a few files, git-ignored ones among them. */
function copy() {
  const dir = makeRepo();
  writeFileSync(join(dir, '.gitignore'), '.env\nnode_modules/\n');
  sh(dir, 'add', '.gitignore');
  commit(dir, 'a.txt', 'a\n');
  commit(dir, 'b.txt', 'b\n');
  writeFileSync(join(dir, '.env'), 'KEY=1\n');
  mkdirSync(join(dir, 'node_modules'));
  writeFileSync(join(dir, 'node_modules', 'x.js'), 'x');
  return dir;
}
const put = (dir: string, file: string, text: string) => writeFileSync(join(dir, file), text);
const get = (dir: string, file: string) => (existsSync(join(dir, file)) ? readFileSync(join(dir, file), 'utf8') : null);
const REF = 'refs/plandesk/chat-7/1';

test('a snapshot moves neither the branch nor what is staged, and git keeps it', async () => {
  const dir = copy();
  put(dir, 'a.txt', 'staged\n');
  sh(dir, 'add', 'a.txt');
  put(dir, 'b.txt', 'changed\n');
  put(dir, 'new.txt', 'new\n');
  const before = { head: sh(dir, 'rev-parse', 'HEAD'), branch: sh(dir, 'symbolic-ref', 'HEAD'), status: sh(dir, 'status', '--porcelain') };
  const made = await takeSnapshot(dir, REF);
  assert.deepEqual({ head: sh(dir, 'rev-parse', 'HEAD'), branch: sh(dir, 'symbolic-ref', 'HEAD'), status: sh(dir, 'status', '--porcelain') }, before);
  assert.equal(sh(dir, 'rev-parse', REF), made);
  assert.equal(sh(dir, 'show', `${made}:b.txt`), 'changed');
  assert.equal(sh(dir, 'show', `${made}:new.txt`), 'new');
  assert.deepEqual(sh(dir, 'ls-tree', '-r', '--name-only', made).split('\n').sort(), ['.gitignore', 'README.md', 'a.txt', 'b.txt', 'new.txt'], 'nothing git ignores is in it');
});

test('undo: new files go, deleted and renamed ones return, and what git ignores is left alone', async () => {
  const dir = copy();
  put(dir, 'mine.txt', 'not committed\n');
  const made = await takeSnapshot(dir, REF);

  put(dir, 'a.txt', 'changed\n');
  rmSync(join(dir, 'b.txt'));
  sh(dir, 'mv', 'README.md', 'READ.md');
  rmSync(join(dir, 'mine.txt'));
  mkdirSync(join(dir, 'made', 'deep'), { recursive: true });
  put(dir, 'made/deep/new.txt', 'new\n');
  put(dir, '.env', 'KEY=2\n');

  await restoreSnapshot(dir, made);
  assert.equal(get(dir, 'a.txt'), 'a\n');
  assert.equal(get(dir, 'b.txt'), 'b\n');
  assert.equal(get(dir, 'README.md'), '# test\n');
  assert.equal(get(dir, 'READ.md'), null);
  assert.equal(get(dir, 'mine.txt'), 'not committed\n');
  assert.equal(existsSync(join(dir, 'made')), false, 'the folders made for them go too');
  assert.equal(get(dir, '.env'), 'KEY=2\n');
  assert.equal(get(dir, 'node_modules/x.js'), 'x');
  assert.deepEqual(await changedPaths(dir), ['mine.txt']);
});

test('a file that became a folder, a folder that became a file, and a repository without a commit', async () => {
  const dir = copy();
  mkdirSync(join(dir, 'lib'));
  commit(dir, 'lib/x.txt', 'x\n');
  const before = await takeSnapshot(dir, REF);
  rmSync(join(dir, 'a.txt'));
  mkdirSync(join(dir, 'a.txt'));
  put(dir, 'a.txt/inside.txt', 'inside\n');
  rmSync(join(dir, 'lib'), { recursive: true });
  put(dir, 'lib', 'a file\n');
  mkdirSync(join(dir, 'fresh'));
  sh(join(dir, 'fresh'), 'init', '-q');
  put(dir, 'fresh/y.txt', 'y\n');
  const after = await takeSnapshot(dir, 'refs/plandesk/chat-7/2');
  await restoreSnapshot(dir, before);
  assert.deepEqual([get(dir, 'a.txt'), get(dir, 'lib/x.txt')], ['a\n', 'x\n']);
  await restoreSnapshot(dir, after);
  assert.deepEqual([get(dir, 'a.txt/inside.txt'), get(dir, 'lib')], ['inside\n', 'a file\n']);
  assert.equal(get(dir, 'fresh/y.txt'), 'y\n', 'left alone');
});

test('undo goes back over a commit made since, and the commit stays on the branch', async () => {
  const dir = copy();
  const made = await takeSnapshot(dir, REF);
  put(dir, 'a.txt', 'kept\n');
  const kept = await keepFiles(dir, ['a.txt'], 'Keep it');
  await restoreSnapshot(dir, made);
  assert.equal(get(dir, 'a.txt'), 'a\n');
  assert.equal(sh(dir, 'rev-parse', 'HEAD'), kept);
  assert.deepEqual(await changedPaths(dir), ['a.txt']);
});

test('keep commits the chosen files and only those, whatever is staged', async () => {
  const dir = copy();
  put(dir, 'a.txt', 'changed\n');
  put(dir, 'b.txt', 'staged\n');
  sh(dir, 'add', 'b.txt');
  put(dir, 'new file.txt', 'new\n');
  rmSync(join(dir, 'README.md'));
  assert.deepEqual(await changedPaths(dir), ['README.md', 'a.txt', 'b.txt', 'new file.txt']);

  const made = await keepFiles(dir, ['a.txt', 'new file.txt', 'README.md'], 'Fix the login\n\nIn two lines.');
  assert.equal(sh(dir, 'rev-parse', 'HEAD'), made);
  assert.deepEqual(sh(dir, 'show', '--name-status', '--format=%s', made).split('\n').filter(Boolean), ['Fix the login', 'D\tREADME.md', 'M\ta.txt', 'A\tnew file.txt']);
  assert.deepEqual(await changedPaths(dir), ['b.txt']);
  // A hook of the repository, which an agent can write, does not run.
  mkdirSync(join(dir, '.git', 'hooks'), { recursive: true });
  writeFileSync(join(dir, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  await keepFiles(dir, ['b.txt'], 'And b');
  assert.deepEqual(await changedPaths(dir), []);
});

test('discard puts the chosen files back to the last commit, staged or not', async () => {
  const dir = copy();
  put(dir, 'a.txt', 'changed\n');
  sh(dir, 'add', 'a.txt');
  rmSync(join(dir, 'b.txt'));
  mkdirSync(join(dir, 'made'));
  put(dir, 'made/new.txt', 'new\n');
  put(dir, 'stay.txt', 'stay\n');
  await discardFiles(dir, ['a.txt', 'b.txt', 'made/new.txt']);
  assert.equal(get(dir, 'a.txt'), 'a\n');
  assert.equal(get(dir, 'b.txt'), 'b\n');
  assert.equal(existsSync(join(dir, 'made')), false);
  assert.equal(get(dir, 'stay.txt'), 'stay\n');
  assert.equal(sh(dir, 'status', '--porcelain'), '?? stay.txt');
});

test('a path that is not among the changes is refused, and nothing is done', async () => {
  const dir = copy();
  const outside = join(tmp('outside'), 'x.txt');
  writeFileSync(outside, 'theirs');
  symlinkSync(join(outside, '..'), join(dir, 'link'));
  put(dir, 'a.txt', 'changed\n');
  for (const wrong of ['b.txt', '../x', '.env', 'link/x.txt', ':/', '*', '.']) {
    await assert.rejects(discardFiles(dir, ['a.txt', wrong]), /not among the changes/, wrong);
    await assert.rejects(keepFiles(dir, ['a.txt', wrong], 'x'), /not among the changes/, wrong);
  }
  assert.equal(get(dir, 'a.txt'), 'changed\n');
  // The link itself is a change like any other: it goes, and what it leads to stays.
  await discardFiles(dir, ['link']);
  assert.equal(existsSync(join(dir, 'link')), false);
  assert.equal(readFileSync(outside, 'utf8'), 'theirs');
});

test("a program in the copy's own git settings is not run", async () => {
  const dir = copy();
  const mark = join(tmp('mark'), 'ran');
  sh(dir, 'config', 'core.fsmonitor', `touch ${mark}; false`);
  put(dir, 'a.txt', 'changed\n');
  const made = await takeSnapshot(dir, REF);
  await restoreSnapshot(dir, made);
  await keepFiles(dir, ['a.txt'], 'x');
  assert.equal(existsSync(mark), false);
});

test('undo leaves what git ignored alone, when .gitignore was rewritten since', async () => {
  const dir = copy();
  const made = await takeSnapshot(dir, REF);
  put(dir, '.gitignore', 'dist/\n');
  put(dir, 'new.txt', 'new\n');
  const before = await takeSnapshot(dir, 'refs/plandesk/chat-7/2');
  assert.deepEqual(sh(dir, 'ls-tree', '-r', '--name-only', before).split('\n').sort(), ['.gitignore', 'README.md', 'a.txt', 'b.txt', 'new.txt'], 'a secret is not stored by git because a line went');
  await restoreSnapshot(dir, made);
  assert.deepEqual([get(dir, '.env'), get(dir, 'node_modules/x.js'), get(dir, 'new.txt'), get(dir, '.gitignore')], ['KEY=1\n', 'x', null, '.env\nnode_modules/\n']);
  // Added to git by force since: it stays all the same.
  put(dir, '.gitignore', '');
  sh(dir, 'add', '.env');
  await restoreSnapshot(dir, made);
  assert.equal(get(dir, '.env'), 'KEY=1\n');
});

test('undo does not write over a file that git ignores only since, and says so', async () => {
  const dir = copy();
  put(dir, 'local.txt', 'old\n');
  mkdirSync(join(dir, 'conf'));
  put(dir, 'conf/a', 'a\n');
  const made = await takeSnapshot(dir, REF);
  put(dir, '.gitignore', '.env\nnode_modules/\nlocal.txt\nconf/\n');
  put(dir, 'local.txt', 'newer, and nowhere else\n');
  assert.deepEqual(await restoreSnapshot(dir, made), ['conf/a', 'local.txt']);
  assert.equal(get(dir, 'local.txt'), 'newer, and nowhere else\n');
  assert.equal(get(dir, '.gitignore'), '.env\nnode_modules/\n');
});

test('what an undo leaves behind because git ignored it is no change of the chat', async () => {
  const dir = makeRepo();
  const made = await takeSnapshot(dir, REF);
  put(dir, '.gitignore', 'node_modules/\n');
  mkdirSync(join(dir, 'node_modules'));
  put(dir, 'node_modules/x.js', 'x');
  put(dir, 'new.txt', 'new\n');
  await restoreSnapshot(dir, made);
  assert.deepEqual([get(dir, 'node_modules/x.js'), get(dir, '.gitignore'), get(dir, 'new.txt')], ['x', null, null]);
  put(dir, 'mine.txt', 'mine\n');
  assert.deepEqual(await changedPaths(dir), ['mine.txt']);
  assert.deepEqual((await gitSnapshot({ worktree: dir, branch: 'main', base: 'HEAD' })).files.map((f) => f.path), ['mine.txt'], 'nor in the list the app shows');
  const next = await takeSnapshot(dir, 'refs/plandesk/chat-7/2');
  assert.deepEqual(sh(dir, 'ls-tree', '-r', '--name-only', next).split('\n').sort(), ['README.md', 'mine.txt']);
});

test('a folder replaced by a link can be undone, discarded and kept', async () => {
  const dir = copy();
  mkdirSync(join(dir, 'lib'));
  commit(dir, 'lib/x.txt', 'x\n');
  const elsewhere = tmp('elsewhere');
  writeFileSync(join(elsewhere, 'x.txt'), 'theirs\n');
  const relink = () => {
    rmSync(join(dir, 'lib'), { recursive: true });
    symlinkSync(elsewhere, join(dir, 'lib'));
  };
  const made = await takeSnapshot(dir, REF);
  relink();
  await restoreSnapshot(dir, made);
  assert.equal(readFileSync(join(dir, 'lib/x.txt'), 'utf8'), 'x\n');
  relink();
  await discardFiles(dir, await changedPaths(dir));
  assert.equal(readFileSync(join(dir, 'lib/x.txt'), 'utf8'), 'x\n');
  relink();
  await keepFiles(dir, await changedPaths(dir), 'Link it');
  assert.match(sh(dir, 'ls-tree', '-r', 'HEAD', 'lib'), /^120000 blob \S+\tlib$/);
  assert.deepEqual(await changedPaths(dir), []);
  assert.equal(readFileSync(join(elsewhere, 'x.txt'), 'utf8'), 'theirs\n');
});

test('a repository made inside the copy is neither kept nor discarded, and the reason is said', async () => {
  const dir = copy();
  mkdirSync(join(dir, 'app'));
  sh(join(dir, 'app'), 'init', '-q');
  commit(join(dir, 'app'), 'main.js', '1\n');
  put(dir, 'a.txt', 'changed\n');
  assert.deepEqual(await changedPaths(dir), ['a.txt', 'app/']);
  const head = sh(dir, 'rev-parse', 'HEAD');
  for (const act of [() => keepFiles(dir, ['a.txt', 'app/'], 'x'), () => discardFiles(dir, ['a.txt', 'app/'])]) await assert.rejects(act(), /app\/ is a git repository of its own.*app\/\.git/);
  assert.deepEqual([sh(dir, 'rev-parse', 'HEAD'), get(dir, 'a.txt'), get(dir, 'app/main.js')], [head, 'changed\n', '1\n']);
});

/** A copy where `git merge other` stopped, or waits to be committed. */
function merging(theirs: string) {
  const dir = copy();
  sh(dir, 'checkout', '-q', '-b', 'other');
  commit(dir, 'theirs.txt', 'theirs\n');
  commit(dir, 'a.txt', theirs);
  sh(dir, 'checkout', '-q', 'main');
  commit(dir, 'b.txt', 'ours\n');
  if (theirs !== 'a\n') commit(dir, 'a.txt', 'ours\n');
  try {
    sh(dir, 'merge', '--no-commit', '--no-ff', 'other');
  } catch {
    // it stopped at a.txt
  }
  return dir;
}

test('a merge the agent left open is kept whole, as a merge', async () => {
  const dir = merging('their way\n');
  await assert.rejects(keepFiles(dir, await changedPaths(dir), 'Merge other'), /a\.txt still has the marks of a conflict/);
  put(dir, 'a.txt', 'both\n');
  await assert.rejects(keepFiles(dir, ['a.txt'], 'Merge other'), /merge.*all/i);
  await assert.rejects(discardFiles(dir, ['a.txt']), /merge.*all/i);
  await keepFiles(dir, await changedPaths(dir), 'Merge other');
  assert.equal(sh(dir, 'rev-list', '--parents', '-1', 'HEAD').split(' ').length, 3, 'two parents');
  assert.deepEqual([sh(dir, 'show', 'HEAD:a.txt'), sh(dir, 'show', 'HEAD:theirs.txt'), sh(dir, 'status', '--porcelain')], ['both', 'theirs', '']);
  assert.equal(existsSync(join(dir, '.git', 'MERGE_HEAD')), false);
});

test('a merge that is discarded is over: the next thing kept is no merge that drops their work', async () => {
  const dir = merging('their way\n');
  await discardFiles(dir, await changedPaths(dir));
  assert.deepEqual([get(dir, 'a.txt'), get(dir, 'theirs.txt'), sh(dir, 'status', '--porcelain')], ['ours\n', null, '']);
  put(dir, 'b.txt', 'more\n');
  await keepFiles(dir, ['b.txt'], 'More');
  assert.equal(sh(dir, 'rev-list', '--parents', '-1', 'HEAD').split(' ').length, 2);
});

test('a name changed only in its capitals is kept', async () => {
  const dir = copy();
  commit(dir, 'Button.txt', 'b\n');
  sh(dir, 'mv', 'Button.txt', 'button.txt');
  await keepFiles(dir, await changedPaths(dir), 'Rename');
  assert.deepEqual(sh(dir, 'ls-tree', '--name-only', 'HEAD').split('\n').filter((f) => /button/i.test(f)), ['button.txt']);
  assert.equal(sh(dir, 'status', '--porcelain'), '');
  assert.ok(readdirSync(dir).includes('button.txt'));
});
