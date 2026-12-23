'use strict';

const skillNames = ['', 'addition', 'subtraction', 'negative solutions', 'x on both sides', 'parentheses', 'division',
  'undoing addition', 'undoing subtraction', 'undoing multiplication', 'undoing division', 'negative coefficients'];

function practicePriority(record) {
  const { recent } = record;
  if (typeof recent !== 'string' || !/^[01]{2,5}$/.test(recent)) return 0;

  const last3 = recent.slice(-3);
  let zeroCount = 0;
  for (const char of last3) {
    if (char === '0') zeroCount++;
  }

  return zeroCount >= 2 ? zeroCount : 0;
}

const reflectionQuestions = [
  '',
  'Which operation would you undo first?',
  'What cancels the subtraction while keeping both sides equal?',
  'What sign do you expect for x? Why?',
  'How can you group the x terms on one side?',
  'Which terms does the number outside the parentheses multiply?',
  'What would leave the fraction alone on one side?',
  'What would cancel the number added to x?',
  'How can you undo the subtraction?',
  'What operation would undo multiplication by the coefficient?',
  'How can you undo division without changing the balance?',
  'How will the negative coefficient affect the sign of x?'
];

function reflectionQuestion(record) {
  return record && practicePriority(record) ? reflectionQuestions[record.level] || '' : '';
}

function skillReason(record, today) {
  if (!Number.isInteger(today) || !record || record.due < 0 || !Number.isInteger(record.due) || record.due > today) {
    return '';
  }

  const priority = practicePriority(record);
  if (priority > 0) {
    return `Guided on ${priority} of your last ${Math.min(3, record.recent.length)} practice days`;
  }

  const diffDays = today - record.due;

  if (diffDays > 30) {
    return "Ready to revisit";
  } else if (diffDays === 0) {
    return "Due today";
  } else if (diffDays === 1) {
    return "Due 1 day ago";
  } else {
    return `Due ${diffDays} days ago`;
  }
}

function createReviewEntry(button, bridge, openGuide, nextButton, onSelection) {
  let reasons = new Map();
  let generation = 0, levels = [], index = 0;
  const titleEl = button.querySelector('.review-title');
  const detailEl = button.querySelector('.review-detail');

  function paint() {
    const count = levels.length;
    button.hidden = count === 0;
    onSelection?.(levels[index] ?? null, reasons.get(levels[index]) || '');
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
    const due = (result?.records || []).filter(r => r.due <= result.today);
    reasons = new Map(due.map(r => [r.level, skillReason(r, result.today)]));
    levels = due.map(r => r.level);
    index = Math.max(0, levels.indexOf(selected));
    paint();
  }

  if (nextButton) nextButton.addEventListener('click', event => {
    if (event.isTrusted && !nextButton.hidden && !nextButton.disabled) {
      index = (index + 1) % levels.length;
      paint();
    }
  });

  async function refresh(selected, onReady = openGuide) {
    const request = ++generation;
    button.disabled = true;
    if (nextButton) nextButton.disabled = true;

    let result;
    try { result = await bridge.reviews(); } catch { /* Hide stale suggestions. */ }

    if (request !== generation) return;

    show(result, selected);
    if (selected && levels.includes(selected)) onReady(selected, result);
  }

  button.addEventListener('click', event => {
    if (event.isTrusted && !button.hidden && !button.disabled) {
      refresh(levels[index]);
    }
  });

  return { show, refresh };
}

if (typeof module === 'object') module.exports = { createReviewEntry, practicePriority, reflectionQuestion, skillReason };
