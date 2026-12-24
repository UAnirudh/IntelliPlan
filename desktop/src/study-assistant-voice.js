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

function studyCommand(value) {
  if (typeof value !== 'string' || value.length > 100 || /[\r\n]/.test(value)) return null;
  const text = value.trim().toLowerCase().replace(/[ \t]+/g, ' ')
    .replace(/^plani,? /, '').replace(/^please,? /, '').replace(/[.!]$/, '').replace(/,? please$/, '');
  if (/^(?:show|open) (?:my |the )?(?:agenda|schedule)$/.test(text)) return 'agenda';
  const match = /^(start|pause|resume) (?:studying|(?:my |the |a )?(?:study |focus )?session)$/.exec(text);
  if (match) return match[1];
  return /^start (?:my |the )?next (?:study |focus )?session$/.test(text) ? 'start' : null;
}

if (typeof module === 'object') module.exports = { voiceDraft, studyCommand };
