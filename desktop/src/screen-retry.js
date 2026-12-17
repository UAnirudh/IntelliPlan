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
  if (!Number.isInteger(index) || index < 0 || index > 2 || !['math', 'writing', 'reading'].includes(subject)) return null;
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
        title: "Check your solution",
        prompt: "Replace the variable with your value. Does the math work out on both sides? Check your final answer."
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

function makeGuideScratch(field, counter) {
  let answers = ["", "", ""];
  let currentIndex = -1;

  const summary = () => {
    const count = answers.filter(a => a.trim().length > 0).length;
    return `Clears on close · ${count} of 3 written`;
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
    summary
  };
}

if (typeof module === 'object') module.exports = { makeRetryDetector, retryBounds, retryPlan, localCoachingStep, subjectCoachingStep, makeGuideScratch };
