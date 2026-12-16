'use strict';

const strip = { width: 374, height: 56 };

function setCompact(state, compact, workArea) {
  const window = state.window;
  const current = Boolean(state.expandedSize);
  if (typeof compact !== 'boolean' || compact === current ||
      (compact && (!state.activeSource || !window.isVisible() || !window.isFocused() ||
        workArea.width < strip.width || workArea.height < strip.height))) return { compact: current };

  const bounds = window.getBounds();
  const size = compact ? strip : state.expandedSize;
  const width = Math.min(size.width, workArea.width);
  const height = Math.min(size.height, workArea.height);
  const x = Math.max(workArea.x, Math.min(bounds.x, workArea.x + workArea.width - width));
  const y = Math.max(workArea.y, Math.min(bounds.y, workArea.y + workArea.height - height));

  if (compact) {
    state.expandedSize = { width: bounds.width, height: bounds.height };
    window.setMinimumSize(strip.width, strip.height);
  } else {
    window.setResizable(true);
    window.setMinimumSize(320, 300);
    state.expandedSize = null;
  }
  window.setBounds({ x, y, width, height });
  if (compact) window.setResizable(false);
  return { compact };
}

module.exports = { setCompact };
