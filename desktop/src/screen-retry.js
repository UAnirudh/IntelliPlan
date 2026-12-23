'use strict';

// Compare against the same reference until two distinct local reversals or a reset.
// This signal is not a classification of the student or the content.
function makeRetryDetector() {
  let baseline = null;
  let w = 0;
  let h = 0;
  let started = 0;
  let lastTime = 0;
  let active = null;
  let previous = null;

  return {
    sample(rgba, width, height, now, onMatch) {
      if (!width || !height || width > 320 || height > 320 || rgba.length !== width * height * 4) {
        this.reset();
        return false;
      }
      const gray = new Uint8Array(width * height);
      for (let i = 0; i < rgba.length; i += 4) {
        const r = rgba[i];
        const g = rgba[i + 1];
        const b = rgba[i + 2];
        gray[i / 4] = (r * 30 + g * 59 + b * 11) / 100;
      }

      if (!baseline || now - lastTime > 7000 || now < lastTime || width !== w || height !== h ||
          now - started >= 60000) {
        this.reset();
        baseline = gray;
        w = width;
        h = height;
        started = lastTime = now;
        return false;
      }
      let sumX = 0;
      let sumY = 0;
      let total = 0;

      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = y * w + x;
          const diff = Math.abs(gray[i] - baseline[i]);
          if (diff > 32) {
            sumX += x;
            sumY += y;
            total++;
          }
        }
      }

      lastTime = now;

      if (total / (w * h) > 0.15) {
        this.reset();
        return false;
      }

      const changePercent = total / (w * h);

      if (changePercent >= 0.002) {
        if (!active) {
          active = { x: sumX / total, y: sumY / total, count: total };
        }
      } else if (active && changePercent < 0.0005) {
        if (previous &&
            Math.abs(active.x - previous.x) < w * 0.1 &&
            Math.abs(active.y - previous.y) < h * 0.1 &&
            Math.abs(active.count - previous.count) / previous.count > 0.1) {
          const area = retryBounds(previous, active, w, h);
          this.reset();
          if (area) onMatch?.(area);
          return true;
        }
        previous = active;
        active = null;
      }

      return false;
    },

    reset() {
      baseline = null;
      w = 0;
      h = 0;
      started = 0;
      lastTime = 0;
      active = null;
      previous = null;
    }
  };
}

function retryBounds(previous, active, width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) ||
    width < 1 || width > 320 || height < 1 || height > 320) {
    return null;
  }

  const points = [previous, active];
  for (const point of points) {
    if (!point || typeof point.x !== 'number' || typeof point.y !== 'number' ||
      !Number.isFinite(point.x) || !Number.isFinite(point.y) ||
      point.x < 0 || point.x >= width || point.y < 0 || point.y >= height) {
      return null;
    }
  }

  const left = Math.max(0, Math.min(44, Math.round((previous.x + active.x) * 50 / width - 28)));
  const top = Math.max(0, Math.min(64, Math.round((previous.y + active.y) * 50 / height - 18)));
  return { left, top, right: left + 56, bottom: top + 36 };
}

function retryPlan(style) {
  let guide, label, tip;

  switch (style) {
    case 'simpler':
      guide = 'simpler';
      label = 'Review for simpler steps';
      tip = 'Describe the problem in one sentence. Which part can you do first?';
      break;
    case 'practice':
      guide = 'practice';
      label = 'Review for practice';
      tip = 'Try a simpler case. Change one number or detail and predict what will change.';
      break;
    default:
      guide = 'hint';
      label = 'Review for a hint';
      tip = 'Compare your last two attempts. What changed, and what stayed the same?';
  }

  return { guide, label, tip };
}


function localCoachingStep(style, index) {
  if (!Number.isInteger(index) || index < 0 || index > 2) return null;
  const steps = {
    hint: [
      {title: "What do you notice?", prompt: "Compare your two attempts. Where do they first differ?"},
      {title: "Try a similar example", prompt: "Try the same step on a simpler example. Which rule or piece of evidence supports your choice?"},
      {title: "Check your work", prompt: "Return to the original question. Does your answer meet each requirement?"}
    ],
    simpler: [
      {title: "Break it down", prompt: "What's the first thing you need to do to solve this?"},
      {title: "Solve one part", prompt: "Focus on one step. Which fact, formula or example could help you take it?"},
      {title: "Try it yourself", prompt: "Now try solving this step without looking at your notes."}
    ],
    practice: [
      {title: "Change one thing", prompt: "Change one number, condition or detail. How do you expect the answer to change?"},
      {title: "Try a new problem", prompt: "Work through your new version. Where did the result match or surprise you?"},
      {title: "Explain your method", prompt: "How would you teach this to someone else? What steps would you use?"}
    ]
  };
  return (style === 'simpler' || style === 'practice' ? steps[style] : steps.hint)[index];
}

