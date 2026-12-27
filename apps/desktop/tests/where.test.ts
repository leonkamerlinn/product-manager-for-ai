// The list of worktrees and branches: what is in it, in which order, and what a click does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Branches, Place } from '../src/shared/bridge.ts';
import { listOf, nameOf, since, usual, type List } from '../src/renderer/where.ts';

const NOW = Date.parse('2026-06-15T12:00:00Z');
const days = (n: number) => new Date(NOW - n * 86_400_000).toISOString();
const shop = (more: Partial<Place> = {}): Place => ({ project: 'shop', ...more });
const tree = (place: Place | null, branch: string | null, path = `~/copies/${JSON.stringify(place)}`) => ({ place, path, branch, head: '1a2b3c4' });
const branch = (name: string, remote: string | null = null, at = days(1)) => ({ name, remote, at });
const FOUND: Branches = {
  trees: [
    tree(shop(), 'feat/new-header', '~/code/shop'),
    tree(shop({ tree: 'try-css' }), 'try-css', '~/code/shop/.worktrees/try-css'),
    tree(null, 'lost', '/Volumes/stick/lost'),
    tree(shop({ task: 4 }), 'pm/4-old'),
    tree(shop({ task: 33 }), 'pm/33-one-check'),
    tree(shop({ chat: 2 }), null),
    tree({ project: 'shop-admin' }, 'admin', '~/code/shop-admin'),
  ],
  branches: [branch('feat/new-header'), branch('main'), branch('pm/33-one-check'), branch('lost'), branch('feat/old-idea', 'origin', days(50))],
};
const titles = { chat: (id: number) => (id === 2 ? 'Faster search' : null), task: (id: number) => (id === 33 ? 'One check for the CSS' : null) };
const list = (o: { now?: Place; branch?: string | null; typed?: string; found?: Branches; most?: number } = {}): List[] => listOf({ found: o.found ?? FOUND, now: o.now ?? shop(), branch: o.branch === undefined ? 'feat/new-header' : o.branch, typed: o.typed ?? '', titles, clock: NOW, most: o.most });
const names = (l: List | undefined) => l?.rows.map((r) => r.name);
const does = (lists: List[], name: string) => lists.flatMap((l) => l.rows).find((r) => r.name === name)?.does;

test('worktrees: the owner’s own first, then chats and tasks, then others, and those that are gone last', () => {
  const [trees] = list();
  assert.equal(trees.title, 'Worktrees');
  assert.deepEqual(trees.rows.map((r) => [r.name, r.about, r.note]), [
    ['Your own folder', '', 'feat/new-header'],
    ['Chat', 'Faster search', 'no branch, at 1a2b3c4'],
    ['Task 33', 'One check for the CSS', 'pm/33-one-check'],
    ['Task 4', '', 'pm/4-old'],
    ['shop-admin', 'its own folder', 'admin'],
    ['try-css', '~/code/shop/.worktrees/try-css', 'try-css'],
    ['lost', '/Volumes/stick/lost', 'its folder is gone'],
  ]);
  assert.deepEqual(trees.rows.map((r) => r.here), [true, false, false, false, false, false, false]);
  assert.equal(does([trees], 'lost'), null);
  assert.equal(does([trees], 'Your own folder'), 'stay');
  assert.deepEqual(does([trees], 'try-css'), { open: shop({ tree: 'try-css' }) });
});

test('branches: the one you are on first, then the newest; a click switches, or opens the worktree that has it', () => {
  const lists = list({ branch: 'main', found: { ...FOUND, trees: [tree(shop(), 'main'), ...FOUND.trees.slice(1)] } });
  const [, here, remote] = lists;
  assert.deepEqual([here.title, remote.title], ['Branches', 'On the remote only']);
  assert.deepEqual(here.rows.map((r) => [r.name, r.note, r.here]), [
    ['main', '1 day', true],
    ['feat/new-header', '1 day', false],
    ['pm/33-one-check', "Task 33's worktree", false],
    ['lost', 'in a worktree whose folder is gone', false],
  ]);
  assert.deepEqual(remote.rows.map((r) => [r.name, r.note]), [['feat/old-idea', 'origin, 7 weeks']]);
  assert.equal(does(lists, 'main'), 'stay');
  assert.deepEqual(does(lists, 'feat/new-header'), { switch: { name: 'feat/new-header', remote: null } });
  assert.deepEqual(does(lists, 'pm/33-one-check'), { open: shop({ task: 33 }) });
  assert.deepEqual(does(lists, 'feat/old-idea'), { switch: { name: 'feat/old-idea', remote: 'origin' } });
  // Git says no, and why: that is told when it is tried.
  assert.deepEqual(here.rows[3].does, { switch: { name: 'lost', remote: null } });
});

