// What the editor may open and write: files inside one folder, wherever a link or `..` points.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from '../../../tests/support/git.ts';
import { defaultConfig } from '../../../runner/config.ts';
import { chatWorktreePath, worktreePath } from '../../../runner/worktree.ts';
import { files } from '../src/main/files.ts';
import { folderOf } from '../src/main/folders.ts';

function tree() {
  const root = join(tmp('root'), 'work');
  const outside = tmp('outside');
  mkdirSync(join(root, 'src/deep'), { recursive: true });
  mkdirSync(join(root, '.git'));
  writeFileSync(join(root, '.git/config'), 'x');
  writeFileSync(join(root, 'b10.txt'), 'ten');
  writeFileSync(join(root, 'b9.txt'), 'nine');
  writeFileSync(join(root, 'src/a.ts'), 'const a = 1;\n');
  writeFileSync(join(outside, 'secret.txt'), 'secret');
  symlinkSync(outside, join(root, 'out'));
  symlinkSync(join(outside, 'secret.txt'), join(root, 'out.txt'));
  symlinkSync(join(outside, 'new.txt'), join(root, 'dangling.txt'));
  symlinkSync('src/a.ts', join(root, 'in.ts'));
  return { root, outside, f: files(root) };
}

const stampAt = (f: ReturnType<typeof files>, path: string) => (f.read(path) as { stamp: string }).stamp;

test('a folder’s entries: folders first, in the order a person counts, without .git', () => {
  const { f } = tree();
  assert.deepEqual(f.list('').map((e) => `${e.kind} ${e.path}`), ['folder src', 'file b9.txt', 'file b10.txt', 'other dangling.txt', 'file in.ts', 'other out', 'other out.txt']);
  assert.deepEqual(f.list('src').map((e) => e.path), ['src/deep', 'src/a.ts']);
});

test('nothing outside the folder is read or written, by `..`, by a link, or through a link to nothing', () => {
  const { root, outside, f } = tree();
  for (const path of ['../outside.txt', 'src/../../x', '/etc/passwd', 'out/secret.txt', 'out.txt', 'dangling.txt', '.git/config', 'src/../.GIT/config', '', '.', 'src', 'a\0b']) {
    assert.throws(() => f.read(path), Error, `read ${path}`);
    assert.throws(() => f.write(path, 'x', null), Error, `write ${path}`);
  }
  for (const path of ['..', 'out', '/', '.git']) assert.throws(() => f.list(path), Error, `list ${path}`);
  assert.throws(() => f.rename('src/a.ts', 'out/a.ts'));
  assert.throws(() => f.rename('src/a.ts', '../a.ts'));
  assert.equal(readFileSync(join(outside, 'secret.txt'), 'utf8'), 'secret');
  assert.ok(!existsSync(join(outside, 'new.txt')));
  assert.equal(readFileSync(join(root, '.git/config'), 'utf8'), 'x');
  // A link that stays inside is a file like another.
  assert.deepEqual((f.read('in.ts') as { text: string }).text, 'const a = 1;\n');
});

test('a save writes what was opened, and nothing when the file is another by now', () => {
  const { root, f } = tree();
  const path = join(root, 'src/a.ts');
  const opened = f.read('src/a.ts') as { text: string; stamp: string };
  const mode = statSync(path).mode;
  const saved = f.write('src/a.ts', 'const a = 2;\n', opened.stamp) as { ok: true; stamp: string };
  assert.equal(saved.ok, true);
  assert.equal(statSync(path).mode, mode);
  writeFileSync(path, 'const a = 3;\n');
  assert.deepEqual(f.write('src/a.ts', 'mine', saved.stamp), { ok: false, now: 'const a = 3;\n', stamp: stampAt(f, 'src/a.ts') });
  assert.equal(readFileSync(path, 'utf8'), 'const a = 3;\n');
  // The owner has seen both and keeps theirs.
  const now = f.read('src/a.ts') as { stamp: string };
  assert.equal(f.write('src/a.ts', 'mine', now.stamp).ok, true);
  assert.equal(readFileSync(path, 'utf8'), 'mine');
});

