// Cloning a project from GitHub and finding its folder again, each as the command the Mac app
// starts, with a stand-in for `gh`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { loadConfig, saveConfig, defaultConfig, type RepoConfig } from '../runner/config.ts';
import { copyState } from '../runner/oldCopies.ts';
import { readPlaces } from '../runner/places.ts';
import { ensureWorktree } from '../runner/worktree.ts';
import { fakeGh } from './support/fake-gh.ts';
import { isolateGit, makeRepo, sh, tmp } from './support/git.ts';
import { until } from './support/runner.ts';

isolateGit();

const INDEX = join(import.meta.dirname, '..', 'runner', 'index.ts');

function desk(repos: Record<string, RepoConfig> = {}) {
  const home = tmp('home');
  const dir = tmp('gh');
  const gh = fakeGh(dir);
  Object.assign(process.env, gh.ssh);
  const seed = makeRepo();
  gh.repository('someone/alpha', { from: seed });
  saveConfig(home, { ...defaultConfig(), repos });
  const start = (args: string[], env: Record<string, string> = {}) => {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', INDEX, ...args], {
      env: { ...process.env, PLANDESK_HOME: home, PATH: `${dir}${delimiter}${process.env.PATH}`, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let [out, err] = ['', ''];
    child.stdout.on('data', (c: Buffer) => (out += c));
    child.stderr.on('data', (c: Buffer) => (err += c));
    const done = new Promise<{ code: number | null; out: string; err: string; said: any }>((r) =>
      child.on('close', (code) => {
        const line = out.trim().split('\n').pop() ?? '';
        r({ code, out, err: err.trim(), said: line.startsWith('{') ? JSON.parse(line) : null });
      }),
    );
    return { child, done };
  };
  const run = (...args: string[]) => start(args).done;
  return { home, gh, dir, seed, start, run, repos: () => loadConfig(home).repos, folder: tmp('code') };
}

test('github says who is signed in, and what there is', async () => {
  const d = desk();
  assert.deepEqual((await d.run('github')).said, { account: { ok: true, login: 'someone' } });
  const one = { name: 'someone/alpha', private: true, pushed_at: '2026-12-01T00:00:00Z' };
  assert.deepEqual((await d.run('github', '--repositories')).said, { account: { ok: true, login: 'someone' }, repositories: [one] });
  assert.deepEqual((await d.run('github', '--find', 'ALPHA')).said.repositories, [one]);
  d.gh.signOut();
  const out = await d.run('github', '--repositories');
  assert.equal(out.code, 0);
  assert.deepEqual(out.said, { account: { ok: false, why: 'signed-out', said: 'gh is not signed in to GitHub.' } });
});

test('a list too long for one piece comes whole', async () => {
  const d = desk();
  d.gh.crowd(2000);
  assert.equal((await d.run('github', '--repositories')).said.repositories.length, 2001);
});

test('a folder that Finder shows as empty is empty', async () => {
  const d = desk();
  const to = join(d.folder, 'alpha');
  mkdirSync(to);
  writeFileSync(join(to, '.DS_Store'), 'how Finder shows it');
  assert.equal((await d.run('clone', 'someone/alpha', to)).code, 0);
  assert.equal(existsSync(join(to, '.git')), true);
});

test('a clone is served under its folder’s name, and its place is noted', async () => {
  const d = desk();
  const target = join(d.folder, 'alpha');
  const { code, said, err } = await d.run('clone', 'someone/alpha', target);
  assert.equal(code, 0, err);
  assert.deepEqual(said, { project: 'alpha', path: target });
  assert.deepEqual(d.repos(), { alpha: { path: target } });
  assert.deepEqual(readPlaces(d.home), { alpha: { path: target, github: 'someone/alpha' } });
  assert.equal(readFileSync(join(target, 'README.md'), 'utf8'), '# test\n');
  assert.deepEqual(readdirSync(d.folder), ['alpha'], 'nothing beside it');
});

test('a project that was there keeps its settings and its place in the list', async () => {
  const d = desk();
  const target = join(d.folder, 'alpha');
  const settings = { path: target, test_command: 'npm test', dev_command: 'npm start' };
  saveConfig(d.home, { ...defaultConfig(), repos: { one: { path: '/one' }, alpha: settings, two: { path: '/two' } } });
  mkdirSync(target); // empty: as good as not there
  const { code, err } = await d.run('clone', 'someone/alpha', target, '--project', 'alpha');
  assert.equal(code, 0, err);
  assert.deepEqual(d.repos().alpha, settings);
  assert.deepEqual(Object.keys(d.repos()), ['one', 'alpha', 'two']);

  // Another folder this time: the project keeps its name.
  rmSync(target, { recursive: true });
  const other = join(d.folder, 'elsewhere');
  assert.deepEqual((await d.run('clone', 'someone/alpha', other, '--project', 'alpha')).said, { project: 'alpha', path: other });
  assert.deepEqual(d.repos().alpha, { ...settings, path: other });
});

test('what is in the way is said, and nothing is made', async () => {
  const beta = makeRepo();
  const d = desk({ beta: { path: beta }, lost: { path: '/nowhere/lost' } });
  const full = join(d.folder, 'full');
  mkdirSync(full);
  writeFileSync(join(full, 'mine.txt'), 'mine');
  writeFileSync(join(d.folder, 'file'), '');
  const before = readFileSync(join(d.home, 'config.json'), 'utf8');
  for (const [args, words] of [
    [['someone/alpha', full], /full is not empty/],
    [['someone/alpha', join(d.folder, 'file')], /file is a file/],
    [['someone/alpha', join(d.folder, 'no', 'alpha')], /The folder .*no is not there/],
    [['someone/alpha', join(d.folder, 'beta')], /"beta" is already/],
    [['someone/alpha', join(d.folder, 'lost')], /"lost" is already/],
    [['someone/alpha', join(d.folder, 'x'), '--project', 'beta'], /beta is on this Mac already/],
    [['someone/alpha', join(d.folder, '-x')], /cannot be a project's name/],
    [['--upload-pack=x/y', join(d.folder, 'x')], /is no repository on GitHub/],
    [['-x/y', join(d.folder, 'x')], /is no repository on GitHub/],
    [['alpha', join(d.folder, 'x')], /is no repository on GitHub/],
    [['someone/..', join(d.folder, 'x')], /is no repository on GitHub/],
    [['someone/gone', join(d.folder, 'x')], /Could not resolve to a Repository/],
  ] as const) {
    const { code, err } = await d.run('clone', ...args);
    assert.equal(code, 1, String(words));
    assert.match(err, words);
  }
  assert.deepEqual(readdirSync(d.folder).sort(), ['file', 'full']);
  assert.deepEqual(readdirSync(full), ['mine.txt']);
  assert.equal(readFileSync(join(d.home, 'config.json'), 'utf8'), before);
});

test('a clone that fails or is stopped leaves nothing, and one that a crash left is no hindrance', async () => {
  const d = desk();
  const target = join(d.folder, 'alpha');
  const hidden = join(d.folder, '.alpha.plandesk-clone');
  d.gh.clones({ breaks: 'fatal: early EOF' });
  const failed = await d.run('clone', 'someone/alpha', target);
  assert.deepEqual([failed.code, failed.err], [1, 'someone/alpha could not be cloned: fatal: early EOF']);
  assert.deepEqual(readdirSync(d.folder), []);

  d.gh.clones('slow');
  const going = d.start(['clone', 'someone/alpha', target]);
  await until(() => existsSync(join(hidden, 'half.txt')), 'the clone to begin');
  assert.equal(existsSync(target), false, 'half of it is not taken for the project');
  going.child.kill('SIGTERM');
  const stopped = await going.done;
  assert.deepEqual([stopped.code, stopped.err], [1, 'The clone was stopped. Nothing of it is left.']);
  assert.deepEqual(readdirSync(d.folder), []);
  assert.deepEqual(d.repos(), {});

  d.gh.clones(null);
  mkdirSync(hidden);
  writeFileSync(join(hidden, 'half.txt'), 'half');
  assert.equal((await d.run('clone', 'someone/alpha', target)).code, 0);
  assert.deepEqual(readdirSync(d.folder), ['alpha']);
  assert.deepEqual(readdirSync(target).sort(), ['.git', 'README.md']);
});

test('a folder that was only moved is found again, with its settings and the agents’ copies', async () => {
  const d = desk();
  const target = join(d.folder, 'alpha');
  await d.run('clone', 'someone/alpha', target);
  const copy = await ensureWorktree({ home: d.home, project: 'alpha', repoPath: target, taskId: 1, title: 'One', recordedBranch: null, hasWork: false });
  saveConfig(d.home, { ...loadConfig(d.home), repos: { alpha: { path: target, test_command: 'npm test' }, z: { path: '/z' } } });
  const moved = join(tmp('new'), 'alpha');
  renameSync(target, moved);
  mkdirSync(join(moved, 'src'));
  const { code, said, err, out } = await d.run('locate', 'alpha', join(moved, 'src'));
  assert.equal(code, 0, err);
  assert.deepEqual(said, { project: 'alpha', path: moved });
  assert.doesNotMatch(out, /called/);
  assert.deepEqual(d.repos(), { alpha: { path: moved, test_command: 'npm test' }, z: { path: '/z' } });
  assert.deepEqual(readPlaces(d.home).alpha, { path: moved, github: 'someone/alpha' });
  assert.equal(await copyState(moved, copy.path), 'ours');

  const called = join(dirname(moved), 'alpha-new');
  renameSync(moved, called);
  const renamed = await d.run('locate', 'alpha', called);
  assert.deepEqual(renamed.said, { project: 'alpha', path: called });
  assert.match(renamed.out, /The folder is called "alpha-new", and the project stays "alpha"\./);

  saveConfig(d.home, { ...loadConfig(d.home), repos: {} });
  assert.equal((await d.run('locate', 'alpha', called)).code, 0);
  assert.deepEqual(d.repos(), { alpha: { path: called } }, 'one that was taken out is added again');
});

test('another folder than the project’s is asked about first, or refused', async () => {
  const beta = makeRepo();
  const d = desk({ beta: { path: beta } });
  const target = join(d.folder, 'alpha');
  await d.run('clone', 'someone/alpha', target);
  d.gh.repository('team/other', { from: d.seed });
  const other = join(tmp('other'), 'other');
  sh(d.folder, 'clone', '-q', 'git@github.com:team/other.git', other);
  const none = makeRepo();
  const before = readFileSync(join(d.home, 'config.json'), 'utf8');

  assert.deepEqual((await d.run('locate', 'alpha', other)).said, { other: { folder: 'team/other', project: 'someone/alpha' } });
  assert.deepEqual((await d.run('locate', 'alpha', none)).said, { other: { folder: null, project: 'someone/alpha' } });
  assert.match((await d.run('locate', 'alpha', tmp('plain'))).err, /is not inside a git repository/);
  assert.match((await d.run('locate', 'alpha', beta)).err, /is the folder of "beta"/);
  assert.equal(readFileSync(join(d.home, 'config.json'), 'utf8'), before);
  assert.equal((await d.run('locate', 'alpha', other, '--anyway')).code, 0);
  assert.equal(d.repos().alpha.path, other);
  assert.equal(readPlaces(d.home).alpha.github, 'team/other');
});

test('an agent’s shell is refused by each of them', async () => {
  const d = desk();
  for (const env of [{ PLANDESK_HOOKS: '/x' }, { PLANDESK_CHAT: '1' }] as Record<string, string>[]) {
    for (const args of [['github'], ['clone', 'someone/alpha', join(d.folder, 'alpha')], ['locate', 'alpha', d.seed], ['publish', 'alpha', '--look'], ['publish', 'alpha', '--owner', 'someone', '--branch', 'main', '--head', 'x']]) {
      const { code, err } = await d.start(args, env).done;
      assert.deepEqual([code, err], [1, 'Only you can do this, in Plan desk.'], args[0]);
    }
  }
  assert.deepEqual(d.gh.calls(), []);
});
