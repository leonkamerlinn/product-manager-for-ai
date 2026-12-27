// The task's git state as the runner writes it for the Agents window: the branch against its base,
// the commits, every changed file with its diff (uncommitted ones too), within size limits, secret
// files without a diff, and without taking a lock the agent might need.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitPath, gitSnapshot, type GitView } from '../runner/gitView.ts';
import { watchRun } from '../runner/watch.ts';
import { commit, isolateGit, makeRepoWithRemote, pushFromElsewhere, sh, tmp } from './support/git.ts';
import { until } from './support/runner.ts';

isolateGit();

/** A task worktree on pm/3-x, cut from origin/main. */
function task() {
  const { repo, remote } = makeRepoWithRemote();
  const tree = join(tmp('trees'), 'task-3');
  sh(repo, 'worktree', 'add', '-q', '-b', 'pm/3-x', tree, 'origin/main');
  return { repo, remote, tree, snap: (more: Partial<Parameters<typeof gitSnapshot>[0]> = {}) => gitSnapshot({ worktree: tree, branch: 'pm/3-x', base: 'origin/main', ...more }) };
}

const file = (v: GitView, path: string) => v.files.find((f) => f.path === path);

test('a snapshot has the branch, ahead and behind, the commits and every changed file', async () => {
  const { repo, remote, tree, snap } = task();
  commit(tree, 'a.txt', 'one\n', 'add a');
  sh(tree, 'rm', '-q', 'README.md');
  sh(tree, 'commit', '-q', '-m', 'drop the readme');
  writeFileSync(join(tree, 'bin.dat'), Buffer.from([0, 1, 2, 0, 255]));
  sh(tree, 'add', 'bin.dat');
  sh(tree, 'commit', '-q', '-m', 'add bin');
  writeFileSync(join(tree, 'a.txt'), 'one\ntwo\n');
  writeFileSync(join(tree, 'c.txt'), 'new\n');
  pushFromElsewhere(remote, 'main', 'elsewhere.txt');
  sh(repo, 'fetch', '-q', 'origin');

  const v = await snap();
  assert.deepEqual([v.branch, v.base, v.ahead, v.behind, v.worktree], ['pm/3-x', 'origin/main', 3, 1, tree]);
  assert.deepEqual(v.commits.map((c) => c.subject), ['add bin', 'drop the readme', 'add a']);
  assert.match(v.commits[0].sha, /^[0-9a-f]{40}$/);
  assert.deepEqual(
    v.files.map((f) => [f.path, f.status, f.uncommitted]).sort(),
    [
      ['README.md', 'D', false],
      ['a.txt', 'A', true],
      ['bin.dat', 'A', false],
      ['c.txt', 'A', true],
    ],
  );
  assert.equal(v.uncommitted, 2);
  assert.deepEqual([file(v, 'a.txt')!.added, file(v, 'a.txt')!.removed], [2, 0]);
  assert.match(file(v, 'a.txt')!.diff!, /\+two/);
  assert.deepEqual([file(v, 'bin.dat')!.binary, file(v, 'bin.dat')!.diff], [true, null]);
  assert.deepEqual([file(v, 'c.txt')!.added, file(v, 'c.txt')!.diff?.includes('+new')], [1, true]);
  assert.match(file(v, 'README.md')!.diff!, /^-# test/m);
});

test('a file over 1 MB is cut; past the total the rest are listed only', async () => {
  const { tree, snap } = task();
  writeFileSync(join(tree, 'big.txt'), 'x'.repeat(1_100_000) + '\n');
  writeFileSync(join(tree, 'small.txt'), 'small\n');
  const v = await snap();
  assert.deepEqual([file(v, 'big.txt')!.diff, file(v, 'big.txt')!.cut], [null, true]);
  assert.equal(file(v, 'small.txt')!.cut, false);
  assert.equal(v.cut, true);
  for (let i = 0; i < 5; i++) writeFileSync(join(tree, `part${i}.txt`), 'y'.repeat(600) + '\n');
  const tight = await snap({ total: 1500 });
  assert.ok(tight.files.some((f) => f.diff === null && f.cut), 'some listed only');
  assert.ok(tight.files.reduce((n, f) => n + (f.diff?.length ?? 0), 0) <= 1500);
});

test('file names with spaces, letters like ü and quotes come through as they are', async () => {
  const { tree, snap } = task();
  mkdirSync(join(tree, 'a b'));
  const name = 'a b/ü "q".txt';
  commit(tree, name, 'hi\n', 'odd name');
  const v = await snap();
  assert.equal(v.files[0].path, name);
  assert.equal(v.commits[0].subject, 'odd name');
});

test('a secret file shows no diff; everything else is shown as it is', async () => {
  const { tree, snap } = task();
  writeFileSync(join(tree, 'config.txt'), 'password=hunter2\n');
  writeFileSync(join(tree, '.env'), 'TOKEN=abc\n');
  const v = await snap();
  assert.match(file(v, 'config.txt')!.diff!, /\+password=hunter2/);
  assert.deepEqual([file(v, '.env')!.diff, file(v, '.env')!.cut], [null, false]);
  assert.ok(!JSON.stringify(v).includes('TOKEN=abc'));
});

test('a snapshot reads while the index is locked, and leaves no lock', async () => {
  const { tree, snap } = task();
  writeFileSync(join(tree, 'a.txt'), 'a\n');
  const lock = sh(tree, 'rev-parse', '--path-format=absolute', '--git-path', 'index.lock');
  writeFileSync(lock, 'held by the agent');
  try {
    const v = await snap();
    assert.ok(file(v, 'a.txt'));
    assert.equal(readFileSync(lock, 'utf8'), 'held by the agent');
  } finally {
    rmSync(lock);
  }
});

test('watchRun writes a snapshot after an edit at most every few seconds and one at the end', async () => {
  const { tree } = task();
  const home = tmp('home');
  const views: GitView[] = [];
  const w = watchRun({
    home,
    taskId: 3,
    runId: 'r1',
    step: 'build:1',
    profile: 'claude',
    model: null,
    effort: null,
    resumed: false,
    title: 'x',
    project: 'p',
    taskUrl: 'https://desk.example/#/t/3',
    snapshotEveryMs: 300,
    snapshot: async (o) => {
      const v = await gitSnapshot(o);
      views.push(v);
      return v;
    },
  });
  w.started({ worktree: tree, branch: 'pm/3-x', base: 'origin/main' });
  const edit = (id: string) => {
    w.event({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Edit', input: { file_path: join(tree, 'a.txt'), old_string: '', new_string: 'a' } }] } });
    w.event({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
  };
  writeFileSync(join(tree, 'a.txt'), 'a\n');
  edit('e1');
  await until(() => views.length === 1, 'the first snapshot');
  await until(() => {
    try {
      return (JSON.parse(readFileSync(gitPath(home, 3), 'utf8')) as GitView).files.some((f) => f.path === 'a.txt');
    } catch {
      return false;
    }
  }, 'the first snapshot written');
  edit('e2');
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(views.length, 1, 'not again within the wait');
  await until(() => views.length === 2, 'the second snapshot after the wait');
  // A Read changes nothing: no snapshot for it.
  w.event({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: 'x' } }] } });
  w.event({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'r1', content: 'x' }] } });
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(views.length, 2);
  await w.ended({ exitCode: 0, facts: { init: true, mcpConnected: true, signedOut: false, limitedUntil: null, error: null, servers: [] }, timedOut: false, gatePassed: false, sessionId: 's', logPath: '', started: true, failure: null, worktree: tree, branch: 'pm/3-x', fresh: null, workGone: null, result: null, built: null, late: false });
  assert.equal(views.length, 3, 'one at the end');
});

