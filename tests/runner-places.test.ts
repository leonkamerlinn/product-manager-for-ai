// Where each project is, and its repository on GitHub: noted while the folder is there, and kept
// when it is gone, so it can be cloned again or found again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultConfig } from '../runner/config.ts';
import { forgetPlace, lookAtPlaces, notePlace, readPlaces } from '../runner/places.ts';
import { nameOnGitHub, repoIsThere } from '../runner/worktree.ts';
import { isolateGit, makeRepo, sh, tmp } from './support/git.ts';

isolateGit();

const serving = (repos: Record<string, string>) => ({ ...defaultConfig(), repos: Object.fromEntries(Object.entries(repos).map(([name, path]) => [name, { path }])) });

test('places are noted while the folder is there, and stay when it is gone', async () => {
  const home = tmp('home');
  const [alpha, beta] = [makeRepo(), makeRepo()];
  sh(alpha, 'remote', 'add', 'origin', 'git@github.com:someone/alpha.git');
  await lookAtPlaces(home, serving({ alpha, beta }));
  const noted = { alpha: { path: alpha, github: 'someone/alpha' }, beta: { path: beta, github: null } };
  assert.deepEqual(readPlaces(home), noted);
  rmSync(alpha, { recursive: true });
  rmSync(join(beta, '.git'), { recursive: true });
  await lookAtPlaces(home, serving({ alpha, beta }));
  assert.deepEqual(readPlaces(home), noted, 'gone, or without git: the note stays');
  await lookAtPlaces(home, serving({}));
  assert.deepEqual(readPlaces(home), noted, 'taken out of the settings: the note stays');
  forgetPlace(home, 'alpha');
  assert.deepEqual(Object.keys(readPlaces(home)), ['beta']);
});

test('a note is written only when it says something new; a broken file reads as none', async () => {
  const home = tmp('home');
  const file = join(home, 'places.json');
  notePlace(home, 'alpha', { path: '/a', github: null });
  const written = statSync(file).mtimeMs;
  await new Promise((r) => setTimeout(r, 15));
  notePlace(home, 'alpha', { path: '/a', github: null });
  assert.equal(statSync(file).mtimeMs, written);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  for (const broken of ['{', '[]', 'null', '{"alpha": 3, "beta": {"path": 4}}']) {
    writeFileSync(file, broken);
    assert.deepEqual(readPlaces(home), {}, broken);
  }
  notePlace(home, 'alpha', { path: '/a', github: 'someone/alpha' });
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { alpha: { path: '/a', github: 'someone/alpha' } });
});

test('a repository is there when its folder is and git knows it', () => {
  const repo = makeRepo();
  assert.equal(repoIsThere(repo), true);
  mkdirSync(join(repo, 'packages/web'), { recursive: true });
  assert.equal(repoIsThere(join(repo, 'packages/web')), true, 'a folder inside one, put into the settings by hand');
  assert.equal(repoIsThere(join(repo, 'packages/app')), false);
  assert.equal(repoIsThere(tmp('no-git')), false);
  writeFileSync(join(repo, 'file'), '');
  assert.equal(repoIsThere(join(repo, 'file')), false);
  renameSync(join(repo, '.git'), join(repo, 'git'));
  assert.equal(repoIsThere(repo), false);
});

test('only an address on GitHub itself has a name there', () => {
  for (const at of ['git@github.com:someone/alpha.git', 'https://github.com/someone/alpha', 'https://x:token@github.com/someone/alpha.git', 'ssh://git@github.com/someone/alpha.git']) assert.equal(nameOnGitHub(at), 'someone/alpha', at);
  for (const at of ['', '/repos/alpha.git', 'https://github.com.evil.example/someone/alpha', 'https://gitlab.com/someone/alpha', 'git@github.com:alpha']) assert.equal(nameOnGitHub(at), null, at);
});
