'use strict';

function mayRefreshDueCount(checkedAt, now) {
  if (!Number.isFinite(checkedAt) || now < checkedAt || now - checkedAt >= 15 * 60_000) return true;
  // Learning notes become due at midnight UTC, even during a short session.
  return Math.floor(now / 86_400_000) !== Math.floor(checkedAt / 86_400_000);
}

const reviewUnits = typeof module === 'object'
  ? require('./study-assistant-matches.js')
  : { canvasUnits, compareCanvasUnits };

// Rank locally after the student opens review. Never inspect note bodies.
function relatedNotes(items, plan) {
  if (!['next', 'running', 'paused'].includes(plan?.kind) || plan.error || plan.signIn) return [];
  const normalize = s => (s || '').normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ');
  const ignore = new Set(('and are for from has the this that with you your how why what when who where ' +
    'was will into about notes note study review assignment exam quiz homework practice unit module ' +
    'lesson chapter section lab test class course task project problem problems exercises worksheet work final ' +
    'prep prepare introduction reading write complete finish').split(' '));
  const tokenize = s => new Set((normalize(s).match(/[\p{L}\p{M}\p{N}]+/gu) || [])
    .filter(word => word.length >= 3 && /\p{L}/u.test(word) && !ignore.has(word)));
  const planTitleTokens = tokenize(plan.title);
  const planCourseTokens = tokenize(plan.course);
  const planCourse = normalize(plan.course);
  const planTitleNormalized = normalize(plan.title);

  const planUnits = reviewUnits.canvasUnits(plan.title);
  const baseBoost = planTitleTokens.size * 2 + planCourseTokens.size + 1;
  const score = item => {
    const labelMatch = item.kind === 'practice' && item.title.includes('_____') &&
      item.title.match(/^\[([^\]]+)\] /u);

    const label = labelMatch ? labelMatch[1] : null;
    const itemTitle = label ? item.title.slice(labelMatch[0].length) : item.title;
    if (label && planCourse && normalize(label) !== planCourse) return 0;
    const unitCheck = reviewUnits.compareCanvasUnits(planUnits, reviewUnits.canvasUnits(itemTitle));
    if (unitCheck.conflict) return 0;

    let weight = label && planCourse ? baseBoost : 0;
    for (const token of tokenize(itemTitle)) {
      if (planTitleTokens.has(token)) weight += 2;
      else if (planCourseTokens.has(token)) weight++;
    }
    // A chapter number by itself cannot identify a class.
    if (!weight) return 0;
    if (normalize(item.title) === planTitleNormalized) return Infinity;
    return weight + unitCheck.count * baseBoost * 2;
  };
  return items.map(item => ({ item, weight: score(item) }))
    .filter(row => row.weight > 0)
    .sort((a, b) => b.weight - a.weight)
    .map(row => row.item);
}

function goalReached(plan, total) {
  if (!plan || plan.kind !== 'running' && plan.kind !== 'paused' || plan.error || plan.signIn) return false;
  if (!Number.isSafeInteger(plan.sessionId) || plan.sessionId < 1) return false;
  if (!Number.isInteger(plan.minutes) || plan.minutes < 1 || plan.minutes > 300) return false;
  if (!Number.isFinite(total) || total < 0) return false;
  const requiredSeconds = plan.minutes * 60;
  return total >= requiredSeconds && plan.managed === true;
}

function byDue(a, b) {
  const retry = item => item.retryDue === true && Number.isInteger(item.daysUntilReview) && item.daysUntilReview <= 0;
  const aRetry = retry(a) ? 0 : 1;
  const bRetry = retry(b) ? 0 : 1;
  if (aRetry !== bRetry) return aRetry - bRetry;
  // Unscheduled cards follow due cards, ahead of future reviews.
  return (a.daysUntilReview ?? 0.5) - (b.daysUntilReview ?? 0.5);
}

function sessionPractice(plan) {
  if (!plan || plan.error || plan.signIn) return null;
  if (typeof plan.title !== 'string' || !plan.title.trim()) return null;
  if (plan.kind === 'running' || plan.kind === 'paused') {
    if (!Number.isSafeInteger(plan.sessionId) || plan.sessionId <= 0) return null;
    return {
      label: 'Check your understanding',
      prompt: 'Explain one idea from this session without looking. Where would you use it?'
    };
  }
  if (plan.kind !== 'next') return null;
  return {
    label: 'Warm up from memory',
    prompt: 'What do you already know about this topic? Write one idea and one question to explore.'
  };
}

