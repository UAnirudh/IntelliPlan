'use strict';
const { describe, it, mock } = require('node:test');
const assert = require('node:assert/strict');
const { nextDayOpening } = require('../src/next-day-opening');

describe('nextDayOpening', () => {
  const basePayload = Object.freeze({
    start: '17:00',
    destination_date: '2027-01-01',
    duration_minutes: 30,
    block_id: 'sample',
    expected_plan_revision: 'revision'
  });

  it('returns anchor and postMoveResult when first result has no opening', async () => {
    const postMoveMock = mock.fn(async () => ({ success: true }));
    const isCurrentMock = () => true;

    const firstResult = { noOpening: true, unsaved: true, error: 'no opening' };

    const result = await nextDayOpening(basePayload, firstResult, isCurrentMock, postMoveMock);

    assert.strictEqual(result.anchor, '07:45');
    assert.deepStrictEqual(result.result, { success: true });
    assert.equal(postMoveMock.mock.callCount(), 1);
    assert.deepEqual(postMoveMock.mock.calls[0].arguments, [
      { ...basePayload, start: '07:45', preview: true, find_opening: true }
    ]);
  });

  it('does not call postMove when isCurrent returns false', async () => {
    const postMoveMock = mock.fn();
    const isCurrentMock = () => false;

    const firstResult = { noOpening: true, unsaved: true, error: 'no opening' };

    await nextDayOpening(basePayload, firstResult, isCurrentMock, postMoveMock);

    assert.strictEqual(postMoveMock.mock.callCount(), 0);
  });

  it('does not call postMove when missing error', async () => {
    const postMoveMock = mock.fn();
    const isCurrentMock = () => true;

    const firstResult = { noOpening: true, unsaved: true }; // Missing error

    await nextDayOpening(basePayload, firstResult, isCurrentMock, postMoveMock);

    assert.strictEqual(postMoveMock.mock.callCount(), 0);
  });

  it('does not call postMove when unsaved is false', async () => {
    const postMoveMock = mock.fn();
    const isCurrentMock = () => true;

    const firstResult = { noOpening: true, unsaved: false, error: 'no opening' }; // unsaved false

    await nextDayOpening(basePayload, firstResult, isCurrentMock, postMoveMock);

    assert.strictEqual(postMoveMock.mock.callCount(), 0);
  });

  it('does not call postMove when noOpening is false', async () => {
    const postMoveMock = mock.fn();
    const isCurrentMock = () => true;

    const firstResult = { noOpening: false, unsaved: true, error: 'no opening' };

    await nextDayOpening(basePayload, firstResult, isCurrentMock, postMoveMock);

    assert.strictEqual(postMoveMock.mock.callCount(), 0);
  });

  it('does not call postMove on successful first result', async () => {
    const postMoveMock = mock.fn();
    const isCurrentMock = () => true;

    const firstResult = { noOpening: false, unsaved: true, error: null }; // Success case

    await nextDayOpening(basePayload, firstResult, isCurrentMock, postMoveMock);

    assert.strictEqual(postMoveMock.mock.callCount(), 0);
  });

  it('does not call postMove when start is <= 07:45', async () => {
    const postMoveMock = mock.fn();
    const isCurrentMock = () => true;

    const firstResult = { noOpening: true, unsaved: true, error: 'no opening' };
    const earlyStartPayload = { ...basePayload, start: '07:45' };

    await nextDayOpening(earlyStartPayload, firstResult, isCurrentMock, postMoveMock);

    assert.strictEqual(postMoveMock.mock.callCount(), 0);
  });

  it('returns null if isCurrent becomes false during postMove', async () => {
    let current = true;
    const postMoveMock = async () => { current = false; return { success: true }; };
    const isCurrentMock = () => current;
    const firstResult = { noOpening: true, unsaved: true, error: 'no opening' };

    const result = await nextDayOpening(basePayload, firstResult, isCurrentMock, postMoveMock);

    assert.strictEqual(result, null);
  });
});
