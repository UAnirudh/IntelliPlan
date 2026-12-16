'use strict';

function voiceDraft(draft, transcript, limit = 4000) {
  if (typeof draft !== 'string' || typeof transcript !== 'string') {
    return { text: '', over: 0, empty: true };
  }

  const normalizedDraft = draft.replace(/\r\n/g, '\n');
  const normalizedTranscript = transcript.replace(/\r\n/g, '\n');

  const combined = [normalizedDraft.trim(), normalizedTranscript.trim()].filter(Boolean).join('\n');
  return { text: combined, over: Math.max(0, combined.length - limit), empty: !normalizedTranscript.trim() };
}

if (typeof module === 'object') module.exports = { voiceDraft };
