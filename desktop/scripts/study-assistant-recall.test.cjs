const { test } = require('node:test');
const assert = require('node:assert/strict');

const { chooseReview, relatedNotes, makeReviewRound, makeClozeCards } = require('../src/study-assistant-recall.js');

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
