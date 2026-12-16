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
      const [hours, minutes] = newDraft.time.split(':').map(Number);
      const totalMinutes = hours * 60 + minutes + 15;
      if (totalMinutes + newDraft.minutes > 24 * 60) return null; // Beyond midnight
      newDraft.time = `${String(Math.floor(totalMinutes / 60)).padStart(2, '0')}:${String(totalMinutes % 60).padStart(2, '0')}`;
      break;

    case 'shorter':
      if (!limits.extended || newDraft.minutes <= 5) return null;
      newDraft.minutes = Math.max(5, newDraft.minutes - 10);
      break;

    case 'next':
      if (!limits.extended) return null;
      if (!newDraft.date) return null;
      const nextDate = new Date(newDraft.date);
      nextDate.setUTCDate(nextDate.getUTCDate() + 1);
      if (nextDate > new Date(limits.maxDate)) return null;
      newDraft.date = nextDate.toISOString().split('T')[0];
      break;

    default:
      return null;
  }

  return newDraft;
}

if (typeof module === 'object') module.exports = { studyMoveShortcut };
