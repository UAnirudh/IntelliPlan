const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeRetryDetector, retryBounds, retryPlan, localCoachingStep, subjectCoachingStep, reasoningReview, makeGuideScratch, makeEquationPractice } = require('../src/screen-retry.js');

test('localCoachingStep returns correct steps for simpler style', () => {
  const step0 = localCoachingStep('simpler', 0);
  assert.ok(step0.title.includes('Break'));
  assert.ok(step0.prompt.includes('first thing'));

  const step1 = localCoachingStep('simpler', 1);
  assert.ok(step1.title.includes('Solve'));
  assert.ok(step1.prompt.includes('one step'));

  const step2 = localCoachingStep('simpler', 2);
  assert.ok(step2.title.includes('Try it yourself'));
  assert.ok(step2.prompt.includes('without looking'));
});

test('localCoachingStep returns correct steps for practice style', () => {
  const step0 = localCoachingStep('practice', 0);
  assert.ok(step0.title.includes('Change'));
  assert.ok(step0.prompt.includes('one number'));

  const step1 = localCoachingStep('practice', 1);
  assert.ok(step1.title.includes('Try a new'));
  assert.ok(step1.prompt.includes('new version'));

  const step2 = localCoachingStep('practice', 2);
  assert.ok(step2.title.includes('Explain'));
  assert.ok(step2.prompt.includes('teach this'));
});

test('on-device coaching uses bounded steps and defaults to comparing attempts', () => {
  for (const index of [-1, 3, 1.5, '1', null]) assert.equal(localCoachingStep('hint', index), null);
  const titles = ['hint', 'simpler', 'practice'].flatMap(style =>
    [0, 1, 2].map(i => localCoachingStep(style, i).title));
  assert.equal(new Set(titles).size, titles.length);
  assert.deepEqual(localCoachingStep('__proto__', 0), localCoachingStep('hint', 0));
  assert.match(localCoachingStep(null, 0).prompt, /two attempts/);
});

test('retryBounds centers a fixed-size suggestion and clamps it at the edges', () => {
  const center = { x: 80, y: 60 };
  for (const point of [null, {}, { x: -1, y: 3 }, { x: 160, y: 0 }, { x: NaN, y: 1 }]) {
    assert.equal(retryBounds(center, point, 160, 120), null);
  }
  assert.equal(retryBounds(center, center, 321, 120), null);
  assert.deepEqual(retryBounds(center, center, 160, 120), { left: 22, top: 32, right: 78, bottom: 68 });
  for (const [x, y, left, top] of [[0, 0, 0, 0], [319, 319, 44, 64]]) {
    assert.deepEqual(retryBounds({ x, y }, { x, y }, 320, 320), { left, top, right: left + 56, bottom: top + 36 });
  }
});

test('retryPlan valid styles', () => {
  const styles = ['simpler', 'practice', 'hint'];
  for (const style of styles) {
    const result = retryPlan(style);
    assert.ok(result);
    assert.strictEqual(result.guide, style);
    assert.ok(typeof result.label === 'string');
    assert.ok(typeof result.tip === 'string');
  }
});

test('retryPlan default behavior', () => {
  // Unknown style defaults to hint
  const result1 = retryPlan('unknown');
  assert.ok(result1);
  assert.strictEqual(result1.guide, 'hint');

  // Missing parameter defaults to hint
  const result2 = retryPlan();
  assert.ok(result2);
  assert.strictEqual(result2.guide, 'hint');

  // Empty string defaults to hint
  const result3 = retryPlan('');
  assert.ok(result3);
  assert.strictEqual(result3.guide, 'hint');
});

test('retryPlan non-empty strings', () => {
  const result = retryPlan('simpler');
  assert.ok(result);
  assert.ok(typeof result.label === 'string' && result.label.length > 0);
  assert.ok(typeof result.tip === 'string' && result.tip.length > 0);
});

test('retry detector detects local changes within 60s', () => {
  const d = makeRetryDetector();

  const width = 160;
  const height = 120;
  const whiteFrame = new Uint8ClampedArray(width * height * 4).fill(255);
  function rectangle(size) {
    const frame = whiteFrame.slice();
    for (let y = 36; y < 48; y++) {
      for (let x = 32; x < 32 + size; x++) {
        const idx = (y * width + x) * 4;
        frame.fill(0, idx, idx + 3);
      }
    }
    return frame;
  }
  const rectB = rectangle(24);
  const rectC = rectangle(32);
  const nowMs = 0;

  // Test sequence: A, B, A, C, A every 2000ms
  assert.strictEqual(d.sample(whiteFrame, width, height, nowMs), false);
  assert.strictEqual(d.sample(rectB, width, height, nowMs + 2000), false);
  assert.strictEqual(d.sample(whiteFrame, width, height, nowMs + 4000), false);
  assert.strictEqual(d.sample(rectC, width, height, nowMs + 6000), false);
  let area;
  assert.strictEqual(d.sample(whiteFrame, width, height, nowMs + 8000, value => { area = value; }), true);
  assert.deepEqual(area, { left: 0, top: 17, right: 56, bottom: 53 });
});

