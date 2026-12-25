// The files open in the editor: what is typed is never lost, whatever the agent does to the file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openFiles, type Box } from '../src/renderer/openFiles.ts';
import type { FileRead, FileWritten, Place } from '../src/shared/bridge.ts';

const place: Place = { project: 'shop', chat: 1 };

function setup(disk: Record<string, string>) {
  const boxes = new Map<string, { value: string; changed: () => void }>();
  const files = openFiles({
    read: async (_p, path): Promise<FileRead> => {
      if (!(path in disk)) throw new Error(`${path} is not there.`);
      if (path.endsWith('.png')) return { picture: 'data:x' };
      if (disk[path].startsWith('\0')) return { binary: true, stamp: `s:${disk[path]}` };
      return { text: disk[path], stamp: `s:${disk[path]}` };
    },
    write: async (_p, path, text, stamp): Promise<FileWritten> => {
      const now = disk[path] ?? null;
      if (stamp === null ? now !== null : now === null || `s:${now}` !== stamp) return { ok: false, now: now?.startsWith('\0') ? null : now, stamp: now === null ? null : `s:${now}` };
      disk[path] = text;
      return { ok: true, stamp: `s:${text}` };
    },
    box: (_key, path, text): Box => {
      const b = { value: text, changed: () => {} };
      boxes.set(path, b);
      return { text: () => b.value, version: () => b.value, set: (t) => ((b.value = t), b.changed()), onChange: (fn) => (b.changed = fn), dispose: () => boxes.delete(path) };
    },
  });
  const type = (path: string, text: string) => {
    boxes.get(path)!.value = text;
    boxes.get(path)!.changed();
  };
  const at = (path: string) => files.of(place).files.find((f) => f.path === path)!;
  return { files, disk, type, at, boxes };
}

test('a file opens once, is typed in and saved', async () => {
  const { files, disk, type, at } = setup({ 'a.ts': 'one', 'b.png': '' });
  await files.open(place, 'a.ts');
  await files.open(place, 'b.png');
  await files.open(place, 'a.ts');
  assert.deepEqual(files.of(place).files.map((f) => [f.path, f.shown.kind]), [['a.ts', 'text'], ['b.png', 'picture']]);
  assert.equal(files.of(place).current, 'a.ts');
  type('a.ts', 'two');
  assert.equal(at('a.ts').dirty, true);
  assert.deepEqual(files.unsaved(), ['a.ts']);
  assert.equal(await files.save(place, 'a.ts'), true);
  assert.equal(disk['a.ts'], 'two');
  assert.deepEqual([at('a.ts').dirty, files.unsaved()], [false, []]);
  type('a.ts', 'three');
  type('a.ts', 'two');
  assert.equal(at('a.ts').dirty, false, 'back to what is saved');
});

test('the agent changed a file nobody typed in: the new text is shown', async () => {
  const { files, disk, at, boxes } = setup({ 'a.ts': 'one' });
  await files.open(place, 'a.ts');
  disk['a.ts'] = 'agent';
  await files.refresh(place);
  assert.equal(boxes.get('a.ts')!.value, 'agent');
  assert.deepEqual([at('a.ts').dirty, at('a.ts').clash], [false, null]);
});

test('the agent changed a file the owner typed in: nothing is written until they choose', async () => {
  const { files, disk, type, at, boxes } = setup({ 'a.ts': 'one' });
  await files.open(place, 'a.ts');
  type('a.ts', 'mine');
  disk['a.ts'] = 'agent';
  await files.refresh(place);
  assert.equal(boxes.get('a.ts')!.value, 'mine');
  assert.deepEqual(at('a.ts').clash, { now: 'agent', there: true });
  assert.equal(await files.save(place, 'a.ts'), false);
  assert.equal(disk['a.ts'], 'agent');
  assert.equal(await files.keepMine(place, 'a.ts'), true);
  assert.equal(disk['a.ts'], 'mine');
  assert.deepEqual([at('a.ts').dirty, at('a.ts').clash], [false, null]);
});

test('a save finds out by itself that the file changed; the other version can be taken', async () => {
  const { files, disk, type, at, boxes } = setup({ 'a.ts': 'one' });
  await files.open(place, 'a.ts');
  type('a.ts', 'mine');
  disk['a.ts'] = 'agent';
  assert.equal(await files.save(place, 'a.ts'), false);
  assert.deepEqual(at('a.ts').clash, { now: 'agent', there: true });
  await files.takeTheirs(place, 'a.ts');
  assert.deepEqual([boxes.get('a.ts')!.value, at('a.ts').dirty, at('a.ts').clash], ['agent', false, null]);
});

test('the file went away: an untouched one says so, a typed one can be written again', async () => {
  const { files, disk, type, at } = setup({ 'a.ts': 'one', 'b.ts': 'one' });
  await files.open(place, 'a.ts');
  await files.open(place, 'b.ts');
  type('b.ts', 'mine');
  delete disk['a.ts'];
  delete disk['b.ts'];
  await files.refresh(place);
  assert.equal(at('a.ts').shown.kind, 'wrong');
  assert.deepEqual(at('b.ts').clash, { now: null, there: false });
  assert.equal(await files.keepMine(place, 'b.ts'), true);
  assert.equal(disk['b.ts'], 'mine');
  // And it came back, by an undo in the chat.
  disk['a.ts'] = 'again';
  await files.refresh(place);
  assert.equal(at('a.ts').shown.kind, 'text');
});

