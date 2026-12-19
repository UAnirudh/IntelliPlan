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

function moveNumberWords(s) {
  const ones = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
  const tens = ['', '', 'twenty', 'thirty', 'forty', 'fifty'];

  return s.replace(/\b(twenty|thirty|forty|fifty)(?:[ -](one|two|three|four|five|six|seven|eight|nine))?\b/g, (match, ten, unit) => {
    const tenIdx = tens.indexOf(ten);
    const unitIdx = unit ? ones.indexOf(unit) : 0;
    return (tenIdx * 10 + unitIdx).toString();
  }).replace(/\b[a-z]+\b/g, (match) => {
    const idx = ones.indexOf(match);
    return idx !== -1 ? idx.toString() : match;
  });
}

function spokenClock(s) {
  const replacements = [
    {
      // "half past 5 pm" -> "5:30 pm"
      regex: /\bhalf past (1[0-2]|[1-9])\s*(am|pm)\b/g,
      replace: (match, hour, period) => `${hour}:30 ${period}`
    },
    {
      // "a quarter past 5 am" or "quarter past 5 am" -> "5:15 am"
      regex: /\b(?:a\s+)?quarter past (1[0-2]|[1-9])\s*(am|pm)\b/g,
      replace: (match, hour, period) => `${hour}:15 ${period}`
    },
    {
      // "quarter to 1 pm" -> "12:45 pm"
      regex: /\b(?:a )?quarter to (1[0-2]|[1-9])\s*(am|pm)\b/g,
      replace: (match, hour, period) => {
        const h = Number(hour);
        if (h === 1) return "12:45 " + period;
        if (h === 12) return "11:45 " + (period === "pm" ? "am" : "pm");
        return `${h - 1}:45 ${period}`;
      }
    },
    {
      // "5 30 pm" -> "5:30 pm"
      regex: /\b(1[0-2]|[1-9])\s(\d{2})\s(am|pm)\b/g,
      replace: (match, h, m, period) => `${h}:${m} ${period}`
    }
  ];

  let result = s;

  replacements.forEach(item => {
    result = result.replace(item.regex, item.replace);
  });

  return result;
}

function normalizeMovePhrase(text) {
  let s = text.trim().toLowerCase().replace(/\s+/g, ' ').replace(/\.$/, '');

  s = s.replace(/^please /, '').replace(/^move (?:it|this session) (?:to )?/, '');

  s = s.replace(/([ap])\.m\.?/g, '$1m')
        .replace(/\bnoon\b/g, '12 pm')
        .replace(/\bhalf an hour\b/g, '30 min')
        .replace(/\ba quarter of an hour\b/g, '15 min')
        .replace(/\ban hour\b/g, '1 hour');

  s = spokenClock(moveNumberWords(s));

  s = s.replace(/\b([1-5]) hours?(?: (?:and )?([0-5]?\d) minutes?)?\b/g, (match, p1, p2) => {
    const hours = parseInt(p1, 10);
    const mins = p2 ? parseInt(p2, 10) : 0;
    return (hours * 60 + mins) + ' min';
  });

  s = s.replace(/^shorten (?:it|this session) by (.+)$/, '$1 shorter');
  s = s.replace(/^extend (?:it|this session) by (.+)$/, '$1 longer');
  s = s.replace(/^make (?:it|this session) (.+) long$/, 'for $1');

  return s;
}

function parseStudyMove(text, draft, limits) {
  if (typeof text !== 'string' || !validStudyMoveDraft(draft, limits)) return null;
  let { date, minutes } = draft;
  const [h, m] = draft.time.split(':').map(Number);
  let start = h * 60 + m;
  const clean = normalizeMovePhrase(text);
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
    const dayMap = { monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6, sunday: 0 };
    const relativeMatch = remaining.match(/^(next|previous)\s+(day|week|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i);
    if (relativeMatch) {
      if (!limits.extended) return null;
      const [fullMatch, modifier, unit] = relativeMatch;
      const targetDate = new Date(draft.date);
      let daysToAdd = 0;

      if (unit === 'day') daysToAdd = modifier === 'next' ? 1 : -1;
      else if (unit === 'week') daysToAdd = modifier === 'next' ? 7 : -7;
      else {
        const targetDay = dayMap[unit];
        const currentDay = targetDate.getUTCDay();
        daysToAdd = (targetDay - currentDay + 7) % 7;
        if (modifier === 'previous') daysToAdd -= 7;
        else if (!daysToAdd) daysToAdd = 7;
      }

      targetDate.setUTCDate(targetDate.getUTCDate() + daysToAdd);
      if (targetDate < new Date(limits.minDate) || targetDate > new Date(limits.maxDate)) return null;

      date = targetDate.toISOString().split('T')[0];
      remaining = remaining.slice(fullMatch.length).replace(/^,\s+(?=at )/, '').trim();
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
