import { test } from 'node:test';
import assert from 'node:assert/strict';
import { byPriority } from '../web/src/priority.ts';

test('byPriority sorts high, normal, low, then newest first', () => {
  const tasks = [
    { id: 1, priority: 'low' as const },
    { id: 2, priority: 'normal' as const },
    { id: 3, priority: 'high' as const },
    { id: 4, priority: 'normal' as const },
    { id: 5, priority: 'high' as const },
  ];
  assert.deepEqual([...tasks].sort(byPriority).map((t) => t.id), [5, 3, 4, 2, 1]);
});
