// What the web app's pages take from outside themselves, so that the desktop app can show them too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, onSignedOut } from '../web/src/api.ts';
import { go, href, lastProject, rememberProject } from '../web/src/nav.ts';

const world = globalThis as Record<string, unknown>;

test('addresses, and the last project, without the web app around them', () => {
  assert.equal(href.task(7), '#/t/7');
  assert.equal(href.project('a b/c'), '#/p/a%20b%2Fc');
  assert.equal(href.newTask('alpha', 'issue'), '#/p/alpha/new/issue');
  const kept = new Map<string, string>();
  world.localStorage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v) };
  world.window = { location: { hash: '' } };
  try {
    assert.equal(lastProject(), null);
    rememberProject('alpha');
    assert.equal(lastProject(), 'alpha');
    go(href.home);
    assert.equal((world.window as { location: { hash: string } }).location.hash, '#/');
  } finally {
    delete world.localStorage;
    delete world.window;
  }
});

test('a session that ended goes to the sign-in page, unless whoever shows the pages does something else', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response('', { status: 401 });
  const location = { href: '', pathname: '/', hash: '#/t/7' };
  world.window = { location };
  try {
    await assert.rejects(api.projects(), /Sign in again/);
    assert.equal(location.href, `/login?next=${encodeURIComponent('/#/t/7')}`);
    location.href = '';
    let asked = 0;
    onSignedOut(() => void asked++);
    await assert.rejects(api.projects(), /Sign in again/);
    assert.deepEqual([asked, location.href], [1, '']);
  } finally {
    globalThis.fetch = real;
    delete world.window;
    onSignedOut(null);
  }
});
