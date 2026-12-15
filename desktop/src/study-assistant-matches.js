'use strict';

function validDay(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

function groupCanvasAssignments(assignments, sessionView) {
  const normalize = s => typeof s === 'string' ? s.normalize('NFKC').trim().toUpperCase().replace(/\s+/g, ' ') : '';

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
    return { matches, others, match: null, part: '', byDate: false };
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
  return { matches, others, match, part: match ? part : '', byDate: Boolean(match && candidates.length > 1) };
}

if (typeof module === 'object') module.exports = { groupCanvasAssignments };
