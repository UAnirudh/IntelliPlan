const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('static/js/ip-active.js', 'utf8');
const start = source.indexOf('  function pauseStartFromSession(');
const end = source.indexOf('  function resume(session)', start);
assert.ok(start >= 0 && end > start);
function load(session, now, pausedTotal = 0) {
  class Clock extends Date { static now() { return now; } }
  const context = { Date: Clock, IPA: { pausedTotal, running: false, pausedAt: 0 } };
  vm.runInNewContext(source.slice(start, end) + '\nthis.start = pauseStartFromSession; this.total = pausedSeconds;', context);
  context.IPA.pausedAt = context.start(session, now);
  return { pausedAt: context.IPA.pausedAt, total: context.total() };
}
test('reload includes the current pause once', () => {
  const now = Date.parse('2026-11-29T12:05:00Z');
  const result = load({ state: 'paused', paused_at: '2026-11-29T12:00:00Z' }, now, 60);
  assert.equal(result.total, 360);
});
test('legacy or future timestamps begin tracking at reload', () => {
  const now = Date.parse('2026-11-29T12:05:00Z');
  assert.equal(load({ state: 'paused' }, now, 60).total, 60);
  assert.equal(load({ state: 'paused', paused_at: '2026-11-29T13:00:00Z' }, now, 60).total, 60);
  assert.equal(load({ state: 'running' }, now, 60).total, 60);
});
