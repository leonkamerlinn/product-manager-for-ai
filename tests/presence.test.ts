import { test } from 'node:test';
import assert from 'node:assert/strict';
import { presence } from '../web/src/presence.ts';

const NOW = Date.parse('2026-12-05T12:00:00.000Z');
const minAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();

test('a call in the last 3 minutes means Claude is connected', () => {
  assert.deepEqual(presence(minAgo(2), 3, NOW), { tone: 'ok', text: 'Claude is connected (last call 2 min ago).' });
  assert.equal(presence(minAgo(3), 0, NOW)?.tone, 'ok', 'up to 3 minutes');
  assert.equal(presence(minAgo(0), 0, NOW)?.text, 'Claude is connected (last call just now).');
  assert.equal(presence(minAgo(-5), 0, NOW)?.tone, 'ok', "a stamp ahead of this computer's clock is a call just now");
});

test('an older call is shown quietly', () => {
  assert.deepEqual(presence(minAgo(12), 3, NOW), { tone: 'quiet', text: "Claude's last call: 12 min ago." });
  assert.equal(presence(minAgo(30), 2, NOW)?.tone, 'quiet', 'up to 30 minutes, even with tasks waiting');
  assert.deepEqual(presence(minAgo(45), 0, NOW), { tone: 'quiet', text: "Claude's last call: 45 min ago." }, 'nothing waits: no warning');
});

test('a call over 30 minutes old with tasks waiting is a warning', () => {
  assert.deepEqual(presence(minAgo(45), 3, NOW), {
    tone: 'warn',
    text: "Claude's last call was 45 min ago and 3 tasks wait for it. If it stopped, run /pm:work in this repository.",
  });
  assert.equal(
    presence(minAgo(45), 1, NOW)?.text,
    "Claude's last call was 45 min ago and 1 task waits for it. If it stopped, run /pm:work in this repository.",
  );
});

test('no call yet: a warning when tasks wait, nothing when none do', () => {
  assert.deepEqual(presence(null, 2, NOW), {
    tone: 'warn',
    text: "Claude hasn't called for this project yet. Run /pm:work in this repository.",
  });
  assert.equal(presence(null, 0, NOW), null);
  assert.equal(presence('not a date', 0, NOW), null, 'a stamp that cannot be read counts as no call');
});
