const { test } = require('node:test');
const assert = require('node:assert/strict');

const { quickReview, wordCheckSummary, recallSummary, sessionPractice, samePracticePlan, recallHints, checkRecallWord, goalReached, goalReview, chooseReview, relatedNotes, makeReviewRound, makeClozeCards, retryExample, buildRetryCards, mayRefreshDueCount } = require('../src/study-assistant-recall.js');

test('due badges refresh across UTC midnight, after 15 minutes or after clock rollback', () => {
  const now = Date.UTC(2026, 10, 1);
  assert.equal(mayRefreshDueCount(now - 1, now), true);
  assert.equal(mayRefreshDueCount(now, now + 15 * 60_000 - 1), false);
  assert.equal(mayRefreshDueCount(now, now + 15 * 60_000), true);
  assert.equal(mayRefreshDueCount(now + 1, now), true);
  assert.equal(mayRefreshDueCount(undefined, now), true);
});

test('goalReview with retryDue cards prioritized', () => {
  const items = [
    { title: 'Algebra', id: 1, daysUntilReview: -1, retryDue: true },
    { title: 'Algebra', id: 2, daysUntilReview: -8, retryDue: false },
    { title: 'Algebra', id: 3, daysUntilReview: -2, retryDue: true }
  ];
  const plan = { kind: 'running', title: 'Algebra' };

  const result = goalReview(items, plan);
  assert.deepEqual(result, [items[2], items[0], items[1]]);
  assert.deepEqual(chooseReview(items, [], true).selection, result);
  assert.deepEqual(chooseReview(items, items.slice(0, 2), false).selection, [items[0], items[1]]);
});

test('retry priority requires a due date and a boolean signal', () => {
  const items = [
    { daysUntilReview: 1, retryDue: true },
    { daysUntilReview: -1, retryDue: false },
    { daysUntilReview: 0, retryDue: 'invalid' },
    { retryDue: true },
  ];
  const result = chooseReview(items, [], false);
  assert.deepEqual(result.selection, [items[1], items[2]]);
  assert.deepEqual(result.ordered, [items[1], items[2], items[3], items[0]]);
});

test('goalReached returns false when plan is invalid', () => {
  assert(!goalReached(null, 100));
  assert(!goalReached({}, 100));
  assert(!goalReached({ kind: 'invalid' }, 100));
});

test('goalReached returns false when managed is not true', () => {
  assert(!goalReached({ kind: 'running', sessionId: 1, minutes: 10, managed: false }, 600));
});

test('goalReached returns false when sessionId is invalid', () => {
  assert(!goalReached({ kind: 'running', sessionId: -1, minutes: 10, managed: true }, 600));
  assert(!goalReached({ kind: 'running', sessionId: 1.5, minutes: 10, managed: true }, 600));
});

test('goalReached returns false when minutes is invalid', () => {
  assert(!goalReached({ kind: 'running', sessionId: 1, minutes: -1, managed: true }, 600));
  assert(!goalReached({ kind: 'running', sessionId: 1, minutes: 301, managed: true }, 600));
});

test('goalReached returns false when total is invalid', () => {
  assert(!goalReached({ kind: 'running', sessionId: 1, minutes: 10, managed: true }, -1));
  assert(!goalReached({ kind: 'running', sessionId: 1, minutes: 10, managed: true }, Infinity));
});

test('goalReached returns true when all conditions are met', () => {
  assert(goalReached({ kind: 'running', sessionId: 1, minutes: 10, managed: true }, 600));
  assert(goalReached({ kind: 'paused', sessionId: 5, minutes: 30, managed: true }, 1800));
});

test('goalReview returns empty array when plan is invalid', () => {
  assert.deepStrictEqual(goalReview([], null), []);
  assert.deepStrictEqual(goalReview([], {}), []);
  assert.deepStrictEqual(goalReview([], { kind: 'invalid' }), []);
});

