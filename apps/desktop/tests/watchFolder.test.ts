// The window looks again when something in the folder changed, a commit too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isolateGit, makeRepo, sh, tmp } from '../../../tests/support/git.ts';
import { watchFolder } from '../src/main/watchFolder.ts';

isolateGit();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('a file, and a commit in a copy whose git folder is elsewhere, are told; packages are not', async () => {
  const repo = makeRepo();
  const copy = join(tmp('copies'), 'chat-1');
  sh(repo, 'worktree', 'add', '-q', '-b', 'pm/chat-1', copy);
  writeFileSync(join(copy, 'a.txt'), 'a\n');
  sh(copy, 'add', '.');
  await wait(300);
  let told = 0;
  const stop = watchFolder(copy, () => void told++, 20);
  try {
    // What was done just before may still come in.
    await wait(400);
    const after = async (what: () => void) => {
      told = 0;
      what();
      await wait(500);
      return told > 0;
    };
    assert.equal(await after(() => sh(copy, 'commit', '-q', '-m', 'by hand')), true, 'a commit');
    assert.equal(await after(() => writeFileSync(join(copy, 'b.txt'), 'b\n')), true, 'a file');
    assert.equal(await after(() => mkdirSync(join(copy, 'node_modules/x'), { recursive: true })), false, 'packages');
  } finally {
    stop();
  }
});
