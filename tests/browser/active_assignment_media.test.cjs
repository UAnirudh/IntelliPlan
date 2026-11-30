const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('static/js/ip-active.js', 'utf8');
const mediumStart = source.indexOf('  function currentStudyMedium()');
const mediumEnd = source.indexOf('\n  function stopScreen(', mediumStart);
const trackerStart = source.indexOf('  function startTracker()');
const trackerEnd = source.indexOf('\n  function startTrackerAllowed()', trackerStart);
const shareStart = source.indexOf('  async function shareCanvas()');
const shareEnd = source.indexOf('\n  var recorder =', shareStart);
assert.ok(mediumStart >= 0 && mediumEnd > mediumStart && trackerStart >= 0 && trackerEnd > trackerStart && shareEnd > shareStart);

function harness(plan) {
  const elements = Object.fromEntries(['ipaFocusPanel', 'ipaFocusToggle', 'ipaAssignmentMedia',
    'ipaCanvasTools', 'ipaCanvasLink', 'ipaScreenShare'].map(id => [id, { hidden: false }]));
  let row = null, requests = 0, stops = 0, shares = 0;
  const context = {
    IPA: { plan, running: true }, $: id => elements[id],
    linkedAssignment: () => row, canvasLink: () => 'https://canvas.example/courses/1/assignments/2',
    mediaAllowed: true, navigator: { mediaDevices: { getDisplayMedia() { shares++; } } }, sharedScreen: false,
    paintRecording() {}, stopTracker() { stops++; }, cameraPolicyGeneration: 0,
    api() { requests++; return Promise.resolve({ allowed: true }); },
  };
  vm.runInNewContext(source.slice(mediumStart, mediumEnd) + source.slice(trackerStart, trackerEnd) + source.slice(shareStart, shareEnd)
    + '\nthis.paint = paintCanvasTools; this.start = startTracker; this.share = shareCanvas;', context);
  return { elements, context, setRow(value) { row = value; }, requests: () => requests, stops: () => stops, shares: () => shares };
}

test('resumed assignment waits for its medium before offering camera or sharing', async () => {
  const h = harness({ task_id: 'canvas:2' });
  h.elements.ipaFocusToggle.checked = true;
  h.context.paint();
  h.context.start();
  await h.context.share();
  assert.equal(h.elements.ipaFocusPanel.hidden, true);
  assert.equal(h.elements.ipaScreenShare.hidden, true);
  assert.equal(h.elements.ipaFocusToggle.checked, false);
  assert.equal(h.stops(), 1);
  assert.equal(h.requests(), 0);
  assert.equal(h.shares(), 0);
  assert.match(h.elements.ipaAssignmentMedia.textContent, /timer works/);
  h.setRow({ study_medium: 'assessment' });
  h.context.paint();
  assert.equal(h.elements.ipaFocusPanel.hidden, true);
  assert.equal(h.elements.ipaScreenShare.hidden, true);
  h.setRow({ study_medium: 'paper' });
  h.context.paint();
  assert.equal(h.elements.ipaFocusPanel.hidden, false);
});

test('an ad-hoc session does not wait for assignment details', () => {
  const h = harness({ title: 'Focus session' });
  h.context.paint();
  assert.equal(h.elements.ipaFocusPanel.hidden, false);
});
