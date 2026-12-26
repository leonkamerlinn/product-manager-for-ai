// A project that is on this Mac only is published to GitHub: always private, and never half done
// without a word.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { lookAtPlaces, readPlaces } from '../runner/places.ts';
import { addressOf, lookBeforePublish, publish } from '../runner/publish.ts';
import { defaultConfig } from '../runner/config.ts';
import { secretPaths } from '../runner/secretFiles.ts';
import { baseRef, deliveryOf } from '../runner/worktree.ts';
import { fakeGh } from './support/fake-gh.ts';
import { commit, isolateGit, makeRepo, sh, tmp } from './support/git.ts';

isolateGit();

function desk() {
  const home = tmp('home');
  const gh = fakeGh(tmp('gh'));
  Object.assign(process.env, gh.ssh);
  const path = makeRepo();
  const o = { home, project: 'alpha', path, gh: gh.command };
  const created = () => gh.calls().filter((c) => c[1] === 'create');
  return { home, gh, path, o, created, look: () => lookBeforePublish(o), publish: (owner = 'someone') => publish({ ...o, owner }) };
}

test('what would be published is said before', async () => {
  const d = desk();
  d.gh.organizations(['team']);
  commit(d.path, '.env', 'KEY=1\n');
  sh(d.path, 'rm', '-q', '.env');
  sh(d.path, 'commit', '-q', '-m', 'take the keys out');
  writeFileSync(join(d.path, '.gitignore'), 'ignored\n');
  writeFileSync(join(d.path, 'ignored'), '');
  mkdirSync(join(d.path, 'new'));
  for (const n of ['a', 'b']) writeFileSync(join(d.path, 'new', n), '');
  assert.deepEqual(await d.look(), { owners: ['someone', 'team'], branch: 'main', commits: 3, uncommitted: 3, secrets: ['.env'], created: null });
});

test('files that look like secrets', () => {
  const secret = ['.env', 'api/.env.production', 'certs/server.pem', 'keys/id_rsa', 'config/credentials.json', '.npmrc', 'secrets/db.txt', 'secrets/.env.example'];
  const not = ['.env.example', 'api/.env.sample', '.env.template', '.env.dist', 'src/env.ts', 'env', 'set', 'README.md', 'src/keyboard.ts'];
  assert.deepEqual(secretPaths([...not, ...secret]), secret);
});

test('the repository is private, has the branch, and is where the work goes from then on', async () => {
  const d = desk();
  const hook = join(d.path, '.git', 'hooks', 'pre-push');
  mkdirSync(join(d.path, '.git', 'hooks'), { recursive: true });
  writeFileSync(hook, `#!/bin/sh\ntouch '${join(d.home, 'ran')}'\nexit 1\n`);
  chmodSync(hook, 0o755);
  const head = commit(d.path, 'a.txt', 'a\n');
  assert.equal(await deliveryOf(d.path), 'branch');

  assert.deepEqual(await d.publish(), { name: 'someone/alpha', url: 'https://github.com/someone/alpha' });
  assert.deepEqual(d.created(), [['repo', 'create', 'someone/alpha', '--private']]);
  const remote = join(d.gh.ssh.GIT_SSH_COMMAND, '..', 'repos', 'someone', 'alpha.git');
  assert.equal(sh(remote, 'rev-parse', 'refs/heads/main'), head);
  assert.equal(existsSync(join(d.home, 'ran')), false, 'no program of the project runs');

  assert.equal(await deliveryOf(d.path), 'pr');
  assert.equal(sh(d.path, 'rev-parse', '--abbrev-ref', 'main@{upstream}'), 'origin/main');
  assert.equal(await baseRef(d.path), 'origin/main');
  assert.equal(sh(d.path, 'rev-parse', 'origin/main'), head);
  sh(d.path, 'fetch', '-q', 'origin');
  assert.deepEqual(readPlaces(d.home), { alpha: { path: d.path, github: 'someone/alpha' } });
  await assert.rejects(d.publish(), { message: 'alpha has a remote already: git@github.com:someone/alpha.git' });
});

test('what cannot be published is refused in words', async () => {
  const d = desk();
  const empty = tmp('empty');
  sh(empty, 'init', '-q', '-b', 'main');
  const refused = async (o: object, words: RegExp) => {
    await assert.rejects(lookBeforePublish({ ...d.o, ...o }), words);
    await assert.rejects(publish({ ...d.o, ...o, owner: 'someone' }), words);
  };
  await refused({ path: empty }, /alpha has no commit yet/);
  await refused({ path: join(empty, 'gone') }, /The folder of alpha is not on this Mac/);
  sh(d.path, 'checkout', '-q', '--detach');
  await refused({}, /alpha is on no branch/);
  sh(d.path, 'checkout', '-q', 'main');
  await assert.rejects(publish({ ...d.o, owner: '--public' }), /no repository/);
  await assert.rejects(publish({ ...d.o, project: 'my app', owner: 'someone' }), /no repository/);
  d.gh.repository('someone/alpha');
  await assert.rejects(d.publish(), { message: 'There is a repository someone/alpha on GitHub already. Nothing was changed.' });
  assert.equal(sh(d.path, 'remote'), '');
  assert.deepEqual(readPlaces(d.home), {});
  d.gh.signOut();
  await assert.rejects(d.look(), { message: 'gh is not signed in to GitHub.' });
});

test('a push that fails is said, and the second try makes no second repository', async () => {
  const d = desk();
  d.gh.pushes('ERROR: the connection was lost');
  await assert.rejects(d.publish(), /^Error: The repository someone\/alpha was created, and the push failed: .*(connection was lost|Could not read)/s);
  assert.equal(sh(d.path, 'remote'), '');
  // The runner looks at the places meanwhile, and what is noted stays.
  await lookAtPlaces(d.home, { ...defaultConfig(), repos: { alpha: { path: d.path } } });
  assert.equal((await d.look()).created, 'someone/alpha');

  d.gh.pushes(null);
  await d.publish();
  assert.equal(d.created().length, 1);
  assert.deepEqual(readPlaces(d.home).alpha, { path: d.path, github: 'someone/alpha' });
});

test('one that was taken away again on GitHub is made anew', async () => {
  const d = desk();
  d.gh.pushes('no');
  await assert.rejects(d.publish());
  d.gh.pushes(null);
  const dir = join(d.gh.ssh.GIT_SSH_COMMAND, '..');
  rmSync(join(dir, 'repos', 'someone'), { recursive: true });
  writeFileSync(join(dir, 'gh-repos.json'), '[]');
  await d.publish();
  assert.equal(d.created().length, 2);
});

test('git reaches GitHub the way gh is set to, with gh’s sign-in', async () => {
  assert.deepEqual(addressOf('someone/alpha', 'ssh', 'gh'), { address: 'git@github.com:someone/alpha.git', args: [] });
  assert.deepEqual(addressOf('someone/alpha', 'https', "/opt/it's/gh"), {
    address: 'https://github.com/someone/alpha.git',
    args: ['-c', 'credential.https://github.com.helper=', '-c', "credential.https://github.com.helper=!'/opt/it'\\''s/gh' auth git-credential"],
  });
});
