// Where a link in the agent's words, or in a plan, leads to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { leadsTo } from '../src/renderer/links.ts';

const ROOT = '/Users/me/.plandesk/worktrees/shop/chat-1';

test('a link leads to the browser, to a file, or nowhere', () => {
  assert.deepEqual(leadsTo('https://example.com/a', ROOT), { web: 'https://example.com/a' });
  assert.deepEqual(leadsTo('src/a.ts', ROOT), { file: 'src/a.ts' });
  assert.deepEqual(leadsTo('./src/my%20file.ts#L12', ROOT), { file: 'src/my file.ts', line: 12 });
  assert.deepEqual(leadsTo('src/a.ts:7:3', ROOT), { file: 'src/a.ts', line: 7 });
  assert.deepEqual(leadsTo(`${ROOT}/src/a.ts#L3-L9`, ROOT), { file: 'src/a.ts', line: 3 });
  // Emptied, for a scheme that is not allowed; a stranger's folder; a broken one.
  assert.equal(leadsTo('', ROOT), null);
  assert.equal(leadsTo('/etc/hosts', ROOT), null);
  assert.equal(leadsTo('mailto:a@b.c', ROOT), null);
  assert.equal(leadsTo('100%', ROOT), null);
  // The page's own, and Plan desk's: they are followed as they are.
  for (const own of ['#/t/3', '/api/attachments/4']) assert.equal(leadsTo(own, ROOT), undefined, own);
});