function samePracticePlan(a, b) {
  if (!sessionPractice(a) || !sessionPractice(b)) return false;
  const keys = ['kind', 'title', 'course', 'sessionId', 'date', 'time', 'minutes', 'dueDate'];
  for (const key of keys) {
    if (a[key] !== b[key]) return false;
  }

  return true;
}

function goalReview(items, plan) {
  const matches = relatedNotes(items, plan);
  if (matches.length === 0) return [];
  return matches
    .filter(item => item.daysUntilReview == null || item.daysUntilReview <= 0)
    .sort(byDue)
    .slice(0, 3);
}

function quickReview(items, matches) {
  const ordered = [...items].sort(byDue);

  const retries = [];
  const due = [];
  const unscheduled = [];

  for (const item of ordered) {
    const days = item.daysUntilReview;
    if (days == null) {
      unscheduled.push(item);
    } else if (item.retryDue && days <= 0) {
      retries.push(item);
    } else if (days <= 0) {
      due.push(item);
    }
  }

  const groups = [retries, due, unscheduled];
  const selection = [];

  for (const group of groups) {
    const matched = matches.filter(item => group.includes(item));
    const nonMatches = group.filter(item => !matches.includes(item));

    selection.push(...matched, ...nonMatches);
  }

  const finalSelection = selection.slice(0, 3);

  let label = 'Quick review';
  if (retries.length > 0) label = 'Retry first';
  else if (due.length > 0) label = 'Due now';
  else if (matches.includes(finalSelection[0])) label = 'From this topic';
  else if (!selection.length) label = 'Nothing due';

  return { ordered, selection: finalSelection, label };
}

function chooseReview(items, matches, dueOnly) {
  const ordered = [...items].sort(byDue);
  const focused = !dueOnly && matches.length > 0;
  const pool = focused ? [...matches].sort(byDue) : ordered;
  const due = pool.filter(item => Number.isInteger(item.daysUntilReview) && item.daysUntilReview <= 0);
  const selection = dueOnly || due.length ? due : focused ? pool : [];
  return { ordered, selection, dueCount: due.length };
}

function wordCheckSummary(checks) {
  if (checks.size === 0) {
    return '';
  }

  let matchedCount = 0;
  for (const value of checks.values()) {
    if (value === true) {
      matchedCount++;
    }
  }

  return `First attempts · ${matchedCount} of ${checks.size} matched the source.`;
}

function recallSummary(grades, cards) {
  if (grades.size === 0) return '';

  let totalRecalledFirstTry = 0;
  let totalCards = 0;
  let dueRecalledFirstTry = 0;
  let dueTotal = 0;

  // Track processed cards to ensure each card is counted only once
  const processed = new Set();

  for (const card of cards) {
    const isGraded = grades.has(card.selection);
    if (!isGraded || processed.has(card.selection)) continue;

    processed.add(card.selection);
    totalCards++;
    const firstTry = grades.get(card.selection) === false;
    if (firstTry) totalRecalledFirstTry++;
    if (Number.isInteger(card.daysUntilReview) && card.daysUntilReview <= 0) {
      dueTotal++;
      if (firstTry) dueRecalledFirstTry++;
    }
  }
  if (!totalCards) return '';
  const score = `You marked ${totalRecalledFirstTry} of ${totalCards} recalled on the first try.`;
  return dueTotal ? score + ` On scheduled cards due for review, you marked ${dueRecalledFirstTry} of ${dueTotal} on the first try.` : score;
}

function makeReviewRound(items, matches, { repeatMisses = true, maxMisses = Infinity } = {}) {
  const queue = matches.length ? [...matches] : [...items];
  const omitted = items.filter(item => !queue.includes(item));
  const retries = new Map();
  const unresolved = new Set();

  return {
    current() { return queue[0] || null; },
    includeAll() { queue.push(...omitted); omitted.length = 0; },
    grade(again) {
      if (!queue.length) return;
      const current = queue.shift();

      if (again) {
        const currentMissCount = retries.get(current) || 0;
        const nextMissCount = currentMissCount + 1;
        retries.set(current, nextMissCount);

        if (repeatMisses && nextMissCount < maxMisses) {
          queue.push(current);
        } else {
          unresolved.add(current);
        }
      } else {
        unresolved.delete(current);
      }
    },
    get remaining() { return queue.length; },
    get total() { return items.length - omitted.length; },
    get omitted() { return omitted.length; },
    get retries() { return retries.size; },
    needsReview(card) { return unresolved.has(card); },
    get unresolved() { return unresolved.size; },
  };
}

