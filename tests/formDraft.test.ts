import { test } from 'node:test';
import assert from 'node:assert/strict';
import { draftKey, parseDraft, type FormDraft, nextBlank, savedLine } from '../web/src/formDraft.ts';

const draft: FormDraft = { kind: 'feature', title: 'Reviews: photos', body: 'Let buyers add photos.', tags: ['question', 'qa'], priority: 'high' };

test('a saved draft comes back', () => {
  assert.deepEqual(parseDraft(JSON.stringify(draft)), draft);
  assert.deepEqual(
    parseDraft(JSON.stringify({ ...draft, title: '', extra: 1 })),
    { ...draft, title: '' },
    'a description alone is worth keeping; unknown fields are dropped',
  );
  assert.deepEqual(parseDraft(JSON.stringify({ ...draft, body: '' })), { ...draft, body: '' }, 'a title alone too');
});

test('bad input is no draft', () => {
  assert.equal(parseDraft(null), null);
  assert.equal(parseDraft('x'), null);
  assert.equal(parseDraft('null'), null);
  assert.equal(parseDraft('[]'), null);
  assert.equal(parseDraft('{"title":5}'), null);
  assert.equal(parseDraft(JSON.stringify({ ...draft, tags: ['question', 'nope'] })), null, 'an unknown tag');
  assert.equal(parseDraft(JSON.stringify({ ...draft, tags: 'question' })), null);
  assert.equal(parseDraft(JSON.stringify({ ...draft, priority: 'urgent' })), null, 'an unknown priority');
  assert.equal(parseDraft(JSON.stringify({ ...draft, kind: 'epic' })), null, 'an unknown kind');
  assert.equal(parseDraft(JSON.stringify({ ...draft, title: '  ', body: '\n' })), null, 'nothing written: nothing to restore');
});

test('each project keeps its own draft', () => {
  assert.equal(draftKey('demo-shop'), 'pm.newTask.demo-shop');
  assert.notEqual(draftKey('a'), draftKey('b'));
});

test('adding another task keeps the kind, tags and priority and clears the words', () => {
  const written: FormDraft = { kind: 'feature', title: 'Dark mode', body: 'For the night shift.', tags: ['qa'], priority: 'high' };
  assert.deepEqual(nextBlank(written), { kind: 'feature', title: '', body: '', tags: ['qa'], priority: 'high' });
});

test('the form says what it saved when it stays open', () => {
  assert.equal(savedLine(31, false), 'Saved #31 as a draft.');
  assert.equal(savedLine(31, true), 'Sent #31 to Claude.');
});