function subjectCoachingStep(subject, index) {
  if (!Number.isInteger(index) || index < 0 || index > 2 || !['math', 'writing', 'reading', 'science'].includes(subject)) return null;
  const data = {
    math: [
      {
        title: "Identify the goal",
        prompt: "Which variable are you solving for? Trace the operations applied to it, in order."
      },
      {
        title: "Undo one step",
        prompt: "For 2x + 4 = 10, subtract 4 from both sides to get 2x = 6. Divide both sides by 2 to get x = 3. Which operation would you undo first?"
      },
      {
        title: "Try one yourself",
        prompt: "Solve for x, then check that your value makes both sides equal."
      }
    ],
    science: [
      {
        title: 'Make a prediction',
        prompt: 'What do you expect to change, and what will you keep the same? Write your prediction before looking at the results.'
      },
      {
        title: 'Describe the observation',
        prompt: 'What did you observe? Compare two measurements with units, or describe a visible change. Save your explanation for the next step.'
      },
      {
        title: 'Explain the result',
        prompt: 'Did the observation support your prediction? Use a scientific principle to explain why, and name one other possible cause.'
      }
    ],
    writing: [
      {
        title: "State your claim",
        prompt: "What is the main point you want to prove? Write one clear sentence that tells the reader your big idea."
      },
      {
        title: "Find your evidence",
        prompt: "To argue that a character is brave, quote the moment they act despite feeling afraid. Which line supports your claim?"
      },
      {
        title: "Explain the link",
        prompt: "How does your evidence prove your claim? Explain the connection in your own words to help the reader understand."
      }
    ],
    reading: [
      {
        title: "Find the main idea",
        prompt: "What is the big picture of this passage? Try to summarize the whole thing in just a few words."
      },
      {
        title: "Spot a detail",
        prompt: "If the author argues that trees cool cities, a lower temperature on shaded streets supports that idea. What detail supports yours?"
      },
      {
        title: "Explain the connection",
        prompt: "How does that specific detail help explain the main idea? Tell me why that piece of information matters."
      }
    ]
  };

  return data[subject][index];
}

function reasoningReview(subject, answers) {
  const validSubjects = ['reading', 'writing', 'science'];
  if (!validSubjects.includes(subject) || !Array.isArray(answers) || answers.length !== 3) {
    return null;
  }

  for (let i = 0; i < answers.length; i++) {
    if (typeof answers[i] !== 'string' || answers[i].length > 500) {
      return null;
    }
  }

  const labels = {
    reading: ['Main idea', 'Detail', 'Connection'],
    writing: ['Claim', 'Evidence', 'Explanation'],
    science: ['Prediction', 'Observation', 'Reasoning']
  };

  const currentLabels = labels[subject];
  const rows = answers.map((ans, i) => ({
    label: currentLabels[i],
    text: ans.trim()
  }));

  // Keep signs, units and non-Latin writing distinct.
  const normalized = rows.map(row => row.text.normalize('NFKC').toLowerCase()
    .replace(/[.!?。！？]+$/u, '').replace(/\s+/gu, ' ').trim());
  const missing = normalized.indexOf('');
  const duplicate = normalized.findIndex((text, i) => normalized.indexOf(text) < i);
  if (missing >= 0 || duplicate >= 0) {
    const target = missing >= 0 ? missing : duplicate;
    const cue = missing >= 0 ? 'One step is blank.' : 'This repeats an earlier step.';
    return { rows, target, prompt: cue + ' ' + subjectCoachingStep(subject, target).prompt };
  }
  const transfer = {
    reading: 'Which detail would be hardest to explain if you changed your main idea?',
    writing: 'What might a skeptical reader question? Explain how your evidence answers that objection.',
    science: 'What result would challenge your explanation? Describe a test that could rule out the other cause.'
  };
  return { rows, target: 2, prompt: transfer[subject] };
}

