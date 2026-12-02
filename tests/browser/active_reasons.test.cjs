const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('static/js/ip-active.js', 'utf8');
const start = source.indexOf('  function currentReasons(block, now) {');
const end = source.indexOf('\n  function renderPlan(', start);
assert.ok(start >= 0 && end > start);
const context = {};
vm.runInNewContext(source.slice(start, end) + '\nthis.currentReasons = currentReasons;', context);
const now = new Date(2026, 11, 1, 12);
const reasons = block => Array.from(context.currentReasons(block, now));

test('an old planned block does not claim its expired deadline is today', () => {
  assert.deepEqual(reasons({date: '2026-10-27', due_date: '2026-10-27', reasons: [
    'Due today — this is the last chance to work on it.', 'Sized from your history.']}),
  ['Sized from your history.']);
});

test('relative due claims remain only when they match the current local date', () => {
  assert.deepEqual(reasons({due_date: '2026-12-01', reasons: ['Due today.', 'Due tomorrow.']}), ['Due today.']);
  assert.deepEqual(reasons({due_date: '2026-12-02', reasons: ['Due tomorrow.', 'Due in 2 days.']}), ['Due tomorrow.']);
  assert.deepEqual(reasons({due_date: '2026-11-29', reasons: ['Overdue by 2 days', 'Overdue by 1 day']}), ['Overdue by 2 days']);
});

test('invalid or missing dates do not substantiate a relative deadline', () => {
  assert.deepEqual(reasons({due_date: '2026-02-30', reasons: ['Due today.', 'High priority.']}), ['High priority.']);
  assert.deepEqual(reasons({reasons: ['Due in 3 days.', 'High priority.']}), ['High priority.']);
});

test('a past scheduled sitting cannot promise a future completion buffer', () => {
  const why = "Finishes 2 days before it's due.";
  assert.deepEqual(reasons({date: '2026-11-30', due_date: '2026-12-02', reasons: [why]}), []);
  assert.deepEqual(reasons({date: '2026-12-02', due_date: '2026-12-04', reasons: [why]}), [why]);
  assert.deepEqual(reasons({date: '2026-12-02', due_date: '2026-12-06', reasons: [why]}), []);
});
