'use strict';

const strip = { width: 374, height: 56 };

function setCompact(state, compact, workArea) {
  const window = state.window;
  const current = Boolean(state.expandedSize);
  // Only undo our own automatic expansion on this same capture without focus.
  const openingTip = compact === 'tip-open';
  const returning = compact === 'tip-return';
  const source = state.activeSource;
  const canReturn = source?.tipExpanded === true;
  if (source) source.tipExpanded = false;
  if (openingTip) {
    if (!source || !window.isVisible()) return { compact: current };
    compact = false;
  } else if (returning) {
    if (!canReturn) return { compact: current };
    compact = true;
  }
  if (typeof compact !== 'boolean' || compact === current ||
      (compact && (!state.activeSource || !window.isVisible() || (!returning && !window.isFocused()) ||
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
  if (openingTip) source.tipExpanded = true;
  return { compact };
}

module.exports = { setCompact };
