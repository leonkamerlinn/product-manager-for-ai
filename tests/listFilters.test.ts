import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_FILTERS, hasQuery, matchesQuery, parseFilters, recentFirst } from '../web/src/listFilters.ts';

const chart = { id: 7, title: 'Chart: crosshair sync' };

test('a search matches every word in the title', () => {
  assert.equal(matchesQuery(chart, 'chart sync'), true);
  assert.equal(matchesQuery(chart, 'CROSS'), true, 'case is ignored, part of a word is enough');
  assert.equal(matchesQuery(chart, 'chart login'), false, 'every word must be there');
});

test('a number finds the task', () => {
  const task = { id: 12, title: 'Cart total' };
  assert.equal(matchesQuery(task, '#12'), true);
  assert.equal(matchesQuery(task, '12'), true);
  assert.equal(matchesQuery(task, '#1'), false, '#1 is task 1, not every number that starts with 1');
  assert.equal(matchesQuery({ id: 3, title: 'Top 12 products' }, '12'), true, 'a number in the title counts too');
  assert.equal(matchesQuery({ id: 3, title: 'Top 12 products' }, '#12'), false, '#12 means the task number only');
  assert.equal(matchesQuery(task, '#12 cart'), true, 'a number and a word together');
  assert.equal(matchesQuery(task, '12a'), false, 'not a number: looked for in the title');
});

test('an empty or bare # search matches everything', () => {
  assert.equal(matchesQuery(chart, ''), true);
  assert.equal(matchesQuery(chart, '   '), true);
  assert.equal(matchesQuery(chart, '#'), true);
  assert.equal(matchesQuery(chart, ' # '), true);
});

test('a search is on once it has something to look for', () => {
  assert.equal(hasQuery(''), false);
  assert.equal(hasQuery('  '), false);
  assert.equal(hasQuery(' # '), false, 'a # with no number yet is not a search');
  assert.equal(hasQuery('#1'), true);
  assert.equal(hasQuery('cart'), true);
});

test('stored filters survive bad input', () => {
  assert.deepEqual(parseFilters(null), DEFAULT_FILTERS);
  assert.deepEqual(parseFilters('{'), DEFAULT_FILTERS);
  assert.deepEqual(parseFilters('{"kind":"x","tag":"nope","q":5}'), DEFAULT_FILTERS);
  assert.deepEqual(parseFilters('[1,2]'), DEFAULT_FILTERS);
  assert.deepEqual(parseFilters('null'), DEFAULT_FILTERS);
  const stored = { kind: 'issue', tag: 'bug', area: 'Checkout', q: 'total' } as const;
  assert.deepEqual(parseFilters(JSON.stringify(stored)), stored, 'a valid value round-trips');
  assert.deepEqual(
    parseFilters('{"kind":"feature","tag":"nope","area":7}'),
    { ...DEFAULT_FILTERS, kind: 'feature' },
    'the good parts are kept, the bad ones fall back',
  );
});

test('done tasks list the most recently changed first', () => {
  const rows = [
    { id: 1, updated_at: '2026-12-01T10:00:00.000Z' },
    { id: 2, updated_at: '2026-12-03T10:00:00.000Z' },
    { id: 3, updated_at: '2026-12-02T10:00:00.000Z' },
    { id: 4, updated_at: '2026-12-03T10:00:00.000Z' },
  ];
  assert.deepEqual(rows.sort(recentFirst).map((t) => t.id), [4, 2, 3, 1], 'newest change first; the same moment: the newer task first');
});
