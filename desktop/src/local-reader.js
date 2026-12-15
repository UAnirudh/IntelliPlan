'use strict';

function makeLocalReader(synth, Utterance, report) {
  let currentUtterance = null;

  function selectLocalVoice() {
    try {
      if (!Utterance) return null;
      const local = synth.getVoices().filter(voice => voice.localService === true);
      return local.find(voice => /^en(-|$)/i.test(voice.lang)) || local[0] || null;
    } catch {
      return null;
    }
  }

  function stop() {
    if (!currentUtterance) return;
    currentUtterance = null;
    try { synth.cancel(); } catch { report('error'); return; }
    report('idle');
  }

  function play(text) {
    stop();
    const voice = selectLocalVoice();
    if (!voice || typeof text !== 'string' || !text.trim() || text.length > 6000) {
      report('error');
      return;
    }
    try {
      const utterance = new Utterance(text);
      utterance.voice = voice;
      utterance.lang = voice.lang;
      utterance.rate = 0.96;
      currentUtterance = utterance;
      utterance.onstart = () => {
        if (currentUtterance === utterance) report('speaking');
      };
      const finish = status => {
        if (currentUtterance !== utterance) return;
        currentUtterance = null;
        report(status);
      };
      utterance.onend = () => finish('idle');
      utterance.onerror = () => finish('error');
      report('starting');
      synth.speak(utterance);
    } catch {
      currentUtterance = null;
      report('error');
    }
  }

  return { available: () => Boolean(selectLocalVoice()), play, stop };
}

function attachLocalReader(button, getReply, ready) {
  let active = false;
  const reader = makeLocalReader(window.speechSynthesis, window.SpeechSynthesisUtterance, status => {
    active = status === 'starting' || status === 'speaking';
    button.textContent = active ? 'Stop reading' : status === 'error' ? 'Retry audio' : 'Read aloud';
    button.dataset.playback = status;
    button.title = status === 'error' ? 'Playback failed. Check your installed voices.' : 'Uses a voice on this device';
  });
  function update() {
    const text = getReply();
    button.hidden = !text || text.length > 6000 || !reader.available();
    button.disabled = !active && !ready();
  }
  button.addEventListener('click', event => {
    if (!event.isTrusted || document.hidden || !document.hasFocus()) return;
    if (active) reader.stop();
    else if (ready() && !button.hidden && !button.disabled) reader.play(getReply());
  });
  window.speechSynthesis?.addEventListener('voiceschanged', update);
  window.addEventListener('blur', reader.stop);
  window.addEventListener('pagehide', reader.stop);
  document.addEventListener('visibilitychange', () => { if (document.hidden) reader.stop(); });
  update();
  return { update, stop: reader.stop };
}

if (typeof module === 'object') module.exports = { makeLocalReader };
