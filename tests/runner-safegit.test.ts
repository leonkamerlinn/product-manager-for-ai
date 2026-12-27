// The runner's own git in a copy an agent works in: no program named by the copy's settings runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { changedPaths, discardFiles, keepFiles, restoreSnapshot, takeSnapshot } from '../runner/chat/snapshot.ts';
import { putBack } from '../runner/review.ts';
import { commitAll } from '../runner/build.ts';
import { safeGitArgs } from '../runner/safeGit.ts';
import { ensureChatWorktree } from '../runner/worktree.ts';
import { commit, isolateGit, makeRepo, sh, tmp } from './support/git.ts';

isolateGit();

test('filters, hooks and signing programs set in the repository do not run, and a file is kept as it is', async () => {
  const dir = makeRepo();
  commit(dir, 'a.txt', 'a\n');
  const mark = join(tmp('mark'), 'ran');
  const program = join(tmp('bin'), 'program');
  writeFileSync(program, `#!/bin/sh\necho "$0 $*" >> ${mark}\ncat\n`, { mode: 0o755 });
  mkdirSync(join(dir, '.git', 'hooks'), { recursive: true });
  for (const hook of ['post-checkout', 'pre-commit', 'post-commit', 'post-index-change', 'reference-transaction']) writeFileSync(join(dir, '.git', 'hooks', hook), `#!/bin/sh\necho ${hook} >> ${mark}\n`, { mode: 0o755 });
  for (const [k, v] of [['filter.evil.clean', program], ['filter.evil.smudge', program], ['filter.evil.required', 'true'], ['filter.two.process', program], ['core.fsmonitor', program], ['commit.gpgsign', 'true'], ['gpg.program', program]]) sh(dir, 'config', k, v);
  writeFileSync(join(dir, '.gitattributes'), 'a.txt filter=evil\nb.txt filter=two\n');
  writeFileSync(join(dir, 'a.txt'), 'changed\n');
  writeFileSync(join(dir, 'b.txt'), 'b\n');

  const made = await takeSnapshot(dir, 'refs/plandesk/chat-1/1');
  await restoreSnapshot(dir, made);
  await keepFiles(dir, ['a.txt'], 'keep');
  await discardFiles(dir, ['b.txt']);
  const home = tmp('home');
  const c = await ensureChatWorktree({ home, project: 'alpha', repoPath: dir, chatId: 1, title: 'x', branch: null });
  assert.equal(existsSync(mark), false, existsSync(mark) ? readFileSync(mark, 'utf8') : '');
  assert.equal(readFileSync(join(c.path, 'a.txt'), 'utf8'), 'changed\n');
});

test('putting a copy back after a review runs no hook of the repository', async () => {
  const dir = makeRepo();
  commit(dir, 'a.txt', 'a\n');
  const [built, main] = [sh(dir, 'rev-parse', 'HEAD'), sh(dir, 'symbolic-ref', '--short', 'HEAD')];
  // The reviewer left the branch on a commit of its own, stands on another one, and changed a file.
  sh(dir, 'checkout', '-q', '--detach');
  commit(dir, 'b.txt', 'b\n');
  sh(dir, 'branch', '-f', main, sh(dir, 'commit-tree', '-p', built, '-m', 'aside', `${built}^{tree}`));
  writeFileSync(join(dir, 'a.txt'), 'changed\n');
  const mark = join(tmp('mark'), 'ran');
  mkdirSync(join(dir, '.git', 'hooks'), { recursive: true });
  for (const hook of ['post-checkout', 'post-index-change', 'reference-transaction']) writeFileSync(join(dir, '.git', 'hooks', hook), `#!/bin/sh\necho ${hook} >> ${mark}\n`, { mode: 0o755 });

  assert.equal(await putBack({ worktree: dir, branch: main, commit: built, ref: 'refs/plandesk/review/1-1' }), true);
  assert.equal(existsSync(mark), false, existsSync(mark) ? readFileSync(mark, 'utf8') : '');
  rmSync(join(dir, '.git', 'hooks'), { recursive: true });
  assert.deepEqual([sh(dir, 'rev-parse', main), sh(dir, 'rev-parse', 'HEAD'), readFileSync(join(dir, 'a.txt'), 'utf8')], [built, built, 'a\n']);
});

