// Exercise the real controller with permission-gated recording controls absent.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const elements = new Map();
const absent = new Set(['ipaRecordStatus', 'ipaLocalRecording', 'ipaRecordTab',
  'ipaDownloadClip', 'ipaDiscardClip', 'ipaScreenShare', 'ipaScreenVideo']);
function element(id) {
  if (absent.has(id)) return null;
  if (!elements.has(id)) elements.set(id, {
    hidden: false, disabled: false, checked: false, value: '', textContent: '',
    style: {}, dataset: {}, lastElementChild: {},
    addEventListener() {}, appendChild() {}, insertBefore() {}, removeAttribute() {},
    setAttribute() {}, getAttribute() { return null; }, querySelectorAll() { return []; },
  });
  return elements.get(id);
}
let onReady;
const document = {
  body: {dataset: {}}, getElementById: element,
  addEventListener(name, handler) { if (name === 'DOMContentLoaded') onReady = handler; },
  createElement: () => element('created'), createTextNode: () => ({}),
};
const calls = [];
function fetch(url) {
  calls.push(url);
  const payload = url === '/api/active/current'
    ? {session: null, focus_allowed: false, focus_reason: 'sign_in_required'}
    : url === '/api/active/next'
      ? {next: null, has_plan: false, all_done: false}
      : {overdue: [], today: [], upcoming: []};
  return Promise.resolve({ok: true, json: () => Promise.resolve(payload)});
}
const window = {clearInterval, clearTimeout, setInterval, setTimeout, addEventListener() {}};
vm.runInNewContext(fs.readFileSync('static/js/ip-active.js', 'utf8'), {
  document, window, navigator: {}, location: {search: '', origin: 'https://example.test'},
  fetch, URL, URLSearchParams, Date, Promise, console,
});
onReady();
setImmediate(() => {
  assert.ok(calls.includes('/api/active/next'), 'next session must still be fetched');
  assert.match(element('ipaEmptyMsg').textContent, /No schedule yet/);
  assert.equal(element('ipaFocusToggle').disabled, true);
  assert.equal(element('ipaAdhoc').hidden, false);
  element('ipaAdhocDuration').value = 'custom';
  element('ipaAdhocCustomMinutes').value = '37';
  window.IPActive.adhocUpdateLabel();
  assert.equal(element('ipaAdhocCustom').hidden, false);
  assert.equal(element('ipaAdhocCustomMinutes').disabled, false);
  assert.equal(element('ipaAdhocStart').textContent, 'Start 37-minute session');
  element('ipaAdhocDuration').value = '25';
  window.IPActive.adhocUpdateLabel();
  assert.equal(element('ipaAdhocCustom').hidden, true);
  assert.equal(element('ipaAdhocCustomMinutes').disabled, true);

});
