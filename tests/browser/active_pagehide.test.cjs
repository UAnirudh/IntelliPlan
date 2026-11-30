const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('static/js/ip-active.js', 'utf8');
const start = source.indexOf('  function saveOnPageHide() {');
const end = source.indexOf('  function sendHeartbeat(', start);
assert.ok(start >= 0 && end > start);

function setup({ running = true, saving = false, beacon = true } = {}) {
  const requests = [], controls = [], statuses = [];
  const elements = { ipaFocusToggle: { checked: false }, ipaFocusNote: { textContent: '' } };
  const state = { session: { id: 7 }, running, saving, pausedTotal: 12, pauseCount: 2, accrued: 20, pausedAt: 1000 };
  const context = {
    IPA: state, Date: class extends Date { static now() { return 5000; } },
    Blob: class { constructor(parts, options) { this.body = parts.join(''); this.type = options.type; } },
    navigator: { sendBeacon(url, blob) { requests.push({ kind: 'beacon', url, body: JSON.parse(blob.body) }); return beacon; } },
    fetch(url, options) { requests.push({ kind: 'fetch', url, body: JSON.parse(options.body), keepalive: options.keepalive }); return Promise.resolve(); },
    $: id => elements[id], elapsedSeconds: () => state.running ? 25 : state.accrued,
    stopScreen() {}, stopTracker() {}, stopTicking() { state.running = false; },
    setControls: value => controls.push(value), status: value => statuses.push(value),
  };
  vm.runInNewContext(source.slice(start, end) + '\nthis.save = saveOnPageHide;', context);
  return { state, requests, controls, statuses, save: context.save };
}

test('leaving a running session sends an ordered pause and leaves the tab paused', () => {
  const app = setup(); app.save();
  assert.equal(app.state.running, false);
  assert.equal(app.state.pausedAt, 5000);
  assert.deepEqual(app.controls, ['paused']);
  assert.deepEqual(app.requests[0].body, { active_seconds: 25, paused_seconds: 12, pause_count: 3, state: 'paused' });
});

test('leaving an already paused session retries the same pause', () => {
  const app = setup({ running: false }); app.save();
  assert.deepEqual(app.requests[0].body, { active_seconds: 20, paused_seconds: 12, pause_count: 2, state: 'paused' });
  assert.equal(app.state.pausedAt, 1000);
});

test('rejected beacon falls back to a keepalive fetch', () => {
  const app = setup({ beacon: false }); app.save();
  assert.equal(app.requests[1].kind, 'fetch');
  assert.equal(app.requests[1].keepalive, true);
  assert.deepEqual(app.requests[1].body, app.requests[0].body);
});

test('finishing sessions do not start a competing pause save', () => {
  const app = setup({ saving: true }); app.save();
  assert.equal(app.requests.length, 0);
});