function makeIndependentCheck(cards, grades, firstChecks, hinted, checked) {
  const selectionToCard = new Map();
  cards.forEach(c => selectionToCard.set(c.selection, c));

  const getPriority = (sel) => {
    if (hinted.has(sel)) return 1;
    if (firstChecks.get(sel) === false) return 2;
    if (grades.get(sel) === true) return 3;
    return 4;
  };

  const pool = [...selectionToCard.values()]
    .filter(c => grades.has(c.selection) && !checked.has(c.selection) && getPriority(c.selection) < 4)
    .sort((a, b) => getPriority(a.selection) - getPriority(b.selection))
    .slice(0, 3);

  if (pool.length === 0) return null;

  let currentIndex = 0;
  let recalledCount = 0;

  return {
    current: () => pool[currentIndex] ?? null,
    mark: (recalled) => {
      if (currentIndex >= pool.length) return;
      if (recalled) recalledCount++;
      checked.add(pool[currentIndex].selection);
      currentIndex++;
    },
    get total() { return pool.length; },
    get remaining() { return pool.length - currentIndex; },
    get recalled() { return recalledCount; }
  };
}

function recallHints(answer) {
  if (typeof answer !== 'string') return [];
  if (!/^\p{L}[\p{L}\p{M}]{4,47}$/u.test(answer)) return [];
  const normalized = answer.normalize('NFC');
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const clusters = Array.from(segmenter.segment(normalized)).map(s => s.segment);

  if (clusters.length < 5) return [];

  const firstHint = `${clusters.length} letters · Starts with ${clusters[0]}`;

  const secondHint = clusters.map((letter, i) =>
    i < 2 || i === clusters.length - 1 ? letter : '_').join(' ');
  return [firstHint, secondHint];
}

function recallAnswer(item, sentence) {
  if (
    item?.kind !== 'practice' ||
    typeof item.title !== 'string' ||
    typeof sentence !== 'string'
  ) {
    return null;
  }

  const title = item.title.replace(/^\[[^\[\]]{1,48}\] /u, '');
  if (/\u2026|\.\.\./.test(title)) return null;
  const parts = title.split('_____');

  if (parts.length !== 2) {
    return null;
  }

  const [prefix, suffix] = parts;

  if (
    !(prefix + suffix).trim() ||
    /[\p{L}\p{M}_]$/u.test(prefix) ||
    /^[\p{L}\p{M}_]/u.test(suffix)
  ) {
    return null;
  }

  if (!sentence.startsWith(prefix) || !sentence.endsWith(suffix)) {
    return null;
  }

  const answer = sentence.slice(prefix.length, sentence.length - suffix.length);

  if (!/^\p{L}[\p{L}\p{M}]{4,47}$/u.test(answer)) {
    return null;
  }

  // A saved or edited prompt may expose the word, including in a course label.
  // Keep such notes available for self-review, but do not score an exact match.
  if (normalizeQuiz(item.title).includes(normalizeQuiz(answer))) return null;

  return answer;
}

function checkRecallWord(item, sentence, guess) {
  if (typeof guess !== 'string' || !guess.trim()) return null;
  const answer = recallAnswer(item, sentence);
  if (!answer) return null;
  return { answer, matched: normalizeQuiz(guess.trim()) === normalizeQuiz(answer) };
}

function definitionTerm(sentence) {
  const patterns = [
    /^\s*(?:(?:a|an|the)\s+)?([\p{L}\p{M}]+)\s+(?:is (?:a|an|the)|means|refers to|describes)\s/iu,
    /\bis (?:called|termed|known as)\s+(?:(?:a|an|the)\s+)?([\p{L}\p{M}]+)[.!]?$/iu,
  ];
  for (const regex of patterns) {
    const match = sentence.match(regex);
    if (match) return match[1];
  }
}