test('in another worktree no branch switches; one that a worktree has still opens that', () => {
  const lists = list({ now: shop({ task: 33 }), branch: 'pm/33-one-check' });
  assert.deepEqual(lists[0].rows.map((r) => r.here), [false, false, true, false, false, false, false]);
  assert.equal(does(lists, 'pm/33-one-check'), 'stay');
  assert.deepEqual(does(lists, 'feat/new-header'), { open: shop() });
  assert.deepEqual([does(lists, 'main'), does(lists, 'feat/old-idea')], [null, null]);
});

test('letters filter both; a list with nothing left goes, and long ones say how many more there are', () => {
  assert.deepEqual(list({ typed: 'header' }).map((l) => [l.title, names(l)]), [['Worktrees', ['Your own folder']], ['Branches', ['feat/new-header']]]);
  assert.deepEqual(list({ typed: 'css' }).map((l) => [l.title, names(l)]), [['Worktrees', ['Task 33', 'try-css']]]);
  assert.deepEqual(names(list({ typed: 'ONE check' })[0]), ['Task 33']);
  assert.deepEqual(list({ typed: 'zzz' }), []);
  // The letters that were meant.
  assert.deepEqual(list({ typed: 'header' })[1].rows[0].at, [9, 10, 11, 12, 13, 14]);
  const many = { trees: FOUND.trees, branches: Array.from({ length: 200 }, (_, n) => branch(`b${n}`)) };
  const [, long] = list({ found: many, branch: 'b150' });
  assert.deepEqual([long.rows.length, long.more, long.rows[0].name], [60, 140, 'b150']);
  assert.deepEqual(names(list({ found: many, typed: 'b199' })[0]), ['b199']);
});

test('rows can be told apart, also two remotes with a branch of one name', () => {
  const found = { trees: FOUND.trees, branches: [branch('x', 'origin'), branch('x', 'team')] };
  const keys = list({ found }).flatMap((l) => l.rows.map((r) => r.key));
  assert.equal(new Set(keys).size, keys.length);
});

test('what a folder is called', () => {
  assert.deepEqual(
    [shop(), shop({ chat: 2 }), shop({ task: 33 }), shop({ tree: 'try-css' }), shop({ tree: '.' })].map(nameOf),
    ['Your own folder', "This chat's worktree", "Task 33's worktree", 'Worktree try-css', 'The main checkout'],
  );
});

test('how long ago, in the largest whole measure', () => {
  assert.deepEqual([0, 0.01, 0.2, 1, 13, 14, 62, 63, 200, 400, 800].map((n) => since(days(n), NOW)), ['just now', '14 min', '4 h', '1 day', '13 days', '2 weeks', '8 weeks', '2 months', '6 months', '1 year', '2 years']);
});

test('Enter without a choice: the branch that is typed out in full, or else the first that is somewhere else', () => {
  const found = { ...FOUND, branches: [branch('main'), branch('feat/main-menu'), branch('feat/new-header')] };
  const enter = (typed: string, on: string | null = 'main') => usual(list({ found, branch: on, typed }).flatMap((l) => l.rows), typed)?.name;
  assert.equal(enter('main'), 'main', 'the owner is there already');
  assert.equal(enter(' MAIN '), 'main');
  assert.equal(enter('mai'), 'feat/main-menu');
  assert.equal(enter('main', 'feat/new-header'), 'main');
  assert.equal(enter(''), 'Your own folder');
  assert.equal(enter('nothing like it'), undefined);
});
