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

  const similar = (random = Math.random) => {
    const offset = Math.floor(random() * 12) + 1;
    const sign = x >= 0 ? 1 : -1;
    const magnitude = Math.floor(random() * 10) + 1;
    const newX = sign * (magnitude === Math.abs(x) ? magnitude % 10 + 1 : magnitude);
    const newC = a * newX + (op === '+' ? offset : -offset);
    return `${a}x ${op} ${offset} = ${newC}`;
  };

  const checkSolo = (input) => {
    const cleanInput = typeof input === 'string' ? input.trim().replace(/−/g, '-') : '';
    if (!/^[+-]?\d{1,6}$/.test(cleanInput)) {
      return { correct: false, done: false, message: 'Enter a whole number.' };
    }
    const val = Number(cleanInput);
    if (val === x) {
      return { correct: true, done: true, message: `Correct! ${a} × (${x}) ${op} ${b} = ${c}` };
    }
    if (val === simplifiedC) {
      return { correct: false, done: false, message: 'You found the right side. Divide by ' + a + '.' };
    }
    if (val === -x) {
      return { correct: false, done: false, message: 'Check the sign when you divide.' };
    }
    if (val * a === c + (op === '+' ? b : -b)) {
      const undo = op === '+' ? 'subtract' : 'add';
      return { correct: false, done: false, message: `First ${undo} ${b} on both sides to isolate ${a}x.` };
    }
    return { correct: false, done: false, message: 'Substitute your value for x to check it, or choose Guide me.' };
  };

  return {
    similar,
    checkSolo,
    prompt: () => {
      if (step === 1) {
        return `Step 1 of 2 · ${op === '+' ? 'Subtract ' + b + ' from' : 'Add ' + b + ' to'} both sides. What is ${c} ${op === '+' ? '−' : '+'} ${b}?`;
      } else {
        const simplifiedEq = `${a}x = ${simplifiedC}`;
        return `Step 2 of 2 · ${simplifiedEq}. Divide both sides by ${a}. What is ${simplifiedC} ÷ ${a}?`;
      }
    },
    check: (input) => {
      if (step === 2) return checkSolo(input);
      const answer = typeof input === 'string' ? input.trim().replace(/−/g, '-') : '';
      if (!/^[+-]?\d{1,6}$/.test(answer)) {
        return { correct: false, done: false, message: 'Enter a whole number.' };
      }
      const val = Number(answer);
      if (val === simplifiedC) {
        step = 2;
        return { correct: true, done: false, message: 'Correct.' };
      }
      return { correct: false, done: false, message: `Not quite. Try calculating ${c} ${op === '+' ? '−' : '+'} ${b} again.` };
    }
  };
}

if (typeof module !== 'undefined') {
  module.exports = makeCircleCoach;
}
