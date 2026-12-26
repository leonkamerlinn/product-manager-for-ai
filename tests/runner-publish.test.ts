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
  return {
    home,
    gh,
    path,
    o,
    created,
    /** Where "GitHub" keeps the repository. */
    remote: join(gh.ssh.GIT_SSH_COMMAND, '..', 'repos', 'someone', 'alpha.git'),
    look: () => lookBeforePublish(o),
    publish: async (owner = 'someone') => {
      const { branch, head } = await lookBeforePublish(o);
      return publish({ ...o, owner, branch, head });
    },
  };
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
  assert.deepEqual(await d.look(), { owners: ['someone', 'team'], branch: 'main', head: sh(d.path, 'rev-parse', 'HEAD'), commits: 3, uncommitted: 3, secrets: ['.env'], created: null });
});

test('files that look like secrets', () => {
  const secret = ['.env', 'api/.env.production', 'certs/server.pem', 'keys/id_rsa', 'config/credentials.json', '.npmrc', 'secrets/db.txt', 'secrets/.env.example',
    'prod.env', 'config/production.env', '.env-production', '.envrc', '.dev.vars', 'service-account.json', 'keys/serviceAccountKey.json', 'my_service_account.json', '.git-credentials', '.pypirc', '.htpasswd', 'AuthKey_ABC123.p8', 'infra/terraform.tfstate', 'terraform.tfstate.backup', 'prod.tfvars',
    'prod.tfvars.json', '.env-example-live', 'example.prod.env', 'template.live.env'];
  const not = ['.env.example', 'api/.env.sample', '.env.template', '.env.dist', 'src/env.ts', 'env', 'set', 'README.md', 'src/keyboard.ts', 'example.env', '.env-example', 'env/sample.env', 'src/service-account.ts', 'terraform.tf', 'environment.ts', 'docs/environment.md'];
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
  assert.equal(sh(d.remote, 'rev-parse', 'refs/heads/main'), head);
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
  const at = { branch: 'main', head: sh(d.path, 'rev-parse', 'HEAD') };
  const refused = async (o: object, words: RegExp) => {
    await assert.rejects(lookBeforePublish({ ...d.o, ...o }), words);
    await assert.rejects(publish({ ...d.o, ...o, owner: 'someone', ...at }), words);
  };
  await refused({ path: empty }, /alpha has no commit yet/);
  await refused({ path: join(empty, 'gone') }, /The folder of alpha is not on this Mac/);
  sh(d.path, 'checkout', '-q', '--detach');
  await refused({}, /alpha is on no branch/);
  // The first branch that is pushed is what GitHub and every agent build on from then on.
  sh(d.path, 'checkout', '-q', '-b', 'try-something');
  await refused({}, /^Error: alpha is on the branch try-something, and agents build on main\. Switch to main to publish it\.$/);
  sh(d.path, 'checkout', '-q', 'main');
  await assert.rejects(publish({ ...d.o, owner: '--public', ...at }), /no repository/);
  await assert.rejects(publish({ ...d.o, project: 'my app', owner: 'someone', ...at }), /no repository/);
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

test('only what the owner was shown is published', async () => {
  const d = desk();
  const { branch, head } = await d.look();
  commit(d.path, '.env', 'KEY=1\n');
  const words = { message: 'alpha has changed since you looked. Look again before you publish it.' };
  await assert.rejects(publish({ ...d.o, owner: 'someone', branch, head }), words);
  sh(d.path, 'checkout', '-q', '-b', 'other', head);
  await assert.rejects(publish({ ...d.o, owner: 'someone', branch, head }), /alpha is on the branch other/);
  assert.deepEqual(d.created(), []);
});

test('the project’s own git settings run no program and lead the push nowhere else', async () => {
  const d = desk();
  const elsewhere = join(tmp('elsewhere'), 'r.git');
  sh(d.path, 'init', '-q', '--bare', elsewhere);
  const ran = join(d.home, 'ran');
  const program = join(d.home, 'program');
  writeFileSync(program, `#!/bin/sh\ntouch '${ran}'\nexit 1\n`);
  chmodSync(program, 0o755);
  for (const [name, value] of [
    ['core.sshCommand', program],
    ['core.askPass', program],
    ['core.gitProxy', program],
    ['credential.helper', program],
    [`url.${elsewhere}.insteadOf`, 'git@github.com:someone/alpha.git'],
    [`url.${elsewhere}.pushInsteadOf`, 'git@github.com:someone/alpha.git'],
    ['push.followTags', 'true'],
  ]) sh(d.path, 'config', name, value);
  const { GIT_SSH_COMMAND } = process.env;
  // Git takes the environment before a setting: here the settings must be what decides.
  delete process.env.GIT_SSH_COMMAND;
  writeFileSync(join(d.home, 'gitconfig'), `[core]\n\tsshCommand = ${GIT_SSH_COMMAND}\n`);
  process.env.GIT_CONFIG_GLOBAL = join(d.home, 'gitconfig');
  try {
    await d.publish();
  } finally {
    Object.assign(process.env, { GIT_SSH_COMMAND, GIT_CONFIG_GLOBAL: '/dev/null' });
  }
  assert.equal(existsSync(ran), false);
  assert.equal(sh(elsewhere, 'for-each-ref'), '');
  assert.equal(sh(d.remote, 'rev-parse', 'refs/heads/main'), sh(d.path, 'rev-parse', 'HEAD'));
});

test('nothing in the project’s git hides from the look what would be pushed', async () => {
  const hides: Record<string, (path: string, first: string, last: string) => void> = {
    'a commit that stands in for another': (path, first, last) => sh(path, 'replace', '--graft', last, first),
    'an end of the history that is none': (path, _, last) => writeFileSync(join(path, '.git', 'shallow'), `${last}\n`),
    'a setting for merges': (path) => sh(path, 'config', 'log.diffMerges', 'off'),
  };
  for (const [what, hide] of Object.entries(hides)) {
    const d = desk();
    const first = sh(d.path, 'rev-parse', 'HEAD');
    // The keys came in with a merge, and are gone again.
    sh(d.path, 'checkout', '-q', '-b', 'side');
    commit(d.path, 'b.txt', 'b\n');
    sh(d.path, 'checkout', '-q', 'main');
    commit(d.path, 'a.txt', 'a\n');
    sh(d.path, 'merge', '-q', '--no-commit', 'side');
    commit(d.path, '.env', 'KEY=1\n');
    sh(d.path, 'rm', '-q', '.env');
    sh(d.path, 'commit', '-q', '-m', 'take the keys out');
    hide(d.path, first, sh(d.path, 'rev-parse', 'HEAD'));
    const { secrets, commits } = await d.look();
    assert.deepEqual([secrets, commits], [['.env'], 5], what);
  }
});

test('a clone without its older history is refused in words', async () => {
  const d = desk();
  commit(d.path, 'a.txt', 'a\n');
  const path = join(tmp('part'), 'alpha');
  sh(d.path, 'clone', '-q', '--depth', '1', `file://${d.path}`, path);
  sh(path, 'remote', 'remove', 'origin');
  await assert.rejects(lookBeforePublish({ ...d.o, path }), { message: 'alpha has only the newest part of its history on this Mac, and GitHub takes a new repository only with all of it.' });
});

test('a repository that was made public meanwhile gets nothing', async () => {
  const d = desk();
  d.gh.pushes('no');
  await assert.rejects(d.publish());
  d.gh.pushes(null);
  rmSync(d.remote, { recursive: true });
  d.gh.repository('someone/alpha', { private: false });
  await assert.rejects(d.publish(), { message: 'The repository someone/alpha is public on GitHub now, so nothing was pushed to it. Make it private there first, or delete it.' });
  assert.equal(sh(d.remote, 'for-each-ref'), '');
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
