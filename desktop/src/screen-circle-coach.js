'use strict';

const readCoachNumber = (input) => {
  if (typeof input !== 'string' || input.length > 32) return null;
  const str = input.trim().replace(/[\u2212\u2013]/g, '-');

  const fractionRegex = /^([+-]?\d{1,6})\s*\/\s*(\d{1,6})$/;
  const decimalRegex = /^[+-]?(?:\d{1,6}(?:\.\d{1,6})?|\.\d{1,6})$/;

  const fractionMatch = str.match(fractionRegex);
  if (fractionMatch) {
    const n = parseInt(fractionMatch[1], 10);
    const d = parseInt(fractionMatch[2], 10);
    return d !== 0 ? { n, d } : null;
  }

  if (!decimalRegex.test(str)) return null;
  const [whole, fractional = ''] = str.split('.');
  return { n: Number(whole + fractional), d: 10 ** fractional.length };
};

const coachFraction = (n, d) => {
  const gcd = (a, b) => b === 0 ? Math.abs(a) : gcd(b, a % b);
  const common = gcd(n, d);
  const num = n / common;
  const den = d / common;

  if (den === 1) return num.toString();
  return String(num) + '/' + den;
};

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

  const simplifiedC = op === '+' ? c - b : c + b;
  if (a < 2) return null;
  const fractional = simplifiedC % a !== 0;

  let step = 1;

  const similar = (random = Math.random) => {
    const offset = Math.floor(random() * 12) + 1;
    const sign = simplifiedC >= 0 ? 1 : -1;
    const magnitude = Math.floor(random() * 10) + 1;
    // Keep the fractional part so a follow-up practices the same denominator.
    const remainder = Math.abs(simplifiedC) % a;
    const candidate = magnitude * a + remainder;
    const next = candidate === Math.abs(simplifiedC) ? candidate + a : candidate;
    const newC = sign * next + (op === '+' ? offset : -offset);
    return `${a}x ${op} ${offset} = ${newC}`;
  };

  const checkSolo = (input) => {
    const value = readCoachNumber(input);
    if (!value) {
      return { correct: false, done: false, message: 'Enter a whole number, decimal or fraction like 2/3.' };
    }
    // The input limits keep both products within the safe integer range.
    const { n, d } = value;
    if (n * a === simplifiedC * d) {
      const x = coachFraction(simplifiedC, a);
      return { correct: true, done: true, message: `Correct! ${a} × (${x}) ${op} ${b} = ${c}` };
    }
    if (n === simplifiedC * d) {
      return { correct: false, done: false, message: 'You found the right side. Divide by ' + a + '.' };
    }
    if (n * a === -simplifiedC * d) {
      return { correct: false, done: false, message: 'Check the sign when you divide.' };
    }
    if (n * a === d * (c + (op === '+' ? b : -b))) {
      const undo = op === '+' ? 'subtract' : 'add';
      return { correct: false, done: false, message: `First ${undo} ${b} on both sides to isolate ${a}x.` };
    }
    if (fractional) {
      return { correct: false, done: false, message: 'Try an exact fraction. Put the isolated right side over ' + a + ' and simplify.' };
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
        return `Step 2 of 2 · ${simplifiedEq}. Divide both sides by ${a}. What is ${simplifiedC} ÷ ${a}?${fractional ? ' Use an exact fraction or decimal.' : ''}`;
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