test('goalReview returns matching notes sorted by daysUntilReview', () => {
  const items = [
    { title: 'Math Review', daysUntilReview: -2 },
    { title: 'Science Quiz', daysUntilReview: 1 },
    { title: 'History Notes', daysUntilReview: -5 },
    { title: 'English Essay', daysUntilReview: 0 }
  ];

  const plan = {
    kind: 'running',
    title: 'Math Review',
    course: 'Mathematics'
  };

  const result = goalReview(items, plan);
  assert.deepEqual(result, [items[0]]);
});

test('goalReview excludes future reviews', () => {
  const items = [
    { title: 'Past Topic for tomorrow', daysUntilReview: 5 },
    { title: 'Past Topic', daysUntilReview: -3 }
  ];

  const plan = {
    kind: 'running',
    title: 'Past Topic',
    course: 'Science'
  };

  const result = goalReview(items, plan);
  assert.strictEqual(result.length, 1);
  assert.strictEqual(result[0].title, 'Past Topic');
});

test('goal review caps matching cards, preserving note identity and prioritizing due cards', () => {
  const items = ['Cells', 'Nuclei', 'Genes', 'RNA'].map(title => ({ title: 'Biology ' + title }));
  items[2].daysUntilReview = 0;
  items[3].daysUntilReview = -1;
  const cards = goalReview(items, { kind: 'paused', course: 'Biology' });
  assert.deepEqual(cards, [items[3], items[2], items[0]]);
  assert.equal(cards[0], items[3]);
});

test('relatedNotes matches exact title first', () => {
  const items = [
    { title: 'Algebra Basics', course: 'Algebra' },
    { title: 'Geometry review', course: 'Geometry' },
    { title: 'Trigonometry', course: 'Algebra' }
  ];
  const plan = { kind: 'next', title: 'Geometry review', course: 'Algebra' };

  const result = relatedNotes(items, plan);
  assert.deepEqual(result, [items[1], items[0]]);
});

test('relatedNotes matches title tokens case insensitively', () => {
  const items = [
    { title: 'ＡＬＧＥＢＲＡ BASICS', course: 'Algebra' },
    { title: 'geometry review', course: 'Geometry' }
  ];
  const plan = { kind: 'next', title: 'Algebra Basics', course: 'Algebra' };

  const result = relatedNotes(items, plan);
  assert.deepEqual(result, [items[0]]);
});

test('relatedNotes falls back to course matching when no title match', () => {
  const items = [
    { title: 'Calculus I', course: 'Math' },
    { title: 'Algebra II', course: 'Algebra' }
  ];
  const plan = { kind: 'next', title: 'Geometry review', course: 'Algebra' };

  const result = relatedNotes(items, plan);
  assert.equal(result[0].course, 'Algebra');
});

test('a no-hint round counts a miss without repeating it', () => {
  const items = ['card1', 'card2'];
  const round = makeReviewRound(items, [], { repeatMisses: false });

  // First card missed
  round.grade(true);
  assert.equal(round.remaining, 1);
  assert.equal(round.current(), items[1]);
  assert.equal(round.retries, 1);

  // Second card correct
  round.grade(false);
  assert.equal(round.remaining, 0);
  assert.equal(round.retries, 1);
  assert.equal(round.current(), null);
});

test('makeReviewRound includes all items when no matches start', () => {
  const items = [
    { title: 'Algebra Basics', course: 'Algebra' },
    { title: 'Geometry review', course: 'Geometry' }
  ];
  const matches = [];

  const round = makeReviewRound(items, matches);
  assert.equal(round.total, 2);
  assert.equal(round.remaining, 2);
  assert.equal(round.omitted, 0);
});

test('ignore generic titles, numbers, substrings, error and signed out plans', () => {
  const items = [{ title: 'Homework review 2026' }, { title: 'Algebraic proofs' }];
  const plan = { kind: 'running', title: '2026 review', course: 'Algebra' };
  assert.deepEqual(relatedNotes(items, plan), []);
  const matching = [{title: 'Algebra', get text() { throw Error('must not read answers'); }}];
  assert.deepEqual(relatedNotes(matching, plan), matching);
  for (const context of [null, { ...plan, kind: 'done' }, { ...plan, error: 'offline' }, { ...plan, signIn: true }]) {
    assert.deepEqual(relatedNotes(matching, context), []);
  }
});

