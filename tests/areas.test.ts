import { test } from 'node:test';
import assert from 'node:assert/strict';
import { areaOf } from '../web/src/areas.ts';

test('areaOf takes a short leading label and ignores question numbers and sentences', () => {
  assert.equal(areaOf('Chart: crosshair sync between panes'), 'Chart');
  assert.equal(areaOf('Status bar: Candles count and clock'), 'Status bar');
  assert.equal(areaOf('This Mac: disk nearly full'), 'This Mac');
  assert.equal(areaOf('ClickShield: C3 (drop the Cloud Run fallback)'), 'ClickShield');
  assert.equal(areaOf('Strategy: how S/R zones should be marked'), 'Strategy');
  assert.equal(areaOf('Q7: replay speed'), null);
  assert.equal(areaOf('q12: something'), null);
  assert.equal(areaOf('Confirm the small H9c / H10b / H4b changes'), null);
  assert.equal(areaOf('Fix the login issue in Safari: it hangs'), null, 'a sentence is not an area');
  assert.equal(areaOf('Chart:no space after the colon'), null);
  assert.equal(areaOf('A very long area name that keeps going: x'), null);
  assert.equal(areaOf('12: numbers first'), null);
});
