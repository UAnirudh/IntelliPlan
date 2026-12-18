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

  if (!match) return makeBothSidesCoach(text);

  const a = parseInt(match.groups.a_val);
  const op = match.groups.op;
  const b = parseInt(match.groups.b_val);
  const c = parseInt(match.groups.c_val);

  return a < 2 ? null : makeLinearCoach(a, op, b, c);
}

function makeBothSidesCoach(text) {
  const sides = text.split('=');
  if (sides.length !== 2) return null;
  const parseSide = str => {
    const match = str.trim().match(/^([1-9]\d?)?\s*x\s*([+-])\s*([1-9]\d{0,2})$/i);
    return match && { coeff: Number(match[1] || 1), offset: Number(match[2] + match[3]) };
  };
  const left = parseSide(sides[0]);
  const right = parseSide(sides[1]);
  if (!left || !right || left.coeff === right.coeff) return null;

  let high, low;
  if (left.coeff > right.coeff) {
    high = left;
    low = right;
  } else {
    high = right;
    low = left;
  }

  const diff = high.coeff - low.coeff;
  const inner = makeLinearCoach(diff, high.offset > 0 ? '+' : '-', Math.abs(high.offset), low.offset);
  const format = (side, variable) => (side.coeff === 1 ? '' : side.coeff) + variable +
    (side.offset > 0 ? ' + ' : ' - ') + Math.abs(side.offset);

  function verified(result) {
    if (!result.done) return result;
    const x = coachFraction(low.offset - high.offset, diff);
    const value = '(' + x + ')';
    return { ...result, message: 'Correct! ' + format(left, value) + ' = ' + format(right, value) };
  }

  function similar(random = Math.random) {
    // Moving one constant by a multiple of the coefficient difference
    // changes the solution by whole units, preserving its denominator.
    const deltas = [diff, -diff, 2 * diff, -2 * diff];
    const choices = deltas.map(d => low.offset + d).filter(v => v !== 0 && Math.abs(v) <= 999);
    const offset = choices[Math.floor(random() * choices.length)];
    return [left, right].map(side => format(side === low ? { ...side, offset } : side, 'x')).join(' = ');
  }

  let collected = false;
  return {
    similar,
    prompt() {
      if (collected) {
        return inner.prompt(1, diff === 1 ? 2 : 3, format({ ...high, coeff: diff }, 'x') + ' = ' + low.offset);
      }
      const total = diff === 1 ? 2 : 3;
      const side = high === left ? 'left' : 'right';
      return `Step 1 of ${total} · Subtract ${low.coeff === 1 ? '' : low.coeff}x from both sides. What coefficient remains on the ${side}?`;
    },
    check(input) {
      const trimmed = typeof input === 'string' ? input.trim() : '';
      if (!collected) {
        if (/^\d+$/.test(trimmed) && parseInt(trimmed, 10) === diff) {
          collected = true;
          return { correct: true, done: false, message: 'Correct.' };
        }
        return { correct: false, done: false, message: `Subtract ${low.coeff} from ${high.coeff}.` };
      }
      return verified(diff === 1 ? inner.checkSolo(input) : inner.check(input));
    },
    checkSolo(input) {
      return verified(inner.checkSolo(input));
    }
  };
}

function makeLinearCoach(a, op, b, c) {
  const simplifiedC = op === '+' ? c - b : c + b;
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
    prompt: (prior = 0, total = 2, reduced = '') => {
      if (step === 1) {
        return `Step ${prior + 1} of ${total} · ${reduced ? reduced + '. ' : ''}${op === '+' ? 'Subtract ' + b + ' from' : 'Add ' + b + ' to'} both sides. What is ${c} ${op === '+' ? '−' : '+'} ${b}?`;
      } else {
        const simplifiedEq = `${a}x = ${simplifiedC}`;
        return `Step ${prior + 2} of ${total} · ${simplifiedEq}. Divide both sides by ${a}. What is ${simplifiedC} ÷ ${a}?${fractional ? ' Use an exact fraction or decimal.' : ''}`;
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