const normalizeQuiz = word => word.normalize('NFKC').toLowerCase();

function* quizSentences(text) {
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'sentence' });
  const sentences = new Set();
  for (const { segment } of segmenter.segment(text.slice(0, 12000))) {
    const sentence = segment.trim();
    if (sentence.length > 300 || /[?？@<>]|https?:\/\/|_{2,}/i.test(sentence) ||
        /^(?:\d+[.)]|assignment directions:|draw |compare |describe |explain |calculate |show |find |submit |write |read |choose |list |solve |identify |complete |what |why |how )/i.test(sentence)) continue;
    // A filename or section label before a colon isn't a study term.
    const start = sentence.indexOf(':') + 1;
    const words = [...sentence.slice(start).matchAll(/\p{L}[\p{L}\p{M}]*/gu)];
    if (words.length < 5) continue;
    const normalized = normalizeQuiz(sentence);
    if (sentences.has(normalized)) continue;
    sentences.add(normalized);
    yield { sentence, start, words, normalized };
  }
}

// A retry must test the same word without revealing another answer.
function retryExample(card, cards, text) {
  const targetAnswer = normalizeQuiz(card.answer);
  const otherAnswers = cards.map(c => normalizeQuiz(c.answer)).filter(answer => answer !== targetAnswer);
  const usedSentences = new Set(cards.map(c => normalizeQuiz(c.before + c.answer + c.after)));

  for (const entry of quizSentences(text)) {
    const { sentence, start, words, normalized } = entry;

    if (usedSentences.has(normalized) || otherAnswers.some(answer => normalized.includes(answer))) continue;

    const match = words.find(([word]) => {
      const wordNorm = normalizeQuiz(word);
      return wordNorm === targetAnswer;
    });

    if (match) {
      const [word] = match;
      const wordIndex = start + match.index;

      if (normalized.indexOf(targetAnswer) !== normalized.lastIndexOf(targetAnswer)) continue;

      const before = sentence.slice(0, wordIndex);
      const after = sentence.slice(wordIndex + word.length);

      return {
        before,
        answer: word,
        after
      };
    }
  }

  return null;
}

const buildRetryCards = (cards, text) => {
  return cards
    .filter(card => card.missed)
    .map(card => {
      // A pending save must still update the original card object.
      card.missed = false;
      if (card.saved || card.saving) return card;
      const alternate = retryExample(card, cards, text);
      if (alternate) {
        return {
          ...alternate,
          newExample: true,
          missed: false
        };
      }
      return card;
    });
};

// Build a short, extractive quiz from the visible reading. Answers reference
// the exact source wording and are never inferred or sent to a provider.
function makeClozeCards(text) {
  if (typeof text !== 'string' || !text.trim()) return [];
  const stopWords = new Set(('about above after again against along already always another answer because before ' +
    'being below between both could different during first following found given however important include ' +
    'instead known might often other people possible question should similar since sometimes their there ' +
    'these those through under using usually which where while would without within').split(' '));
  const cards = [];
  const seen = new Set();
  const normalize = normalizeQuiz;
  for (const { sentence, start, words, normalized } of quizSentences(text)) {
    const term = definitionTerm(sentence.slice(start));
    const candidates = words.filter(([word]) => {
      const key = normalize(word);
      return word.length >= 5 && word.length <= 48 && !stopWords.has(key) && !seen.has(key) &&
        normalized.indexOf(key) === normalized.lastIndexOf(key);
    });
    const best = candidates.find(([word]) => word === term) ||
      candidates.sort((a, b) => b[0].length - a[0].length)[0];
    if (!best) continue;
    const answer = best[0];
    const index = start + best.index;
    cards.push({ before: sentence.slice(0, index), answer, after: sentence.slice(index + answer.length) });
    seen.add(normalize(answer));
    if (cards.length === 5) break;
  }
  return cards;
}

if (typeof module !== 'undefined') module.exports = { makeIndependentCheck, quickReview, wordCheckSummary, recallSummary, sessionPractice, samePracticePlan, recallHints, checkRecallWord, goalReached, goalReview, chooseReview, relatedNotes, makeReviewRound, makeClozeCards, retryExample, buildRetryCards, mayRefreshDueCount };
