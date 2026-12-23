const test = require('node:test');
const assert = require('node:assert/strict');
const { skillRound } = require('../src/study-skill-round');

test('skillRound logic', async (t) => {
    await t.test('returns null when selected is not due', () => {
        const result = { today: 100, records: [{ level: 1, due: 200, stage: 0 }] };
        assert.strictEqual(skillRound(1, result), null);
    });

    await t.test('prioritization: level first, then stage, then oldest, then level', () => {
        const result = {
            today: 100,
            records: [
                { level: 2, due: 91, stage: 3 },
                { level: 1, due: 94, stage: 2 },
                { level: 4, due: 99, stage: 0 },
                { level: 3, due: 96, stage: 0 },
                { level: 3, due: 96, stage: 0 },
                { level: 5, due: 101, stage: 0 },
            ]
        };
        const round = skillRound(1, result);
        assert.strictEqual(round.level, 1);
        assert.strictEqual(round.position, 1);
        assert.strictEqual(round.total, 3);
        assert.strictEqual(round.nextLevel, 3);
        assert.strictEqual(round.advance(result), 3);
        assert.strictEqual(round.position, 2);
        assert.strictEqual(round.advance(result), 4);
        assert.strictEqual(round.advance(result), null);
    });

    await t.test('advance drops completed or removed skills and never adds new ones', () => {
        const records = [1, 2, 3].map(level => ({level, due: 1, stage: 0}));
        const round = skillRound(1, {today: 1, records});
        assert.strictEqual(round.advance({today: 1, records: [
            records[0], {...records[1], due: 2}, {...records[2], level: 4},
        ]}), null);
        assert.strictEqual(round.total, 1);
    });
});

test('mixed practice prioritizes repeated help within a stage and respects the selected skill', () => {
  const records = [
    {level: 3, due: 99, stage: 1},
    {level: 4, due: 100, stage: 1, recent: '010'},
    {level: 5, due: 99, stage: 2},
  ];
  const round = skillRound(5, {today: 100, records});
  assert.equal(round.level, 5);
  assert.equal(round.nextLevel, 4);
});
