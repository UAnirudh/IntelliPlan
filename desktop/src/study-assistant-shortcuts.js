'use strict';

function validStudyMoveDraft(newDraft, limits) {
  if (!newDraft || !limits || typeof newDraft.time !== 'string') return false;
  // Validate time format HH:MM
  if (!/^([01]\d|2[0-3]):([0-5]\d)$/.test(newDraft.time)) {
    return false;
  }

  // Validate minutes
  if (!Number.isInteger(newDraft.minutes) || newDraft.minutes < 5 || newDraft.minutes > 300) {
    return false;
  }

  // Validate date if extended mode
  if (limits.extended) {
    const date = new Date(newDraft.date);
    const minDate = new Date(limits.minDate);
    const maxDate = new Date(limits.maxDate);

    if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== newDraft.date ||
        !(date >= minDate && date <= maxDate)) {
      return false;
    }
  }

  return true;
}

function studyMoveShortcut(action, draft, limits) {
  if (!validStudyMoveDraft(draft, limits)) return null;
  const newDraft = { ...draft };
  switch (action) {
    case 'later':
    case 'earlier': {
      const [hours, minutes] = newDraft.time.split(':').map(Number);
      const totalMinutes = hours * 60 + minutes + (action === 'later' ? 15 : -15);
      if (totalMinutes < 0 || totalMinutes + newDraft.minutes > 1440) return null;
      newDraft.time = `${String(Math.floor(totalMinutes / 60)).padStart(2, '0')}:${String(totalMinutes % 60).padStart(2, '0')}`;
      break;
    }

    case 'shorter':
      if (!limits.extended || newDraft.minutes <= 5) return null;
      newDraft.minutes = Math.max(5, newDraft.minutes - 10);
      break;

    case 'longer': {
      if (!limits.extended) return null;
      const [h, m] = newDraft.time.split(':').map(Number);
      const currentTotal = h * 60 + m;
      const minutesToMidnight = 1440 - currentTotal;
      const increase = Math.min(10, 300 - newDraft.minutes, minutesToMidnight - newDraft.minutes);

      if (increase <= 0) return null;

      newDraft.minutes += increase;
      break;
    }

    case 'next':
    case 'previous': {
      if (!limits.extended || !newDraft.date) return null;
      const targetDate = new Date(newDraft.date);
      targetDate.setUTCDate(targetDate.getUTCDate() + (action === 'next' ? 1 : -1));
      if (targetDate < new Date(limits.minDate) || targetDate > new Date(limits.maxDate)) return null;
      newDraft.date = targetDate.toISOString().split('T')[0];
      break;
    }

    default:
      return null;
  }

  return newDraft;
}

function parseStudyMove(text, draft, limits) {
  if (typeof text !== 'string' || !validStudyMoveDraft(draft, limits)) return null;
  let { date, minutes } = draft;
  const [h, m] = draft.time.split(':').map(Number);
  let start = h * 60 + m;
  const clean = text.trim().replace(/\.$/, '');
  if (!clean) return null;

  const offsetMatch = clean.match(/^([1-9]\d{0,2})\s*(?:mins?|minutes?)\s+(later|earlier|shorter|longer)$/i);
  if (offsetMatch) {
    const val = parseInt(offsetMatch[1]);
    const type = offsetMatch[2].toLowerCase();
    if (!limits.extended && (type === 'longer' || type === 'shorter')) return null;
    if (type === 'later') start += val;
    else if (type === 'earlier') start -= val;
    else if (type === 'shorter') minutes -= val;
    else if (type === 'longer') minutes += val;
  } else {
    let remaining = clean;
    const durationMatch = remaining.match(/(?:^|\s+)for\s+(\d{1,3})\s*(?:mins?|minutes?)$/i);
    if (durationMatch) {
      if (!limits.extended) return null;
      minutes = parseInt(durationMatch[1]);
      remaining = remaining.replace(durationMatch[0], '').trim();
    }
    if (/^next day\b/i.test(remaining)) {
      const next = studyMoveShortcut('next', draft, limits);
      if (!next) return null;
      date = next.date;
      remaining = remaining.replace(/next day/i, '').trim();
    }
    if (remaining) {
      const timeMatch = remaining.match(/^(?:at\s+)?(\d{1,2})(?::([0-5]\d))?\s*(am|pm)?$/i);
      if (!timeMatch) return null;
      const [, hh, mm, period] = timeMatch;
      let hour = parseInt(hh), min = mm ? parseInt(mm) : 0;
      if (period) {
        if (hour > 12 || hour < 1) return null;
        if (period.toLowerCase() === 'pm' && hour < 12) hour += 12;
        if (period.toLowerCase() === 'am' && hour === 12) hour = 0;
      } else {
        if (hour > 23 || !mm) return null;
      }
      start = hour * 60 + min;
    }
  }

  if (minutes < 5 || minutes > 300) return null;
  if (start < 0 || start + minutes > 1440) return null;
  const time = [Math.floor(start / 60), start % 60].map(n => String(n).padStart(2, '0')).join(':');
  return { date, time, minutes };
}

if (typeof module === 'object') module.exports = { studyMoveShortcut, parseStudyMove };
