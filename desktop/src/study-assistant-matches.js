'use strict';

function validDay(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

function canvasDeadlineChoices(candidates) {
  if (!Array.isArray(candidates) || candidates.length < 2) {
    return [];
  }

  const validCandidates = candidates.filter(candidate => {
    if (!candidate || typeof candidate !== 'object') return false;
    if (typeof candidate.selection !== 'string' || candidate.selection.trim() === '') return false;
    if (typeof candidate.dueDate !== 'string') return false;
    return validDay(candidate.dueDate);
  });

  if (validCandidates.length !== candidates.length) {
    return [];
  }

  const selections = new Set();
  const dates = new Set();
  for (const candidate of validCandidates) {
    if (selections.has(candidate.selection) || dates.has(candidate.dueDate)) return [];
    selections.add(candidate.selection);
    dates.add(candidate.dueDate);
  }

  const format = new Intl.DateTimeFormat(undefined, {
    weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  });
  return validCandidates.sort((a, b) => a.dueDate.localeCompare(b.dueDate)).map(candidate => ({
    selection: candidate.selection,
    label: 'Due ' + format.format(new Date(candidate.dueDate)) + ' UTC',
  }));
}

const normalizeCanvasText = s => typeof s === 'string' ? s.normalize('NFKC').trim().toUpperCase().replace(/\s+/g, ' ') : '';

function canvasCourseChoices(matches, today) {
  if (!Array.isArray(matches) || !validDay(today)) return [];

  const candidates = matches.filter(item => {
    return (
      item &&
      typeof item.title === 'string' &&
      item.title.trim() !== '' &&
      typeof item.selection === 'string' &&
      item.selection.trim() !== '' &&
      validDay(item.dueDate) &&
      item.dueDate >= today
    );
  });

  const titleCounts = new Map();
  const selectionCounts = new Map();

  for (const item of candidates) {
    const normTitle = normalizeCanvasText(item.title) + '|' + item.dueDate;
    titleCounts.set(normTitle, (titleCounts.get(normTitle) || 0) + 1);
    selectionCounts.set(item.selection, (selectionCounts.get(item.selection) || 0) + 1);
  }

  const finalCandidates = candidates.filter(item => {
    const normTitle = normalizeCanvasText(item.title) + '|' + item.dueDate;
    return titleCounts.get(normTitle) === 1 && selectionCounts.get(item.selection) === 1;
  });

  const format = new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });

  return finalCandidates
    .sort((a, b) => {
      const dateComp = a.dueDate.localeCompare(b.dueDate);
      if (dateComp !== 0) return dateComp;
      return a.title.localeCompare(b.title);
    })
    .slice(0, 3)
    .map(item => ({
      selection: item.selection,
      title: item.title,
      due: 'Due ' + format.format(new Date(item.dueDate)) + ' UTC',
    }));
}

function groupCanvasAssignments(assignments, sessionView, today) {
  const normalize = normalizeCanvasText;

  const course = normalize(sessionView?.course);
  const matches = [];
  const others = [];

  for (const item of assignments) {
    if (course && normalize(item.course) === course) {
      matches.push(item);
    } else {
      others.push(item);
    }
  }

  const title = normalize(sessionView?.title);
  if (!title || !['next', 'running', 'paused'].includes(sessionView.kind) || sessionView.error || sessionView.signIn) {
    return { matches, others, match: null, part: '', byDate: false, choices: [] };
  }

  let candidates = matches.filter(item => normalize(item.title) === title);
  let part = '';
  const split = title.match(/^(.+) \(PART ([1-9]\d{0,3}) OF ([1-9]\d{0,3})\)$/);

  if (!candidates.length && split && Number(split[2]) <= Number(split[3]) && Number(split[3]) >= 2) {
    candidates = matches.filter(item => normalize(item.title) === split[1]);
    part = 'Part ' + split[2] + ' of ' + split[3];
  }

  let match = candidates.length === 1 ? candidates[0] : null;

  if (candidates.length > 1 && validDay(sessionView.dueDate) && candidates.every(item => validDay(item.dueDate))) {
    const filtered = candidates.filter(item => item.dueDate === sessionView.dueDate);
    // Canvas lists UTC dates. Don't choose between adjacent dates across a time-zone boundary.
    if (filtered.length === 1 && candidates.every(item => item === filtered[0] ||
        Math.abs(Date.parse(item.dueDate) - Date.parse(sessionView.dueDate)) > 86_400_000)) {
      match = filtered[0];
    }
  }

  const ranked = new Set(candidates);
  const score = item => item === match ? 2 : Number(ranked.has(item));
  matches.sort((a, b) => score(b) - score(a));
  const choices = match ? [] : canvasDeadlineChoices(candidates);
  const courseChoices = !candidates.length && sessionView.kind === 'running'
    ? canvasCourseChoices(matches, today) : [];
  return { matches, others, courseChoices, match, part: match ? part : '', byDate: Boolean(match && candidates.length > 1), choices };
}

if (typeof module === 'object') module.exports = { groupCanvasAssignments, canvasCourseChoices };
