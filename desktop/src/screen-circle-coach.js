'use strict';

const readCoachNumber = (input) => {
  if (typeof input !== 'string' || input.length > 32) return null;
  const str = input.trim().replace(/[\u2212\u2013]/g, '-');

  // A quotient equation can have a seven-digit integer solution.
  if (/^[+-]?\d{7}$/.test(str)) return { n: Number(str), d: 1 };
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
  const common = gcd(n, d) * Math.sign(d);
  const num = n / common;
  const den = d / common;

  if (den === 1) return num.toString();
  return String(num) + '/' + den;
};

function makeCircleCoach(text) {
  if (typeof text !== 'string' || text.length > 64) return null;
  text = text.trim().replace(/[−–]/g, '-');
  const regex = /^(?<a_val>-?[1-9]\d?|-)\s*x\s*(?<op>[+-])\s*(?<b_val>[1-9]\d{0,2})\s*=\s*(?<c_val>-?\d{1,4})$/i;
  const match = text.match(regex);

  if (!match) return makeOneStepCoach(text) || makeBothSidesCoach(text) || makeDistributionCoach(text) || makeQuotientCoach(text);

  const a = match.groups.a_val === '-' ? -1 : Number(match.groups.a_val);
  const op = match.groups.op;
  const b = parseInt(match.groups.b_val);
  const c = parseInt(match.groups.c_val);

  return a === 1 ? null : makeLinearCoach(a, op, b, c);
}

function makeOneStepCoach(text) {
  const sum = text.match(/^x\s*([+-])\s*([1-9]\d{0,2})\s*=\s*(-?\d{1,4})$/i);
  const product = text.match(/^(-?[1-9]\d?|-)\s*x\s*=\s*(-?\d{1,4})$/i);
  const quotient = text.match(/^x\s*[\/÷]\s*([1-9]\d?)\s*=\s*(-?\d{1,4})$/i);
  const match = sum || product || quotient;
  if (!match) return null;
  const level = sum ? (sum[1] === '+' ? 7 : 8) : product ? 9 : 10;
  const operand = match.at(-2) === '-' ? -1 : Number(match.at(-2));
  if (!sum && operand === 1) return null;
  const rhs = Number(match.at(-1));
  const lhs = text.split('=')[0].trim().toLowerCase();
  const n = level === 7 ? rhs - operand : level === 8 ? rhs + operand : level === 10 ? rhs * operand : rhs;
  const d = level === 9 ? operand : 1;
  const hint = level === 7 ? `Subtract ${operand} from both sides.`
    : level === 8 ? `Add ${operand} to both sides.`
    : level === 9 ? `Divide both sides by ${operand}.` : `Multiply both sides by ${operand}.`;

  function check(input) {
    const val = readCoachNumber(input);
    if (!val) return { correct: false, done: false, message: 'Enter a whole number, decimal or fraction.' };
    if (val.n * d === n * val.d) {
      const proof = lhs.replace('x', '(' + coachFraction(n, d) + ')');
      return { correct: true, done: true, message: `Correct. ${proof} = ${rhs}` };
    }
    const sign = val.n * d === -n * val.d ? 'Check the sign. ' : '';
    return { correct: false, done: false, message: sign + hint };
  }

  function similar(random = Math.random) {
    const delta = random() < 0.5 ? d : -d;
    const next = Math.abs(rhs + delta) <= 9999 ? rhs + delta : rhs - delta;
    return `${lhs} = ${next}`;
  }

  function focus() {
    if (sum) return ['x ', sum[1] + ' ' + operand, ' = ' + rhs];
    if (quotient) return ['x ', '/ ' + operand, ' = ' + rhs];
    return ['', String(operand), 'x = ' + rhs];
  }

  return { focus, level: d < 0 ? 11 : level, prompt: () => 'Step 1 of 1 · ' + hint + ' What is x?', check, checkSolo: check, similar };
}

function makeQuotientCoach(text) {
  const m = text.match(/^x\s*[\/÷]\s*([1-9]\d?)\s*([+-])\s*([1-9]\d{0,2})\s*=\s*(-?\d{1,4})$/i);
  if (!m || +m[1] < 2) return null;

  const den = parseInt(m[1], 10);
  const op = m[2];
  const offset = parseInt(m[3], 10);
  const rhs = parseInt(m[4], 10);
  const signOffset = op === '+' ? offset : -offset;
  const isolated = rhs - signOffset;
  const solution = isolated * den;
  let step = 1;
  const hint = message => ({ correct: false, done: false, message });

  function checkSolo(input) {
    const result = readCoachNumber(input);
    if (!result) return hint('Please enter a valid number.');
    const { n, d } = result;
    if (n === solution * d) {
      return { correct: true, done: true, message: `Correct! ${solution} / ${den} ${op} ${offset} = ${rhs}` };
    }
    if (n * den === isolated * d || n === isolated * d) {
      return hint('Multiply both sides to undo the division.');
    }
    return hint('Try substituting the value.');
  }

  return {
    level: 6,
    focus: () => step === 1
      ? ['x / ' + den + ' ', op + ' ' + offset, ' = ' + rhs]
      : ['x ', '/ ' + den, ' = ' + isolated],
    checkSolo,
    prompt() {
      if (step === 1) {
        return `Step 1 of 2 · ${op === '+' ? 'Subtract' : 'Add'} ${offset} on both sides. What is x / ${den}?`;
      } else {
        return `Step 2 of 2 · x / ${den} = ${isolated}. Multiply both sides by ${den}. What is x?`;
      }
    },
    check(input) {
      if (step === 2) return checkSolo(input);
      const result = readCoachNumber(input);
      if (!result || result.n !== isolated * result.d) {
        return hint(`To undo the constant, calculate ${rhs} ${op === '+' ? '-' : '+'} ${offset}.`);
      }
      step = 2;
      return { correct: true, done: false, message: 'Correct.' };
    },
    similar(random = Math.random) {
      const options = [rhs - 1, rhs + 1].filter(v => Math.abs(v) <= 9999);
      const newRhs = options[Math.floor(random() * options.length)];
      return `x / ${den} ${op} ${offset} = ${newRhs}`;
    }
  };
}

