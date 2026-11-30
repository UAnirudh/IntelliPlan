const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('static/js/ip-active.js', 'utf8');
const start = source.indexOf('  function togglePause() {');
const end = source.indexOf('  function saveOnPageHide()', start);
assert.ok(start >= 0 && end > start);

test('a backwards clock jump cannot subtract previously recorded paused time', () => {
  const state = { session: { id: 1 }, saving: false, running: false,
    pausedAt: 5000, pausedTotal: 120 };
  const context = {
    IPA: state, Date: class extends Date { static now() { return 1000; } },
    $: () => ({ checked: false }), beginTicking() { state.running = true; },
    startTracker() {}, setControls() {}, status() {}, sendHeartbeat() {},
  };
  vm.runInNewContext(source.slice(start, end) + '\nthis.toggle = togglePause;', context);
  context.toggle();
  assert.equal(state.pausedTotal, 120);
  assert.equal(state.running, true);
});
