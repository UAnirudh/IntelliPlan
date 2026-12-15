'use strict';

function createTutorStyle() {
  const preferences = {
    simpler: 'Use plain words and short steps.',
    hint: 'Prefer one small hint at a time unless I ask for more.',
    practice: 'When appropriate, end with a similar practice question and wait for my attempt.',
  };
  const counts = new Map();
  let suggestion = '';
  let instruction = '';
  let dismissed = false;
  function record(guide) {
    if (dismissed || suggestion || instruction || !Object.hasOwn(preferences, guide)) return;
    const count = (counts.get(guide) || 0) + 1;
    counts.set(guide, count);
    if (count === 2) {
      suggestion = preferences[guide];
    }
  }
  function accept() {
    if (suggestion) {
      instruction = suggestion;
      suggestion = '';
    }
  }
  function dismiss() {
    counts.clear();
    instruction = '';
    suggestion = '';
    dismissed = true;
  }
  function reset() {
    dismiss();
    dismissed = false;
  }
  function snapshot() {
    return { suggestion, instruction };
  }
  return { record, accept, dismiss, reset, snapshot };
}

if (typeof module === 'object') module.exports = { createTutorStyle };
