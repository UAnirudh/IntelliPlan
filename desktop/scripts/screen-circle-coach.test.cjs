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

test('fractional support - makeCircleCoach', () => {
  const coach = makeCircleCoach('3x + 1 = 5');
  assert.equal(coach.check('4').correct, true);
  const result = coach.check('8/6');
  assert.equal(result.done, true);
  assert.ok(result.message.includes('4/3'));
});

test('fractional support - checkSolo', () => {
  const coach = makeCircleCoach('3x + 1 = 5');
  assert.equal(coach.checkSolo('1.333333').correct, false);
});

test('fractional support - negative half equivalents', () => {
  const coach = makeCircleCoach('2x + 1 = 0'); // Target is -0.5
  const validForms = ['-1/2', '-0.5', '-.5', '-2 / 4', '−1/2']; // Includes unicode minus

  validForms.forEach(form => {
    const result = coach.checkSolo(form);
    assert.equal(result.done, true, `Failed on ${form}`);
  });
});

test('fractional support - bad formats', () => {
  const coach = makeCircleCoach('2x + 1 = 0');
  const badInputs = ['1/0', '-1/0', '-0.5000000', '-5e-1', '1/2^2', '0.5.', '1.33333333'];

  badInputs.forEach(input => {
    const result = coach.checkSolo(input);
    assert.equal(result.done, false);
  });
});

test('fractional support - sign hint and partial credit', () => {
  const coach = makeCircleCoach('2x + 1 = 0');
  const result = coach.checkSolo('1/2');
  assert.equal(result.done, false);
  assert.match(result.message, /sign/i);
});

test('practice keeps fraction denominator and sign', () => {
  const equations = ['6x + 2 = 6', '6x - 2 = -6', '99x - 3 = 19'];
  const seeds = [0, 0.25, 0.999];
  const expectedDenoms = [3, 3, 9];
  const expectedSigns = [1, -1, 1];
  const expectedValues = [4, -4, 22];
  equations.forEach((eq, idx) => {
    seeds.forEach(seed => {
      const coach = makeCircleCoach(eq);
      const generated = coach.similar(() => seed);
      const match = generated.match(/(\d+)x\s*([+-])\s*(\d+)\s*=\s*(-?\d+)/);
      const [, coeff, op, const1, res] = match;
      const a = parseInt(coeff);
      const b = parseInt(const1);
      const isolated = Number(res) + (op === '-' ? b : -b);
      const common = (val, den) => {
        const gcd = (x, y) => y === 0 ? x : gcd(y, x % y);
        return den / gcd(Math.abs(val), den);
      };
      const actualDenom = common(isolated, a);
      const actualSign = Math.sign(isolated);
      assert.strictEqual(actualDenom, expectedDenoms[idx]);
      assert.strictEqual(actualSign, expectedSigns[idx]);
      assert.notStrictEqual(isolated, expectedValues[idx]);
      const coach2 = makeCircleCoach(generated);
      assert.strictEqual(coach2.checkSolo(isolated + '/' + a).done, true);
    });
  });
});

test('two sides', () => {
  for (const [text, answers] of [
    ['5x + 3 = 2x + 15', ['3', '12', '4']],
    ['2x − 4 = 5x + 6', ['3', '-10', '-20/6']],
    ['x + 2 = 4x - 7', ['3', '9', '3']]
  ]) {
    const coach = makeCircleCoach(text);

    assert.equal(coach.checkSolo(answers.at(-1)).done, true);

    answers.forEach((answer, index) => {
      assert.ok(coach.prompt().includes('Step ' + (index + 1) + ' of 3'));
      assert.equal(coach.check('foo').correct, false);
      const result = coach.check(answer);
      assert.equal(result.correct, true);
      assert.equal(result.done, index === 2);
    });

    const similarCoach = makeCircleCoach(coach.similar(() => 0.5));
    assert.equal(similarCoach.checkSolo(answers.at(-1)).done, false);
  }
});

