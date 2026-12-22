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

function canvasUnits(title) {
  const text = normalizeCanvasText(title);
  const regex = /(?<![\p{L}\p{N}_])(CHAPTER|CH\.?|UNIT|MODULE|LESSON|SECTION|LAB)\s*#?\s*(\d+(?:\.\d+)*)(?![\p{L}\p{N}_]|\.\d)/gu;
  const results = {};
  for (const match of text.matchAll(regex)) {
    const [token, keyword, id] = match;
    const tail = text.slice(match.index + token.length);
    // A range or list is not a single assignment identifier.
    if (!/^\d{1,3}(?:\.\d{1,3})?$/.test(id) ||
        /^\s*(?:[-–—&,+/]|AND|OR|TO|THROUGH)\s*#?\d/.test(tail)) return null;
    const key = keyword.startsWith('CH') ? 'CHAPTER' : keyword;
    const cleanId = id.split('.').map(Number).join('.');
    if (key in results && results[key] !== cleanId) return null;
    results[key] = cleanId;
  }
  return results;
}

function compareCanvasUnits(sessionUnits, itemUnits) {
  if (!sessionUnits || !itemUnits) {
    return { conflict: false, count: 0, label: '' };
  }

  const sharedKeys = Object.keys(sessionUnits).filter(key =>
    Object.prototype.hasOwnProperty.call(itemUnits, key)
  );

  if (sharedKeys.length === 0) {
    return { conflict: false, count: 0, label: '' };
  }

  for (const key of sharedKeys) {
    const val1 = sessionUnits[key];
    const val2 = itemUnits[key];

    if (val1 !== val2) {
      return { conflict: true, count: 0, label: '' };
    }
  }

  const firstKey = sharedKeys[0];
  const label = firstKey[0] + firstKey.slice(1).toLowerCase() + ' ' + sessionUnits[firstKey];
  return { conflict: false, count: sharedKeys.length, label };
}

function rankCanvasTopics(items, session) {
  const STOPWORDS = new Set([
    'LAB', 'REVIEW', 'PRACTICE', 'STUDY', 'MIDTERM', 'EXAM', 'QUIZ', 'PREPARE',
    'ASSIGNMENT', 'LESSON', 'CHAPTER', 'WORKSHEET', 'NOTES', 'PROJECT',
    'PROBLEM', 'PROBLEMS', 'HOMEWORK', 'TEST', 'UNIT', 'PART', 'MODULE',
    'FINAL', 'FOR', 'AND', 'WITH', 'CLASS', 'COURSE', 'READING', 'WRITE',
    'TASK', 'EXERCISES', 'INTRODUCTION', 'THE', 'FROM', 'THIS', 'THAT', 'COMPLETE',
    'FINISH', 'QUESTIONS', 'QUESTION', 'EXERCISE', 'SECTION', 'ACTIVITY', 'SESSION', 'PREPARATION'
  ]);

  const getWords = (str) => {
    if (!str) return new Set();
    return new Set((normalizeCanvasText(str).match(/[\p{L}\p{M}]+/gu) || []).filter(w =>
      [...w].length >= 3 && !STOPWORDS.has(w)
    ));
  };

  if (!session) return items.map(item => ({ item, topicMatch: false }));

  const sessionUnits = canvasUnits(session.title);
  const sessionTitleWords = getWords(session.title);
  const sessionCourseWords = getWords(session.course);

  const filteredSessionWords = new Set([...sessionTitleWords].filter(w => !sessionCourseWords.has(w)));

  const itemData = items.map(item => {
    const itemWords = getWords(item.title);
    const shared = [...itemWords].filter(w => filteredSessionWords.has(w));
    const units = compareCanvasUnits(sessionUnits, canvasUnits(item.title));
    return { item, units, shared: units.conflict ? [] : shared };
  });

  const sharedWordFreq = new Map();
  itemData.forEach(data => {
    data.shared.forEach(word => {
      sharedWordFreq.set(word, (sharedWordFreq.get(word) || 0) + 1);
    });
  });

  const scored = itemData.map(data => {
    let score = 0;
    if (data.shared.length >= 2) {
      score = data.shared.length;
    } else if (data.shared.length === 1) {
      const word = data.shared[0];
      if ([...word].length >= 6 && sharedWordFreq.get(word) === 1) {
        score = 1;
      }
    }
    return { ...data, score };
  });

  // Match explicit section numbers before topic words. Preserve deadline order on ties.
  const sorted = scored.sort((a, b) => b.units.count - a.units.count ||
    b.score - a.score || Number(a.units.conflict) - Number(b.units.conflict));

  return sorted.map(data => ({
    item: data.item,
    unitLabel: data.units.label,
    topicMatch: data.units.count > 0 || data.score > 0
  }));
}

function canvasCourseChoices(matches, today, session) {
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

  finalCandidates.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.title.localeCompare(b.title));
  return rankCanvasTopics(finalCandidates, session)
    .slice(0, 3)
    .map(({ item, topicMatch, unitLabel }) => ({
      ...(unitLabel ? { unitLabel } : {}),
      topicMatch,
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
  const suggestions = candidates.length ? [] : canvasCourseChoices(matches, today, sessionView);
  const courseChoices = sessionView.kind === 'running' ? suggestions : [];
  // Keep the full picker available, with the same suggested topics at the top.
  const topics = suggestions.filter(choice => choice.topicMatch).map(choice => choice.selection);
  if (topics.length) {
    const rank = item => topics.indexOf(item.selection) + 1 || topics.length + 1;
    matches.sort((a, b) => rank(a) - rank(b));
  }
  return { matches, others, courseChoices, match, part: match ? part : '', byDate: Boolean(match && candidates.length > 1), choices };
}

if (typeof module === 'object') module.exports = { groupCanvasAssignments, canvasCourseChoices, canvasUnits, compareCanvasUnits };
