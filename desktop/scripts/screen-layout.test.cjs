const { test } = require('node:test');
const assert = require('node:assert/strict');

const { setCompact } = require('../src/screen-layout');

const area = { x: -1200, y: 0, width: 1200, height: 800 };

function fixture() {
  const state = {
    window: {
      bounds: { x: -1200, y: 0, width: 420, height: 490 },
      getBounds() { return this.bounds; },
      setMinimumSize() {},
      setResizable(value) { this.resizable = value; },
      setBounds(bounds) { this.bounds = bounds; },
      isVisible: () => true,
      isFocused: () => true,
    },
    activeSource: { id: 'test' },
  };
  return state;
}

test('compact mode preserves prior size and restores inside the current display after source loss', () => {
  const state = fixture();
  assert.deepEqual(setCompact(state, true, area), { compact: true });
  assert.deepEqual(state.window.bounds, { x: -1200, y: 0, width: 374, height: 56 });
  setCompact(state, true, area);
  assert.deepEqual(state.expandedSize, { width: 420, height: 490 });
  state.window.bounds = { x: -374, y: 744, width: 374, height: 56 };
  state.window.isFocused = () => false;
  state.activeSource = null;
  assert.deepEqual(setCompact(state, false, area), { compact: false });
  assert.deepEqual(state.window.bounds, { x: -420, y: 310, width: 420, height: 490 });
  assert.equal(state.window.resizable, true);
});

test('compact mode requires an active visible focused window and boolean request', () => {
  for (const disabled of ['isVisible', 'isFocused', 'source', 'invalid']) {
    const state = fixture();
    if (disabled === 'source') state.activeSource = null;
    else state.window[disabled] = () => false;
    assert.deepEqual(setCompact(state, disabled === 'invalid' ? 'true' : true, area), { compact: false });
    assert.equal(state.window.bounds.height, 490);
  }
});

test('only the current auto-expanded tip may restore the strip without focus', () => {
  for (const interruption of ['none', 'capture', 'hidden', 'manual']) {
    const state = fixture();
    setCompact(state, true, area);
    state.window.isFocused = () => false;
    assert.equal(setCompact(state, 'tip-open', area).compact, false);
    if (interruption === 'capture') state.activeSource = { id: 'new' };
    if (interruption === 'hidden') state.window.isVisible = () => false;
    if (interruption === 'manual') setCompact(state, false, area);
    assert.equal(setCompact(state, 'tip-return', area).compact, interruption === 'none');
    setCompact(state, false, area);
    assert.equal(setCompact(state, 'tip-return', area).compact, false);
  }
});