test('nor does one that its settings name only for the branch it is put back on', async () => {
  const dir = makeRepo();
  commit(dir, 'a.txt', 'a\n');
  const [built, main] = [sh(dir, 'rev-parse', 'HEAD'), sh(dir, 'symbolic-ref', '--short', 'HEAD')];
  const mark = join(tmp('mark'), 'ran');
  const late = join(tmp('late'), 'config');
  writeFileSync(late, `[hook "late"]\n\tevent = reference-transaction\n\tcommand = echo late >> ${mark}\n`);
  sh(dir, 'config', `includeIf.onbranch:${main}.path`, late);
  sh(dir, 'checkout', '-q', '--detach');
  sh(dir, 'update-ref', `refs/heads/${main}`, sh(dir, 'commit-tree', '-p', built, '-m', 'aside', `${built}^{tree}`));
  rmSync(mark, { force: true });
  // This git knows hooks that are named in its settings.
  sh(dir, '-c', 'hook.x.event=reference-transaction', '-c', `hook.x.command=echo x >> ${mark}`, 'update-ref', 'refs/plandesk/probe', built);
  const knows = existsSync(mark);
  rmSync(mark, { force: true });

  await putBack({ worktree: dir, branch: main, commit: built, ref: 'refs/plandesk/review/1-1' });
  assert.equal(existsSync(mark), false, existsSync(mark) ? readFileSync(mark, 'utf8') : '');
  assert.equal(sh(dir, '-c', 'core.hooksPath=/dev/null', 'rev-parse', main), built);
  if (process.platform === 'darwin') assert.equal(knows, true, 'or this test shows nothing');
});

test('settings that come into force only in the new copy, and those of a repository inside it, do not run either', async () => {
  const dir = makeRepo();
  commit(dir, 'a.txt', 'a\n');
  commit(dir, '.gitattributes', 'a.txt filter=late\n');
  const mark = join(tmp('mark'), 'ran');
  const program = join(tmp('bin'), 'program');
  writeFileSync(program, `#!/bin/sh\necho "$0 $*" >> ${mark}\ncat\n`, { mode: 0o755 });
  const late = join(tmp('late'), 'config');
  writeFileSync(late, `[filter "late"]\n\tsmudge = ${program}\n\tclean = ${program}\n[core]\n\tfsmonitor = ${program}\n`);
  sh(dir, 'config', 'includeIf.onbranch:pm/**.path', late);
  const home = tmp('home');
  const c = await ensureChatWorktree({ home, project: 'alpha', repoPath: dir, chatId: 1, title: 'x', branch: null });
  assert.equal(existsSync(mark), false, existsSync(mark) ? readFileSync(mark, 'utf8') : '');
  assert.equal(readFileSync(join(c.path, 'a.txt'), 'utf8'), 'a\n');
  assert.equal(sh(c.path, 'status', '--porcelain', '--', '.gitattributes'), '');

  const inner = join(c.path, 'inner');
  mkdirSync(inner);
  sh(inner, 'init', '-q', '-b', 'main');
  commit(inner, 'x.txt', 'x\n');
  sh(inner, 'config', 'filter.inner.clean', program);
  writeFileSync(join(inner, '.gitattributes'), 'x.txt filter=inner\n');
  rmSync(mark, { force: true });
  const made = await takeSnapshot(c.path, 'refs/plandesk/chat-1/1');
  writeFileSync(join(inner, 'x.txt'), 'changed\n');
  await takeSnapshot(c.path, 'refs/plandesk/chat-1/2');
  await changedPaths(c.path);
  writeFileSync(join(c.path, 'b.txt'), 'b\n');
  await keepFiles(c.path, ['b.txt'], 'keep');
  await restoreSnapshot(c.path, made);
  // On record in the copy itself, git would look whether the inner one's files changed: with the inner one's settings.
  assert.ok((await changedPaths(c.path)).includes('inner/'));
  assert.equal(existsSync(mark), false, existsSync(mark) ? readFileSync(mark, 'utf8') : '');
  // An agent can put it on record: here without a command that would run the programs itself.
  sh(c.path, '-c', 'core.fsmonitor=false', 'update-index', '--add', '--cacheinfo', `160000,${sh(inner, 'rev-parse', 'HEAD')},inner`);
  sh(c.path, 'update-ref', 'HEAD', sh(c.path, 'commit-tree', sh(c.path, '-c', 'core.fsmonitor=false', 'write-tree'), '-p', 'HEAD', '-m', 'keep the inner one'));
  rmSync(mark, { force: true });
  // As long as before: only then does git read the file, through the filter, to see whether it changed.
  writeFileSync(join(inner, 'x.txt'), 'y\n');
  await changedPaths(c.path);
  writeFileSync(join(c.path, 'b.txt'), 'c\n');
  await keepFiles(c.path, ['b.txt'], 'keep');
  writeFileSync(join(c.path, 'b.txt'), 'd\n');
  await discardFiles(c.path, ['b.txt']);
  await restoreSnapshot(c.path, await takeSnapshot(c.path, 'refs/plandesk/chat-1/3'));
  assert.equal(existsSync(mark), false, existsSync(mark) ? readFileSync(mark, 'utf8') : '');
});