test('repeat missed cards and append omitted cards once without resetting progress', () => {
  const items = [{title: 'Other'}, {title: 'Geometry'}, {title: 'Algebra'}];
  const round = makeReviewRound(items, items.slice(1));
  assert.equal(round.total, 2);
  assert.equal(round.omitted, 1);
  round.grade(true);
  assert.equal(round.current(), items[2]);
  round.grade(false);
  assert.equal(round.current(), items[1]);
  round.grade(true);
  assert.equal(round.retries, 1);
  round.grade(false);
  assert.equal(round.current(), null);
  round.includeAll();
  round.includeAll();
  assert.equal(round.total, 3);
  assert.equal(round.omitted, 0);
  assert.equal(round.remaining, 1);
  assert.equal(round.current(), items[0]);
});


test('extracts a missing term from the sentence, preserving punctuation and Unicode', () => {
  const input = 'Guide: L’énergie solaire alimente la photosynthèse.';
  const [card] = makeClozeCards(input);
  assert.equal(card.answer, 'photosynthèse');
  assert.equal(card.before + card.answer + card.after, input);
  assert.equal(card.after, '.');
});

test('skip questions, short text, directions and links', () => {
  for (const input of ['Short.', 'Is gravity a force of attraction?', 'Draw the perpendicular height.',
    'Assignment directions: Label the triangle with its height.', 'Visit https://example.test to read the lecture.',
    'Send the answer to teacher@example.test', '<b>Markup</b> should never be a quiz.']) {
    assert.deepEqual(makeClozeCards(input), []);
  }
});

test('repeated words cannot give away the answer and cards are bounded', () => {
  const sentence = 'Gravity acts on mass through gravity.';
  assert.notEqual(makeClozeCards(sentence)[0]?.answer.toLowerCase(), 'gravity');
  const input = ['photosynthesis', 'evaporation', 'geometry', 'algebra', 'calculus', 'respiration']
    .map(term => 'The term in the text is ' + term + '.').join(' ');
  assert.equal(makeClozeCards(input).length, 5);
  const twice = 'The height is perpendicular to the base. The height is perpendicular to the base.';
  assert.equal(makeClozeCards(twice).length, 1);
});

test('chooseReview with dueOnly true', () => {
  const result = chooseReview(
    [
      { daysUntilReview: -2 },
      { daysUntilReview: 1 },
      { daysUntilReview: null },
      { daysUntilReview: 0 },
      { daysUntilReview: -1 }
    ],
    [],
    true
  );

  assert.deepEqual(result.ordered, [
    { daysUntilReview: -2 },
    { daysUntilReview: -1 },
    { daysUntilReview: 0 },
    { daysUntilReview: null },
    { daysUntilReview: 1 }
  ]);

  assert.deepEqual(result.selection, [
    { daysUntilReview: -2 },
    { daysUntilReview: -1 },
    { daysUntilReview: 0 }
  ]);

  assert.strictEqual(result.dueCount, 3);
});

test('topic review keeps relevance for ties and excludes unrelated due cards', () => {
  const items = [0, 0, -1, 3].map(daysUntilReview => ({ daysUntilReview }));
  const matches = [items[1], items[0], items[3]];
  assert.deepEqual(chooseReview(items, matches, false).selection, matches.slice(0, 2));
  assert.deepEqual(chooseReview(items, [items[3]], false).selection, [items[3]]);
  assert.deepEqual(chooseReview([items[3]], [], true).selection, []);
  assert.equal(items[0].daysUntilReview, 0);
});

