import { test } from 'node:test';
import assert from 'node:assert/strict';
import { moveTo, plainClick, position, swipe } from '../web/src/viewer.ts';

const click = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };

test('a plain click opens the viewer', () => {
  assert.equal(plainClick(click), true);
});

test('a click that asks for a new tab or window is left to the browser', () => {
  assert.equal(plainClick({ ...click, metaKey: true }), false);
  assert.equal(plainClick({ ...click, ctrlKey: true }), false);
  assert.equal(plainClick({ ...click, shiftKey: true }), false);
  assert.equal(plainClick({ ...click, altKey: true }), false);
  assert.equal(plainClick({ ...click, button: 1 }), false, 'the middle button');
});

test('the arrow keys step through the images and stop at the ends', () => {
  assert.equal(moveTo(0, 3, 'ArrowRight'), 1);
  assert.equal(moveTo(2, 3, 'ArrowRight'), 2, 'no wrap past the last');
  assert.equal(moveTo(1, 3, 'ArrowLeft'), 0);
  assert.equal(moveTo(0, 3, 'ArrowLeft'), 0, 'no wrap before the first');
  assert.equal(moveTo(1, 3, 'Home'), 0);
  assert.equal(moveTo(0, 3, 'End'), 2);
  assert.equal(moveTo(1, 3, 'a'), 1, 'other keys change nothing');
});

test('the viewer says which image of how many', () => {
  assert.equal(position(1, 5), '2 of 5');
  assert.equal(position(0, 1), null, 'a single image needs no count');
});

test('a sideways swipe steps to the next or previous image', () => {
  assert.equal(swipe(-80, 10), 1, 'a swipe to the left brings the next one');
  assert.equal(swipe(80, -10), -1);
  assert.equal(swipe(-30, 0), 0, 'too short to mean it');
  assert.equal(swipe(-80, 120), 0, 'mostly up or down is scrolling');
});
