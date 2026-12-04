const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('static/js/ip-active.js', 'utf8');
const resumeStart = source.indexOf('  function resume(session) {');
const resumeEnd = source.indexOf('\n  function start() {', resumeStart);
assert.ok(resumeStart >= 0 && resumeEnd > resumeStart);

function harness(permission = { allowed: true, reason: null }) {
  const requests = [];
  const elements = {
    ipaFocusToggle: { checked: true },
    ipaFocusNote: { textContent: '' },
  };
  let ticking = 0, trackers = 0, pauses = 0;
  const context = {
    IPA: { session: null, running: true, plan: null },
    planContext: { study_medium: 'paper', date: '2026-12-04' },
    $: id => elements[id],
    renderPlan() {},
    pauseStartFromSession: () => 0,
    startPausedHeartbeat() { pauses++; },
    beginTicking() { ticking++; },
    startTracker() { trackers++; },
    setControls() {},
    status() {},
    paintClock() {},
    denyCameraCheckIn() {},
    api(url) { requests.push(url); return Promise.resolve(permission); },
  };
  vm.runInNewContext(source.slice(resumeStart, resumeEnd) + '\nthis.resume = resume;', context);
  return {
    context, elements, requests,
    ticking: () => ticking, trackers: () => trackers, pauses: () => pauses,
  };
}

test('a paused session with the camera switch on asks for permission before the timer runs', async () => {
  const h = harness();
  h.context.resume({ id: 7, state: 'paused', active_seconds: 300, paused_seconds: 60, pause_count: 1 });
  assert.equal(h.context.IPA.session.id, 7);
  assert.equal(h.context.IPA.running, false, 'a paused session must not tick');
  assert.equal(h.elements.ipaFocusToggle.checked, true);
  assert.deepEqual(h.requests, ['/api/active/focus-permission'],
    'the permission check is requested up front, not after the timer starts');
  assert.equal(h.ticking(), 0);
  assert.equal(h.trackers(), 0);
  assert.equal(h.pauses(), 1);
  assert.equal(h.elements.ipaFocusNote.textContent, '', 'the note waits for the permission answer');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(h.requests, ['/api/active/focus-permission']);
  assert.equal(h.trackers(), 0, 'capture waits for the timer to run');
  assert.equal(h.ticking(), 0);
  assert.match(h.elements.ipaFocusNote.textContent, /approved/i);
});

test('a paused session with the camera switch off never asks for permission', async () => {
  const h = harness();
  h.elements.ipaFocusToggle.checked = false;
  h.context.resume({ id: 8, state: 'paused', active_seconds: 0, paused_seconds: 0, pause_count: 0 });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(h.requests, []);
  assert.equal(h.trackers(), 0);
  assert.equal(h.ticking(), 0);
});
