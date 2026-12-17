'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { studyMoveShortcut: move } = require('../src/study-assistant-shortcuts');
const draft = Object.freeze({ time: '15:00', minutes: 25, date: '2028-02-28' });
const limits = { extended: true, minDate: '2028-02-01', maxDate: '2028-03-01' };

test('next day respects leap year and maximum date', () => {
  const leap = move('next', draft, limits);
  assert.equal(leap.date, '2028-02-29');
  const march = move('next', leap, limits);
  assert.equal(march.date, limits.maxDate);
  assert.equal(move('next', march, limits), null);
  assert.equal(move('next', { ...draft, date: '2028-02-30' }, limits), null);
});

test('later keeps the entire session on one day', () => {
  for (const time of ['', '25:00', '23:21', '23:45']) assert.equal(move('later', { ...draft, time }, limits), null);
  assert.equal(move('later', { ...draft, time: '23:20' }, limits).time, '23:35');
  assert.equal(move('later', draft, { extended: false }).time, '15:15');
});

test('shortening stops at five minutes and respects older servers', () => {
  assert.equal(move('shorter', draft, limits).minutes, 15);
  const minimum = move('shorter', { ...draft, minutes: 8 }, limits);
  assert.equal(minimum.minutes, 5);
  assert.equal(move('shorter', minimum, limits), null);
  for (const action of ['shorter', 'next']) assert.equal(move(action, draft, { extended: false }), null);
});

test('earlier subtracts 15 minutes and handles midnight boundaries', () => {
  assert.equal(move('earlier', draft, limits).time, '14:45');
  assert.equal(move('earlier', draft, { extended: false }).time, '14:45');
  assert.equal(move('earlier', { ...draft, time: '00:10' }, limits), null);
  assert.equal(move('earlier', { ...draft, time: '23:50', minutes: 30 }, limits), null);
});

test('longer adds 10 minutes with 300 minute cap and midnight boundary', () => {
  assert.deepEqual(move('longer', draft, limits), { ...draft, minutes: 35 });
  assert.equal(move('longer', { ...draft, time: '23:30' }, limits).minutes, 30);
  assert.equal(move('longer', { ...draft, minutes: 300 }, limits), null);
  const longSession = { ...draft, minutes: 295 };
  assert.equal(move('longer', longSession, limits).minutes, 300);
  assert.equal(move('longer', { ...draft, time: '23:55' }, limits), null);
});

test('previous subtracts UTC day bounded at minDate', () => {
  assert.equal(move('previous', draft, limits).date, '2028-02-27');
  assert.equal(move('previous', { ...draft, date: '2028-02-01' }, limits), null);
  assert.equal(move('previous', draft, { ...limits, extended: false }), null);
});

test('longer and previous only work when extended is true', () => {
  const noExtended = { ...limits, extended: false };
  assert.equal(move('longer', draft, noExtended), null);
  assert.equal(move('previous', draft, noExtended), null);
});

test('round trip and boundary consistency', () => {
  const start = { ...draft, time: '12:00', minutes: 60 };
  const moved = move('later', start, limits);
  assert.equal(moved.time, '12:15');
  assert.equal(move('earlier', moved, limits).time, '12:00');
});
