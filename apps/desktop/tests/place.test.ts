// Which folder is meant: everything that is kept for one (open files, terminals, the preview) is kept by its key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isOwn, keyOf, samePlace } from '../src/shared/place.ts';

test('every folder has a key of its own, a worktree that is called like a chat’s copy too', () => {
  const places = [{ project: 'shop' }, { project: 'shop', chat: 3 }, { project: 'shop', task: 3 }, { project: 'shop', tree: 'chat-3' }, { project: 'shop', tree: '.' }, { project: 'shop', tree: 'shop' }, { project: 'shop2' }];
  const keys = places.map(keyOf);
  assert.equal(new Set(keys).size, places.length, keys.join(' '));
  assert.ok(keys.every((k, i) => k.startsWith(`${places[i].project}/`)));
  assert.equal(keyOf(null), '');
  assert.equal(samePlace({ project: 'shop', tree: 'a' }, { project: 'shop', tree: 'a' }), true);
  assert.equal(samePlace({ project: 'shop', tree: 'a' }, { project: 'shop' }), false);
});

test('only the project’s own folder is the owner’s own', () => {
  assert.deepEqual([{ project: 'shop' }, { project: 'shop', chat: 1 }, { project: 'shop', task: 1 }, { project: 'shop', tree: 'a' }].map(isOwn), [true, false, false, false]);
});
