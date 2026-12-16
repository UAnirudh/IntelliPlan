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
