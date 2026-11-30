const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('static/js/ip-active.js', 'utf8');
const pausedStart = source.indexOf('  function startPausedHeartbeat() {');
const pausedEnd = source.indexOf('  function togglePause()', pausedStart);
const sendStart = source.indexOf('  function sendHeartbeat(');
const sendEnd = source.indexOf('\n  function ', sendStart + 3);
assert.ok(pausedStart >= 0 && pausedEnd > pausedStart && sendStart >= 0 && sendEnd > sendStart);

test('paused heartbeat retries without advancing time or resending camera data', async () => {
  let callback, interval;
  const sent = [], cleared = [];
  const state = { session: { id: 7 }, running: false, saving: false, heartbeat: 4,
    accrued: 90, pausedTotal: 20, pauseCount: 2,
    tracker: { snapshot() { throw new Error('must not resend focus data'); } } };
  const context = {
    IPA: state, PAUSED_HEARTBEAT_MS: 60000,
    window: { clearInterval(id) { cleared.push(id); }, setInterval(fn, ms) { callback = fn; interval = ms; return 5; } },
    elapsedSeconds: () => state.accrued,
    api: (url, options) => { sent.push({url, body: JSON.parse(options.body)}); return Promise.resolve({}); },
    stopTicking() {}, stopScreen() {}, stopTracker() {}, setControls() {}, status() {},
  };
  vm.runInNewContext(source.slice(pausedStart, pausedEnd) + source.slice(sendStart, sendEnd) + '\nthis.start = startPausedHeartbeat;', context);
  context.start();
  assert.deepEqual(cleared, [4]);
  assert.equal(interval, 60000);
  callback();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].body, { active_seconds: 90, paused_seconds: 20, pause_count: 2, state: 'paused' });
  state.running = true; callback();
  state.running = false; state.saving = true; callback();
  assert.equal(sent.length, 1);
});

test('restoring a paused page restarts its retry timer', () => {
  const begin = source.indexOf("    window.addEventListener('pagehide', saveOnPageHide);");
  const end = source.indexOf('\n    var params = new URLSearchParams', begin);
  assert.ok(begin >= 0 && end > begin);
  const listeners = {}, state = { session: { id: 7 }, running: false, saving: false };
  let calls = 0;
  const context = { IPA: state, saveOnPageHide() {}, startPausedHeartbeat() { calls++; },
    window: { addEventListener(name, fn) { listeners[name] = fn; } } };
  vm.runInNewContext(source.slice(begin, end), context);
  listeners.pageshow({ persisted: false });
  listeners.pageshow({ persisted: true });
  state.running = true; listeners.pageshow({ persisted: true });
  assert.equal(calls, 1);
});