test('unit difference finishes without dividing by one and rejects ambiguous crops', () => {
  const coach = makeCircleCoach('2x + 1 = x - 3');
  assert.equal(coach.check('1').correct, true);
  assert.match(coach.prompt(), /Step 2 of 2/);
  assert.equal(coach.check('-4').done, true);
  for (const text of ['x+3=x+2','1 2x+4=3x+6','2x+1=3x+1000','2x+3=3x+5=4','2x+1=0x+5']) {
    assert.equal(makeCircleCoach(text), null);
  }
});

test('CircleCoach linear equation consistency', () => {
  const seeds = [0, 0.25, 0.99];
  const inputs = ['99x + 999 = 2x - 999', '2x - 999 = 99x + 999'];

  inputs.forEach(text => {
    seeds.forEach(seed => {
      const next = makeCircleCoach(text).similar(() => seed);

      // Anchored regex to capture ax + b = cx + d
      const match = next.toString().match(/^(\d+)x\s*([+-]\s*\d+)\s*=\s*(\d+)x\s*([+-]\s*\d+)$/);
      assert.ok(match, `Failed to parse: ${next}`);

      const [_, aStr, bStr, cStr, dStr] = match;
      const a = parseInt(aStr);
      const b = parseInt(bStr.replace(/\s+/g, ''));
      const c = parseInt(cStr);
      const d = parseInt(dStr.replace(/\s+/g, ''));

      // Equation: ax + b = cx + d  => (a-c)x = d-b
      let num = d - b;
      let den = a - c;

      if (den < 0) { num = -num; den = -den; }

      const solution = num + '/' + den;
      const coach = makeCircleCoach(next);
      assert.equal(coach.checkSolo(solution).done, true);

      assert.equal(coach.checkSolo('-1998/97').done, false);
    });
  });
});

test('Distribution: Step-by-step verification with coach.check', () => {
  const steps = [['2(x + 3) = 10',['6','4','2']],['5(x − 2) = −15',['−10','-5','-1']],['12(x+1)=4',['12','-8','-2/3']]];

  for (const [expression, answers] of steps) {
    const coach = makeCircleCoach(expression);
    for (const [i, answer] of answers.entries()) {
      assert.equal(coach.check('0').correct, false);
      assert.equal(coach.check(answer + '!').correct, false);
      assert.ok(coach.prompt().startsWith('Step ' + (i + 1) + ' of 3'));
      const result = coach.check(answer);
      assert.equal(result.correct, true);
      assert.equal(result.done, i === 2);
    }
    assert.equal(coach.checkSolo(answers[2]).done, true);
  }
});

test('Distribution: makeCircleCoach returns null for invalid expressions', () => {
  const invalidExpressions = [
    '1(x+2)=1',
    '100(x+1)=1',
    '2(x+100)=1',
    '2(x+0)=1',
    '2(2x+1)=4',
    '2(x+1=4',
    '2(x+1)=4!',
    '2(x+1)=10000'
  ];

  for (const expr of invalidExpressions) {
    const result = makeCircleCoach(expr);
    assert.strictEqual(result, null);
  }
});

test('Distribution: Large coefficients and parsing verification', () => {
  const testCases = [-9999, 9999, 5];

  for (const c of testCases) {
    const expression = `99(x - 99) = ${c}`;
    const coach = makeCircleCoach(expression);

    // Verify the coach is created successfully (not null)
    assert.notStrictEqual(coach, null);

    const next = coach.similar(() => 0.99);
    const newC = Number(next.split('=')[1]);
    assert.equal(Math.abs(newC - c), 99);
    assert.ok(Math.abs(newC) <= 9999);
    const result = makeCircleCoach(next).checkSolo((newC + 9801) + '/99');
    assert.strictEqual(result.correct, true);
    assert.strictEqual(result.done, true);
  }
});

test('check(string) sequence for x / 3 + 4 = 9', () => {
  const coach = makeCircleCoach('x / 3 + 4 = 9');
  assert.match(coach.prompt(), /Step 1 of 2/);
  assert.equal(coach.check('13').correct, false);
  const res1 = coach.check('5');
  assert.match(coach.prompt(), /Step 2 of 2/);
  assert.equal(res1.correct, true);
  assert.equal(res1.done, false);
  const res2 = coach.check('15');
  assert.equal(res2.correct, true);
  assert.equal(res2.done, true);
});

