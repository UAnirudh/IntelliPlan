'use strict';

function makeCircleCoach(text) {
  if (typeof text !== 'string' || text.length > 64) return null;
  text = text.trim().replace(/[−–]/g, '-');
  const regex = /^(?<a_val>[1-9]\d?)\s*x\s*(?<op>[+-])\s*(?<b_val>[1-9]\d{0,2})\s*=\s*(?<c_val>-?\d{1,4})$/i;
  const match = text.match(regex);

  if (!match) return null;

  const a = parseInt(match.groups.a_val);
  const op = match.groups.op;
  const b = parseInt(match.groups.b_val);
  const c = parseInt(match.groups.c_val);

  // Validate integer solution
  const simplifiedC = op === '+' ? c - b : c + b;
  if (a < 2 || simplifiedC % a !== 0) return null;
  const x = simplifiedC / a;

  let step = 1;

  return {
    prompt: () => {
      if (step === 1) {
        return `Step 1 of 2 · ${op === '+' ? 'Subtract ' + b + ' from' : 'Add ' + b + ' to'} both sides. What is ${c} ${op === '+' ? '−' : '+'} ${b}?`;
      } else {
        const simplifiedEq = `${a}x = ${simplifiedC}`;
        return `Step 2 of 2 · ${simplifiedEq}. Divide both sides by ${a}. What is ${simplifiedC} ÷ ${a}?`;
      }
    },
    check: (input) => {
      const answer = typeof input === 'string' ? input.trim().replace(/−/g, '-') : '';
      if (!/^[+-]?\d{1,6}$/.test(answer)) {
        return { correct: false, done: false, message: 'Enter a whole number.' };
      }
      const val = Number(answer);
      if (step === 1) {
        if (val === simplifiedC) {
          step = 2;
          return { correct: true, done: false, message: "Correct." };
        } else {
          return { correct: false, done: false, message: `Not quite. Try calculating ${c} ${op === '+' ? '−' : '+'} ${b} again.` };
        }
      } else {
        if (val === x) {
          const finalEq = `${a} × (${x}) ${op} ${b} = ${c}`;
          return { correct: true, done: true, message: `Correct! ${finalEq}` };
        } else {
          return { correct: false, done: false, message: `Not quite. Try dividing ${simplifiedC} by ${a} again.` };
        }
      }
    }
  };
}

if (typeof module !== 'undefined') {
  module.exports = makeCircleCoach;
}
