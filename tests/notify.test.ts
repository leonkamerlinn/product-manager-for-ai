import { test } from 'node:test';
import assert from 'node:assert/strict';
import { faviconHref, isNotifyChoice, needsYouText, shouldNotify } from '../web/src/notify.ts';

test('a notification goes out only when the count rises on a hidden tab', () => {
  assert.equal(shouldNotify(1, 2, true, true), true);
  assert.equal(shouldNotify(0, 1, true, true), true);
  assert.equal(shouldNotify(null, 2, true, true), false, 'the first load is not news');
  assert.equal(shouldNotify(2, 1, true, true), false, 'a fall');
  assert.equal(shouldNotify(2, 2, true, true), false, 'no change');
  assert.equal(shouldNotify(1, 2, false, true), false, 'a visible tab');
  assert.equal(shouldNotify(1, 2, true, false), false, 'the switch is off');
});

test('the favicon gets a dot', () => {
  const plain = faviconHref(false);
  const dot = faviconHref(true);
  assert.notEqual(plain, dot);
  for (const href of [plain, dot]) {
    assert.ok(href.startsWith('data:image/svg+xml,'));
    assert.ok(!href.includes('#'), 'a # would cut the data URL short: colours are written %23');
    assert.ok(href.endsWith('</svg>'));
  }
  assert.ok(dot.includes('<circle') && !plain.includes('<circle'));
});

test('the notification says how many tasks need you, and where', () => {
  assert.equal(needsYouText([{ name: 'shop', needs_you: 1 }, { name: 'blog', needs_you: 0 }]), '1 task needs you in shop.');
  assert.equal(needsYouText([{ name: 'shop', needs_you: 3 }]), '3 tasks need you in shop.');
  assert.equal(
    needsYouText([{ name: 'shop', needs_you: 2 }, { name: 'blog', needs_you: 1 }, { name: 'api', needs_you: 0 }]),
    '3 tasks need you: 2 in shop, 1 in blog.',
  );
});

test("another tab's change of the choice is recognised among storage events", () => {
  assert.equal(isNotifyChoice({ key: 'pm.notify' }), true);
  assert.equal(isNotifyChoice({ key: null }), true, 'storage was cleared');
  assert.equal(isNotifyChoice({ key: 'pm.draft.shop' }), false);
});
