// The conversation, from the runner's feed: messages, what the agent said, and its steps together.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blocksOf } from '../src/renderer/feed.ts';
import { rank } from '../src/renderer/fuzzy.ts';
import type { FeedEntry } from '../src/shared/bridge.ts';

let seq = 0;
const e = (kind: FeedEntry['kind'], data: Record<string, unknown>): FeedEntry => ({ seq: ++seq, at: '2026-12-25T10:00:00.000Z', kind, data });

test('steps that follow each other are one group, each with its answer; words cut them', () => {
  const blocks = blocksOf(
    [
      e('you', { text: 'Fix it', images: ['1-0.png'], n: 1 }),
      e('thinking', { text: 'Hm.' }),
      e('tool', { id: 'a', name: 'Read', summary: '/w/copy/src/a.ts' }),
      e('tool', { id: 'b', name: 'Bash', summary: 'npm test\nnpm run lint' }),
      e('result', { id: 'b', ok: false, image: false, text: 'boom' }),
      e('result', { id: 'a', ok: true, image: false, text: 'x' }),
      e('text', { text: 'Found it.' }),
      e('edit', { id: 'c', name: 'Edit', file: '/w/copy/src/a.ts', added: 2, removed: 1, diff: '' }),
      e('result', { id: 'c', ok: true, image: false, text: 'ok' }),
      e('ask', { tool: 'Bash', summary: 'npm i x', allowed: true, message: '' }),
      e('tool', { id: 'd', name: 'mcp__pm__add_note', summary: '{}' }),
    ],
    '/w/copy',
  );
  assert.deepEqual(blocks.map((b) => b.kind), ['you', 'steps', 'text', 'steps']);
  const [, first, , second] = blocks;
  assert.ok(first.kind === 'steps' && second.kind === 'steps');
  assert.deepEqual(first.steps.map((s) => [s.icon, s.words, s.subject, s.out, s.failed]), [
    ['thought', 'Thought', '', 'Hm.', false],
    ['read', 'Read', 'src/a.ts', 'x', false],
    ['run', 'Ran', 'npm test npm run lint', 'boom', true],
  ]);
  assert.deepEqual(second.steps.map((s) => [s.icon, s.words, s.subject, s.file, s.added, s.removed, s.open]), [
    ['edit', 'Edited', 'src/a.ts', 'src/a.ts', 2, 1, false],
    ['ask', 'You allowed', 'npm i x', undefined, undefined, undefined, false],
    ['tool', 'Using pm add_note', '{}', undefined, undefined, undefined, true],
  ]);
});

test('a step says it is going on until it has an answer, or the turn is over', () => {
  const words = (...more: FeedEntry[]) => blocksOf([e('tool', { id: 'b', name: 'Bash', summary: 'npm test' }), e('edit', { id: 'c', name: 'Write', file: 'a.ts', added: 1, removed: 0, diff: '' }), ...more], null).flatMap((b) => (b.kind === 'steps' ? b.steps.map((s) => `${s.words}${s.open ? '…' : ''}`) : []));
  assert.deepEqual(words(), ['Running…', 'Writing…']);
  assert.deepEqual(words(e('result', { id: 'b', ok: true, text: '' })), ['Ran', 'Writing…']);
  assert.deepEqual(words(e('turn', { outcome: 'stopped', detail: '' })), ['Began to run', 'Began to write']);
});

test('a whole command is there to read, though its line is one line', () => {
  const [b] = blocksOf([e('tool', { id: 'b', name: 'Bash', summary: 'a\nb' }), e('result', { id: 'b', ok: true, text: 'out' })], null);
  assert.ok(b.kind === 'steps');
  assert.equal(b.steps[0].whole, 'a\nb');
});

test('a turn that went well says nothing; one that did not says why', () => {
  const said = (outcome: string, detail = '') => blocksOf([e('turn', { outcome, detail, duration_ms: 5, cost_usd: 0 })], null);
  assert.deepEqual(said('ok'), []);
  assert.deepEqual(said('stopped').map((b) => b.kind === 'note' && b.text), ['You stopped the agent.']);
  assert.deepEqual(said('failed', 'It broke.').map((b) => b.kind === 'note' && [b.text, b.wrong]), [['It broke.', true]]);
});