test('unrelated screen changes, repeated blinking, and stale comparisons do not offer help', () => {
  const base = new Uint8ClampedArray(160 * 120 * 4).fill(255);
  const patch = (start, length) => base.slice().fill(0, start * 4, (start + length) * 4);
  const first = patch(0, 100);
  const second = patch(0, 115);
  for (const other of [first, patch(16000, 115), patch(0, 4000), patch(0, 8)]) {
    const d = makeRetryDetector();
    [base, first, base, other, base].forEach((frame, i) =>
      assert.equal(d.sample(frame, 160, 120, i * 2000), false));
  }
  for (const interruption of ['pause', 'gap', 'resize', 'time', 'expiry']) {
    const d = makeRetryDetector();
    const feed = (frame, time) => assert.equal(d.sample(frame, 160, 120, time), false);
    feed(base, 0);
    feed(first, 2000);
    feed(base, 4000);
    let now = 6000;
    if (interruption === 'pause') d.reset();
    if (interruption === 'gap') now = 13000;
    if (interruption === 'resize') d.sample(base, 120, 160, 5000);
    if (interruption === 'time') now = 0;
    if (interruption === 'expiry') {
      for (; now <= 60000; now += 2000) feed(base, now);
    }
    feed(second, now);
    feed(base, now + 2000);
  }
});

test('subject guides have twelve distinct steps and reject invalid selections', () => {
  const prompts = new Set();
  for (const sub of ['math', 'writing', 'reading', 'science']) {
    for (const i of [0, 1, 2]) {
      const result = subjectCoachingStep(sub, i);
      assert.ok(result !== null, `Failed for ${sub} at ${i}`);
      assert.strictEqual(typeof result.title, 'string');
      assert.strictEqual(typeof result.prompt, 'string');
      assert.ok(result.title.length > 0, 'Title should not be empty');
      assert.ok(result.prompt.length > 0, 'Prompt should not be empty');
      assert.ok(result.prompt.length < 160, 'Prompt too long');
      prompts.add(result.prompt);
    }
  }
  assert.equal(prompts.size, 12);
  assert.strictEqual(subjectCoachingStep('unknown', 0), null);
  assert.strictEqual(subjectCoachingStep('', 0), null);
  assert.strictEqual(subjectCoachingStep(null, 0), null);
  assert.strictEqual(subjectCoachingStep('math', -1), null);
  assert.strictEqual(subjectCoachingStep('math', 3), null);
  assert.strictEqual(subjectCoachingStep('math', 1.5), null);
  assert.strictEqual(subjectCoachingStep('__proto__', 0), null);
  assert.strictEqual(subjectCoachingStep('constructor', 0), null);
});

test('walkthrough scratch answers follow their step and clear together', () => {
  const field = { value: '', hidden: true, addEventListener(name, fn) { this[name] = fn; } };
  const counter = {};
  const guide = makeGuideScratch(field, counter);
  guide.show(0);
  field.value = '  Answer 1  ';
  field.input();
  assert.strictEqual(guide.summary(), 'Clears on close · 1 of 3 written');

  guide.show(1);
  field.value = 'Answer 2';
  field.input();
  assert.strictEqual(guide.summary(), 'Clears on close · 2 of 3 written');

  guide.show(2);
  field.value = '   '; // Empty/Whitespace
  field.input();
  assert.strictEqual(guide.summary(), 'Clears on close · 2 of 3 written');
  guide.show(0);
  assert.equal(field.value, '  Answer 1  ');
  guide.clear();
  assert.equal(field.hidden, true);
  assert.equal(counter.hidden, true);
  guide.show(1);
  assert.equal(field.value, '');
  guide.show(1.5);
  assert.equal(field.hidden, true);
});

test('equation practice basic flow and invalid input handling', () => {
  const p = makeEquationPractice(() => 0);
  p.next();
  assert.deepEqual(p.current(), { equation: '2x + 1 = 5', level: 1, solved: false });
  assert.strictEqual(p.check('2abc').correct, false);
  assert.strictEqual(p.check('2.0').correct, false);
  assert.strictEqual(p.check('2').correct, true);
  p.next();
  assert.strictEqual(p.current().level, 2);
});

