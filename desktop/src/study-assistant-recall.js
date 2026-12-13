'use strict';

// Rank locally after the student opens review. Never inspect note bodies.
function relatedNotes(items, plan) {
  if (!['next', 'running', 'paused'].includes(plan?.kind) || plan.error || plan.signIn) return [];
  const normalize = s => (s || '').normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ');
  const ignore = new Set(('and are for from has the this that with you your how why what when who where ' +
    'was will into about notes note study review assignment exam quiz homework practice unit module ' +
    'lesson chapter test class course task project problem problems exercises worksheet work final ' +
    'prep prepare introduction reading write complete finish').split(' '));
  const tokenize = s => new Set((normalize(s).match(/[\p{L}\p{M}\p{N}]+/gu) || [])
    .filter(word => word.length >= 3 && /\p{L}/u.test(word) && !ignore.has(word)));
  const planTitleTokens = tokenize(plan.title);
  const planCourseTokens = tokenize(plan.course);
  const score = item => {
    let weight = 0;
    for (const token of tokenize(item.title)) {
      if (planTitleTokens.has(token)) weight += 2;
      else if (planCourseTokens.has(token)) weight++;
    }
    return weight && normalize(item.title) === normalize(plan.title) ? Infinity : weight;
  };
  return items.map(item => ({ item, weight: score(item) }))
    .filter(row => row.weight > 0)
    .sort((a, b) => b.weight - a.weight)
    .map(row => row.item);
}

function makeReviewRound(items, matches) {
  const queue = matches.length ? [...matches] : [...items];
  const omitted = items.filter(item => !queue.includes(item));
  const retries = new Set();
  return {
    current() { return queue[0] || null; },
    includeAll() {
      queue.push(...omitted);
      omitted.length = 0;
    },
    grade(again) {
      if (!queue.length) return;
      const current = queue.shift();
      if (again) {
        queue.push(current);
        retries.add(current);
      }
    },
    get remaining() { return queue.length; },
    get total() { return items.length - omitted.length; },
    get omitted() { return omitted.length; },
    get retries() { return retries.size; },
  };
}

if (typeof module !== 'undefined') module.exports = { relatedNotes, makeReviewRound };
