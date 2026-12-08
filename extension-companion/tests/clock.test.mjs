import assert from 'node:assert/strict';
import test from 'node:test';
import { changeSession, deadline, elapsedMs, formatClock, reconcile, startSession } from '../src/clock.ts';

const start = (now = 1_000_000, values = {}) =>
  startSession({ title: 'Read chapter 4', minutes: 5, remind: true, ...values }, now, 'synthetic');

test('multiple pauses preserve active time and move the deadline', () => {
  const original = start();
  const firstPause = changeSession(original, 'pause', 1_010_000);
  assert.equal(elapsedMs(firstPause, 1_900_000), 10_000);
  assert.equal(deadline(firstPause), null);
  const firstResume = changeSession(firstPause, 'resume', 1_030_000);
  const secondPause = changeSession(firstResume, 'pause', 1_035_000);
  const secondResume = changeSession(secondPause, 'resume', 1_100_000);
  assert.equal(secondResume.elapsedMs, 15_000);
  assert.equal(deadline(secondResume), 1_385_000);
  assert.equal(original.runningSince, 1_000_000);
});

test('reconciliation recognizes exact elapsed time once across a restart', () => {
  const stored = JSON.parse(JSON.stringify(start()));
  assert.equal(reconcile(stored, 1_299_999), stored);
  const expired = reconcile(stored, 1_300_000);
  assert.equal(expired.endedAs, 'elapsed');
  assert.equal(expired.elapsedMs, 300_000);
  assert.equal(reconcile(expired, 2_000_000), expired);
});

test('future schedule stays idle until its start time', () => {
  const scheduled = start(1_000_000, { startsAt: 1_100_000, remind: false });
  assert.equal(elapsedMs(scheduled, 1_099_999), 0);
  assert.equal(elapsedMs(scheduled, 1_100_001), 1);
  assert.equal(deadline(scheduled), 1_400_000);
  assert.equal(reconcile(scheduled, 1_400_000).remind, false);
  assert.throws(() => start(1_000_000, { startsAt: 999_999 }), /future start time/);
});

test('clock changes and early finishes leave the recorded time bounded', () => {
  const original = start();
  assert.equal(elapsedMs(original, 900_000), 0);
  assert.equal(elapsedMs(original, 2_000_000), 300_000);
  assert.equal(changeSession(original, 'finish', 1_012_345).elapsedMs, 12_345);
  assert.throws(() => start(1_000_000, { minutes: 0 }), /available timer lengths/);
  assert.equal(formatClock(120_000), '02:00');
  assert.equal(formatClock(120_001), '02:01');
});
