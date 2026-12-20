'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {groupCanvasAssignments: group, canvasCourseChoices} = require('../src/study-assistant-matches');

const base = {course:'Math',title:'Matrices',dueDate:'2026-12-01'};
const other = {...base,dueDate:'2026-12-08'};
const session = {kind:'running',course:' math ',title:'Matrices (part 2 of 3)'};
const exact = {...base,title:session.title};

test('repeated split assignments offer chronological choices without guessing across adjacent dates', () => {
  const rows = [
    {course:'Math', title:'Matrices', dueDate:'2026-12-02', selection:'A'},
    {course:'Math', title:'Matrices', dueDate:'2026-12-01', selection:'B'},
    {course:'Math', title:'Algebra', dueDate:'2026-12-03', selection:'C'}
  ];
  const result = group(Object.freeze(rows), { ...session, dueDate: base.dueDate });
  assert.equal(result.match, null);
  assert.deepEqual(result.choices.map(item => item.selection), ['B', 'A']);
  assert.notEqual(result.choices[0].label, result.choices[1].label);
  assert.deepEqual(group(rows, { ...session, signIn: true }).choices, []);
});

test('a deadline picker requires every candidate to have a distinct valid day and selection', () => {
  const rows = [{ ...base, selection: 'A' }, { ...other, selection: 'B' }];
  for (const invalid of [
    { dueDate: '2026-02-30' }, { dueDate: '' }, { dueDate: base.dueDate },
    { selection: 'A' }, { selection: '' },
  ]) {
    const extra = { ...base, selection: 'C', dueDate: '2026-12-20', ...invalid };
    assert.deepEqual(group([...rows, extra], session).choices, []);
  }
  assert.deepEqual(group(rows, { ...session, dueDate: base.dueDate }).choices, []);
});

test('group with single match and part extraction', () => {
  const result = group([base], session);
  assert.strictEqual(result.match, base);
  assert.strictEqual(result.part, 'Part 2 of 3');
});

test('group with exact match and no part', () => {
  const result = group([base, exact], session);
  assert.strictEqual(result.match, exact);
  assert.strictEqual(result.part, '');
});

test('group with multiple identical matches returns null', () => {
  const result = group([base, exact, {...exact}], session);
  assert.strictEqual(result.match, null);
});

test('group with ambiguous matches returns null', () => {
  const result = group([base, other], session);
  assert.strictEqual(result.match, null);
});

test('group with matching due date returns match', () => {
  const inputs = Object.freeze([base, other]);
  const result = group(inputs, {...session, dueDate: other.dueDate});
  assert.strictEqual(result.match, other);
  assert.strictEqual(result.matches[0], other);
  assert.deepStrictEqual(inputs, [base, other]);
});

test('group with empty due date returns null', () => {
  const result = group([base, {...other, dueDate: ''}], {...session, dueDate: base.dueDate});
  assert.strictEqual(result.match, null);
});

test('group with wrong course returns null', () => {
  const result = group([{...base, course: 'Physics'}], session);
  assert.strictEqual(result.match, null);
});

test('group with invalid part index returns null', () => {
  const result = group([base], {...session, title: 'Matrices (part 10 of 3)'});
  assert.strictEqual(result.match, null);
});

test('group with signIn or error returns null', () => {
  for (const flags of [{ kind: 'error' }, { signIn: true }, { error: 'Retry' }]) {
    assert.equal(group([base], { ...session, ...flags }).match, null);
  }
});

test('invalid, identical and adjacent dates never resolve duplicates', () => {
  for (const dueDate of ['2026-02-30', base.dueDate, '2026-12-02', '2026-11-30']) {
    assert.equal(group([base, { ...other, dueDate }], { ...session, dueDate: base.dueDate }).match, null);
  }
});