function makeGuideScratch(field, counter, stepCount = () => 3) {
  let answers = ["", "", ""];
  let currentIndex = -1;

  const summary = () => {
    const count = answers.filter(a => a.trim().length > 0).length;
    return `Clears on close · ${count} of ${stepCount()} written`;
  };

  const clear = () => {
    answers = ["", "", ""];
    field.value = "";
    field.hidden = true;
    counter.hidden = true;
    counter.textContent = '';
    currentIndex = -1;
  };

  const show = (index) => {
    if (!Number.isInteger(index) || index < 0 || index > 2) {
      clear();
      return;
    }

    currentIndex = index;
    field.hidden = false;
    field.placeholder = `Your thinking for step ${index + 1} (optional)`;
    field.value = answers[index];
    counter.hidden = false;
    counter.textContent = summary();
  };

  field.addEventListener('input', () => {
    if (currentIndex >= 0 && currentIndex <= 2) {
      answers[currentIndex] = field.value.slice(0, 500);
      counter.textContent = summary();
    }
  });

  return {
    show,
    clear,
    review: subject => reasoningReview(subject, answers),
    summary
  };
}

function quotientPractice(a, b, q) {
  const c = q + b;
  const x = a * q;
  const eq = `x / ${a} ${b > 0 ? '+' : '-'} ${Math.abs(b)} = ${c}`;
  return { a, b, c, x, quotient: true, eq };
}

function quotientHint(state, attempts, val) {
  if (attempts === 1 && val !== state.c - state.b) {
    return (state.b > 0 ? 'Subtract ' + state.b + ' from' : 'Add ' + Math.abs(state.b) + ' to') + ' both sides.';
  }
  return `x / ${state.a} = ${state.x / state.a}. Multiply both sides by ${state.a}.`;
}

function distributionPractice(a, b, x) {
  const c = a * (x + b);
  const sign = b >= 0 ? '+' : '-';
  const absB = Math.abs(b);
  const eq = `${a}(x ${sign} ${absB}) = ${c}`;
  return { a, b, x, c, eq, distribution: true };
}

function distributionHint({ a, b, c }, attempts, val) {
  const product = a * b;
  const undo = b > 0 ? 'Subtract ' + b + ' from' : 'Add ' + Math.abs(b) + ' to';
  if (attempts === 1 && (val === c / a || val === c / a + b)) {
    return 'After dividing, x ' + (b > 0 ? '+ ' : '- ') + Math.abs(b) + ' = ' + (c / a) + '. ' + undo + ' both sides.';
  }
  if (attempts === 1) return `Multiply both terms by ${a}, including the constant ${b}.`;
  if (attempts === 2) {
    const expanded = `${a}x ${b > 0 ? '+' : '-'} ${Math.abs(product)} = ${c}`;
    return expanded + '. ' + (product > 0 ? 'Subtract ' + product + ' from' : 'Add ' + Math.abs(product) + ' to') + ' both sides.';
  }
  return `Divide both sides of ${a}x = ${c - product} by ${a}.`;
}

function distributionProof({ a, b, x, c }) {
  const sign = b >= 0 ? '+' : '-';
  const absB = Math.abs(b);
  return `Correct. ${a} × ((${x}) ${sign} ${absB}) = ${c}`;
}

function buildPracticeEquation(a, b, x, level, random) {
  const k = level === 4 ? Math.floor(random() * 4) + 2 : 0;
  if (k && a * x + b === 0) b++;
  const c = a * x + b;
  const side = (coeff, off) => `${coeff}x ${off > 0 ? '+' : '-'} ${Math.abs(off)}`;
  const eq = side(a + k, b) + ' = ' + (k ? side(k, c) : c);
  return { a, b, c, x, k, eq };
}

function twoSideHint({ a, b, c, k }, attempts) {
  if (attempts === 1) return `Subtract ${k}x from both sides.`;
  if (attempts === 2) {
    const eq = `${a}x ${b > 0 ? '+' : '-'} ${Math.abs(b)} = ${c}. `;
    return eq + (b > 0 ? `Subtract ${b} from` : `Add ${Math.abs(b)} to`) + ' both sides.';
  }
  return `Divide both sides of ${a}x = ${c - b} by ${a}.`;
}

function negativePractice(random, lastX) {
  const a = -2 - Math.floor(random() * 8);
  let b = Math.floor(random() * 10) + 1;
  if (random() < 0.5) b = -b;
  const value = Math.floor(random() * 20) - 10;
  const x = value < 0 ? value : value + 1;
  return buildPracticeEquation(a, b, x === lastX ? -x : x, 11, random);
}

function oneStepPractice(level, random, lastX) {
  const rand = (min, max) => Math.floor(random() * (max - min + 1)) + min;
  const a = rand(2, 9);
  let value = rand(-10, 10);
  const scale = level === 10 ? a : 1;
  if (value * scale === lastX) value += value === 10 ? -1 : 1;
  const x = value * scale;
  const c = level === 7 ? x + a : level === 8 ? x - a : level === 9 ? a * x : value;
  const [lhs, first, inverse] = {
    7: [`x + ${a}`, 'Subtract the added number from both sides.', '−'],
    8: [`x - ${a}`, 'Add the subtracted number to both sides.', '+'],
    9: [`${a}x`, 'Divide both sides by the coefficient of x.', '÷'],
    10: [`x / ${a}`, 'Multiply both sides by the divisor to isolate x.', '×']
  }[level];
  return { eq: `${lhs} = ${c}`, x, hints: [first, `What is ${c} ${inverse} ${a}?`] };
}