test('equation practice unicode handling and progression', () => {
  const p = makeEquationPractice(() => 0);
  assert.strictEqual(p.check('2').correct, true);
  p.next();
  assert.strictEqual(p.check('1').correct, true);
  p.next();
  const previous = p.current().equation;
  assert.strictEqual(p.check('−1').correct, true); // Unicode minus
  p.next();
  assert.strictEqual(p.current().level, 4);
  assert.notEqual(p.current().equation, previous);
});

test('equation practice incorrect attempts and level regression', () => {
  const p = makeEquationPractice(() => 0);
  assert.strictEqual(p.check('2').correct, true);
  p.next();
  assert.strictEqual(p.check('99').correct, false);
  assert.strictEqual(p.check('88').correct, false);
  assert.strictEqual(p.check('1').correct, true);
  p.next();
  assert.strictEqual(p.current().level, 1);
});

test('equation hints target the operation still needed and do not advance early', () => {
  const p = makeEquationPractice(() => 0);
  assert.match(p.check('4').message, /Divide both sides by 2/);
  p.next();
  assert.equal(p.current().solved, false);
  assert.match(p.check('2').message, /2 × .2. \+ 1 = 5/);
  p.next();
  assert.equal(p.current().level, 1);
  assert.match(p.check('0').message, /Subtract 1/);
  assert.match(p.check('0').message, /2x = 6/);
});

test('practice initialization and progression', () => {
  // Verify invalid starts default to 1
  const gameInvalid = makeEquationPractice(() => 0.3, 0);
  assert.equal(gameInvalid.current().level, 1);

  // Verify valid starts
  [1, 2, 3, 4, 5, 6].forEach(lvl => {
    const game = makeEquationPractice(() => 0.5, lvl);
    assert.equal(game.current().level, lvl);
  });

  // Verify recommendedLevel equals current().level before solving
  const gameInit = makeEquationPractice(() => 0.5, 1);
  assert.equal(gameInit.recommendedLevel(), gameInit.current().level);
  for (const [level, answer] of [[1, '2'], [2, '1'], [3, '-1']]) {
    const game = makeEquationPractice(() => 0, level);
    assert.ok(game.check(answer).correct);
    const recommended = game.recommendedLevel();
    assert.equal(recommended, Math.min(level + 1, 4));
    assert.equal(game.current().level, level);
    game.next();
    assert.equal(game.current().level, recommended);
  }
});

test('level 4 builds hints from the reduced equation and eases after misses', () => {
  const game = makeEquationPractice(() => 0, 4);
  assert.equal(game.current().equation, '5x - 10 = 2x - 13');
  const firstCheck = game.check('0');
  assert.match(firstCheck.message, /subtract 2x/i);
  assert.match(game.check('0').message, /3x - 10 = -13/);
  assert.match(game.check('0').message, /divide/i);
  const result = game.check('-1');
  assert.equal(result.correct, true);
  assert.equal(result.message, 'Correct. 5 × (-1) - 10 = 2 × (-1) - 13');
  assert.equal(game.recommendedLevel(), 3);
  game.next();
  assert.equal(game.current().level, 3);
});

test('level 4 agrees with the screen coach and varies consecutive answers', () => {
  const coach = require('../src/screen-circle-coach');
  for (const seed of [0, .1, .25, .55, .999]) {
    const game = makeEquationPractice(() => seed, 4);
    const answer = String(-Math.floor(seed * 10) - 1);
    assert.ok(coach(game.current().equation).checkSolo(answer).done);
    assert.ok(game.check(answer).correct);
    game.next();
    assert.equal(game.current().level, 5);
    assert.equal(game.check(answer).correct, false);
  }
});

test('level 5 agrees with the screen coach and varies consecutive answers', () => {
  const coach = require('../src/screen-circle-coach');
  for (const seed of [0, .1, .25, .55, .999]) {
    const game = makeEquationPractice(() => seed, 5);
    const firstAnswer = String(-Math.floor(seed * 10) - 1);
    const checkResult = game.check(firstAnswer);
    assert.ok(checkResult.correct);
    game.next();
    assert.equal(game.current().level, 6);
    const secondCheck = game.check(firstAnswer);
    assert.equal(secondCheck.correct, false);
    assert.ok(coach(game.current().equation).checkSolo(firstAnswer).correct === false);
  }
});

