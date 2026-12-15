const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeRetryDetector } = require('../src/screen-retry.js');

test('retry detector detects local changes within 60s', () => {
  const d = makeRetryDetector();

  const width = 160;
  const height = 120;
  const whiteFrame = new Uint8ClampedArray(width * height * 4).fill(255);
  function rectangle(size) {
    const frame = whiteFrame.slice();
    for (let y = 36; y < 48; y++) {
      for (let x = 32; x < 32 + size; x++) {
        const idx = (y * width + x) * 4;
        frame.fill(0, idx, idx + 3);
      }
    }
    return frame;
  }
  const rectB = rectangle(24);
  const rectC = rectangle(32);
  const nowMs = 0;

  // Test sequence: A, B, A, C, A every 2000ms
  assert.strictEqual(d.sample(whiteFrame, width, height, nowMs), false);
  assert.strictEqual(d.sample(rectB, width, height, nowMs + 2000), false);
  assert.strictEqual(d.sample(whiteFrame, width, height, nowMs + 4000), false);
  assert.strictEqual(d.sample(rectC, width, height, nowMs + 6000), false);
  assert.strictEqual(d.sample(whiteFrame, width, height, nowMs + 8000), true);
});

test('unrelated screen changes, repeated blinking, and stale comparisons do not offer help', () => {
  const base = new Uint8ClampedArray(160 * 120 * 4).fill(255);
  const patch = (start, length) => base.slice().fill(0, start * 4, (start + length) * 4);
  const first = patch(0, 100);
  const second = patch(0, 115);
  for (const other of [first, patch(16000, 115), patch(0, 4000), patch(0, 8)]) {
    const d = makeRetryDetector();
    [base, first, base, other, base].forEach((frame, i) =>
      assert.equal(d.sample(frame, 160, 120, i * 2000), false));
  }
  for (const interruption of ['pause', 'gap', 'resize', 'time', 'expiry']) {
    const d = makeRetryDetector();
    const feed = (frame, time) => assert.equal(d.sample(frame, 160, 120, time), false);
    feed(base, 0);
    feed(first, 2000);
    feed(base, 4000);
    let now = 6000;
    if (interruption === 'pause') d.reset();
    if (interruption === 'gap') now = 13000;
    if (interruption === 'resize') d.sample(base, 120, 160, 5000);
    if (interruption === 'time') now = 0;
    if (interruption === 'expiry') {
      for (; now <= 60000; now += 2000) feed(base, now);
    }
    feed(second, now);
    feed(base, now + 2000);
  }
});