test('a file that is gone, or that is new', () => {
  const { root, f } = tree();
  const { stamp } = f.read('b9.txt') as { stamp: string };
  f.rename('b9.txt', 'src/nine.txt');
  assert.deepEqual(f.write('b9.txt', 'x', stamp), { ok: false, now: null, stamp: null });
  assert.ok(!existsSync(join(root, 'b9.txt')));
  assert.equal(f.write('new/deep/file.ts', 'x', null).ok, true);
  assert.equal(readFileSync(join(root, 'new/deep/file.ts'), 'utf8'), 'x');
  assert.deepEqual(f.write('new/deep/file.ts', 'y', null), { ok: false, now: 'x', stamp: stampAt(f, 'new/deep/file.ts') });
  assert.throws(() => f.rename('b10.txt', 'src/a.ts'), /is there already/);
  assert.throws(() => f.rename('nothing.txt', 'x.txt'), /is not there/);
});

test('what is no text is not opened as text, and comes back unharmed', () => {
  const { root, f } = tree();
  writeFileSync(join(root, 'nul.bin'), Buffer.from([65, 0, 66]));
  writeFileSync(join(root, 'latin.txt'), Buffer.from([0x63, 0xe8, 0x0a]));
  writeFileSync(join(root, 'big.txt'), 'x'.repeat(5 * 1024 * 1024 + 1));
  writeFileSync(join(root, 'bom.txt'), '\ufeffč\r\n');
  writeFileSync(join(root, 'dot.png'), Buffer.from('iVBORw0KGgo=', 'base64'));
  for (const [name, kind] of [['nul.bin', 'binary'], ['latin.txt', 'binary'], ['big.txt', 'tooLarge']] as const) {
    const read = f.read(name) as Record<string, unknown>;
    assert.deepEqual([read[kind], typeof read.stamp, 'text' in read], [true, 'string', false], name);
  }
  assert.deepEqual(f.read('dot.png'), { picture: 'data:image/png;base64,iVBORw0KGgo=' });
  const bom = f.read('bom.txt') as { text: string; stamp: string };
  assert.equal(bom.text, '\ufeffč\r\n');
  f.write('bom.txt', bom.text, bom.stamp);
  assert.deepEqual(readFileSync(join(root, 'bom.txt')), Buffer.from('\ufeffč\r\n'));
});

test('a link is renamed and thrown away itself, not what it points to', () => {
  const { root, f } = tree();
  f.rename('in.ts', 'src/link.ts');
  assert.ok(existsSync(join(root, 'src/a.ts')));
  assert.equal(f.itself('out.txt'), join(root, 'out.txt'));
  assert.throws(() => f.itself('out/secret.txt'));
  assert.throws(() => f.itself(''));
  assert.throws(() => f.itself('.git'));
});

test('the page names a place, never a path', () => {
  const home = tmp('home');
  const repo = tmp('repo');
  const config = { ...defaultConfig(), repos: { shop: { path: repo } } };
  assert.deepEqual(folderOf(home, config, { project: 'shop' }), { place: { project: 'shop' }, path: repo, repo });
  // A copy that is not made yet: the project's own folder.
  assert.deepEqual(folderOf(home, config, { project: 'shop', task: 4 })?.place, { project: 'shop' });
  const copy = worktreePath(home, 'shop', 4);
  const chat = chatWorktreePath(home, 'shop', 7);
  mkdirSync(copy, { recursive: true });
  mkdirSync(chat, { recursive: true });
  assert.deepEqual(folderOf(home, config, { project: 'shop', task: 4 }), { place: { project: 'shop', task: 4 }, path: copy, repo });
  assert.equal(folderOf(home, config, { project: 'shop', chat: 7 })?.path, chat);
  assert.equal(folderOf(home, config, { project: 'nobody' }), null);
  assert.equal(folderOf(home, config, { project: 'constructor' }), null);
  for (const bad of ['../../etc', 1.5, -1]) assert.equal(folderOf(home, config, { project: 'shop', chat: bad as number }), null);
});

test('a file that is no text any more, or too large, is written over only by its own stamp', () => {
  for (const other of [Buffer.from([65, 0, 66]), Buffer.alloc(5 * 1024 * 1024 + 1, 'x')]) {
    const { root, f } = tree();
    const { stamp } = f.read('b9.txt') as { stamp: string };
    writeFileSync(join(root, 'b9.txt'), other);
    const said = f.write('b9.txt', 'mine', stamp) as { ok: false; now: string | null; stamp: string };
    assert.deepEqual([said.ok, said.now, said.stamp], [false, null, stampAt(f, 'b9.txt')]);
    assert.equal(statSync(join(root, 'b9.txt')).size, other.length);
    assert.equal(f.write('b9.txt', 'mine', said.stamp).ok, true);
    assert.equal(readFileSync(join(root, 'b9.txt'), 'utf8'), 'mine');
  }
});
