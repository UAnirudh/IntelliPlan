'use strict';

const skillNames = ['', 'addition', 'subtraction', 'negative solutions', 'x on both sides', 'parentheses', 'division',
  'undoing addition', 'undoing subtraction', 'undoing multiplication', 'undoing division', 'negative coefficients'];

function createReviewEntry(button, bridge, openGuide, nextButton) {
  let generation = 0, levels = [], index = 0;
  const titleEl = button.querySelector('.review-title');
  const detailEl = button.querySelector('.review-detail');

  function paint() {
    const count = levels.length;
    button.hidden = count === 0;
    titleEl.textContent = count ? 'Review ' + skillNames[levels[index]] : '';
    detailEl.textContent = count === 0 ? '' : count === 1 ? '1 skill due' : `${index + 1} of ${count} due`;
    if (nextButton) {
      nextButton.hidden = count < 2;
      nextButton.disabled = false;
      if (count > 1) {
        nextButton.setAttribute('aria-label', 'Next skill, review ' + skillNames[levels[(index + 1) % count]]);
      }
    }
  }

  function show(result, selected) {
    generation++;
    button.disabled = false;
    levels = (result?.records || []).filter(r => r.due <= result.today).map(r => r.level);
    index = Math.max(0, levels.indexOf(selected));
    paint();
  }

  if (nextButton) nextButton.addEventListener('click', event => {
    if (event.isTrusted && !nextButton.hidden && !nextButton.disabled) {
      index = (index + 1) % levels.length;
      paint();
    }
  });

  async function refresh(selected) {
    const request = ++generation;
    button.disabled = true;
    if (nextButton) nextButton.disabled = true;

    let result;
    try { result = await bridge.reviews(); } catch { /* Hide stale suggestions. */ }

    if (request !== generation) return;

    show(result, selected);
    if (selected && levels.includes(selected)) openGuide(selected, result);
  }

  button.addEventListener('click', event => {
    if (event.isTrusted && !button.hidden && !button.disabled) {
      refresh(levels[index]);
    }
  });

  return { show, refresh };
}

if (typeof module === 'object') module.exports = { createReviewEntry };