test('checkSolo(string) independent final', () => {
  const coach = makeCircleCoach('x / 3 + 4 = 9');
  const res = coach.checkSolo('15');
  assert.equal(res.correct, true);
  assert.equal(res.done, true);
});

test('similar() generates new parseable equation with RHS +/-1', () => {
  const coach = makeCircleCoach('x / 3 + 4 = 9');
  const newEq = coach.similar();
  assert.ok(newEq.includes('x / 3 + 4 ='));
  const rhs = parseInt(newEq.split('=')[1].trim());
  assert.ok(rhs === 8 || rhs === 10);
});

test('mistake handling: 5/3', () => {
  const coach = makeCircleCoach('x / 3 + 4 = 9');
  coach.check('5');
  const res = coach.check('5/3');
  assert.match(res.message, /multiply/i);
  assert.equal(coach.check('15.000001').correct, false);
  assert.equal(coach.check('30/2').done, true);
  assert.strictEqual(res.correct, false);
});

test('negative X: x / 4 - 3 = -8', () => {
  const coach = makeCircleCoach('X \u00f7 4 \u2212 3 = -8');
  const res1 = coach.check('-5');
  assert.equal(coach.check('-20').done, true);
  assert.strictEqual(res1.correct, true);
});

test('zero solution', () => {
  const coach = makeCircleCoach('x / 5 + 1 = 1');
  const res = coach.checkSolo('0');
  assert.strictEqual(res.correct, true);
});

test('99 divisor with -9999 RHS and +999', () => {
  const coach = makeCircleCoach('x / 99 + 999 = -9999');
  const res = coach.checkSolo(String((-9999 - 999) * 99));
  assert.strictEqual(res.correct, true);
});

test('regenerated practice boundary', () => {
  const coach = makeCircleCoach('x / 2 + 1 = 9999');
  const newEq = coach.similar();
  assert.ok(newEq.includes('x / 2 + 1 ='));
  const rhs = parseInt(newEq.split('=')[1].trim());
  assert.equal(rhs, 9998);
  assert.equal(makeCircleCoach(newEq).checkSolo('19994').done, true);
});

test('invalid denominators 0, 1, 100', () => {
  assert.strictEqual(makeCircleCoach('x / 0 + 1 = 2'), null);
  assert.strictEqual(makeCircleCoach('x / 1 + 1 = 2'), null);
  assert.strictEqual(makeCircleCoach('x / 100 + 1 = 2'), null);
});

test('one-step division needs no offset', () => {
  assert.equal(makeCircleCoach('x / 3 = 9').check('27').done, true);
});

test('trailing junk return null', () => {
  assert.strictEqual(makeCircleCoach('x / 3 + 4 = 9 junk'), null);
});

const { makeEquationPractice } = require('../src/screen-retry');
const testCases = [
    ['x + 5 = 2', '-3', 7],
    ['X − 4 = -4', '0', 8],
    ['6x = 4', '2/3', 9],
    ['x ÷ 3 = -5', '-15', 10]
];

for (const [text, answer, level] of testCases) {
  test(`one-step skill ${level} supports guided and independent review`, () => {
    const coach = makeCircleCoach(text);

    assert.strictEqual(coach.level, level, `Level mismatch for "${text}"`);

    const checkResult = coach.check('999');
    assert.strictEqual(checkResult.correct, false, "Should be incorrect for 999");

    assert.equal(coach.check(answer).done, true);
    const similar = makeCircleCoach(coach.similar(() => 0));
    assert.equal(similar.level, level);
    assert.equal(similar.checkSolo(answer).correct, false);
    const soloCheck = coach.checkSolo(answer);
    assert.strictEqual(soloCheck.correct, true, "Should be correct for provided answer");

    const game = makeEquationPractice(() => 0, level);

    assert.equal(makeCircleCoach(game.current().equation).level, level);
    const hint1 = game.hint();
    const hint2 = game.hint();
    assert(hint1 && hint1.length > 0, "First hint empty");
    assert(hint2 && hint2.length > 0, "Second hint empty");
    assert.equal(game.check(level === 10 ? '-20' : '-10').correct, true);
    game.retry();
    assert.equal(game.check(level === 10 ? '-18' : '-9').correct, true);
    assert.equal(game.independent(), true);
  });
}