test('untracked entries that are not plain files: listed, never read, and the snapshot still works', async () => {
  const { tree, snap } = task();
  const outside = join(tmp('outside'), 'secret.txt');
  writeFileSync(outside, 'TOPSECRET\n');
  symlinkSync(outside, join(tree, 'notes.txt'));
  symlinkSync(tmp('modules'), join(tree, 'modules-link'));
  symlinkSync(join(tree, 'nowhere'), join(tree, 'dangling'));
  mkdirSync(join(tree, 'vendor-clone'));
  sh(join(tree, 'vendor-clone'), 'init', '-q');
  writeFileSync(join(tree, 'plain.txt'), 'plain\n');
  const v = await snap();
  assert.ok(!JSON.stringify(v).includes('TOPSECRET'));
  assert.equal(file(v, 'notes.txt')?.diff, null);
  assert.match(file(v, 'plain.txt')!.diff!, /\+plain/);
});

test("a diff is git's own: no textconv driver and no external diff tool", async () => {
  const { repo, tree, snap } = task();
  const tool = join(tmp('tools'), 'show.sh');
  writeFileSync(tool, '#!/bin/sh\necho DECRYPTED-OR-EXTERNAL\n');
  chmodSync(tool, 0o755);
  writeFileSync(join(tree, '.gitattributes'), '*.enc diff=sops\n');
  commit(tree, 'a.enc', 'cipher\n', 'add enc');
  sh(repo, 'config', 'diff.sops.textconv', tool);
  sh(repo, 'config', 'diff.external', tool);
  writeFileSync(join(tree, 'a.enc'), 'cipher2\n');
  const v = await snap();
  assert.ok(!JSON.stringify(v).includes('DECRYPTED-OR-EXTERNAL'));
  assert.match(file(v, 'a.enc')!.diff!, /\+cipher2/);
});

