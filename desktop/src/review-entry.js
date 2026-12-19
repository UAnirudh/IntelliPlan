'use strict';

const skillNames = ['', 'addition', 'subtraction', 'negative solutions', 'x on both sides', 'parentheses', 'division'];

function createReviewEntry(button, bridge, openGuide) {
  let generation = 0, currentLevel = null;
  const titleEl = button.querySelector('.review-title');
  const detailEl = button.querySelector('.review-detail');
  function show(result) {
    generation++;
    button.disabled = false;
    const records = result?.records?.filter(r => r.due <= result.today) || [];
    currentLevel = records[0]?.level;
    if (!currentLevel) {
      button.hidden = true;
      titleEl.textContent = '';
      detailEl.textContent = '';
      return;
    }
    button.hidden = false;
    titleEl.textContent = 'Review ' + skillNames[currentLevel];
    const count = records.length;
    detailEl.textContent = count === 1 ? '1 skill due' : `${count} skills due`;
  }
  async function refresh(selected) {
    const request = ++generation;
    button.disabled = true;
    let result;
    try { result = await bridge.reviews(); } catch { /* Hide stale suggestions. */ }
    if (request !== generation) return;
    show(result);
    if (selected && selected === currentLevel) openGuide(selected, result);
  }
  button.addEventListener('click', event => {
    if (event.isTrusted && !button.hidden && !button.disabled) refresh(currentLevel);
  });
  return { show, refresh };
}

if (typeof module === 'object') module.exports = { createReviewEntry };