test('course suggestions show the nearest three unambiguous deadlines', () => {
  const today = '2023-10-25';

  assert.deepStrictEqual(canvasCourseChoices([], 'invalid-date'), [], 'Should return [] for invalid date');

  const data1 = [
    { selection: 'A', title: 'Task 1', dueDate: '2023-10-26' },
    { selection: 'B', title: 'Task 2', dueDate: '2023-10-25' },
    { selection: 'C', title: 'Task 3', dueDate: '2023-10-27' },
    { selection: 'D', title: 'Task 4', dueDate: '2023-10-25' },
  ];
  const result1 = canvasCourseChoices(Object.freeze(data1), today);
  assert.strictEqual(result1.length, 3, 'Should limit to 3 results');
  assert.strictEqual(result1[0].selection, 'B', 'Should be sorted by date (today first)');
  assert.strictEqual(result1[1].selection, 'D', 'Should be sorted by title on date tie');

  const data2 = [
    { selection: 'Past', title: 'Old', dueDate: '2020-01-01' },
    { selection: 'MissingTitle', dueDate: '2023-10-26' },
    { selection: 'NoDate', title: 'NoDate' },
    { selection: 'Valid', title: 'Valid', dueDate: '2023-10-26' },
  ];
  const result2 = canvasCourseChoices(data2, today);
  assert.strictEqual(result2.length, 1, 'Should skip past dates and malformed rows');
  assert.strictEqual(result2[0].selection, 'Valid');

  const data3 = [
    { selection: 'First', title: ' duplicate ', dueDate: '2023-10-26' },
    { selection: 'Second', title: 'Duplicate', dueDate: '2023-10-26' },
    { selection: 'Unique', title: 'Unique', dueDate: '2023-10-26' },
  ];
  const result3 = canvasCourseChoices(data3, today);
  assert.strictEqual(result3.length, 1, 'Should skip duplicate title/date combinations');
  assert.strictEqual(result3[0].selection, 'Unique');
  assert.match(result3[0].due, /UTC$/);
  assert.equal(result3[0].title, 'Unique');
  assert.deepEqual(canvasCourseChoices([data1[0], { ...data1[1], selection: 'A' }], today), []);
});

test('only a running course without a title match gets alternatives', () => {
  const row = { ...other, title: 'Quiz', selection: 'x' };
  const rows = [row, { ...row, course: 'Science', selection: 'y' }];
  assert.deepEqual(group(rows, session, base.dueDate).courseChoices.map(x => x.selection), ['x']);
  assert.deepEqual(group(rows, { ...session, kind: 'paused' }, base.dueDate).courseChoices, []);
  assert.deepEqual(group([...rows, base, base], session, base.dueDate).courseChoices, []);
});

test('A related assignment outside the nearest three comes first', () => {
  const session = { kind: 'running', course: 'Biology', title: 'Review cell division' };
  const items = [
    { title: 'Photosynthesis lab', course: 'Biology', dueDate: '2027-01-02', selection: 'a' },
    { title: 'Cell division lab', course: 'Biology', dueDate: '2027-01-10', selection: 'b' },
    { title: 'Mitosis notes', course: 'Biology', dueDate: '2027-01-03', selection: 'c' },
    { title: 'Generic task', course: 'Biology', dueDate: '2027-01-04', selection: 'd' }
  ];

  const topThree = group(items, session, '2027-01-01').courseChoices;

  assert.strictEqual(topThree[0].selection, 'b', 'Cell division lab should be first');
  assert.strictEqual(topThree[0].topicMatch, true);
});

test('Two shared terms preserve deadline order on ties', () => {
  const session = { kind: 'running', course: 'Biology', title: 'Review cell division' };
  const items = [
    { title: 'Cell division study', course: 'Biology', dueDate: '2027-01-02', selection: 'a' },
    { title: 'Cell division notes', course: 'Biology', dueDate: '2027-01-03', selection: 'b' },
    { title: 'Unrelated task', course: 'Biology', dueDate: '2027-01-04', selection: 'c' }
  ];

  const topThree = group(items, session, '2027-01-01').courseChoices;

  assert.strictEqual(topThree[0].selection, 'a');
  assert.strictEqual(topThree[1].selection, 'b');
  assert.strictEqual(topThree[0].topicMatch, true);
  assert.strictEqual(topThree[1].topicMatch, true);
});

test('Generic session labels do not suggest a topic', () => {
  const session = { kind: 'running', course: 'Biology', title: 'Review' };
  const items = [
    { title: 'Cell division', course: 'Biology', dueDate: '2027-01-02', selection: 'a' }
  ];

  const results = group(items, session, '2027-01-01').courseChoices;
  assert.strictEqual(results[0].topicMatch, false);
});

