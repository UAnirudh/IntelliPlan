const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('static/js/ip-active.js', 'utf8');
const start = source.indexOf('  function sendHeartbeat(');
const end = source.indexOf('\n  // ── Finishing', start);
assert.ok(start >= 0 && end > start);

test('a heartbeat for an ended session stops the local timer', async () => {
  const calls = [];
  const context = {
    IPA: {session: {id: 7}, pausedTotal: 0, pauseCount: 0, running: true},
    elapsedSeconds: () => 10,
    api: () => Promise.reject(Object.assign(new Error('ended'), {status: 409})),
    stopTicking: () => calls.push('stop'), stopScreen: () => calls.push('screen'),
    stopTracker: () => calls.push('tracker'), setControls: mode => calls.push(mode),
    status: text => calls.push(text),
  };
  vm.runInNewContext(source.slice(start, end) + '\nthis.send = sendHeartbeat;', context);
  await context.send();
  assert.ok(calls.includes('stop'));
  assert.ok(calls.includes('none'));
  assert.ok(calls.some(x => /ended.*reload/i.test(x)));
});

test('an old response cannot stop a newer session', async () => {
  let reject;
  const calls = [];
  const context = {
    IPA: {session: {id: 7}, pausedTotal: 0, pauseCount: 0, running: true},
    elapsedSeconds: () => 10,
    api: () => new Promise((resolve, fail) => { reject = fail; }),
    stopTicking: () => calls.push('stop'), stopScreen() {}, stopTracker() {},
    setControls() {}, status() {},
  };
  vm.runInNewContext(source.slice(start, end) + '\nthis.send = sendHeartbeat;', context);
  const pending = context.send();
  context.IPA.session = {id: 8};
  reject(Object.assign(new Error('ended'), {status: 409}));
  await pending;
  assert.deepEqual(calls, []);
});