test('quiz definitions hide the named concept and preserve the exact reading', () => {
  for (const [input, expected] of [
    ['Biology: Osmosis is the movement of water across a semipermeable membrane.', 'Osmosis'],
    ['The separation of electric charges is called induction.', 'induction'],
    ['The conversion of a liquid to gas is known as evaporation.', 'evaporation'],
    ['A catalyst is a substance that accelerates a chemical reaction.', 'catalyst'],
    ['The height is perpendicular to the base.', 'perpendicular'],
    ['Height is another measurement of a triangle.', 'measurement'],
  ]) {
    const [card] = makeClozeCards(input);
    assert.equal(card.answer, expected);
    assert.equal(card.before + card.answer + card.after, input);
  }
});

test('course labels distinguish sections without reading answers or excluding the full deck', () => {
  const plan = { kind: 'running', title: 'Cell division', course: 'Biology II' };
  const same = { kind: 'practice', title: '[Ｂiology   II] Select the missing _____.' };
  const other = { kind: 'practice', title: '[Biology I] Cell division requires _____.' };
  const related = { kind: 'topic', title: 'Cell division notes' };
  const deck = [other, related, same];
  for (const item of deck) Object.defineProperty(item, 'text', { get() { throw Error('private'); } });
  const matches = relatedNotes(deck, plan);
  assert.deepEqual(matches, [same, related]);
  assert.deepEqual(relatedNotes(deck, { ...plan, course: '' }), [other, related]);
  const round = makeReviewRound(deck, matches);
  assert.equal(round.omitted, 1);
  round.includeAll();
  assert.equal(round.remaining, 3);
});

test('retryExample finds a different sentence and preserves the source spelling', () => {
  const card = { before: 'The height is ', answer: 'perpendicular', after: ' to the base.' };
  const cards = [card, { before: 'A ', answer: 'triangle', after: ' has exactly three sides.' }];
  const rejected = [
    'The height is perpendicular to the base.',
    'A triangle can have two perpendicular sides.',
    'Draw two perpendicular lines on paper.',
    'Are these two sides perpendicular to each other?',
    'Two perpendicular axes are perpendicular to each other.',
    'A line can be drawn perpendicularly here.',
    'The perpendicular.',
  ];
  for (const text of rejected) assert.equal(retryExample(card, cards, text), null);
  const example = 'Geometry: PERPENDICULAR lines meet at a right angle.';
  assert.deepEqual(retryExample(card, cards, [...rejected, example].join(' ')), {
    before: 'Geometry: ', answer: 'PERPENDICULAR', after: ' lines meet at a right angle.',
  });
});

test('retry cards respect the highlighted passage and retain saved or pending cards', () => {
  const make = () => ({ before: 'The height is ', answer: 'perpendicular', after: ' to the base.', missed: true });
  const text = 'The two axes are perpendicular to each other.';
  for (const status of ['saving', 'saved']) {
    const card = { ...make(), [status]: true };
    assert.equal(buildRetryCards([card], text)[0], card);
    assert.equal(card.missed, false);
  }
  const card = make();
  assert.equal(buildRetryCards([card], 'The height is perpendicular to the base.')[0], card);
  assert.equal(buildRetryCards([make()], text)[0].newExample, true);
  assert.deepEqual(buildRetryCards([card], text), []);
});

test('matches correct guess with extra spaces', () => {
  const item = { kind: 'practice', title: '[Physics] _____ attracts objects.' };
  const sentence = 'Gravity attracts objects.';
  const guess = ' GRAVITY ';
  assert.deepEqual(checkRecallWord(item, sentence, guess), { answer: 'Gravity', matched: true });
});

test('returns matched: false for incorrect guess', () => {
  const item = { kind: 'practice', title: '[Physics] _____ attracts objects.' };
  const sentence = 'Gravity attracts objects.';
  const guess = 'friction';
  assert.deepEqual(checkRecallWord(item, sentence, guess), { answer: 'Gravity', matched: false });
});

test('skips null guess', () => {
  const item = { kind: 'practice', title: '[Physics] _____ attracts objects.' };
  const sentence = 'Gravity attracts objects.';
  const guess = null;
  assert.deepEqual(checkRecallWord(item, sentence, guess), null);
});

test('skips changed title', () => {
  const item = { kind: 'practice', title: '[Physics] _____ repels objects.' };
  const sentence = 'Gravity attracts objects.';
  const guess = 'Gravity';
  assert.deepEqual(checkRecallWord(item, sentence, guess), null);
});

