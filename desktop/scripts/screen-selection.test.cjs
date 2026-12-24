const test = require('node:test');
const assert = require('node:assert/strict');
const { cropPixels, moveCrop, circleBounds, cropCorner, dragCorner, cropHandle, dragCrop } = require('../src/screen-selection');

test('cropPixels validates inputs', async (t) => {
  await t.test('rejects full frame', () => {
    assert.equal(cropPixels({ left: 0, top: 0, right: 100, bottom: 100 }, 100, 100), null,
      'Should reject full frame');
  });

  await t.test('rejects nonfinite values', () => {
    assert.equal(cropPixels({ left: NaN, top: 0, right: 50, bottom: 50 }, 100, 100), null,
      'Should reject NaN');
    assert.equal(cropPixels({ left: Infinity, top: 0, right: 50, bottom: 50 }, 100, 100), null,
      'Should reject Infinity');
  });

  await t.test('rejects tiny dimensions', () => {
    assert.equal(cropPixels({ left: 0, top: 0, right: 5, bottom: 5 }, 100, 100), null,
      'Should reject tiny width');
    assert.equal(cropPixels({ left: 0, top: 0, right: 50, bottom: 5 }, 100, 100), null,
      'Should reject tiny height');
  });

  await t.test('returns correct result for valid input', () => {
    const result = cropPixels({ left: 25, top: 25, right: 75, bottom: 75 }, 100, 100);
    assert.deepStrictEqual(result, { x: 25, y: 25, width: 50, height: 50 });
  });

  await t.test('rounds inward', () => {
    const result = cropPixels({ left: 24.7, top: 24.7, right: 75.3, bottom: 75.3 }, 100, 100);
    assert.deepStrictEqual(result, { x: 25, y: 25, width: 50, height: 50 });
  });

  await t.test('handles null for invalid inputs', () => {
    const result = cropPixels({ left: 0, top: 0, right: 100, bottom: 100 }, 100, 100);
    assert.strictEqual(result, null);
  });
});


test('keyboard edits preserve the opposite edge and respect screen bounds', () => {
  const bounds = Object.freeze({ left: 25, top: 25, right: 75, bottom: 75 });
  assert.deepEqual(moveCrop(bounds, 'ArrowRight', false), { ...bounds, left: 27, right: 77 });
  assert.deepEqual(moveCrop(bounds, 'ArrowRight', true), { ...bounds, right: 77 });
  const edge = { ...bounds, right: 100 };
  assert.deepEqual(moveCrop(edge, 'ArrowRight', false), edge);
});

test('an open gesture cannot become a selected problem', () => {
  const points = [{ x: 10, y: 10 }, { x: 50, y: 10 }, { x: 90, y: 10 }, { x: 90, y: 50 },
    { x: 90, y: 90 }, { x: 50, y: 90 }, { x: 10, y: 90 }, { x: 10, y: 50 }];
  assert.equal(circleBounds(points), null);
  assert.deepEqual(circleBounds([...points, points[0]]), { left: 10, top: 10, right: 90, bottom: 90 });
});

const bounds = { left: 20, top: 30, right: 70, bottom: 80 };
const rect = { width: 400, height: 200 };

test('cropCorner finds nw', () => {
  const result = cropCorner(bounds, { x: 21, y: 31 }, rect);
  assert.equal(result, 'nw');
});

test('dragCorner moves nw corner', () => {
  const start = { x: 20, y: 30 };
  const current = { x: 25, y: 35 };
  const result = dragCorner(bounds, 'nw', start, current);
  assert.equal(result.left, 25);
  assert.equal(result.top, 35);
});

test('dragging across the opposite corner keeps it fixed', () => {
  assert.deepEqual(dragCorner(bounds, 'se', { x: 70, y: 80 }, { x: 0, y: 0 }),
    { ...bounds, right: 24, bottom: 34 });
  assert.equal(cropCorner(bounds, { x: 23, y: 30 }, rect), null);
  assert.equal(cropCorner(null, { x: 20, y: 30 }, rect), null);
});

test('cropHandle interior', () => {
  const bounds = { left: 10, top: 10, right: 90, bottom: 90 };
  const point = { x: 50, y: 50 };
  const rect = { width: 100, height: 100 };
  assert.strictEqual(cropHandle(bounds, point, rect), 'move');
});

test('cropHandle outside', () => {
  const bounds = { left: 10, top: 10, right: 90, bottom: 90 };
  const point = { x: -5, y: 50 };
  const rect = { width: 100, height: 100 };
  assert.strictEqual(cropHandle(bounds, point, rect), null);
});

test('cropHandle corner priority', () => {
  const bounds = { left: 10, top: 10, right: 90, bottom: 90 };
  const point = { x: 90, y: 10 };
  const rect = { width: 100, height: 100 };
  assert.strictEqual(cropHandle(bounds, point, rect), 'ne');
});

test('cropHandle null bounds', () => {
  const bounds = null;
  const point = { x: 50, y: 50 };
  const rect = { width: 100, height: 100 };
  assert.strictEqual(cropHandle(bounds, point, rect), null);
});

test('cropHandle full frame', () => {
  const bounds = { left: 0, top: 0, right: 100, bottom: 100 };
  const point = { x: 50, y: 50 };
  const rect = { width: 100, height: 100 };
  assert.strictEqual(cropHandle(bounds, point, rect), null);
});

test('moving a selection clamps both axes without resizing or mutating the original', () => {
  const bounds = Object.freeze({ left: 10, top: 20, right: 50, bottom: 80 });
  const move = (x, y) => dragCrop(bounds, 'move', { x: 25, y: 50 }, { x, y });
  assert.deepEqual(move(0, 0), { left: 0, top: 0, right: 40, bottom: 60 });
  assert.deepEqual(move(100, 100), { left: 60, top: 40, right: 100, bottom: 100 });
  assert.deepEqual(move(26.5, 48), { left: 11.5, top: 18, right: 51.5, bottom: 78 });
});
