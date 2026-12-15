'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeLocalReader } = require('../src/local-reader');

const remote = { lang: 'en-US', localService: false };
const local = { lang: 'en-US', localService: true };
function fixture(voices = [remote, local]) {
  const spoken = [];
  const reports = [];
  let cancels = 0;
  const synth = {
    getVoices: () => voices,
    speak: u => spoken.push(u),
    cancel() { cancels++; spoken.at(-1).onerror(); },
  };
  class Utterance { constructor(text) { this.text = text; } }
  return { reader: makeLocalReader(synth, Utterance, status => reports.push(status)),
    spoken, reports, cancels: () => cancels };
}

test('no remote voice, missing service, empty or oversized speech', () => {
  for (const voices of [[], [remote], [{ lang: 'en' }], null]) {
    const { reader, spoken } = fixture(voices);
    assert.equal(reader.available(), false);
    reader.play('Synthetic explanation');
    assert.equal(spoken.length, 0);
  }
  const { reader, spoken } = fixture();
  reader.play(' ');
  reader.play('a'.repeat(6001));
  assert.equal(spoken.length, 0);
});

test('read aloud chooses local voice and ignores late callbacks on stop', () => {
  const { reader, reports, spoken, cancels } = fixture();
  assert.equal(reader.available(), true);
  reader.play('Synthetic explanation');
  assert.equal(spoken[0].voice, local);
  assert.equal(spoken[0].text, 'Synthetic explanation');
  spoken[0].onstart();
  reader.stop();
  reader.stop();
  spoken[0].onend();
  assert.equal(cancels(), 1);
  assert.deepEqual(reports, ['starting', 'speaking', 'idle']);
});

test('old callbacks cannot interrupt a new reply', () => {
  const { reader, spoken, reports } = fixture();
  reader.play('First');
  reader.play('Second');
  spoken[1].onstart();
  spoken[0].onerror();
  spoken[0].onend();
  assert.equal(reports.at(-1), 'speaking');
  spoken[1].onend();
  assert.equal(reports.at(-1), 'idle');
});

test('read aloud requires readiness and stops on blur, pagehide or hidden document', () => {
  const handlers = {};
  const addEventListener = (name, handler) => { handlers[name] = handler; };
  const document = { hidden: false, hasFocus: () => true, addEventListener };
  const button = { dataset: {}, addEventListener };
  let voices = [];
  let ready = false;
  let starts = 0;
  let stops = 0;
  const speechSynthesis = {
    getVoices: () => voices, addEventListener,
    speak() { starts++; }, cancel() { stops++; },
  };
  const context = { document, window: { speechSynthesis, SpeechSynthesisUtterance: class {}, addEventListener } };
  const code = require('node:fs').readFileSync(require.resolve('../src/local-reader'), 'utf8');
  require('node:vm').runInNewContext(code, context);
  const reader = context.attachLocalReader(button, () => 'Example', () => ready);
  assert.equal(button.hidden, true);
  voices = [local];
  handlers.voiceschanged();
  assert.equal(button.hidden, false);
  handlers.click({ isTrusted: true });
  assert.equal(starts, 0);
  ready = true;
  reader.update();
  for (const event of ['blur', 'pagehide', 'visibilitychange']) {
    handlers.click({ isTrusted: true });
    assert.equal(button.dataset.playback, 'starting');
    document.hidden = event === 'visibilitychange';
    handlers[event]();
    assert.equal(button.dataset.playback, 'idle');
  }
  handlers.click({ isTrusted: true });
  assert.equal(starts, 3);
  assert.equal(stops, 3);
});