test('skips multiple masks', () => {
  const item = { kind: 'practice', title: '[Biology] _____ and _____ are cells.' };
  const sentence = 'Plant and animal are cells.';
  const guess = 'Plant and animal';
  assert.deepEqual(checkRecallWord(item, sentence, guess), null);
});

test('skips changed kind', () => {
  const item = { kind: 'exam', title: '[Physics] _____ attracts objects.' };
  const sentence = 'Gravity attracts objects.';
  const guess = 'Gravity';
  assert.deepEqual(checkRecallWord(item, sentence, guess), null);
});

test('skips multiple words as answer', () => {
  const item = { kind: 'practice', title: '[Chemistry] _____ is a gas.' };
  const sentence = 'Carbon dioxide is a gas.';
  const guess = 'Carbon dioxide';
  assert.deepEqual(checkRecallWord(item, sentence, guess), null);
});

test('handles Unicode and decomposed characters with NFKC', () => {
  const item = { kind: 'practice', title: 'A _____.' };
  const sentence = 'A résumé.';
  const guess = 're\u0301sume\u0301';
  assert.deepEqual(checkRecallWord(item, sentence, guess), { answer: 'résumé', matched: true });
});

test('checks final words and skips incomplete or ambiguous prompts', () => {
  const check = (title, sentence, guess = 'apple') =>
    checkRecallWord({ kind: 'practice', title }, sentence, guess);
  assert.deepEqual(check('An _____', 'An apple'), { answer: 'apple', matched: true });
  assert.equal(check('An _____', 'An apple', '   '), null);
  assert.equal(check('An _____', 'An egg'), null);
  assert.equal(check('A pine_____', 'A pineapple'), null);
  assert.equal(check('An _____...', 'An apple...'), null);
  assert.equal(check('An _____\u2026', 'An apple\u2026'), null);
});

test('warm-ups follow the selected block and stop on a stale or unavailable plan', () => {
  const plan = { kind: 'next', title: 'Geometry', date: '2026-12-17', time: '10:00' };
  assert.equal(sessionPractice(plan).label, 'Warm up from memory');
  assert.equal(samePracticePlan(plan, { ...plan }), true);
  for (const changed of [{ time: '11:00' }, { date: '2026-12-18' }, { course: 'Math' }, { title: 'History' }]) {
    assert.equal(samePracticePlan(plan, { ...plan, ...changed }), false);
  }
  for (const change of [{ signIn: true }, { error: 'stale' }, { title: ' ' }, { kind: 'running' }, { kind: 'done' }]) {
    assert.equal(sessionPractice({ ...plan, ...change }), null);
  }
  for (const kind of ['running', 'paused']) {
    const active = { kind, title: 'Geometry', sessionId: 12 };
    assert.equal(sessionPractice(active).label, 'Check your understanding');
    assert.equal(samePracticePlan(active, { ...active, sessionId: 13 }), false);
  }
});

test('upcoming review skips future and unrelated cards and puts retries first', () => {
  const items = [
    { title: 'Geometry triangles', daysUntilReview: 3 },
    { title: 'Geometry circles', daysUntilReview: -1 },
    { title: 'Geometry squares', daysUntilReview: 0, retryDue: true },
    { title: 'Geometry cubes' },
    { title: 'Geometry points' },
    { title: 'Gravity', daysUntilReview: -10 }
  ];
  const result = goalReview(items, { kind: 'next', title: 'Geometry' });
  assert.deepEqual(result, [items[2], items[1], items[3]]);
});

test('retry hints reveal only the edges of a validated word', () => {
  assert.deepEqual(recallHints('Gravity'), [
    '7 letters · Starts with G',
    'G r _ _ _ _ y'
  ]);

  assert.deepEqual(recallHints('Ocean'), [
    '5 letters · Starts with O',
    'O c _ _ n'
  ]);

  assert.deepEqual(recallHints('e\u0301cole'), [
    '5 letters · Starts with é',
    'é c _ _ e'
  ]);

  const badInputs = [
    null, 12345, '', 'Abcd',
    'a'.repeat(49),
    'two words',
    'a12345',
    'hello!'
  ];

  for (const bad of badInputs) {
    assert.deepEqual(recallHints(bad), []);
  }
});

