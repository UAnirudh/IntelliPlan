'use strict';

function studyMoveShortcut(action, draft, limits) {
  const newDraft = { ...draft };

  // Validate time format HH:MM
  if (!/^([01]\d|2[0-3]):([0-5]\d)$/.test(newDraft.time)) {
    return null;
  }

  // Validate minutes
  if (!Number.isInteger(newDraft.minutes) || newDraft.minutes < 5 || newDraft.minutes > 300) {
    return null;
  }

  // Validate date if extended mode
  if (limits.extended) {
    const date = new Date(newDraft.date);
    const minDate = new Date(limits.minDate);
    const maxDate = new Date(limits.maxDate);

    if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== newDraft.date ||
        !(date >= minDate && date <= maxDate)) {
      return null;
    }
  }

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

if (typeof module === 'object') module.exports = { studyMoveShortcut };