test('level 5 offers a shortcut after division and scales back after repeated misses', () => {
  const game = makeEquationPractice(() => 0, 5);
  assert.equal(game.current().equation, '3(x - 10) = -33');
  assert.match(makeEquationPractice(() => 0, 5).check('-11').message, /Add 10/);
  assert.match(game.check('0').message, /Multiply/);
  assert.match(game.check('0').message, /3x - 30 = -33/);
  assert.match(game.check('0').message, /Divide/);
  assert.equal(game.check('-1').message, 'Correct. 3 × ((-1) - 10) = -33');
  assert.equal(game.recommendedLevel(), 4);
});

test('level 6 division reviews agree with circle coach', () => {
  const coach = require('../src/screen-circle-coach');
  for (const seed of [0, .1, .55, .999]) {
    const game = makeEquationPractice(() => seed, 6);
    const eq = game.current().equation;
    const match = eq.match(/^x \/ (\d+) ([+-]) (\d+) = (-?\d+)$/);
    const divisor = parseInt(match[1]);
    const sign = match[2];
    const offset = parseInt(match[3]);
    const rhs = parseInt(match[4]);
    const x = divisor * (rhs - (sign === '+' ? offset : -offset));

    assert.ok(coach(eq).checkSolo(String(x)).correct);
    assert.ok(game.check(String(x)).correct);
    assert.ok(game.independent());

    game.next();
    assert.equal(game.current().level, 6);
    assert.equal(game.check(String(x)).correct, false);
  }
});

test('division feedback messages and recommended level', () => {
  const game = makeEquationPractice(() => 0, 6);
  // Equation: x / 3 - 10 = -11 -> x = 3 * (-11 + 10) = -3

  const res0 = game.check('0');
  assert.ok(res0.message.match(/Add 10/));

  const resNeg1 = game.check('-1');
  assert.ok(/multiply/i.test(resNeg1.message));

  const resNeg3 = game.check('-3');
  assert.ok(resNeg3.correct);

  assert.equal(game.recommendedLevel(), 5);
});

test('negative coefficient practice distinguishes sign mistakes from independent retries', () => {
  function solve(game) {
    const [, a, op, b, c] = game.current().equation.match(/^(-\d+)x ([+-]) (\d+) = (-?\d+)$/);
    return (Number(c) - Number(op + b)) / Number(a);
  }
  for (const seed of [0, .25, .5, .99]) {
    const game = makeEquationPractice(() => seed, 11);
    const x = solve(game);
    assert.match(game.check(String(-x)).message, /sign/);
    assert.match(game.hint(), /Divide both sides by -/);
    assert.equal(game.check(String(x)).correct, true);
    assert.equal(game.independent(), false);
    game.retry();
    const next = solve(game);
    assert.notEqual(x, next);
    assert.equal(game.check(String(next)).correct, true);
    assert.equal(game.independent(), true);
  }
});

const reasoningCases = [
  {
    name: "Valid Reading - Default Transfer",
    subject: "reading",
    answers: ["The book is about courage.", "The hero faces a dragon.", "It reminds me of my own life."],
    expected: { target: 2 }
  },
  {
    name: "Valid Writing - Missing Answer",
    subject: "writing",
    answers: ["", "The sun is hot.", "Heat causes expansion."],
    expected: { target: 0 }
  },
  {
    name: "Valid Science - Repeated Answer",
    subject: "science",
    answers: ["Water boils at 100C", "Water boils at 100C", "Heat adds energy."],
    expected: { target: 1 }
  },
  {
    name: "Invalid Subject",
    subject: "math",
    answers: ["1", "2", "3"],
    expected: null
  },
  {
    name: "Invalid Length",
    subject: "reading",
    answers: ["1", "2"],
    expected: null
  }
];

reasoningCases.forEach(tc => test(tc.name, () => {
  const result = reasoningReview(tc.subject, tc.answers);
  if (tc.expected === null) {
    assert.strictEqual(result, null, `Failed ${tc.name}`);
  } else {
    assert.strictEqual(result.target, tc.expected.target, `Failed ${tc.name}`);
    assert.ok(Array.isArray(result.rows), `Failed ${tc.name} (rows missing)`);
  }
}));

test('local self-check preserves multilingual text and distinguishes signed measurements', () => {
  assert.match(reasoningReview('reading', ['樹木', '葉', '植物']).prompt, /main idea/);
  assert.match(reasoningReview('science', ['-5 C', '5 C', 'change']).prompt, /challenge/);
  assert.equal(reasoningReview('writing', ['Café', 'ＣＡＦÉ!', 'explanation']).target, 1);
  assert.match(reasoningReview('reading', ['A', 'a.', '  ']).prompt, /blank/);
  assert.equal(reasoningReview('writing', ['a'.repeat(501), 'b', 'c']), null);
  assert.equal(reasoningReview('__proto__', ['a', 'b', 'c']), null);
});
