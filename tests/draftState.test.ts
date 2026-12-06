import { test } from 'node:test';
import assert from 'node:assert/strict';
import { draftState } from '../web/src/draftState.ts';

test('a draft that was sent and not yet claimed is queued', () => {
  assert.equal(draftState({ released: 1 }, false), 'queued');
});

test("queued comes first: a draft Claude filed that was sent is in Claude's queue", () => {
  assert.equal(draftState({ released: 1 }, true), 'queued');
});

test('a draft Claude filed that was not sent is Claude\'s draft', () => {
  assert.equal(draftState({ released: 0 }, true), 'claude');
});

test('any other draft is mine: only I see it', () => {
  assert.equal(draftState({ released: 0 }, false), 'mine');
  assert.equal(draftState({}, false), 'mine');
});
