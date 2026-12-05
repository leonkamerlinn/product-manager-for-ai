import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageTitle } from '../web/src/title.ts';

test('the title names the page and counts what needs you', () => {
  assert.equal(pageTitle(0, null), 'Plan desk');
  assert.equal(pageTitle(2, null), '(2) Plan desk');
  assert.equal(pageTitle(2, '#12 Fix login'), '(2) #12 Fix login · Plan desk');
  assert.equal(pageTitle(0, 'Problems'), 'Problems · Plan desk');
});
