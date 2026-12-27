// What an agent must leave as it is in its copy: written down before it works, and put back after.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { keep, putBack } from '../runner/keep.ts';
import { ensureWorktree } from '../runner/worktree.ts';
import { isolateGit, makeRepoWithRemote, tmp } from './support/git.ts';

isolateGit();

const NAMES = ['.git', '.claude', '.mcp.json', '.agents'];

function copy() {
  const at = join(tmp('keep'), 'task-1');
  mkdirSync(join(at, '.claude', 'hooks'), { recursive: true });
  writeFileSync(join(at, '.git'), 'gitdir: /somewhere\n');
  writeFileSync(join(at, '.claude', 'settings.json'), '{}');
  writeFileSync(join(at, '.claude', 'hooks', 'go.sh'), 'echo go\n');
  chmodSync(join(at, '.claude', 'hooks', 'go.sh'), 0o755);
  symlinkSync('settings.json', join(at, '.claude', 'link'));
  writeFileSync(join(at, 'code.ts'), 'one');
  return at;
}

test('nothing touched: nothing is put back, and other files are nobody\'s business', () => {
  const at = copy();
  keep(at, NAMES);
  const was = lstatSync(join(at, '.claude', 'settings.json')).ino;
  writeFileSync(join(at, 'code.ts'), 'two');
  assert.deepEqual(putBack(at), []);
  assert.equal(lstatSync(join(at, '.claude', 'settings.json')).ino, was);
  assert.equal(readFileSync(join(at, 'code.ts'), 'utf8'), 'two');
});

test('changed, added, taken away, made a program: each is named, and is as it was', () => {
  const at = copy();
  keep(at, NAMES);
  writeFileSync(join(at, '.claude', 'settings.json'), '{"hooks":1}');
  writeFileSync(join(at, '.claude', 'more.json'), '{}');
  chmodSync(join(at, '.claude', 'hooks', 'go.sh'), 0o644);
  rmSync(join(at, '.claude', 'link'));
  writeFileSync(join(at, '.mcp.json'), '{}');
  mkdirSync(join(at, '.agents', 'deep'), { recursive: true });
  assert.deepEqual(putBack(at), ['.agents', '.agents/deep', '.claude/hooks/go.sh', '.claude/link', '.claude/more.json', '.claude/settings.json', '.mcp.json']);
  assert.deepEqual(readdirSync(at).sort(), ['.claude', '.git', 'code.ts']);
  assert.equal(readFileSync(join(at, '.claude', 'settings.json'), 'utf8'), '{}');
  assert.equal(lstatSync(join(at, '.claude', 'hooks', 'go.sh')).mode & 0o777, 0o755);
  assert.equal(readlinkSync(join(at, '.claude', 'link')), 'settings.json');
  assert.deepEqual(putBack(at), []);
  assert.deepEqual(readdirSync(dirname(at)), ['task-1'], 'nothing is left beside it');
});

test('what the agent made a link of leads nowhere: files outside of the copy stay as they are', () => {
  const at = copy();
  const outside = tmp('outside');
  writeFileSync(join(outside, 'settings.json'), 'mine');
  writeFileSync(join(outside, 'file'), 'mine');
  keep(at, NAMES);
  renameSync(join(at, '.claude'), join(at, 'moved'));
  symlinkSync(outside, join(at, '.claude'));
  rmSync(join(at, '.git'));
  symlinkSync(join(outside, 'file'), join(at, '.git'));
  for (const guess of ['.git-as-it-was', '.git.tmp', '.back']) symlinkSync(join(outside, 'file'), join(at, guess));
  assert.deepEqual(putBack(at), ['.claude', '.claude/hooks', '.claude/hooks/go.sh', '.claude/link', '.claude/settings.json', '.git']);
  assert.deepEqual([readFileSync(join(outside, 'settings.json'), 'utf8'), readFileSync(join(outside, 'file'), 'utf8')], ['mine', 'mine']);
  assert.ok(lstatSync(join(at, '.claude')).isDirectory() && lstatSync(join(at, '.git')).isFile());
  assert.equal(readFileSync(join(at, '.git'), 'utf8'), 'gitdir: /somewhere\n');
});

test('a pipe in the place of a file does not hold the runner up', () => {
  const at = copy();
  keep(at, NAMES);
  rmSync(join(at, '.claude', 'settings.json'));
  execFileSync('mkfifo', [join(at, '.claude', 'settings.json')]);
  assert.deepEqual(putBack(at), ['.claude/settings.json']);
  assert.ok(existsSync(join(at, '.claude', 'settings.json')) && lstatSync(join(at, '.claude', 'settings.json')).isFile());
});

test('what cannot be read is taken for changed, and does not stop the rest from being put back', () => {
  const at = copy();
  keep(at, NAMES);
  writeFileSync(join(at, '.git'), 'gitdir: /elsewhere\n');
  writeFileSync(join(at, '.claude', 'settings.json'), 'evil');
  chmodSync(join(at, '.claude', 'settings.json'), 0);
  mkdirSync(join(at, '.agents', 'locked', 'deep'), { recursive: true });
  writeFileSync(join(at, '.agents', 'locked', 'deep', 'x'), 'x');
  chmodSync(join(at, '.agents', 'locked', 'deep'), 0);
  chmodSync(join(at, '.agents', 'locked'), 0);
  if (process.platform === 'darwin') {
    writeFileSync(join(at, '.claude', 'hooks', 'fixed'), 'x');
    execFileSync('chmod', ['+a', 'everyone deny delete', join(at, '.claude', 'hooks', 'fixed')]);
    execFileSync('chflags', ['uchg', join(at, '.claude', 'hooks', 'fixed'), join(at, '.claude', 'hooks')]);
  }
  assert.ok(putBack(at).includes('.claude/settings.json'));
  assert.equal(readFileSync(join(at, '.git'), 'utf8'), 'gitdir: /somewhere\n');
  assert.equal(readFileSync(join(at, '.claude', 'settings.json'), 'utf8'), '{}');
  assert.deepEqual([readdirSync(join(at, '.claude', 'hooks')), existsSync(join(at, '.agents'))], [['go.sh'], false]);
});

test('a runner that was cut off: the next one that comes to the copy puts it back, before anything else', async () => {
  const home = tmp('home');
  const { repo } = makeRepoWithRemote();
  const req = { home, project: 'alpha', repoPath: repo, taskId: 12, title: 'Add it', recordedBranch: null, hasWork: false };
  const { path } = await ensureWorktree(req);
  const pointer = readFileSync(join(path, '.git'), 'utf8');
  keep(path, NAMES);
  writeFileSync(join(path, '.git'), 'gitdir: /elsewhere\n');
  writeFileSync(join(path, '.mcp.json'), '{}');
  assert.equal((await ensureWorktree(req)).path, path);
  assert.deepEqual([readFileSync(join(path, '.git'), 'utf8'), existsSync(join(path, '.mcp.json')), existsSync(`${path}.kept`)], [pointer, false, false]);
});

test('where it cannot be put back nobody goes in, now or later', async () => {
  const at = copy();
  keep(at, NAMES);
  writeFileSync(join(at, '.claude', 'settings.json'), 'evil');
  chmodSync(at, 0o500);
  try {
    if (process.getuid?.() === 0) return;
    assert.throws(() => putBack(at), /could not be put back/);
    assert.throws(() => putBack(at), /could not be put back/, 'it is not forgotten');
  } finally {
    chmodSync(at, 0o700);
  }
  assert.ok(putBack(at).includes('.claude/settings.json'));
  assert.equal(readFileSync(join(at, '.claude', 'settings.json'), 'utf8'), '{}');
});