test('one-step follow-ups stay within the OCR limits', () => {
  for (const rhs of [-9999, 9999]) {
    for (const seed of [0, 0.99]) {
      for (const lhs of ['99x', 'x / 99', 'x + 999', 'x - 999']) {
        const equation = `${lhs} = ${rhs}`;
        const coach = makeCircleCoach(equation);
        const next = coach.similar(() => seed);

        assert.notEqual(next, equation);
        assert.equal(makeCircleCoach(next).level, coach.level);
      }
    }
  }
});

test('exact fraction 6x = 4 rejects rounded decimal but accepts fraction', () => {
  const coach = makeCircleCoach('6x = 4');

  assert.notEqual(coach.check('0.666667').correct, true);

  assert.equal(coach.check('4/6').correct, true);
});

test('one-step coach rejects ambiguous or invalid input', () => {
  for (const input of ['0x = 3', '100x = 3', 'x / 0 = 3', 'x / 1 = 2', 'x + 2 = 5 junk', 'x - 1000 = 4']) {
    assert.equal(makeCircleCoach(input), null);
  }
});

test('negative coefficients keep signs through isolation, division and transfer', () => {
  for (const [eq, isolated, solution] of [
    ['-3x + 4 = 19', '15', '-5'],
    ['−2x - 3 = -10', '-7', '7/2'],
    ['-x + 5 = 0', '-5', '5'],
    ['-3x - 4 = -4', '0', '0'],
    ['-99x + 999 = -9999', '-10998', '10998/99']
  ]) {
    const coach = makeCircleCoach(eq);
    assert.equal(coach.level, 11);
    assert.equal(coach.check(isolated).correct, true);
    assert.match(coach.prompt(), /Divide both sides by -/);
    assert.equal(coach.check(solution).done, true);
    assert.equal(coach.checkSolo(solution).done, true);
    const similar = makeCircleCoach(coach.similar(() => .25));
    assert.equal(similar.level, 11);
    assert.equal(similar.checkSolo(solution).correct, false);
  }
  const example = makeCircleCoach('-3x + 4 = 19');
  assert.match(example.check('23').message, /subtract 4/);
  assert.match(example.checkSolo('5').message, /sign.*negative quotient/);
  assert.match(makeCircleCoach('-2x = 3').check('-1.5').message, /-3\/2/);
  assert.equal(makeCircleCoach('-x = 7').check('-7').done, true);
  for (const eq of ['--x = 4', '-0x + 2 = 5', '-100x = -2', '-2x / -4 = 8']) {
    assert.equal(makeCircleCoach(eq), null);
  }
});

test('guided focus follows accepted steps without showing the solution', () => {
  for (const [equation, targets, answers] of [
    ['3x + 4 = 19', ['+ 4', '3'], ['15', '5']],
    ['x / 3 + 4 = 9', ['+ 4', '/ 3'], ['5', '15']],
    ['3(x + 4) = 21', ['3', '+ 12', '3'], ['12', '9', '3']],
    ['5x + 3 = 2x + 15', ['2x', '+ 3', '3'], ['3', '12', '4']],
    ['x + 7 = 2x - 4', ['x', '- 4'], ['1', '11']],
    ['-3x + 4 = 19', ['+ 4', '-3'], ['15', '-5']],
    ['x - 9 = 2', ['- 9'], ['11']],
    ['x / 3 = 2', ['/ 3'], ['6']],
    ['4x = 20', ['4'], ['5']],
  ]) {
    const coach = makeCircleCoach(equation);
    assert.equal(coach.focus().join(''), equation);
    targets.forEach((target, index) => {
      const parts = coach.focus();
      assert.equal(parts[1], target);
      assert.equal(coach.check('wrong').correct, false);
      assert.deepEqual(coach.focus(), parts);
      const result = coach.check(answers[index]);
      assert.equal(result.correct, true);
      assert.equal(result.done, index === targets.length - 1);
    });
  }
});
