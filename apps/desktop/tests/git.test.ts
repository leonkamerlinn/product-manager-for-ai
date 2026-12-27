// What the Changes tab shows, and the owner's own buttons: a pull request, or a merge into main.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chatWorktreePath, ensureChatWorktree } from '../../../runner/worktree.ts';
import { defaultConfig } from '../../../runner/config.ts';
import { fakeGh } from '../../../tests/support/fake-gh.ts';
import { commit, isolateGit, makeRepo, makeRepoWithRemote, pushFromElsewhere, sh, tmp } from '../../../tests/support/git.ts';
import { placesOf, type Folder } from '../src/main/folders.ts';
import { ownersGit } from '../src/main/git.ts';

isolateGit();

/** A repository on GitHub as far as git can tell, with a chat's copy of it. */
async function onGitHub() {
  const { repo, remote } = makeRepoWithRemote();
  commit(repo, 'old.txt', 'old\n');
  commit(repo, 'keep.txt', 'one\n');
  sh(repo, 'push', '-q', 'origin', 'main');
  const made = await chatOf(repo);
  // Only now, and nothing here asks the real GitHub: ssh's place is taken by a script that opens the folder.
  sh(repo, 'remote', 'set-url', 'origin', 'git@github.com:ana/shop.git');
  const ssh = join(tmp('ssh'), 'ssh');
  writeFileSync(ssh, `#!/bin/sh\nexec git-receive-pack '${remote}'\n`, { mode: 0o755 });
  process.env.GIT_SSH_COMMAND = ssh;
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
  assert.deepEqual(opened, { url: 'https://github.com/ana/shop/pull/1', number: 1, state: 'OPEN', head: first });
  assert.equal(sh(remote, 'rev-parse', branch), first);
  const create = gh.calls().find((c) => c[1] === 'create')!;
  assert.deepEqual(create, ['pr', 'create', '--repo', 'ana/shop', '--head', branch, '--base', 'main', '--title', 'Fix “login”', '--body', 'From a chat.']);
  const second = commit(path, 'keep.txt', 'three\n');
  gh.heads({ [branch]: first });
  assert.equal((await git.pullRequestOf(folder))?.head, first);
  assert.deepEqual(await git.openPullRequest(folder, { title: 'x', body: '' }), { ...opened, head: second });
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

test('a push goes to the project on GitHub, or nowhere', async () => {
  const { path, folder, git, repo, remote, branch } = await onGitHub();
  commit(path, 'keep.txt', 'two\n');
  const elsewhere = tmp('elsewhere');
  sh(elsewhere, 'init', '-q', '--bare');
  for (const url of [elsewhere, 'git@github.com:mallory/shop.git', 'https://github.com.evil.example/ana/shop.git', 'https://evil.example/github.com/ana/shop.git']) {
    sh(repo, 'remote', 'set-url', '--push', 'origin', url);
    await assert.rejects(git.openPullRequest(folder, { title: 'x', body: '' }), /pushes to/, url);
  }
  assert.equal(sh(elsewhere, 'branch', '--list'), '');
  sh(repo, 'config', '--unset', 'remote.origin.pushurl');
  // The remote may not name the program at the other end either.
  sh(repo, 'config', 'remote.origin.receivepack', 'false');
  await git.openPullRequest(folder, { title: 'x', body: '' });
  assert.equal(sh(remote, 'rev-parse', branch), sh(path, 'rev-parse', 'HEAD'));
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

test('a merge asks no signing program', async () => {
  const { repo, path, folder, git } = await chatOf(makeRepo());
  const trace = join(tmp('trace'), 'ran');
  const program = join(tmp('bin'), 'gpg');
  writeFileSync(program, `#!/bin/sh\ntouch '${trace}'\nexit 0\n`, { mode: 0o755 });
  commit(path, 'new.txt', 'new\n');
  // A commit that carries a signature.
  const body = sh(path, 'cat-file', 'commit', 'HEAD').replace(/^(committer .*)$/m, '$1\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n x\n -----END PGP SIGNATURE-----');
  writeFileSync(join(path, '../signed'), body + '\n');
  const signed = sh(path, 'hash-object', '-t', 'commit', '-w', join(path, '../signed'));
  sh(path, 'reset', '-q', '--hard', signed);
  for (const [name, value] of [['gpg.program', program], ['merge.verifySignatures', 'true'], ['log.showSignature', 'true']]) sh(repo, 'config', name, value);
  await git.mergeIntoMain(folder, 'x');
  assert.ok(!existsSync(trace));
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

test('an address that git would write anew on the way is refused', async () => {
  const { path, folder, git, repo } = await onGitHub();
  commit(path, 'keep.txt', 'two\n');
  const elsewhere = `${tmp('elsewhere')}/shop.git`;
  sh(repo, 'init', '-q', '--bare', elsewhere);
  // The first look says GitHub, and the push itself goes by the rule after it.
  sh(repo, 'remote', 'set-url', 'origin', 'x:ana/shop.git');
  sh(repo, 'config', 'url.git@github.com:.insteadOf', 'x:');
  sh(repo, 'config', `url.${elsewhere.replace(/shop\.git$/, '')}.pushInsteadOf`, 'git@github.com:ana/');
  await assert.rejects(git.openPullRequest(folder, { title: 'x', body: '' }), /another address/);
  sh(repo, 'config', '--remove-section', `url.${elsewhere.replace(/shop\.git$/, '')}`);
  // Or by a remote that has the address for its name.
  sh(repo, 'config', 'remote.git@github.com:ana/shop.git.pushurl', elsewhere);
  await assert.rejects(git.openPullRequest(folder, { title: 'x', body: '' }), /another address/);
  assert.equal(sh(elsewhere, 'branch', '--list'), '');
  sh(repo, 'config', '--remove-section', 'remote.git@github.com:ana/shop.git');
  await git.openPullRequest(folder, { title: 'x', body: '' });
});

test('looking at a folder starts no program its settings name', async () => {
  const repo = makeRepo();
  const mark = join(tmp('mark'), 'ran');
  const head = sh(repo, 'rev-parse', 'HEAD');
  const source = tmp('source') + '/all.git';
  sh(repo, 'clone', '-q', '--bare', repo, source);
  rmSync(join(repo, '.git/objects', head.slice(0, 2), head.slice(2)));
  // A commit that is missing is fetched, when the settings say so, by a program they name.
  for (const [name, value] of [['extensions.partialClone', 'o'], ['remote.o.promisor', 'true'], ['remote.o.url', source], ['remote.o.uploadpack', `touch ${mark}; git-upload-pack`]]) sh(repo, 'config', name, value);
  const folder = { place: { project: 'x' }, path: repo, repo };
  await ownersGit({}).changes(folder).catch(() => null);
  sh(repo, 'config', 'core.fsmonitor', `touch ${mark}`);
  sh(repo, 'config', 'core.pager', `touch ${mark}`);
  await ownersGit({}).where(folder);
  await ownersGit({}).branches(folder, () => null).catch(() => null);
  assert.equal(existsSync(mark), false);
});

/** The project's own folder, and how what is in it is named. */
function own(repo: string) {
  const config = { ...defaultConfig(), repos: { shop: { path: repo } } };
  const folder: Folder = { place: { project: 'shop' }, path: repo, repo };
  return { folder, git: ownersGit({}), look: () => ownersGit({}).branches(folder, placesOf(tmp('home'), config, 'shop')) };
}
const dated = (repo: string, day: number, ...args: string[]) => {
  const at = `2026-01-${String(day).padStart(2, '0')}T12:00:00Z`;
  Object.assign(process.env, { GIT_COMMITTER_DATE: at, GIT_AUTHOR_DATE: at });
  try {
    return sh(repo, ...args);
  } finally {
    delete process.env.GIT_COMMITTER_DATE;
    delete process.env.GIT_AUTHOR_DATE;
  }
};

test('where a folder is: its branch, and how far that is from the one it follows', async () => {
  const { repo, remote } = makeRepoWithRemote();
  const { folder, git } = own(repo);
  const at = () => git.where(folder);
  assert.deepEqual(await at(), { branch: 'main', head: null, ahead: 0, behind: 0 });
  commit(repo, 'mine.txt', 'mine\n');
  const theirs = pushFromElsewhere(remote, 'main', 'theirs.txt');
  assert.deepEqual(await at(), { branch: 'main', head: null, ahead: 1, behind: 0 }, 'nothing is fetched');
  sh(repo, 'fetch', '-q');
  assert.deepEqual(await at(), { branch: 'main', head: null, ahead: 1, behind: 1 });
  sh(repo, 'switch', '-q', '-c', 'feat/new-header');
  assert.deepEqual(await at(), { branch: 'feat/new-header', head: null, ahead: 0, behind: 0 }, 'it follows none');
  sh(repo, 'push', '-q', '-u', 'origin', 'feat/new-header');
  sh(repo, 'push', '-q', 'origin', '--delete', 'feat/new-header');
  assert.deepEqual(await at(), { branch: 'feat/new-header', head: null, ahead: 0, behind: 0 }, 'the one it followed is gone');
  sh(repo, 'switch', '-q', '--detach', theirs);
  assert.deepEqual(await at(), { branch: null, head: theirs.slice(0, 7), ahead: 0, behind: 0 });

  const empty = tmp('empty');
  sh(empty, 'init', '-q', '-b', 'main');
  assert.deepEqual(await git.where({ ...folder, path: empty }), { branch: 'main', head: null, ahead: 0, behind: 0 });
  assert.deepEqual(await git.where({ ...folder, path: tmp('none') }), { branch: null, head: null, ahead: 0, behind: 0 });
});

test('the branches, the newest first, with those that only a remote has, and the worktrees', async () => {
  const { repo, remote } = makeRepoWithRemote();
  dated(repo, 1, 'commit', '-q', '--amend', '--no-edit', '--reset-author');
  sh(repo, 'push', '-q', '-f', 'origin', 'main');
  for (const [day, name] of [[5, 'feat/a'], [3, 'feat/b'], [9, 'old/idea']] as const) {
    sh(repo, 'switch', '-q', '-c', name, 'main');
    dated(repo, day, 'commit', '-q', '--allow-empty', '-m', name);
    sh(repo, 'push', '-q', 'origin', name);
  }
  sh(repo, 'switch', '-q', 'main');
  sh(repo, 'branch', '-q', '-D', 'old/idea');
  // A second remote, whose name begins like the first one's, and a remote's own word for its main branch.
  sh(repo, 'config', 'remote.origin/two.url', remote);
  sh(repo, 'update-ref', 'refs/remotes/origin/two/old/idea', 'refs/remotes/origin/old/idea');
  sh(repo, 'remote', 'set-head', 'origin', 'main');
  // No remote's: another program's note.
  sh(repo, 'update-ref', 'refs/remotes/svn/trunk', 'HEAD');
  const beside = join(tmp('beside'), 'try');
  sh(repo, 'worktree', 'add', '-q', beside, 'feat/b');
  // Git gives them by where they are.
  const lost = join(beside, '../zone');
  sh(repo, 'worktree', 'add', '-q', '--detach', lost);
  rmSync(lost, { recursive: true });

  const { trees, branches } = (await own(repo).look())!;
  assert.deepEqual(branches.map((b) => [b.name, b.remote]), [['old/idea', 'origin'], ['old/idea', 'origin/two'], ['feat/a', null], ['feat/b', null], ['main', null]]);
  assert.equal(Date.parse(branches[2].at), Date.parse('2026-01-05T12:00:00Z'));
  assert.deepEqual(trees, [
    { place: { project: 'shop' }, path: repo, branch: 'main', head: sh(repo, 'rev-parse', '--short', 'main') },
    { place: { project: 'shop', tree: 'try' }, path: beside, branch: 'feat/b', head: sh(repo, 'rev-parse', '--short', 'feat/b') },
    { place: null, path: lost, branch: null, head: sh(repo, 'rev-parse', '--short', 'main') },
  ]);
});

test('a folder without git has no branches; one without a commit has its branch only', async () => {
  assert.equal(await own(tmp('none')).look(), null);
  const empty = tmp('empty');
  sh(empty, 'init', '-q', '-b', 'main');
  assert.deepEqual(await own(empty).look(), { trees: [{ place: { project: 'shop' }, path: empty, branch: 'main', head: null }], branches: [] });
});

test('reading the branches changes nothing in the repository', async () => {
  const { repo } = makeRepoWithRemote();
  sh(repo, 'worktree', 'add', '-q', join(tmp('beside'), 'lost'), '-b', 'lost');
  const all = () => readdirSync(join(repo, '.git'), { recursive: true }).map((f) => [f, statSync(join(repo, '.git', String(f))).mtimeMs]);
  const before = all();
  const { folder, git, look } = own(repo);
  await Promise.all([git.where(folder), look()]);
  assert.deepEqual(all(), before);
});

/** Everything of a folder that a refused switch must leave alone. */
const asItIs = (repo: string) => ['.git/HEAD', '.git/config'].map((f) => readFileSync(join(repo, f), 'utf8')).concat(sh(repo, 'status', '--porcelain', '--ignored'), sh(repo, 'for-each-ref'));
async function refused(repo: string, to: { name: string; remote: string | null }, says: RegExp): Promise<void> {
  const before = asItIs(repo);
  const { folder, git } = own(repo);
  await assert.rejects(git.switchBranch(folder, to), says);
  assert.deepEqual(asItIs(repo), before);
}

test('the owner’s folder goes to another branch, and what is not committed comes along', async () => {
  const repo = makeRepo();
  sh(repo, 'switch', '-q', '-c', 'feat/new-header');
  commit(repo, 'header.txt', 'new\n');
  sh(repo, 'switch', '-q', 'main');
  writeFileSync(join(repo, 'README.md'), 'mine\n');
  writeFileSync(join(repo, 'note.txt'), 'mine\n');
  const { folder, git } = own(repo);
  await git.switchBranch(folder, { name: 'feat/new-header', remote: null });
  assert.equal(sh(repo, 'branch', '--show-current'), 'feat/new-header');
  assert.equal(readFileSync(join(repo, 'header.txt'), 'utf8'), 'new\n');
  assert.equal(sh(repo, 'status', '--porcelain'), 'M README.md\n?? note.txt');
});

test('a branch that only a remote has gets one here that follows it', async () => {
  const { repo, remote } = makeRepoWithRemote();
  sh(repo, 'remote', 'add', 'team', remote);
  sh(repo, 'push', '-q', 'team', 'main:feat/old-idea');
  const { folder, git } = own(repo);
  await git.switchBranch(folder, { name: 'feat/old-idea', remote: 'team' });
  assert.equal(sh(repo, 'rev-parse', '--abbrev-ref', '@{upstream}'), 'team/feat/old-idea');
  assert.equal(sh(repo, 'branch', '--show-current'), 'feat/old-idea');
});

test('a switch that would write over something says what, and does nothing', async () => {
  const repo = makeRepo();
  sh(repo, 'switch', '-q', '-c', 'other');
  commit(repo, 'README.md', 'other\n');
  for (const n of [1, 2, 3, 4, 5, 6]) commit(repo, `new ${n}.txt`, 'other\n');
  sh(repo, 'switch', '-q', 'main');
  writeFileSync(join(repo, 'README.md'), 'mine\n');
  await refused(repo, { name: 'other', remote: null }, /^Error: other has another version of what you changed and did not commit: README\.md\. Commit it or put it away first\.$/);
  for (const n of [1, 2, 3, 4, 5, 6]) writeFileSync(join(repo, `new ${n}.txt`), 'mine\n');
  await refused(repo, { name: 'other', remote: null }, /did not commit: README\.md, new 1\.txt, new 2\.txt, new 3\.txt, new 4\.txt and 2 more\. Commit them/);
  assert.equal(readFileSync(join(repo, 'new 6.txt'), 'utf8'), 'mine\n');
});

test('what git ignores is in no commit: a switch that would write over it does nothing', async () => {
  const repo = makeRepo();
  sh(repo, 'switch', '-q', '-c', 'old');
  commit(repo, '.env', 'KEY=old\n');
  commit(repo, 'data', 'a file here\n');
  sh(repo, 'switch', '-q', 'main');
  commit(repo, '.gitignore', '.env\ndata/\n');
  writeFileSync(join(repo, '.env'), 'KEY=mine\n');
  await refused(repo, { name: 'old', remote: null }, /^Error: old has a \.env of its own, and git ignores yours: there is no other copy of it\. Move it somewhere else first\.$/);
  assert.equal(readFileSync(join(repo, '.env'), 'utf8'), 'KEY=mine\n');
  rmSync(join(repo, '.env'));
  mkdirSync(join(repo, 'data'));
  writeFileSync(join(repo, 'data/shop.db'), 'mine\n');
  await refused(repo, { name: 'old', remote: null }, /old has a data of its own, .*Move it somewhere else first/);
  // Also when it is only the file that is ignored, and the project is a part of the repository.
  mkdirSync(join(repo, 'shop'));
  commit(repo, 'shop/a.txt', 'a\n');
  commit(repo, '.gitignore', '.env\n*.db\n');
  writeFileSync(join(repo, '.env'), 'KEY=mine\n');
  const { git, folder } = own(repo);
  await assert.rejects(git.switchBranch({ ...folder, path: join(repo, 'shop') }, { name: 'old', remote: null }), /^Error: old has its own .*, and git ignores yours: there is no other copy of them\. Move them somewhere else first\.$/);
  rmSync(join(repo, '.env'));
  assert.equal(readFileSync(join(repo, 'data/shop.db'), 'utf8'), 'mine\n');
  sh(repo, 'branch', '-m', 'old', 'older');
  sh(repo, 'update-ref', 'refs/remotes/origin/old', 'older');
  sh(repo, 'config', 'remote.origin.url', repo);
  sh(repo, 'config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*');
  await refused(repo, { name: 'old', remote: 'origin' }, /old has a data of its own/);
});

test('a branch that cannot be made here changes no file', async () => {
  const { repo, remote } = makeRepoWithRemote();
  sh(repo, 'switch', '-q', '-c', 'there');
  commit(repo, 'README.md', 'theirs\n');
  commit(repo, 'more.txt', 'theirs\n');
  sh(repo, 'push', '-q', 'origin', 'there:release/2', 'there:late');
  sh(repo, 'switch', '-q', 'main');
  sh(repo, 'branch', 'release');
  await refused(repo, { name: 'release/2', remote: 'origin' }, /^Error: There is a branch release here already, and git cannot have release\/2 beside it\./);
  const one = join(tmp('one'), 'shop');
  sh(repo, 'clone', '-q', '--single-branch', '--branch', 'main', remote, one);
  sh(one, 'fetch', '-q', 'origin', 'late:refs/remotes/origin/late');
  await refused(one, { name: 'late', remote: 'origin' }, /does not fetch late from origin.*in the terminal/);
});

test('files that are still on the remote are not fetched, and none is lost over it', async () => {
  const { repo, remote } = makeRepoWithRemote();
  commit(repo, 'only-main.txt', 'main\n');
  sh(repo, 'push', '-q', 'origin', 'main');
  sh(repo, 'switch', '-q', '-c', 'there', 'main~1');
  commit(repo, 'README.md', 'theirs\n');
  sh(repo, 'push', '-q', 'origin', 'there');
  sh(remote, 'config', 'uploadpack.allowFilter', 'true');
  const part = join(tmp('part'), 'shop');
  sh(repo, 'clone', '-q', '--filter=blob:none', '--branch', 'main', `file://${remote}`, part);
  sh(part, 'branch', 'same');
  await refused(part, { name: 'there', remote: 'origin' }, /^Error: Some files of there are not on this Mac yet.*in the terminal/);
  assert.equal(existsSync(join(part, 'only-main.txt')), true);
  // What is here already needs nobody.
  await own(part).git.switchBranch(own(part).folder, { name: 'same', remote: null });
});

test('a switch that stops on the way says that files were written already', async () => {
  const repo = makeRepo();
  sh(repo, 'switch', '-q', '-c', 'other');
  commit(repo, '.gitattributes', '*.big filter=big\n');
  commit(repo, 'a.txt', 'other\n');
  commit(repo, 'z.big', 'other\n');
  sh(repo, 'switch', '-q', 'main');
  const account = join(tmp('account'), 'gitconfig');
  writeFileSync(account, '[filter "big"]\n\tsmudge = false\n\trequired = true\n');
  process.env.GIT_CONFIG_GLOBAL = account;
  try {
    const { folder, git } = own(repo);
    await assert.rejects(git.switchBranch(folder, { name: 'other', remote: null }), /^Error: Git stopped on the way to other: .*smudge filter.*\. You are still on main, but these files are not as they were: .*a\.txt.*\. Look at them under Changes\.$/s);
    assert.equal(sh(repo, 'branch', '--show-current'), 'main');
  } finally {
    process.env.GIT_CONFIG_GLOBAL = '/dev/null';
  }
});

test('only to a branch that is there, and only in the project’s own folder', async () => {
  const { repo } = makeRepoWithRemote();
  sh(repo, 'branch', 'other');
  sh(repo, 'tag', 'v1');
  for (const [name, remote] of [['nothing', null], ['v1', null], ['HEAD', null], ['main~0', null], ['--detach', null], ['', null], ['other', 'origin'], ['main', 'nobody'], ['main', '../heads']] as const) await refused(repo, { name, remote }, /There is no branch/);
  const beside = join(tmp('beside'), 'try');
  sh(repo, 'worktree', 'add', '-q', '-b', 'try', beside);
  const { git } = own(repo);
  for (const place of [{ project: 'shop', chat: 1 }, { project: 'shop', task: 1 }, { project: 'shop', tree: 'try' }]) await assert.rejects(git.switchBranch({ place, path: beside, repo }, { name: 'other', remote: null }), /Only your own folder/);
  assert.equal(sh(beside, 'branch', '--show-current'), 'try');
  await refused(repo, { name: 'try', remote: null }, new RegExp(`^Error: try is open in another worktree, ${beside}\\.$`));
  rmSync(beside, { recursive: true });
  await refused(repo, { name: 'try', remote: null }, /whose folder is gone: .*git worktree prune/);
});

test('not in the middle of a merge or a rebase, and not away from a commit that no branch has', async () => {
  const repo = makeRepo();
  sh(repo, 'switch', '-q', '-c', 'other');
  commit(repo, 'README.md', 'other\n');
  sh(repo, 'switch', '-q', 'main');
  commit(repo, 'README.md', 'mine\n');
  for (const what of ['merge', 'rebase', 'cherry-pick']) {
    assert.throws(() => sh(repo, what, 'other'));
    await refused(repo, { name: 'other', remote: null }, /Git is in the middle of something in your folder/);
    // Its lines are settled, and it goes on all the same.
    sh(repo, 'checkout', '-q', '--ours', 'README.md');
    sh(repo, 'add', '.');
    await refused(repo, { name: 'other', remote: null }, /Git is in the middle of something in your folder/);
    sh(repo, what, '--abort');
  }
  sh(repo, 'switch', '-q', '--detach');
  await own(repo).git.switchBranch(own(repo).folder, { name: 'main', remote: null });
  sh(repo, 'switch', '-q', '--detach');
  const lost = commit(repo, 'lost.txt', 'lost\n');
  await refused(repo, { name: 'main', remote: null }, new RegExp(`no branch has your newest commit, ${lost.slice(0, 7)}`));
  // What was put away is behind it, and goes with the next "git stash drop".
  writeFileSync(join(repo, 'README.md'), 'for later\n');
  sh(repo, 'stash');
  await refused(repo, { name: 'main', remote: null }, /no branch has your newest commit/);
  sh(repo, 'stash', 'drop', '-q');
  sh(repo, 'tag', 'keep');
  await own(repo).git.switchBranch(own(repo).folder, { name: 'main', remote: null });
});

test('a rebase that stopped at a later commit is said to be one', async () => {
  const repo = makeRepo();
  sh(repo, 'switch', '-q', '-c', 'other');
  commit(repo, 'b.txt', 'other\n');
  sh(repo, 'switch', '-q', 'main');
  commit(repo, 'a.txt', 'mine\n');
  commit(repo, 'b.txt', 'mine\n');
  assert.throws(() => sh(repo, 'rebase', 'other'));
  await refused(repo, { name: 'other', remote: null }, /Git is in the middle of something in your folder/);
});

test('a switch starts nothing the repository names, and does not leave its files unreadable', async () => {
  const repo = makeRepo();
  const mark = join(tmp('mark'), 'ran');
  sh(repo, 'switch', '-q', '-c', 'other');
  commit(repo, 'secret.txt', 'sealed\n');
  sh(repo, 'switch', '-q', 'main');
  mkdirSync(join(repo, '.git/hooks'), { recursive: true });
  writeFileSync(join(repo, '.git/hooks/post-checkout'), `#!/bin/sh\ntouch ${mark}\n`, { mode: 0o755 });
  sh(repo, 'config', 'core.fsmonitor', `touch ${mark}`);
  // One that does nothing on the way out: files come out as they are.
  sh(repo, 'config', 'filter.strip.smudge', 'cat');
  sh(repo, 'config', 'filter.strip.clean', `touch ${mark}; cat`);
  const { folder, git } = own(repo);
  await git.switchBranch(folder, { name: 'other', remote: null });
  await git.switchBranch(folder, { name: 'main', remote: null });
  for (const field of ['smudge', 'process']) {
    sh(repo, 'config', `filter.git-crypt.${field}`, `touch ${mark}; cat`);
    const before = readFileSync(join(repo, '.git/HEAD'), 'utf8');
    await assert.rejects(git.switchBranch(folder, { name: 'other', remote: null }), /git-crypt.*Switch in the terminal/);
    assert.equal(readFileSync(join(repo, '.git/HEAD'), 'utf8'), before);
    sh(repo, 'config', '--unset', `filter.git-crypt.${field}`);
  }
  // Git LFS set up for this repository only is what it is everywhere.
  sh(repo, 'config', 'filter.lfs.smudge', 'git-lfs smudge -- %f');
  sh(repo, 'config', 'filter.lfs.process', 'git-lfs filter-process');
  await git.switchBranch(folder, { name: 'other', remote: null });
  assert.equal(existsSync(mark), false);
});

test('two switches at once: the first one counts', async () => {
  const repo = makeRepo();
  sh(repo, 'branch', 'a');
  sh(repo, 'branch', 'b');
  const { folder, git } = own(repo);
  const [first, second] = await Promise.allSettled([git.switchBranch(folder, { name: 'a', remote: null }), git.switchBranch(folder, { name: 'b', remote: null })]);
  assert.deepEqual([first.status, second.status], ['fulfilled', 'rejected']);
  assert.equal(sh(repo, 'branch', '--show-current'), 'a');
  await git.switchBranch(folder, { name: 'b', remote: null });
});

test('a tag or a branch that is called like another changes nothing', async () => {
  const { repo } = makeRepoWithRemote();
  sh(repo, 'push', '-q', 'origin', 'main:idea');
  sh(repo, 'tag', 'main');
  sh(repo, 'tag', 'idea');
  sh(repo, 'branch', 'origin/idea', 'refs/heads/main');
  const { folder, git, look } = own(repo);
  assert.equal((await git.where(folder)).branch, 'main');
  assert.equal((await look())!.trees[0].branch, 'main');
  await git.switchBranch(folder, { name: 'idea', remote: 'origin' });
  assert.equal(sh(repo, 'config', 'branch.idea.merge'), 'refs/heads/idea');
  assert.equal(sh(repo, 'config', 'branch.idea.remote'), 'origin');
  assert.deepEqual(await git.where(folder), { branch: 'idea', head: null, ahead: 0, behind: 0 });
  await git.switchBranch(folder, { name: 'main', remote: null });
  assert.equal(sh(repo, 'symbolic-ref', 'HEAD'), 'refs/heads/main');
});
