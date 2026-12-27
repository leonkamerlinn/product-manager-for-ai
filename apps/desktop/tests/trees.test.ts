// The worktrees of a repository as places: the page says git's name of one, and never where it is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultConfig, type RunnerConfig } from '../../../runner/config.ts';
import { chatWorktreePath, worktreePath } from '../../../runner/worktree.ts';
import { commit, isolateGit, makeRepo, sh, tmp } from '../../../tests/support/git.ts';
import { folderOf, placesOf } from '../src/main/folders.ts';
import { treesOf } from '../src/main/trees.ts';

isolateGit();

const serving = (repos: Record<string, string>): RunnerConfig => ({ ...defaultConfig(), repos: Object.fromEntries(Object.entries(repos).map(([name, path]) => [name, { path }])) });
const add = (repo: string, path: string, branch: string) => {
  sh(repo, 'worktree', 'add', '-q', '-b', branch, path);
  return realpathSync(path);
};

test('worktrees in the repository and beside it are found by git’s name, and one that is gone is not', () => {
  const repo = makeRepo();
  assert.deepEqual(treesOf(repo), { root: repo, trees: [] });
  const inside = add(repo, join(repo, '.worktrees/try'), 'try');
  const beside = add(repo, join(tmp('beside'), 'try'), 'second');
  const lost = add(repo, join(tmp('beside'), 'lost'), 'third');
  rmSync(lost, { recursive: true });
  assert.deepEqual(treesOf(repo), { root: repo, trees: [{ name: 'try', path: inside }, { name: 'try1', path: beside }] });
  assert.deepEqual(treesOf(tmp('none')), { root: null, trees: [] });
});

test('git may write its notes with addresses from where they are', () => {
  const repo = makeRepo();
  sh(repo, 'config', 'worktree.useRelativePaths', 'true');
  const inside = add(repo, join(repo, '.worktrees/try'), 'try');
  assert.deepEqual(treesOf(repo).trees, [{ name: 'try', path: inside }]);
});

test('a project in a part of the repository, or in a linked worktree, finds the same ones', () => {
  const repo = makeRepo();
  mkdirSync(join(repo, 'app'));
  commit(repo, 'app/a.txt', 'a\n');
  const beside = add(repo, join(tmp('beside'), 'try'), 'try');
  assert.deepEqual(treesOf(join(repo, 'app')), { root: repo, trees: [{ name: 'try', path: beside }] });
  assert.deepEqual(treesOf(beside), { root: beside, trees: [{ name: '.', path: repo }] });
  // Without a main checkout there is none to show.
  const bare = join(tmp('bare'), 'shop.git');
  sh(repo, 'clone', '-q', '--bare', repo, bare);
  const only = join(tmp('beside'), 'only');
  sh(bare, 'worktree', 'add', '-q', '-b', 'only', only);
  assert.deepEqual(treesOf(only), { root: realpathSync(only), trees: [] });
});

test('a note that leads to a folder which is no worktree of the repository is not followed', () => {
  const repo = makeRepo();
  const other = makeRepo();
  const secret = tmp('secret');
  const forge = (name: string, to: string) => {
    mkdirSync(join(repo, '.git/worktrees', name), { recursive: true });
    writeFileSync(join(repo, '.git/worktrees', name, 'gitdir'), `${to}/.git\n`);
    writeFileSync(join(repo, '.git/worktrees', name, 'commondir'), '../..\n');
    writeFileSync(join(repo, '.git/worktrees', name, 'HEAD'), 'ref: refs/heads/main\n');
  };
  forge('plain', secret);
  forge('other', other);
  const theirs = add(other, join(tmp('beside'), 'theirs'), 'theirs');
  forge('theirs', theirs);
  // A link in the place of the worktree's note.
  const linked = tmp('linked');
  forge('linked', linked);
  writeFileSync(join(secret, 'note'), `gitdir: ${join(repo, '.git/worktrees/linked')}\n`);
  symlinkSync(join(secret, 'note'), join(linked, '.git'));
  assert.deepEqual(treesOf(repo).trees, []);
});

test('the page names a worktree, never a path', () => {
  const home = tmp('home');
  const repo = makeRepo();
  const config = serving({ shop: repo });
  const beside = add(repo, join(tmp('beside'), 'try'), 'try');
  assert.deepEqual(folderOf(home, config, { project: 'shop', tree: 'try' }), { place: { project: 'shop', tree: 'try' }, path: beside, repo });
  const own = { place: { project: 'shop' }, path: repo, repo };
  for (const bad of ['', '..', '.', '../worktrees/try', 'try/', beside, 'nothing']) assert.deepEqual(folderOf(home, config, { project: 'shop', tree: bad }), own, bad);
  assert.equal(folderOf(home, config, { project: 'shop', tree: 7 as unknown as string }), null);
  assert.equal(folderOf(home, config, { project: 'nobody', tree: 'try' }), null);
  renameSync(beside, `${beside}-away`);
  assert.deepEqual(folderOf(home, config, { project: 'shop', tree: 'try' }), own, 'it is gone');
});

test('a folder has one name: an agent’s copy is its chat or task, and another project’s folder is that project', () => {
  const home = tmp('home');
  const repo = makeRepo();
  const second = add(repo, join(tmp('beside'), 'second'), 'second');
  const config = serving({ shop: repo, shop2: second });
  const task = worktreePath(home, 'shop', 4);
  const chat = chatWorktreePath(home, 'shop2', 7);
  const odd = join(home, 'worktrees/shop/task-4-old');
  add(repo, task, 'pm/4');
  add(repo, chat, 'pm/chat-7');
  add(repo, odd, 'odd');
  assert.deepEqual(folderOf(home, config, { project: 'shop', tree: 'task-4' }), { place: { project: 'shop', task: 4 }, path: task, repo });
  assert.deepEqual(folderOf(home, config, { project: 'shop', tree: 'chat-7' }), { place: { project: 'shop2', chat: 7 }, path: chat, repo: second });
  assert.deepEqual(folderOf(home, config, { project: 'shop', tree: 'second' }), { place: { project: 'shop2' }, path: second, repo: second });
  assert.deepEqual(folderOf(home, config, { project: 'shop2', tree: '.' }), { place: { project: 'shop' }, path: repo, repo });
  assert.deepEqual(folderOf(home, config, { project: 'shop', tree: 'task-4-old' })?.place, { project: 'shop', tree: 'task-4-old' });

  assert.deepEqual(placesOf(home, config, 'shop')(realpathSync(odd)), { project: 'shop', tree: 'task-4-old' });
  assert.deepEqual(placesOf(home, config, 'shop')(realpathSync(task)), { project: 'shop', task: 4 });
  assert.deepEqual(placesOf(home, config, 'shop')(repo), { project: 'shop' });
  assert.equal(placesOf(home, config, 'shop')(tmp('elsewhere')), null);
});

test('two projects in one repository: the folder that is looked at stays the project’s own', () => {
  const home = tmp('home');
  const repo = makeRepo();
  mkdirSync(join(repo, 'app'));
  commit(repo, 'app/a.txt', 'a\n');
  const config = serving({ whole: repo, app: join(repo, 'app') });
  assert.deepEqual(placesOf(home, config, 'app')(repo), { project: 'app' });
  assert.deepEqual(placesOf(home, config, 'whole')(repo), { project: 'whole' });
});
