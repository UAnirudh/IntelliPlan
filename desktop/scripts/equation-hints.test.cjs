'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeEquationPractice } = require('../src/screen-retry');

const answers = ['2', '1', '-1', '-1', '-1', '-3'];

for (let level = 1; level <= 6; level++) {
  test(`Level ${level} provides progressive hints and resets on next problem`, () => {
    const game = makeEquationPractice(() => 0, level);

    const firstHint = game.hint();
    assert.notStrictEqual(firstHint, '');
    assert.strictEqual(game.canHint(), true);

    const secondHint = game.hint();
    assert.notStrictEqual(secondHint, '');
    assert.notStrictEqual(secondHint, firstHint);

    if (level === 4 || level === 5) {
      assert.strictEqual(game.canHint(), true);
      const thirdHint = game.hint();
      assert.notStrictEqual(thirdHint, secondHint);
      assert.notStrictEqual(thirdHint, '');
    }
    assert.strictEqual(game.canHint(), false);
    assert.strictEqual(game.hint(), '');
    assert.strictEqual(game.check(answers[level - 1]).correct, true);
    assert.strictEqual(game.independent(), false);
    assert.strictEqual(game.recommendedLevel(), Math.max(1, level - 1));

    assert.strictEqual(game.hint(), '');
    game.next();
    assert.strictEqual(game.canHint(), true);
  });
}

test('one hint keeps the current level without marking an independent solve', () => {
  const game = makeEquationPractice(() => 0, 1);
  assert.match(game.hint(), /Subtract 1/);
  assert.equal(game.check('2').correct, true);
  assert.equal(game.independent(), false);
  assert.equal(game.recommendedLevel(), 1);
});

const newAnswers = ['3', '2', '-2', '-2', '-2', '-6'];

for (let level = 1; level <= 6; level++) {
  test(`Level ${level} retry logic and independent solve`, () => {
    const game = makeEquationPractice(() => 0, level);

    const original = game.current();
    game.hint();
    game.hint();
    game.retry();
    assert.deepEqual(game.current(), original);
    assert.strictEqual(game.check(answers[level - 1]).correct, true);
    assert.strictEqual(game.independent(), false);

    game.retry();
    assert.strictEqual(game.current().level, level);
    assert.notStrictEqual(game.current().equation, original.equation);
    assert.strictEqual(game.canHint(), true);
    assert.strictEqual(game.check(newAnswers[level - 1]).correct, true);
    assert.strictEqual(game.independent(), true);
  });
}