test('a task’s run: how it began, its hand-in and its end', () => {
  const blocks = blocksOf([e('run', { phase: 'start', step: 'build:1', profile: 'claude2', model: 'opus' }), e('gate', { passed: false, text: 'Tests fail.' }), e('run', { phase: 'end', outcome: 'failed', detail: 'Gone.' })], null);
  assert.deepEqual(blocks.map((b) => b.kind === 'note' && b.text), ['Building the plan with claude2, opus', 'The hand-in was refused: Tests fail.', 'Gone.']);
});

test('a file by a few of its letters: names before folders, whole parts before scattered letters', () => {
  const files = ['src/session.ts', 'src/sessions/index.ts', 'test/session.test.ts', 'docs/a-sess.md', 'package.json'];
  assert.deepEqual(rank(files, 'sess').map((r) => r.path).slice(0, 2), ['src/session.ts', 'test/session.test.ts']);
  assert.equal(rank(files, 'pkg')[0].path, 'package.json');
  assert.equal(rank(files, 'src/ind')[0].path, 'src/sessions/index.ts');
  assert.deepEqual(rank(files, 'zzz'), []);
  assert.deepEqual(rank(files, 'pkg')[0].at, [0, 3, 5]);
  assert.equal(rank(files, '').length, 5);
});

test('a step of a task is said in words', () => {
  const said = (step: string) => blocksOf([e('run', { phase: 'start', step, profile: 'claude2', model: null })], null).map((b) => (b.kind === 'note' ? b.text : ''))[0];
  assert.equal(said('start:1'), 'Building the plan with claude2');
  assert.equal(said('plan:0'), 'Writing the plan with claude2');
  assert.equal(said('claim'), 'Writing the plan with claude2');
  assert.equal(said('msg:12'), 'Reading your message with claude2');
  assert.equal(said('check:3'), 'Checking what you asked with claude2');
  assert.equal(said('something new'), 'something new with claude2');
});

test('an input of one text is that text, not the braces around it', () => {
  const [steps] = blocksOf([e('tool', { id: 'a', name: 'Skill', summary: '{"skill":"tdd"}' }), e('tool', { id: 'b', name: 'mcp__pm__x', summary: '{"a":"b","c":1}' })], null);
  assert.deepEqual(steps.kind === 'steps' && steps.steps.map((s) => [s.words, s.subject]), [['Reading the skill', 'tdd'], ['Using pm x', '{"a":"b","c":1}']]);
});

test('what the agent closed is a card; what the owner reopened since stays on it', () => {
  const card = (...ids: number[]) => e('closed', { tasks: ids.map((id) => ({ id, title: `Task ${id}`, project: 'shop', why: `Why ${id}`, status: 'done', refused: null, waiting: [] })) });
  const blocks = blocksOf([e('tool', { id: 'a', name: 'mcp__plandesk-chat__close_tasks', summary: '{"tasks":[]}' }), card(26, 22), e('result', { id: 'a', ok: true, text: '#26 is marked done.' }), e('note', { text: 'You reopened #26.', reopened: [26] }), e('text', { text: 'Again.' }), card(26)], null);
  assert.deepEqual(blocks.map((b) => b.kind), ['steps', 'closed', 'note', 'text', 'closed']);
  assert.deepEqual(blocks[0].kind === 'steps' && blocks[0].steps.map((s) => [s.words, s.subject, s.out]), [['Closed tasks', '', '#26 is marked done.']]);
  assert.deepEqual(
    blocks.flatMap((b) => (b.kind === 'closed' ? [[b.tasks.map((x) => x.id), b.reopened]] : [])),
    [[[26, 22], [26]], [[26], []]],
  );
  assert.deepEqual(blocksOf([e('closed', { tasks: 'all' })], null), [], 'nothing to show');
});

test('a note with a command says which part of it that is', () => {
  const [b] = blocksOf([e('note', { text: 'Sign it in: claude mcp login pm', command: 'claude mcp login pm' })], null);
  assert.ok(b.kind === 'note');
  assert.deepEqual([b.text, b.command], ['Sign it in:', 'claude mcp login pm']);
});
