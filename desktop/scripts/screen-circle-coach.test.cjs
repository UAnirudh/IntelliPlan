const makeCircleCoach = require('../src/screen-circle-coach');
const assert = require('node:assert/strict');
const test = require('node:test');

test('Circle Coach Logic', async (t) => {
  await t.test('Correctness and Completion logic', () => {
    const coach = makeCircleCoach('3x + 4 = 19');

    const firstAttempt = coach.check('5');
    assert.equal(firstAttempt.correct, false);
    assert.equal(firstAttempt.done, false);

    const secondAttempt = coach.check('15');
    assert.equal(secondAttempt.correct, true);
    assert.equal(secondAttempt.done, false);

    const thirdAttempt = coach.check('5');
    assert.equal(thirdAttempt.done, true);
  });

  await t.test('Equation: 4X − 3 = -11 (Solution is -2)', () => {
    const coach = makeCircleCoach('4X - 3 = -11');

    const first = coach.check('-8');
    assert.equal(first.correct, true);

    const second = coach.check('-2');
    assert.equal(second.correct, true);
  });

  await t.test('Zero solution', () => {
    const coach = makeCircleCoach('2x + 5 = 5');
    const result = coach.check('0');
    assert.equal(result.correct, true);
  });

  await t.test('Malformed and Invalid Inputs', () => {
    assert.equal(makeCircleCoach('3x + 4 = 19.5'), null);
    assert.equal(makeCircleCoach('3x + 4'), null);
    assert.equal(makeCircleCoach('0x + 4 = 19'), null);
    assert.equal(makeCircleCoach('1x + 4 = 19'), null);
    assert.equal(makeCircleCoach('3x + 1 = 5'), null);
  });

  await t.test('Partial numeric input', () => {
    const coach = makeCircleCoach('3x + 4 = 19');
    const result = coach.check('15foo');
    assert.equal(result.correct, false);
  });
});

test('reject invalid or oversized crop headers before launching OCR', async () => {
  const { validCrop, readEquation } = require('../src/screen-ocr');
  const png = Buffer.alloc(24);
  png.write('89504e470d0a1a0a0000000d49484452', 'hex');
  png.writeUInt32BE(300, 16);
  png.writeUInt32BE(100, 20);
  const encoded = () => png.toString('base64');
  assert.equal(validCrop(encoded()), true);
  assert.equal(await readEquation(encoded(), AbortSignal.abort()), '');
  for (const invalid of [null, '', 'abc', encoded() + '!', 'a'.repeat(2097153)]) {
    assert.equal(validCrop(invalid), false);
  }
  png.writeUInt32BE(2049, 16);
  assert.equal(validCrop(encoded()), false);
  png.writeUInt32BE(12, 16);
  assert.equal(validCrop(encoded()), false);
});

test('similar equations preserve the operation and solution sign', () => {
  for (const [text, coefficient, op, original] of [['3x + 4 = 19', 3, '+', 5], ['4x - 3 = -11', 4, '-', -2]]) {
    for (const seed of [0, .15, .45, .999]) {
      const equation = makeCircleCoach(text).similar(() => seed);
      const [, a, sign, b, c] = equation.match(/^(\d+)x ([+-]) (\d+) = (-?\d+)$/);

      const coeffA = Number(a);
      const coeffB = Number(b);
      const constC = Number(c);

      assert.equal(coeffA, coefficient);
      assert.equal(sign, op);

      const answer = (constC - (sign === '+' ? coeffB : -coeffB)) / coeffA;

      assert.notEqual(answer, original);
      assert.equal(Math.sign(answer), Math.sign(original));
      assert.equal(makeCircleCoach(equation).checkSolo(String(answer)).done, true);
    }
  }
});

test('solo feedback', () => {
  const coach = makeCircleCoach('3x + 4 = 19');
  assert.match(coach.checkSolo('15').message, /divid/i);
  assert.equal(coach.checkSolo('5abc').correct, false);
  assert.equal(coach.checkSolo('5').done, true);
});
