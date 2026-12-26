// What Plan desk asks of GitHub, through a stand-in for the owner's `gh`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { account, find, owners, repositories, run } from '../runner/github.ts';
import { startedByAgent } from '../runner/guard.ts';
import { fakeGh } from './support/fake-gh.ts';
import { isolateGit, tmp } from './support/git.ts';
import { alive, until } from './support/runner.ts';

isolateGit();

test('the account: signed in, signed out, not installed, not reachable', async () => {
  const gh = fakeGh(tmp('gh'));
  assert.deepEqual(await account(gh.command), { ok: true, login: 'someone' });
  gh.signOut();
  assert.deepEqual(await account(gh.command), { ok: false, why: 'signed-out', said: 'gh is not signed in to GitHub.' });
  gh.signIn();
  gh.offline(true);
  assert.deepEqual(await account(gh.command), { ok: false, why: 'unreachable', said: 'error connecting to api.github.com' });
  assert.deepEqual(await account(join(tmp('none'), 'gh')), { ok: false, why: 'missing', said: 'GitHub’s program gh is not on this Mac.' });

  // A sign-in that GitHub took back.
  const old = join(tmp('old'), 'gh');
  writeFileSync(old, '#!/bin/sh\necho "gh: Bad credentials (HTTP 401)" >&2\nexit 1\n');
  chmodSync(old, 0o755);
  assert.equal(((await account(old)) as { why?: string }).why, 'signed-out');
});

test('the repositories: all of them, the newest first', async () => {
  const dir = tmp('gh');
  const gh = fakeGh(dir);
  // More than a page has.
  const all = Array.from({ length: 101 }, (_, i) => ({ name: `someone/r${i}`, private: i % 2 === 0, pushed_at: new Date(Date.UTC(2026, 0, 1 + i)).toISOString() }));
  writeFileSync(join(dir, 'gh-repos.json'), JSON.stringify([...all, { name: 'team/empty', private: false, pushed_at: null }]));
  const got = await repositories(gh.command);
  assert.equal(got.length, 102);
  assert.deepEqual(got[0], all[100]);
  assert.deepEqual(got[101], { name: 'team/empty', private: false, pushed_at: null });
});

test('a project is looked for by its name, whatever its letters’ case, and by its whole name', async () => {
  const gh = fakeGh(tmp('gh'));
  for (const name of ['someone/Alpha', 'team/alpha', 'someone/alpha-2']) gh.repository(name);
  assert.deepEqual((await find('alpha', gh.command)).map((r) => r.name).sort(), ['someone/Alpha', 'team/alpha']);
  assert.deepEqual((await find('SomeOne/alpha', gh.command)).map((r) => r.name), ['someone/Alpha'], 'as GitHub writes it');
  assert.deepEqual(await find('someone/gone', gh.command), []);
  assert.deepEqual(await find('gone', gh.command), []);
  gh.offline(true);
  await assert.rejects(find('someone/alpha', gh.command), { message: 'error connecting to api.github.com' });
});

test('who a repository can be made for: the account first, then its organizations', async () => {
  const gh = fakeGh(tmp('gh'));
  assert.deepEqual(await owners(gh.command), ['someone']);
  gh.organizations(['team', 'club']);
  assert.deepEqual(await owners(gh.command), ['someone', 'team', 'club']);
});

test('a program never asks anything, and ends with all it started', async () => {
  const dir = tmp('run');
  const script = join(dir, 'program');
  writeFileSync(script, '#!/bin/sh\ncat; echo "$GH_PROMPT_DISABLED $GIT_TERMINAL_PROMPT $SSH_ASKPASS_REQUIRE $SSH_ASKPASS $GH_HOST"\n[ -n "$1" ] && { sleep 60 & echo $! > "$1"; wait; }\nexit 0\n');
  chmodSync(script, 0o755);
  assert.equal(await run(script, []), '1 0 force /usr/bin/false github.com');
  const stop = new AbortController();
  const pidFile = join(dir, 'pid');
  const going = run(script, [pidFile], { signal: stop.signal });
  const pid = Number(await until(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8').trim(), 'the program to start another'));
  stop.abort();
  await assert.rejects(going, /stopped/);
  await until(() => !alive(pid), 'what it started to end too');
  await assert.rejects(run(script, [join(dir, 'other')], { timeout: 200 }), /longer than/);
});

test('an agent’s environment is told from the owner’s', () => {
  assert.equal(startedByAgent({ PATH: '/bin' }), false);
  assert.equal(startedByAgent({ PLANDESK_HOOKS: '/x' }), true);
  assert.equal(startedByAgent({ PLANDESK_CHAT: '1' }), true);
});