test('bounded quiz retries count distinct misses and keep only unresolved cards', () => {
  const a = {}, b = {};
  const round = makeReviewRound([a, b], [], { maxMisses: 2 });
  assert.strictEqual(round.current(), a);
  round.grade(true);
  assert.strictEqual(round.current(), b);
  assert.strictEqual(round.retries, 1);
  round.grade(true);
  assert.strictEqual(round.current(), a);
  assert.strictEqual(round.retries, 2);
  round.grade(true);
  assert.strictEqual(round.current(), b);
  assert.strictEqual(round.retries, 2);
  assert.strictEqual(round.unresolved, 1);
  round.grade(false);
  round.grade(true);
  assert.equal(round.remaining, 0);
  assert.equal(round.retries, 2);
  assert.equal(round.unresolved, 1);
  assert.equal(round.needsReview(a), true);
  assert.equal(round.needsReview(b), false);
});

test('note review remains unlimited and no-hint rounds stop on the first miss', () => {
  const a = {};
  const notes = makeReviewRound([a], []);
  for (let i = 0; i < 10; i++) notes.grade(true);
  assert.equal(notes.current(), a);
  notes.grade(false);
  assert.equal(notes.unresolved, 0);
  const final = makeReviewRound([a], [], { repeatMisses: false });
  final.grade(true);
  assert.equal(final.remaining, 0);
  assert.equal(final.unresolved, 1);
});

test('relatedNotes does not read bodies using throwing getter', () => {
  const items = [
    {
      id: 1,
      title: 'Chapter 4 notes',
      get text() { throw new Error('Should not access answers'); }
    }
  ];
  const plan = { kind: 'running', title: 'Study Chapter 4', course: 'Biology' };

  assert.strictEqual(relatedNotes(items, plan).length, 0);
});

test('goalReview returns retryDue:true for Chapter 4 before non-retry due matching card', () => {
  const items = [
    {
      id: 1,
      kind: 'practice',
      title: '[Biology] Ch. 04 uses _____.',
      daysUntilReview: 0,
      retryDue: true
    },
    {
      id: 2,
      kind: 'practice',
      title: '[Biology] Ch. 04 uses _____.',
      daysUntilReview: 0,
      retryDue: false
    }
  ];
  const plan = { kind: 'running', title: 'Study Chapter 4', course: 'Biology' };

  items.reverse();
  items.unshift({ ...items[0], title: '[Biology] General _____.' });
  items.push({ ...items[2], title: '[Chemistry] Chapter 4 uses _____.' },
    { ...items[2], title: '[Biology] Chapter 5 uses _____.' },
    { ...items[1], title: '[Biology] Chapter 4 future _____.', daysUntilReview: 2 });
  const results = goalReview(items, plan);
  assert.deepEqual(results, [items[2], items[1], items[0]]);
  assert.strictEqual(results[0].retryDue, true);
});

test('first attempts distinguish due cards, retries and ungraded prompts', () => {
  const grades = new Map([['math', true], ['words', false], ['essay', false]]);
  const cards = [{selection:'math', daysUntilReview:0}, {selection:'words', daysUntilReview:-2},
    {selection:'essay', daysUntilReview:null}, {selection:'skipped'}, {selection:'math', daysUntilReview:0}];
  assert.equal(recallSummary(new Map(), cards), '');
  assert.match(recallSummary(grades, cards), /2 of 3 .*first try.*1 of 2/);
  assert.doesNotMatch(recallSummary(grades, [{selection:'math', daysUntilReview:2}]), /scheduled/);
});