test('past 300 changed files the rest are listed without a diff, so a snapshot stays quick', async () => {
  const { tree, snap } = task();
  for (let i = 0; i < 320; i++) writeFileSync(join(tree, `f${String(i).padStart(3, '0')}.txt`), `${i}\n`);
  const v = await snap();
  assert.equal(v.files.length, 320);
  assert.equal(v.files.filter((f) => f.diff !== null).length, 300);
  assert.ok(v.files.slice(300).every((f) => f.diff === null && f.cut));
  assert.equal(v.cut, true);
});

test("a slow snapshot does not hold up the run's end", async () => {
  const { tree } = task();
  const w = watchRun({
    home: tmp('home'),
    taskId: 3,
    runId: 'r1',
    step: 'build:1',
    profile: 'claude',
    model: null,
    effort: null,
    resumed: false,
    title: 'x',
    project: 'p',
    taskUrl: 'https://desk.example/#/t/3',
    snapshot: () => new Promise((r) => setTimeout(() => r(gitSnapshot({ worktree: tree, branch: 'pm/3-x', base: 'origin/main' })), 20_000).unref()),
  });
  w.started({ worktree: tree, branch: 'pm/3-x', base: 'origin/main' });
  const began = Date.now();
  await w.ended({ exitCode: 0, facts: { init: true, mcpConnected: true, signedOut: false, limitedUntil: null, error: null, servers: [] }, timedOut: false, gatePassed: false, sessionId: 's', logPath: '', started: true, failure: null, worktree: tree, branch: 'pm/3-x', fresh: null, workGone: null, result: null, built: null, late: false });
  assert.ok(Date.now() - began < 5000, `${Date.now() - began} ms`);
});

test("a snapshot runs none of the worktree's own commands (fsmonitor, hooks, pager)", async () => {
  const { repo, tree, snap } = task();
  const marks = tmp('marks');
  const tool = join(tmp('tools'), 'ran.sh');
  writeFileSync(tool, `#!/bin/sh\necho ran >> '${marks}/ran'\n`);
  chmodSync(tool, 0o755);
  sh(repo, 'config', 'core.fsmonitor', tool);
  sh(repo, 'config', 'core.pager', tool);
  writeFileSync(join(tree, 'a.txt'), 'a\n');
  await snap();
  assert.equal(existsSync(join(marks, 'ran')), false);
});

test("a snapshot runs no filter driver the worktree's config or attributes name, an included config's too", async () => {
  const { repo, tree, snap } = task();
  const marks = tmp('marks');
  const tool = join(tmp('tools'), 'filter.sh');
  writeFileSync(tool, `#!/bin/sh\necho ran >> '${marks}/ran'\ncat\n`);
  chmodSync(tool, 0o755);
  sh(repo, 'config', 'filter.evil.clean', tool);
  sh(repo, 'config', 'filter.evil.process', tool);
  const included = join(tmp('inc'), 'more.cfg');
  writeFileSync(included, `[filter "other"]\n\tclean = ${tool}\n`);
  sh(repo, 'config', 'include.path', included);
  writeFileSync(join(tree, '.gitattributes'), '*.txt filter=evil\n*.md filter=other\n');
  writeFileSync(join(tree, 'a.txt'), 'a\n');
  writeFileSync(join(tree, 'b.md'), 'b\n');
  const v = await snap();
  assert.ok(v.files.some((f) => f.path === 'a.txt'));
  assert.equal(existsSync(join(marks, 'ran')), false);
});

test("a snapshot does not go into a submodule, so its filters and settings run nothing", async () => {
  const { tree, snap } = task();
  const marks = tmp('marks');
  const tool = join(tmp('tools'), 'filter.sh');
  writeFileSync(tool, `#!/bin/sh\necho ran >> '${marks}/ran'\ncat\n`);
  chmodSync(tool, 0o755);
  const inner = tmp('inner') + '/lib';
  sh(tmp('cwd'), 'init', '-q', '-b', 'main', inner);
  commit(inner, 'x.txt', 'x\n', 'first');
  sh(tree, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', inner, 'lib');
  sh(tree, 'commit', '-q', '-m', 'add lib');
  const sub = join(tree, 'lib');
  sh(sub, 'config', 'filter.evil.clean', tool);
  sh(sub, 'config', 'core.fsmonitor', tool);
  // Not the worktree's .gitattributes (git reads attributes from the empty tree): the submodule's info/attributes.
  const info = sh(sub, 'rev-parse', '--path-format=absolute', '--git-path', 'info/attributes');
  mkdirSync(join(info, '..'), { recursive: true });
  writeFileSync(info, '*.txt filter=evil\n');
  // The same size: git must read the file (through its filter) to know it changed.
  writeFileSync(join(sub, 'x.txt'), 'y\n');
  await snap();
  assert.equal(existsSync(join(marks, 'ran')), false);
});
