'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { makeGoalReminder } = require('../src/study-goal-reminder');
const scope = 'd'.repeat(64);
const clock = { id: 8, state: 'running', minutes: 25 };

function fixture(verifyScope = async () => scope) {
  const prefs = { mode: 'active', scope }, clicks = [], opened = [];
  let dismissed = 0;
  const reminder = makeGoalReminder({
    read: () => prefs,
    verifyScope,
    notify: cb => { clicks.push(cb); return () => dismissed++; },
    open: id => opened.push(id),
  });
  return { ...reminder, prefs, clicks, opened, dismissals: () => dismissed };
}

test('once per session, cancelled on pause', async () => {
  const f = fixture();
  await f.check(clock, 1499);
  await f.check({ ...clock, state: 'paused' }, 1500);
  assert.strictEqual(f.clicks.length, 0);
  await f.check(clock, 1500);
  await f.check(clock, 1500);
  assert.strictEqual(f.clicks.length, 1);
  await f.clicks[0]();
  assert.deepStrictEqual(f.opened, [8]);
  f.cancel();
  assert.strictEqual(f.dismissals(), 1);
  await f.clicks[0]();
  assert.strictEqual(f.dismissals(), 1);
  assert.deepEqual(f.opened, [8]);
  await f.check(clock, 1600);
  assert.strictEqual(f.clicks.length, 1);
  f.clear();
  await f.check({ ...clock, id: 9 }, 1500);
  assert.strictEqual(f.clicks.length, 2);
});

test('scope mismatch or wrong mode', async () => {
  const f1 = fixture(async () => 'b'.repeat(64));
  await f1.check(clock, 1500);
  assert.strictEqual(f1.clicks.length, 0);

  const f2 = fixture();
  f2.prefs.mode = 'off';
  await f2.check(clock, 1500);
  assert.strictEqual(f2.clicks.length, 0);

  const f3 = fixture();
  f3.prefs.mode = 'gentle';
  await f3.check(clock, 1500);
  assert.strictEqual(f3.clicks.length, 0);
});

test('clear during verification', async () => {
  const pending = Promise.withResolvers();
  const f = fixture(() => pending.promise);
  const checking = f.check(clock, 1500);
  f.clear();
  pending.resolve(scope);
  await checking;
  assert.strictEqual(f.clicks.length, 0);
});

test('a visible goal does not cause a delayed reminder when closing the panel', async () => {
  const f = fixture();
  await f.check(clock, 1500, true);
  await f.check(clock, 1520);
  assert.equal(f.clicks.length, 0);
});

test('retry transient failure and recheck preferences before opening', async () => {
  let first = true;
  const f = fixture(async () => {
    if (first) { first = false; throw new Error('offline'); }
    return scope;
  });
  await f.check(clock, 1500);
  assert.equal(f.clicks.length, 0);
  await Promise.all([f.check(clock, 1520), f.check(clock, 1520)]);
  assert.equal(f.clicks.length, 1);
  f.prefs.mode = 'off';
  await f.clicks[0]();
  assert.deepEqual(f.opened, []);
});