test('a distinctive word reorders the picker without selecting an assignment', () => {
  const session = { kind: 'next', course: 'Biology', title: 'Review Photosynthesis' };
  const date = '2027-01-01';

  const rows = [
    { title: 'Cell theory', course: 'Biology', dueDate: '2027-01-05', selection: 'a' },
    { title: 'Photosynthesis lab', course: 'Biology', dueDate: '2027-01-06', selection: 'b' }
  ];
  const result = group(rows, session, date);
  assert.equal(result.matches[0].title, 'Photosynthesis lab');
  assert.equal(result.matches[1].title, 'Cell theory');
  assert.equal(result.match, null);
  assert.deepEqual(result.courseChoices, []);

  const active = { ...session, kind: 'running' };
  const mixed = [...rows,
    { ...rows[1], course: 'Chemistry', selection: 'c' },
    { ...rows[1], dueDate: '2020-01-01', selection: 'd' },
  ];
  assert.deepEqual(group(mixed, active, date).courseChoices.map(x => [x.selection, x.topicMatch]),
    [['b', true], ['a', false]]);
  const repeated = [...rows, { ...rows[1], title: 'Photosynthesis basics', selection: 'e' }];
  assert.deepEqual(group(repeated, active, date).courseChoices.map(x => x.topicMatch), [false, false, false]);
});

test('numbered chapter outranks topic words and conflicting chapters', () => {
  const session = { kind: 'running', course: 'Biology', title: 'Review Chapter 4 cell structure' };
  const items = [
    { title: 'Chapter 5 cell structure', course: 'Biology', dueDate: '2027-01-01', selection: 'b' },
    { title: 'Ch. 04 notes', course: 'Biology', dueDate: '2027-01-03', selection: 'a' },
    { title: 'Cell structure notes', course: 'Biology', dueDate: '2027-01-02', selection: 'c' }
  ];
  const topThree = group(items, session, '2027-01-01').courseChoices;
  assert.deepEqual(topThree.map(x => x.selection), ['a', 'c', 'b']);
  assert.equal(topThree[0].unitLabel, 'Chapter 4');
  assert.equal(topThree[2].topicMatch, false);
});

test('section identifiers preserve trailing zeros', () => {
  const session = { kind: 'running', course: 'Biology', title: 'Review Section 2.10' };
  const items = [
    { title: 'Section 2.10 notes', course: 'Biology', dueDate: '2027-01-03', selection: 'a' },
    { title: 'Section 2.1 notes', course: 'Biology', dueDate: '2027-01-02', selection: 'b' }
  ];
  const topThree = group(items, session, '2027-01-01').courseChoices;
  assert.strictEqual(topThree[0].selection, 'a');
  assert.equal(topThree[0].unitLabel, 'Section 2.10');
  assert.equal(topThree[1].topicMatch, false);
});

test('ambiguous numbers, unrelated categories and conflicting subsections never boost a suggestion', () => {
  const active = { kind: 'running', title: 'Review Chapter 4 Section 2', course: 'Biology' };
  for (const title of ['Unit 4', 'Chapter 4-5', 'Chapter 4 and 5', 'Chapter 4, 5', 'Chapter 4/5',
    'Chapter 4A', 'Chapter 4.2B', 'Chapter 4.2.1', 'Chapter 4 Section 3', 'Chapter 4 Chapter 5', '2024 review']) {
    const row = { selection: 'a', title, course: 'Biology', dueDate: '2027-01-02' };
    const result = group([row], active, '2027-01-01');
    assert.equal(result.match, null);
    assert.equal(result.courseChoices[0].topicMatch, false, title);
  }
});

test('numbered suggestions reorder the picker without attaching, including next and paused sessions', () => {
  for (const type of ['Chapter', 'Unit', 'Lesson', 'Module', 'Lab', 'Section']) {
    const items = ['Other notes', type + ' 5', type + ' #04 exercise'].map((title, i) =>
      ({ selection: String(i), course: 'History', dueDate: '2027-02-0' + (i + 1), title }));
    for (const kind of ['running', 'next', 'paused']) {
      const result = group(items, { kind, course: 'History', title: type + ' 4 review' }, '2027-01-01');
      assert.equal(result.match, null);
      assert.equal(result.matches[0].selection, '2');
      if (kind === 'running') assert.equal(result.courseChoices[0].unitLabel, type + ' 4');
      else assert.deepEqual(result.courseChoices, []);
    }
  }
});