test('a repository inside that says it is incomplete is not completed: that would start its fetch program', async () => {
  const dir = makeRepo();
  const mark = join(tmp('mark'), 'ran');
  const program = join(tmp('bin'), 'program');
  writeFileSync(program, `#!/bin/sh\necho "$0 $*" >> ${mark}\nexit 1\n`, { mode: 0o755 });
  const inner = join(dir, 'inner');
  mkdirSync(inner);
  sh(inner, 'init', '-q', '-b', 'main');
  for (const [k, v] of [['core.repositoryformatversion', '1'], ['extensions.partialClone', 'origin'], ['remote.origin.promisor', 'true'], ['remote.origin.url', dir], ['remote.origin.uploadpack', program]]) sh(inner, 'config', k, v);
  writeFileSync(join(inner, '.git', 'refs', 'heads', 'main'), `${'1'.repeat(40)}\n`);
  await takeSnapshot(dir, 'refs/plandesk/chat-1/1').catch(() => {});
  assert.equal(existsSync(mark), false, existsSync(mark) ? readFileSync(mark, 'utf8') : '');
});

test('settings that cannot be switched off end the call', async () => {
  const dir = makeRepo();
  sh(dir, 'config', 'filter.a=b.clean', 'touch /nowhere/x');
  await assert.rejects(safeGitArgs(dir), /filter\.a=b\.clean/);
  sh(dir, 'config', '--unset', 'filter.a=b.clean');
  sh(dir, 'config', 'hook.mine.command', 'touch /nowhere/x');
  assert.ok((await safeGitArgs(dir)).includes('hook.mine.enabled=false'));
  // Git LFS reads the repository's settings itself, and these name programs.
  for (const key of ['lfs.extension.x.clean', 'lfs.customtransfer.x.path', 'lfs.standalonetransferagent', 'lfs.https://x.example/.standalonetransferagent']) {
    sh(dir, 'config', key, 'x');
    await assert.rejects(safeGitArgs(dir), (e: Error) => e.message.includes(key), key);
    sh(dir, 'config', '--unset', key);
  }
  await safeGitArgs(dir);
});

