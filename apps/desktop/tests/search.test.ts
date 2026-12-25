import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { rgPath } from '@vscode/ripgrep';
import { sh, tmp } from '../../../tests/support/git.ts';
import { searcher } from '../src/main/search.ts';

function repo() {
  const root = tmp('search');
  sh(root, 'init', '-q');
  mkdirSync(join(root, 'src'));
  mkdirSync(join(root, 'node_modules'));
  writeFileSync(join(root, '.gitignore'), 'node_modules/\n');
  writeFileSync(join(root, '.env.example'), 'KEY=\n');
  writeFileSync(join(root, 'node_modules/x.js'), 'session');
  writeFileSync(join(root, 'src/a.ts'), 'čaj session Session\nnothing\nobsession(1)\n');
  writeFileSync(join(root, 'src/b.md'), 'a.c abc --flag\n');
  return root;
}
const s = searcher(rgPath);

test('every file git would keep, hidden ones too', async () => {
  assert.deepEqual((await s.files(repo())).sort(), ['.env.example', '.gitignore', 'src/a.ts', 'src/b.md']);
});

test('a search gives each line with where the words are, counted in characters', async () => {
  const root = repo();
  const found = await s.search(root, 'session', {});
  assert.deepEqual(found, {
    files: [
      {
        path: 'src/a.ts',
        lines: [
          { n: 1, text: 'čaj session Session', at: [[4, 11], [12, 19]] },
          { n: 3, text: 'obsession(1)', at: [[2, 9]] },
        ],
      },
    ],
    cut: false,
  });
  assert.deepEqual((await s.search(root, 'session', { word: true, case: true })).files[0].lines, [{ n: 1, text: 'čaj session Session', at: [[4, 11]] }]);
});

test('letters are letters, unless it is a pattern; and a word that looks like an option is a word', async () => {
  const root = repo();
  assert.deepEqual((await s.search(root, 'a.c', {})).files[0].lines[0].at, [[0, 3]]);
  assert.deepEqual((await s.search(root, 'a.c', { regex: true })).files[0].lines[0].at, [[0, 3], [4, 7]]);
  assert.equal((await s.search(root, '--flag', {})).files.length, 1);
  assert.equal((await s.search(root, 'session', { include: '*.md' })).files.length, 0);
  assert.deepEqual(await s.search(root, 'not there', {}), { files: [], cut: false });
  await assert.rejects(s.search(root, '(', { regex: true }), /unclosed group/);
});

test('too many finds are cut, and a very long line shows its part', async () => {
  const root = repo();
  writeFileSync(join(root, 'many.txt'), 'needle\n'.repeat(3000));
  const many = await s.search(root, 'needle', {});
  assert.equal(many.cut, true);
  assert.equal(many.files.reduce((n, f) => n + f.lines.length, 0), 1000);
  writeFileSync(join(root, 'min.js'), `${'x'.repeat(50_000)}haystack${'y'.repeat(50_000)}`);
  const [line] = (await s.search(root, 'haystack', {})).files[0].lines;
  assert.ok(line.text.length < 500);
  assert.equal(line.text.slice(...line.at[0]), 'haystack');
});

test('a newer search ends the one before', async () => {
  const root = repo();
  const stop = new AbortController();
  const first = s.search(root, 'session', {}, stop.signal);
  stop.abort();
  await assert.rejects(first, { name: 'AbortError' });
});
