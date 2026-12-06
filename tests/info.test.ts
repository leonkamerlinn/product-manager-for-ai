import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HIDE_MS, infoControl, infoNext, placeBubble, SHOW_MS, visibleArea, type InfoEvent, type InfoState } from '../web/src/info.ts';

const after = (events: InfoEvent[], from: InfoState = 'closed') => events.reduce(infoNext, from);

test('the mouse shows the explanation while it is over the icon', () => {
  assert.equal(after(['enter']), 'peek');
  assert.equal(after(['enter', 'leave']), 'closed');
  assert.equal(after(['leave']), 'closed');
});

test('a click or a tap keeps it open, and the next one closes it', () => {
  assert.equal(after(['press']), 'open');
  assert.equal(after(['press', 'press']), 'closed');
  // A touch screen has no hover: one tap opens, one closes.
  assert.equal(after(['press', 'press', 'press']), 'open');
});

test('a click while the mouse shows it keeps it open after the mouse leaves', () => {
  assert.equal(after(['enter', 'press']), 'open');
  assert.equal(after(['enter', 'press', 'leave']), 'open');
  assert.equal(after(['enter', 'press', 'leave', 'enter']), 'open');
  assert.equal(after(['enter', 'press', 'press']), 'closed');
});

test('Esc or a press elsewhere closes it, however it was opened', () => {
  assert.equal(after(['enter', 'dismiss']), 'closed');
  assert.equal(after(['press', 'dismiss']), 'closed');
  assert.equal(after(['dismiss']), 'closed');
});

/** The events that took effect, in order, with the clock under the test's control. */
function controlled(t: { mock: { timers: { enable(o: { apis: ['setTimeout'] }): void; tick(ms: number): void } } }) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const applied: InfoEvent[] = [];
  return { applied, control: infoControl((e) => applied.push(e)), tick: (ms: number) => t.mock.timers.tick(ms) };
}

test('a mouse that only passes over the icon shows nothing', (t) => {
  const { applied, control, tick } = controlled(t);
  control.send('enter');
  tick(SHOW_MS - 1);
  assert.deepEqual(applied, []);
  control.send('leave');
  tick(1000);
  assert.deepEqual(applied, ['leave']);
});

test('a mouse that stays shows it after a moment', (t) => {
  const { applied, control, tick } = controlled(t);
  control.send('enter');
  tick(SHOW_MS);
  assert.deepEqual(applied, ['enter']);
});

test('the mouse has time to move from the icon onto the explanation', (t) => {
  const { applied, control, tick } = controlled(t);
  control.send('enter');
  tick(SHOW_MS);
  control.send('leave');
  tick(HIDE_MS - 1);
  control.send('enter');
  tick(1000);
  assert.deepEqual(applied, ['enter', 'enter']);
});

test('a click acts at once', (t) => {
  const { applied, control } = controlled(t);
  control.send('press');
  assert.deepEqual(applied, ['press']);
});

test('a click as the mouse arrives, then Esc: the hover does not bring it back', (t) => {
  const { applied, control, tick } = controlled(t);
  control.send('enter');
  control.send('press');
  control.send('dismiss');
  tick(1000);
  assert.deepEqual(applied, ['press', 'dismiss']);
  assert.equal(applied.reduce(infoNext, 'closed' as InfoState), 'closed');
});

test('nothing takes effect after the icon is gone from the page', (t) => {
  const { applied, control, tick } = controlled(t);
  control.send('enter');
  control.stop();
  tick(1000);
  assert.deepEqual(applied, []);
});

const screen = { width: 1000, height: 800 };
const bubble = { width: 300, height: 100 };
const icon = (left: number, top: number) => ({ left, top, width: 20, height: 20 });

test('the explanation sits under the icon, centred on it', () => {
  assert.deepEqual(placeBubble(icon(500, 200), bubble, screen), { left: 360, top: 226 });
});

test('it stays on the screen beside an icon at either edge', () => {
  assert.equal(placeBubble(icon(4, 200), bubble, screen).left, 8);
  assert.equal(placeBubble(icon(970, 200), bubble, screen).left, 692);
});

test('it goes above the icon when there is no room under it', () => {
  assert.deepEqual(placeBubble(icon(500, 740), bubble, screen), { left: 360, top: 634 });
  // Exactly enough room under it: it stays there.
  assert.equal(placeBubble(icon(500, 666), bubble, screen).top, 692);
});

test('with no room above either, it stays under the icon', () => {
  const small = { width: 1000, height: 150 };
  assert.equal(placeBubble(icon(500, 60), bubble, small).top, 86);
});

test('wider than the screen, it starts at the left edge', () => {
  assert.equal(placeBubble(icon(100, 200), { width: 400, height: 100 }, { width: 360, height: 800 }).left, 8);
});

test('the place is in whole pixels', () => {
  assert.deepEqual(placeBubble({ left: 100.4, top: 50.3, width: 20, height: 20 }, { width: 251, height: 80 }, screen), { left: 8, top: 76 });
  assert.deepEqual(placeBubble({ left: 500.4, top: 50.3, width: 20, height: 20 }, { width: 251, height: 80 }, screen), { left: 385, top: 76 });
});

// A phone's keyboard, or a pinch zoom, leaves only a part of the page showing. The places are the page's own.
test('with the keyboard up, it goes above an icon that stands just over the keyboard', () => {
  const showing = { left: 0, top: 300, width: 390, height: 400 };
  assert.equal(placeBubble(icon(180, 640), bubble, showing).top, 534);
  // Room under it in the part that shows: it stays there.
  assert.equal(placeBubble(icon(180, 400), bubble, showing).top, 426);
});

test('it does not go above the part of the page that shows', () => {
  const showing = { left: 0, top: 300, width: 390, height: 150 };
  assert.equal(placeBubble(icon(180, 400), bubble, showing).top, 426);
});

test('zoomed in, it stays between the sides of the part that shows', () => {
  const showing = { left: 200, top: 0, width: 400, height: 800 };
  assert.equal(placeBubble(icon(205, 200), bubble, showing).left, 208);
  assert.equal(placeBubble(icon(575, 200), bubble, showing).left, 292);
});

test('the part of the page that shows is the visual viewport, where the browser has one', () => {
  const win = { innerHeight: 844, visualViewport: { offsetLeft: 0, offsetTop: 120, width: 390, height: 480 } };
  assert.deepEqual(visibleArea(win, 390), { left: 0, top: 120, width: 390, height: 480 });
});

test('without a visual viewport it is the whole window', () => {
  assert.deepEqual(visibleArea({ innerHeight: 900 }, 1425), { left: 0, top: 0, width: 1425, height: 900 });
  assert.deepEqual(visibleArea({ innerHeight: 900, visualViewport: null }, 1425), { left: 0, top: 0, width: 1425, height: 900 });
});

// Where the control the icon explains stands under the icon, the explanation must not cover it.
test('asked to, it goes above the icon when there is room', () => {
  assert.deepEqual(placeBubble(icon(500, 200), bubble, screen, { above: true }), { left: 360, top: 94 });
});

test('asked to go above with no room there, it goes under', () => {
  assert.equal(placeBubble(icon(500, 60), bubble, screen, { above: true }).top, 86);
});
