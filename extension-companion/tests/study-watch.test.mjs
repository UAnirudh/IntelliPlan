import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { watchStudy } from '../src/study-watch.ts';

test('observes visible study only', async t => {
  let now = 10000, poll, calls = 0, cleared = false;
  t.mock.method(Date, 'now', () => now);
  const doc = new EventTarget(), win = new EventTarget();
  doc.hidden = true;
  win.setInterval = (fn, ms) => { assert.equal(ms, 30000); poll = fn; return 9; };
  win.clearInterval = id => { assert.equal(id, 9); cleared = true; };
  const cleanup = watchStudy(async () => { calls++; }, doc, win);

  await tick();
  assert.equal(calls, 0);

  doc.hidden = false;
  const visEvent = new Event('visibilitychange');
  doc.dispatchEvent(visEvent);
  await tick();
  assert.equal(calls, 1);

  const focusEvent = new Event('focus');
  win.dispatchEvent(focusEvent);
  await tick();
  assert.equal(calls, 1);

  now += 4000;
  win.dispatchEvent(focusEvent);
  await tick();
  assert.equal(calls, 2);

  now += 30000;
  poll();
  await tick();
  assert.equal(calls, 3);

  cleanup();
  now += 30000;
  poll();
  assert.ok(cleared);

  win.dispatchEvent(focusEvent);
  await tick();
  assert.equal(calls, 3);
});

test('prevents overlapping reads and recovers after rejection', async t => {
  let now = 0, calls = 0, reject;
  t.mock.method(Date, 'now', () => now);
  const doc = new EventTarget(), win = new EventTarget();
  win.setInterval = () => 1;
  win.clearInterval = () => {};
  const cleanup = watchStudy(async () => {
    if (++calls === 1) await new Promise((_, fail) => { reject = fail; });
  }, doc, win);
  now += 30000;
  win.dispatchEvent(new Event('focus'));
  assert.equal(calls, 1);
  reject(new Error('offline'));
  await tick();
  win.dispatchEvent(new Event('focus'));
  assert.equal(calls, 2);
  cleanup();
});