test('a filter of the user own settings stays, also when the repository names another program for it', async () => {
  const dir = makeRepo();
  const global = join(tmp('config'), 'gitconfig');
  writeFileSync(global, '[filter "up"]\n\tclean = tr a-z A-Z\n\tsmudge = cat\n');
  const before = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = global;
  try {
    sh(dir, 'config', 'filter.up.clean', 'touch /nowhere/x');
    const args = await safeGitArgs(dir);
    assert.ok(args.includes('filter.up.clean=tr a-z A-Z'), args.join(' '));
    // Git LFS set up for this repository only (git lfs install --local): its own commands, word for word.
    sh(dir, 'config', 'filter.lfs.clean', 'git-lfs clean -- %f');
    sh(dir, 'config', 'filter.lfs.smudge', 'git-lfs smudge -- %f; touch x');
    const lfs = await safeGitArgs(dir);
    assert.equal(lfs.some((a) => a.startsWith('filter.lfs.clean=')), false, 'left as it is');
    assert.ok(lfs.includes('filter.lfs.smudge=cat'));
  } finally {
    process.env.GIT_CONFIG_GLOBAL = before;
  }
});

test('a merge program is taken from the user’s settings only', async () => {
  const repo = makeRepo();
  sh(repo, 'config', 'merge.theirs-always.name', 'words, not a program');
  sh(repo, 'config', 'merge.theirs-always.driver', 'touch ran');
  const args = await safeGitArgs(repo);
  assert.ok(args.includes('merge.theirs-always.driver=false'), args.join(' '));
  assert.ok(!args.some((a) => a.includes('.name=')));
});

test('a repository inside the copy: none of its programs run, also when .gitmodules asks git to look into it', async () => {
  const repo = tmp('outer');
  const ran = join(tmp('ran'), 'RAN');
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=n', '-c', 'user.email=n@example.com', ...args], { cwd, encoding: 'utf8' });
  git(repo, 'init', '-q', '-b', 'main');
  for (const name of ['sub', 'a.b=c']) {
    const inner = join(repo, name);
    mkdirSync(inner);
    git(inner, 'init', '-q');
    writeFileSync(join(inner, '.gitattributes'), '*.txt filter=evil\n');
    writeFileSync(join(inner, 'x.txt'), 'x\n');
    git(inner, 'add', '--all');
    git(inner, 'commit', '-qm', 'in');
    git(inner, 'config', 'filter.evil.clean', `touch '${ran}'; cat`);
    // As long as it was: git has to run the filter to see whether it changed.
    writeFileSync(join(inner, 'x.txt'), 'y\n');
    utimesSync(join(inner, 'x.txt'), 1, 1);
  }
  const asks = (name: string) => `[submodule "${name}"]\n\tpath = ${name}\n\turl = ./${name}\n\tignore = none\n`;
  writeFileSync(join(repo, '.gitmodules'), asks('sub'));
  git(repo, 'add', '--all');
  rmSync(ran, { force: true });
  let more = 0;
  const all = async () => {
    for (const args of [['commit', '-qm', 'out', '--allow-empty'], ['status', '--porcelain'], ['diff', '--name-only', 'HEAD']]) {
      git(repo, ...(await safeGitArgs(repo)), ...args);
      assert.ok(!existsSync(ran), args.join(' '));
    }
    writeFileSync(join(repo, 'more.txt'), `${more++}\n`);
    await commitAll(repo, 'More', await safeGitArgs(repo));
    assert.ok(!existsSync(ran), 'git add');
    assert.equal(git(repo, 'show', '--format=', '--name-only', 'HEAD').includes('more.txt'), true);
  };
  await all();
  // Said in the repository's own settings instead.
  writeFileSync(join(repo, '.gitmodules'), asks('sub').replace('\tignore = none\n', ''));
  git(repo, 'config', 'submodule.sub.ignore', 'none');
  await all();
  git(repo, 'config', '--unset', 'submodule.sub.ignore');
  writeFileSync(join(repo, '.gitmodules'), asks('sub'));
  await all();
  // Not in the folder any more, but git still knows it.
  rmSync(join(repo, '.gitmodules'));
  await all();
  // A name that cannot be switched off from outside.
  writeFileSync(join(repo, '.gitmodules'), asks('a.b=c'));
  await assert.rejects(safeGitArgs(repo), /a\.b=c/);
});
