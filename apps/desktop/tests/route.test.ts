// Where the window is, and the code that belongs to it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, placeOf } from '../src/renderer/route.ts';

test('addresses of the window', () => {
  assert.deepEqual(parse('#/c/12'), { page: 'chat', id: 12 });
  assert.deepEqual(parse('#/t/3'), { page: 'task', id: 3 });
  assert.deepEqual(parse('#/t/3/edit'), { page: 'edit', id: 3 });
  assert.deepEqual(parse('#/p/my.shop'), { page: 'project', project: 'my.shop' });
  assert.deepEqual(parse('#/p/shop/new/feature'), { page: 'new-task', project: 'shop', kind: 'feature' });
  assert.deepEqual(parse('#/new/shop'), { page: 'new', project: 'shop' });
  assert.deepEqual(parse('#/runs/3/a.jsonl'), { page: 'runs', task: 3, name: 'a.jsonl' });
  assert.deepEqual(parse('#/new-project'), { page: 'new-project', from: 'here', clones: null });
  assert.deepEqual(parse('#/new-project/github'), { page: 'new-project', from: 'github', clones: null });
  assert.deepEqual(parse('#/new-project/github/my.shop'), { page: 'new-project', from: 'github', clones: 'my.shop' });
  for (const odd of ['', '#', '#/', '#/nowhere', '#/c/x', '#/p/%E0%A4%A']) assert.equal(parse(odd).page, 'new');
});

test('the code beside it', () => {
  const chats = [{ id: 1, project: 'shop' }];
  assert.deepEqual(placeOf({ page: 'chat', id: 1 }, { chats, task: null, project: null }), { project: 'shop', chat: 1 });
  assert.equal(placeOf({ page: 'chat', id: 9 }, { chats, task: null, project: 'shop' }), null);
  assert.deepEqual(placeOf({ page: 'task', id: 3 }, { chats, task: { id: 3, project: 'ledger' }, project: 'shop' }), { project: 'ledger', task: 3 });
  assert.equal(placeOf({ page: 'task', id: 4 }, { chats, task: { id: 3, project: 'ledger' }, project: 'shop' }), null, 'not yet known');
  assert.deepEqual(placeOf({ page: 'project', project: 'shop' }, { chats, task: null, project: null }), { project: 'shop' });
  assert.deepEqual(placeOf({ page: 'settings' }, { chats, task: null, project: 'shop' }), { project: 'shop' });
  // Another worktree is looked at in the place of the project's own folder, and of nothing else.
  const looking = { shop: 'try' };
  assert.deepEqual(placeOf({ page: 'project', project: 'shop' }, { chats, task: null, project: null, looking }), { project: 'shop', tree: 'try' });
  assert.deepEqual(placeOf({ page: 'new', project: null }, { chats, task: null, project: 'shop', looking }), { project: 'shop', tree: 'try' });
  assert.deepEqual(placeOf({ page: 'project', project: 'constructor' }, { chats, task: null, project: null, looking }), { project: 'constructor' });
  assert.deepEqual(placeOf({ page: 'chat', id: 1 }, { chats, task: null, project: null, looking }), { project: 'shop', chat: 1 });
});