for (const { name, input, expected } of [
  {
    name: 'Empty map',
    input: new Map(),
    expected: ''
  },
  {
    name: 'False only',
    input: new Map([['id1', false], ['id2', false], ['id3', false]]),
    expected: 'First attempts · 0 of 3 matched the source.'
  },
  {
    name: 'True only',
    input: new Map([['id1', true], ['id2', true], ['id3', true]]),
    expected: 'First attempts · 3 of 3 matched the source.'
  },
  {
    name: 'Mixed values',
    input: new Map([['id1', true], ['id2', false], ['id3', true]]),
    expected: 'First attempts · 2 of 3 matched the source.'
  },
  {
    name: 'Single true',
    input: new Map([['id1', true]]),
    expected: 'First attempts · 1 of 1 matched the source.'
  }
]) {
  test('First word checks: ' + name, () => {
    assert.equal(wordCheckSummary(input), expected);
  });
}

test('quick review puts retries first, keeps stable ties and leaves future cards for later', () => {
  const items = [
    { id: 1, daysUntilReview: 0, retryDue: false },
    { id: 2, daysUntilReview: 0, retryDue: true },
    { id: 3, daysUntilReview: 5, retryDue: false },
    { id: 4, daysUntilReview: null, retryDue: false }
  ];

  assert.deepEqual(quickReview(items, []).selection.map(i => i.id), [2, 1, 4]);
  assert.strictEqual(quickReview(items, []).label, 'Retry first');

  const matches = [items[1]]; // Match the retry
  assert.deepEqual(quickReview(items, matches).selection.map(i => i.id), [2, 1, 4]);

  const futureOnly = [{ id: 5, daysUntilReview: 10 }];
  assert.deepEqual(quickReview(futureOnly, []).selection, [], 'Exclude future cards');

  const mixed = [
    { id: 1, daysUntilReview: 0, retryDue: true },
    { id: 2, daysUntilReview: 0, retryDue: false },
    { id: 3, daysUntilReview: 0, retryDue: false }
  ];
  assert.deepEqual(quickReview(mixed, []).selection.map(i => i.id), [1, 2, 3]);

  const stable = [
    { id: 10, daysUntilReview: 0, retryDue: false },
    { id: 11, daysUntilReview: 0, retryDue: false }
  ];
  assert.deepEqual(quickReview(stable, []).selection.map(i => i.id), [10, 11]);

  const limit = [
    { id: 1, daysUntilReview: 0, retryDue: true },
    { id: 2, daysUntilReview: 0, retryDue: false },
    { id: 3, daysUntilReview: 0, retryDue: false },
    { id: 4, daysUntilReview: 0, retryDue: false }
  ];
  Object.freeze(limit);
  assert.deepEqual(quickReview(limit, [limit[3], limit[2]]).selection, [limit[0], limit[3], limit[2]]);
  assert.equal(quickReview(futureOnly, futureOnly).label, 'Nothing due');
});

test('saved missing-word prompts do not score an answer already visible in the title', () => {
  for (const [title, sentence, guess] of [
    ['Gravity is also called _____.', 'Gravity is also called gravity.', 'gravity'],
    ['_____ is the process of diffusion.', 'Diffusion is the process of diffusion.', 'diffusion'],
    ['[PHOTOSYNTHESIS] _____ converts light energy.', 'Photosynthesis converts light energy.', 'photosynthesis'],
    ['The word \uFF27\uFF52\uFF41\uFF56\uFF49\uFF54\uFF59 is _____.', 'The word \uFF27\uFF52\uFF41\uFF56\uFF49\uFF54\uFF59 is Gravity.', 'gravity'],
  ]) {
    assert.equal(checkRecallWord({ kind: 'practice', title }, sentence, guess), null);
  }
});

test('ordinary hidden words still receive exact-source feedback', () => {
  const item = { kind: 'practice', title: '[Physics] _____ attracts objects.' };
  assert.deepEqual(checkRecallWord(item, 'Gravity attracts objects.', ' GRAVITY '), { answer: 'Gravity', matched: true });
  assert.deepEqual(checkRecallWord(item, 'Gravity attracts objects.', 'friction'), { answer: 'Gravity', matched: false });
});
