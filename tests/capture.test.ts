import { test } from 'node:test';
import assert from 'node:assert/strict';
import { afterCapture, capturedLine, captureKind, captureTitle } from '../web/src/capture.ts';

test('a typed line becomes a title', () => {
  assert.equal(captureTitle('  Fix   the login\tbutton \n'), 'Fix the login button', 'spaces at the ends go, runs inside become one');
  assert.equal(captureTitle('Checkout: add Apple Pay'), 'Checkout: add Apple Pay');
});

test('an empty line is no task', () => {
  assert.equal(captureTitle(''), null);
  assert.equal(captureTitle('  \n '), null);
});

test('the kind follows the list filter until one is picked', () => {
  assert.equal(captureKind('all', null), 'issue');
  assert.equal(captureKind('issue', null), 'issue');
  assert.equal(captureKind('feature', null), 'feature', 'or the new task would not show in the filtered list');
  assert.equal(captureKind('feature', 'issue'), 'issue', 'a picked kind wins');
  assert.equal(captureKind('all', 'feature'), 'feature');
});

test('the list says what was added', () => {
  assert.equal(capturedLine(33), 'Added #33 to Drafts.');
});

test('what was typed while a line saved stays, without the line that was saved', () => {
  assert.equal(afterCapture('Fix the login', 'Fix the login'), '', 'nothing typed since: the box is empty');
  assert.equal(afterCapture('Fix the login', 'Fix the loginAdd a receipt'), 'Add a receipt', 'the next title, typed right behind it');
  assert.equal(afterCapture('Fix the login ', 'Fix the login  Add a receipt'), 'Add a receipt');
  assert.equal(afterCapture('Fix the login', 'Fix the logout'), 'Fix the logout', 'the line was changed, not continued: it stays as it is');
  assert.equal(afterCapture('Fix the login', ''), '');
});