function makeDistributionCoach(text) {
  const m = text.match(/^([1-9]\d?)\s*\(\s*x\s*([+-])\s*([1-9]\d?)\s*\)\s*=\s*(-?\d{1,4})$/i);
  if (!m || +m[1] < 2) return null;
  const a = +m[1], op = m[2], b = +m[3], c = +m[4];
  const signed = op === '-' ? -b : b;
  const product = a * signed;
  const inner = makeLinearCoach(a, op, a * b, c);
  let expanded = false;
  function verify(result) {
    if (result.done) {
      return {
        correct: true,
        done: true,
        message: `Correct! ${a}((${coachFraction(c - product, a)}) ${op} ${b}) = ${c}`
      };
    }
    return result;
  }
  return {
    level: 5,
    focus: () => expanded ? inner.focus() : ['', String(a), '(x ' + op + ' ' + b + ') = ' + c],
    similar(random = Math.random) {
      const choices = [c + a, c - a].filter(v => Math.abs(v) <= 9999);
      const newC = choices[Math.floor(random() * choices.length)];
      return `${a}(x ${op} ${b}) = ${newC}`;
    },
    prompt() {
      if (expanded) return inner.prompt(1, 3, `${a}x ${op} ${Math.abs(product)} = ${c}`);
      return `Step 1 of 3 · Distribute ${a}. The x term becomes ${a}x. What is ${a} × (${signed})?`;
    },
    check(input) {
      if (expanded) return verify(inner.check(input));
      const answer = typeof input === 'string' ? input.trim().replace(/[−–]/g, '-') : '';
      const val = /^[+-]?\d{1,6}$/.test(answer) ? Number(answer) : null;
      if (val === product) {
        expanded = true;
        return { correct: true, done: false, message: 'Correct.' };
      }
      const message = val === -product ? 'Check the sign of the constant inside the parentheses.'
        : val === signed ? 'Multiply both terms inside the parentheses by ' + a + '.'
        : 'Multiply ' + a + ' by ' + signed + ' and enter a whole number.';
      return { correct: false, done: false, message };
    },
    checkSolo(input) {
      return verify(inner.checkSolo(input));
    }
  };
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
    level: 4,
    focus() {
      if (collected) return inner.focus();
      const term = (low.coeff === 1 ? '' : low.coeff) + 'x';
      const rest = format(low, 'x').slice(term.length);
      const other = format(high, 'x');
      return low === left ? ['', term, rest + ' = ' + other] : [other + ' = ', term, rest];
    },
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
    const size = Math.abs(a);
    const remainder = Math.abs(simplifiedC) % size;
    const candidate = magnitude * size + remainder;
    const next = candidate === Math.abs(simplifiedC) ? candidate + size : candidate;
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
    if (a < 0 && n * a === -simplifiedC * d) {
      const rule = simplifiedC < 0 ? 'Two negatives give a positive quotient.' :
        'A positive divided by a negative gives a negative quotient.';
      return { correct: false, done: false, message: 'Check the sign. ' + rule };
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
    focus: () => step === 1
      ? [(a === 1 ? '' : a) + 'x ', op + ' ' + b, ' = ' + c]
      : ['', String(a), 'x = ' + simplifiedC],
    level: a < 0 ? 11 : simplifiedC < 0 ? 3 : op === '-' ? 2 : 1,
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
      if (val === c + (op === '+' ? b : -b)) {
        const undo = op === '+' ? 'subtract' : 'add';
        return { correct: false, done: false, message: `To cancel ${op} ${b}, ${undo} ${b} on both sides. Keep the sign of the x term.` };
      }
      return { correct: false, done: false, message: `Not quite. Try calculating ${c} ${op === '+' ? '−' : '+'} ${b} again.` };
    }
  };
}

makeCircleCoach.readNumber = readCoachNumber;

if (typeof module !== 'undefined') {
  module.exports = makeCircleCoach;
}
