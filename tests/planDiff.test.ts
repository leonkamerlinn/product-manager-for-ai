import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffLines, diffSummary, foldDiff, type DiffLine } from '../web/src/planDiff.ts';

const kinds = (lines: { kind: string }[]) => lines.map((l) => l.kind).join(' ');
const numbered = (n: number, from = 1) => Array.from({ length: n }, (_, i) => `line ${from + i}`);

test('the same plan has no changes', () => {
  const lines = diffLines('## Steps\n1. Fix it\n2. Test it', '## Steps\n1. Fix it\n2. Test it');
  assert.equal(kinds(lines), 'same same same');
  assert.equal(diffSummary(lines), 'The plan text is the same.');
});

test('an added line is marked, the rest stays', () => {
  assert.deepEqual(diffLines('a\nc', 'a\nb\nc'), [
    { kind: 'same', text: 'a' },
    { kind: 'add', text: 'b' },
    { kind: 'same', text: 'c' },
  ]);
});

test('a removed line is marked', () => {
  assert.deepEqual(diffLines('a\nb\nc', 'a\nc'), [
    { kind: 'same', text: 'a' },
    { kind: 'del', text: 'b' },
    { kind: 'same', text: 'c' },
  ]);
});

test('a changed line shows the old one, then the new one', () => {
  assert.deepEqual(diffLines('1. Use cookies\n2. Ship', '1. Use a token\n2. Ship'), [
    { kind: 'del', text: '1. Use cookies' },
    { kind: 'add', text: '1. Use a token' },
    { kind: 'same', text: '2. Ship' },
  ]);
});

test('line endings, spaces at the end of a line and a last empty line are not changes', () => {
  assert.equal(kinds(diffLines('a  \r\nb\r\n', 'a\nb')), 'same same');
});

test('the summary counts added and removed lines', () => {
  assert.equal(diffSummary(diffLines('a\nb', 'a\nb\nc\nd')), '2 lines added.');
  assert.equal(diffSummary(diffLines('a\nb\nc', 'a')), '2 lines removed.');
  assert.equal(diffSummary(diffLines('a\nb', 'a\nB')), '1 line added, 1 removed.');
});

test('long unchanged stretches are folded, with two lines kept around each change', () => {
  const before = [...numbered(10), 'old', ...numbered(10, 11)].join('\n');
  const after = [...numbered(10), 'new', ...numbered(10, 11)].join('\n');
  const rows = foldDiff(diffLines(before, after));
  assert.deepEqual(rows, [
    { kind: 'skip', count: 8 },
    { kind: 'same', text: 'line 9' },
    { kind: 'same', text: 'line 10' },
    { kind: 'del', text: 'old' },
    { kind: 'add', text: 'new' },
    { kind: 'same', text: 'line 11' },
    { kind: 'same', text: 'line 12' },
    { kind: 'skip', count: 8 },
  ]);
});

test('a short stretch between two changes is shown whole', () => {
  const lines: DiffLine[] = [
    { kind: 'add', text: 'x' },
    ...numbered(5).map((text) => ({ kind: 'same' as const, text })),
    { kind: 'del', text: 'y' },
  ];
  assert.equal(kinds(foldDiff(lines)), 'add same same same same same del', 'folding one line would save nothing');
  const longer: DiffLine[] = [lines[0], ...numbered(6).map((text) => ({ kind: 'same' as const, text })), lines[6]];
  assert.deepEqual(foldDiff(longer)[3], { kind: 'skip', count: 2 });
});

test('a plan without changes folds to nothing to show', () => {
  assert.deepEqual(foldDiff(diffLines('a\nb\nc\nd\ne\nf', 'a\nb\nc\nd\ne\nf')), [{ kind: 'skip', count: 6 }]);
});

test('one changed line in a very long plan is still found', () => {
  const before = numbered(6000);
  const after = [...before];
  after[3000] = 'changed';
  const lines = diffLines(before.join('\n'), after.join('\n'));
  assert.deepEqual(lines.filter((l) => l.kind !== 'same'), [
    { kind: 'del', text: 'line 3001' },
    { kind: 'add', text: 'changed' },
  ]);
});

test('two plans too different to compare line by line come back as all removed, all added', () => {
  const before = numbered(3000).map((l) => `old ${l}`);
  const after = numbered(3000).map((l) => `new ${l}`);
  const lines = diffLines(before.join('\n'), after.join('\n'));
  assert.equal(lines.length, 6000);
  assert.equal(lines[0].kind, 'del');
  assert.equal(lines[5999].kind, 'add');
});
