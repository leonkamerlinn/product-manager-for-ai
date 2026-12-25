import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { scoped } from '../scripts/webStyles.ts';

test('the web app’s styles, for the web’s pages only and by the width of their column', () => {
  assert.equal(
    scoped(`:root { --a: 1; }
@media (prefers-color-scheme: dark) { :root { --a: 2; } }
html,
body { margin: 0; }
html:has(dialog[open]) { overflow: hidden; }
@keyframes in { from { opacity: 0 } }
@media (max-width: 600px) { .x { color: red } }
@media (max-width: 900px), (pointer: coarse) { .y { top: 0 } }`),
    `@keyframes in { from { opacity: 0 } }
@scope (.web) {
:scope { --a: 1; }
@media (prefers-color-scheme: dark) { :scope { --a: 2; } }
:scope { margin: 0; }
:scope:has(dialog[open]) { overflow: hidden; }

@container web (max-width: 600px) { .x { color: red } }
@container web (max-width: 900px) { .y { top: 0 } }
}
`,
  );
});

test('all of the real file goes through', () => {
  const css = scoped(readFileSync(join(import.meta.dirname, '../../../web/src/styles.css'), 'utf8'));
  const inside = css.slice(css.indexOf('@scope'));
  assert.doesNotMatch(inside, /@keyframes|(^|[\s,}])(:root|html|body)\b|@media[^{]*max-width/m);
  let depth = 0;
  for (const c of css) depth += c === '{' ? 1 : c === '}' ? -1 : 0;
  assert.equal(depth, 0);
});