function makeEquationPractice(random = Math.random, start = 1) {
  let level = Number.isInteger(start) && start >= 1 && start <= 11 ? start : 1;
  let attempts = 0;
  let lastX = null;

  const generate = () => {
    if (level >= 7) {
      const problem = level === 11 ? negativePractice(random, lastX) : oneStepPractice(level, random, lastX);
      lastX = problem.x;
      return problem;
    }
    let a, b, x;
    if (level === 1) {
      a = Math.floor(random() * 3) + 2;
      b = Math.floor(random() * 8) + 1;
      x = Math.floor(random() * 7) + 2;
    } else if (level === 2) {
      a = Math.floor(random() * 5) + 3;
      b = -(Math.floor(random() * 10) + 1);
      x = Math.floor(random() * 10) + 1;
    } else {
      a = Math.floor(random() * 7) + 3;
      b = Math.floor(random() * 21) - 10;
      if (b === 0) b = 1;
      x = -(Math.floor(random() * 10) + 1);
    }

    if (level === 6) {
      if (a * x === lastX) x--;
      const problem = quotientPractice(a, b, x);
      lastX = problem.x;
      return problem;
    }
    if (x === lastX) {
      x = level >= 3 ? (x === -1 ? -2 : -1) : (x === 2 ? 3 : 2);
    }
    lastX = x;

    if (level === 5) return distributionPractice(a, b, x);
    return buildPracticeEquation(a, b, x, level, random);
  };

  let state = generate();
  function recommendedLevel() {
    if (!state.solved || level >= 7) return level;
    return Math.min(6, Math.max(1, level + (attempts === 0 ? 1 : attempts >= 2 ? -1 : 0)));
  }

  return {
    recommendedLevel,
    independent: () => Boolean(state.solved && attempts === 0),
    current: () => ({
      equation: state.eq,
      level,
      solved: Boolean(state.solved)
    }),

    canHint,
    hint() {
      return canHint() ? feedback() : '';
    },

    check: (raw) => {
      const cleaned = typeof raw === 'string' ? raw.trim().replace(/[\u2013\u2212]/g, '-') : '';
      if (!/^[+-]?[0-9]+$/.test(cleaned)) {
        return { correct: false, message: 'Enter a whole number, including a minus sign if needed.' };
      }

      const val = Number(cleaned);
      if (val === state.x) {
        state.solved = true;
        return {
          correct: true,
          message: state.quotient || (state.hints && level !== 9) ? 'Correct. ' + state.eq.replace('x', '(' + state.x + ')') :
            state.distribution ? distributionProof(state) : 'Correct. ' + state.eq.replaceAll('x', ' × (' + state.x + ')')
        };
      }

      return { correct: false, message: feedback(val) };
    },

    retry() {
      if (!state.solved) return;
      attempts = 0;
      state = generate();
    },

    next() {
      if (!state.solved) return;

      level = recommendedLevel();
      attempts = 0;
      state = generate();
    }
  };

  function canHint() {
    return !state.solved && attempts < (state.k || state.distribution ? 3 : 2);
  }

  function feedback(val) {
    attempts++;

    if (state.hints) return state.hints[Math.min(attempts - 1, 1)];
    if (state.quotient) return quotientHint(state, attempts, val);
    if (state.distribution) return distributionHint(state, attempts, val);
    if (state.k) return twoSideHint(state, attempts);

    const { a, b, c } = state;
    if (level === 11 && attempts === 1 && val === -state.x) {
      return 'Check the sign. ' + (c - b < 0 ? 'Dividing two negatives gives a positive.' :
        'Dividing a positive by a negative gives a negative.');
    }
    if (attempts === 1 && val !== c - b) {
      const undo = b > 0 ? 'Subtract ' + b + ' from' : 'Add ' + Math.abs(b) + ' to';
      return undo + ' both sides. What does that leave on the right?';
    }
    return 'You need ' + a + 'x = ' + (c - b) + '. Divide both sides by ' + a + '.';
  }
}

if (typeof module === 'object') module.exports = { makeRetryDetector, retryBounds, retryPlan, localCoachingStep, subjectCoachingStep, reasoningReview, makeGuideScratch, makeEquationPractice };