test('what is typed while a save is under way is not taken for saved', async () => {
  const { files, disk, type, at } = setup({ 'a.ts': 'one' });
  await files.open(place, 'a.ts');
  type('a.ts', 'two');
  const saving = files.save(place, 'a.ts');
  type('a.ts', 'two and more');
  assert.equal(await saving, true);
  assert.deepEqual([disk['a.ts'], at('a.ts').dirty], ['two', true]);
});

test('closing goes to the neighbour; a renamed file stays open under its new name', async () => {
  const { files, disk, type, at } = setup({ 'a.ts': '1', 'b.ts': '2', 'c.ts': '3' });
  for (const f of ['a.ts', 'b.ts', 'c.ts']) await files.open(place, f);
  files.show(place, 'b.ts');
  files.close(place, 'b.ts');
  assert.equal(files.of(place).current, 'c.ts');
  type('a.ts', 'mine');
  disk['lib/a.ts'] = disk['a.ts'];
  delete disk['a.ts'];
  await files.moved(place, 'a.ts', 'lib/a.ts');
  assert.deepEqual(files.of(place).files.map((f) => f.path), ['lib/a.ts', 'c.ts']);
  assert.equal(at('lib/a.ts').dirty, true);
  assert.equal(await files.save(place, 'lib/a.ts'), true);
  assert.equal(disk['lib/a.ts'], 'mine');
  assert.deepEqual(files.of({ project: 'shop' }).files, []);
});

test('what is typed after a save is not saved either', async () => {
  const { files, type, at } = setup({ 'a.ts': 'one' });
  await files.open(place, 'a.ts');
  let told = 0;
  files.subscribe(() => void told++);
  for (const text of ['two', 'three']) {
    type('a.ts', text);
    assert.deepEqual([at('a.ts').dirty, files.unsaved()], [true, ['a.ts']], text);
    assert.equal(await files.save(place, 'a.ts'), true);
    assert.equal(at('a.ts').dirty, false);
  }
  told = 0;
  type('a.ts', 'four');
  type('a.ts', 'five');
  assert.equal(told, 1, 'said once, not at each letter');
});

test('a renamed file that the agent changed too: the rename decides nothing', async () => {
  for (const seen of [true, false]) {
    const { files, disk, type, at, boxes } = setup({ 'a.ts': 'one' });
    await files.open(place, 'a.ts');
    type('a.ts', 'mine');
    disk['a.ts'] = 'agent';
    if (seen) await files.refresh(place);
    disk['b.ts'] = disk['a.ts'];
    delete disk['a.ts'];
    await files.moved(place, 'a.ts', 'b.ts');
    assert.deepEqual([boxes.get('b.ts')!.value, at('b.ts').dirty, at('b.ts').clash], ['mine', true, { now: 'agent', there: true }]);
    assert.equal(await files.save(place, 'b.ts'), false);
    assert.equal(disk['b.ts'], 'agent');
    assert.equal(await files.keepMine(place, 'b.ts'), true);
    assert.equal(disk['b.ts'], 'mine');
  }
});

test('a renamed file that cannot be read keeps what was typed', async () => {
  const { files, disk, type, at, boxes } = setup({ 'a.ts': 'one' });
  await files.open(place, 'a.ts');
  type('a.ts', 'mine');
  delete disk['a.ts'];
  await files.moved(place, 'a.ts', 'b.ts');
  assert.deepEqual([boxes.get('b.ts')!.value, at('b.ts').dirty, at('b.ts').clash], ['mine', true, { now: null, there: false }]);
  assert.equal(await files.keepMine(place, 'b.ts'), true);
  assert.equal(disk['b.ts'], 'mine');
});

test('“Save mine” writes over the version that was shown, and no newer one', async () => {
  const { files, disk, type, at } = setup({ 'a.ts': 'one' });
  await files.open(place, 'a.ts');
  type('a.ts', 'mine');
  disk['a.ts'] = 'agent';
  await files.refresh(place);
  disk['a.ts'] = 'agent again';
  assert.equal(await files.keepMine(place, 'a.ts'), false);
  assert.deepEqual([disk['a.ts'], at('a.ts').clash], ['agent again', { now: 'agent again', there: true }]);
  assert.equal(await files.keepMine(place, 'a.ts'), true);
  assert.equal(disk['a.ts'], 'mine');
});

test('a file that is no text any more is not called deleted, and mine can be saved over it', async () => {
  const { files, disk, type, at } = setup({ 'a.ts': 'one' });
  await files.open(place, 'a.ts');
  type('a.ts', 'mine');
  disk['a.ts'] = '\0\0';
  await files.refresh(place);
  assert.deepEqual(at('a.ts').clash, { now: null, there: true });
  assert.equal(await files.keepMine(place, 'a.ts'), true);
  assert.equal(disk['a.ts'], 'mine');
});

test('a place that is gone takes its files along', async () => {
  const { files, type, boxes } = setup({ 'a.ts': 'one', 'b.ts': 'one' });
  await files.open(place, 'a.ts');
  await files.open({ project: 'shop' }, 'b.ts');
  type('a.ts', 'mine');
  type('b.ts', 'mine');
  assert.deepEqual([files.unsavedIn(place), files.unsaved()], [['a.ts'], ['a.ts', 'b.ts']]);
  files.drop(place);
  assert.deepEqual([files.unsaved(), files.of(place).files, boxes.has('a.ts')], [['b.ts'], [], false]);
});
