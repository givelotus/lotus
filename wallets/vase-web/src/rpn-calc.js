import {
  ATOMS_PER_XPI,
  convertAtomsToAvu,
  convertAtomsToUsd,
  convertAvuToAtoms,
  convertAvuToUsd,
  convertUsdToAtoms,
  convertUsdToAvu,
  formatAvuAmount,
  formatUsdAmount,
} from './price-reference.js';

const SCALE = ATOMS_PER_XPI;
const MAX_INTEGER_DIGITS = 14;
const MAX_DECIMALS = 6;

const OPERATORS = new Set(['+', '−', '×', '÷']);

export const CALC_UNITS = Object.freeze(['XPI', 'AVU', 'USD']);

export function nextCalcUnit(unit) {
  if (unit === 'XPI') return 'AVU';
  if (unit === 'AVU') return 'USD';
  return 'XPI';
}

function gcd(a, b) {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === 0n ? 1n : x;
}

function makeFraction(n, d) {
  if (d === 0n) return null;
  let num = n;
  let den = d;
  if (den < 0n) {
    num = -num;
    den = -den;
  }
  const g = gcd(num, den);
  return { n: num / g, d: den / g };
}

function fractionFromDecimal(text) {
  const clean = String(text ?? '').trim();
  if (!/^\d*(?:\.\d*)?$/.test(clean)) return null;
  if (!clean || clean === '.') return { n: 0n, d: 1n };
  const [whole = '0', frac = ''] = clean.split('.');
  return makeFraction(BigInt((whole || '0') + frac), 10n ** BigInt(frac.length));
}

function fractionToAtoms(f) {
  if (!f) return null;
  const scaled = f.n * SCALE;
  return scaled % f.d === 0n ? scaled / f.d : null;
}

function fractionToNumber(f) {
  if (!f) return null;
  const scaled = (f.n * 1_000_000_000n) / f.d;
  const val = Number(scaled) / 1e9;
  return Number.isFinite(val) ? val : null;
}

function formatFraction(f) {
  if (!f) return '0';
  const atoms = fractionToAtoms(f);
  if (atoms !== null && atoms >= 0n) {
    return formatCalcAtoms(atoms);
  }
  const negative = f.n < 0n;
  const absNum = negative ? -f.n : f.n;
  const truncatedAtoms = (absNum * SCALE) / f.d;
  const formatted = formatCalcAtoms(truncatedAtoms);
  const exact = (absNum * SCALE) % f.d === 0n;
  const suffix = exact ? '' : '…';
  return negative ? `-${formatted}${suffix}` : `${formatted}${suffix}`;
}

function normalizeKey(raw) {
  const key = String(raw ?? '').trim();
  if (key === '-' || key === '−' || key === '➖') return '−';
  if (key === '*' || key === '×' || key === '✕') return '×';
  if (key === '/' || key === '÷') return '÷';
  if (key === '+') return '+';
  if (key === '=') return '=';
  if (key === 'AC' || key === 'C') return 'AC';
  if (key === '<' || key === '⌫') return '<';
  return key;
}

function isOperator(token) {
  return OPERATORS.has(token);
}

function precedence(op) {
  if (op === '×' || op === '÷') return 2;
  if (op === '+' || op === '−') return 1;
  return 0;
}

function applyFractionOp(left, right, op) {
  if (op === '+') return makeFraction(left.n * right.d + right.n * left.d, left.d * right.d);
  if (op === '−') return makeFraction(left.n * right.d - right.n * left.d, left.d * right.d);
  if (op === '×') return makeFraction(left.n * right.n, left.d * right.d);
  if (op === '÷') {
    if (right.n === 0n) return null;
    return makeFraction(left.n * right.d, left.d * right.n);
  }
  return null;
}

function evaluateInfixTokens(tokens) {
  if (!Array.isArray(tokens) || tokens.length === 0 || tokens.length % 2 === 0) return null;
  const output = [];
  const ops = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (i % 2 === 0) {
      const f = fractionFromDecimal(token);
      if (!f) return null;
      output.push(f);
    } else {
      const prec = precedence(token);
      if (prec === 0) return null;
      while (ops.length > 0 && precedence(ops[ops.length - 1]) >= prec) {
        output.push(ops.pop());
      }
      ops.push(token);
    }
  }
  while (ops.length > 0) {
    output.push(ops.pop());
  }

  const stack = [];
  for (const item of output) {
    if (typeof item === 'string') {
      if (stack.length < 2) return null;
      const right = stack.pop();
      const left = stack.pop();
      const res = applyFractionOp(left, right, item);
      if (!res) return null;
      stack.push(res);
    } else {
      stack.push(item);
    }
  }
  return stack.length === 1 ? stack[0] : null;
}

function isValidOperand(text) {
  if (!/^\d+(?:\.\d*)?$/.test(text)) return false;
  const [whole, frac = ''] = text.split('.');
  if (whole.length > MAX_INTEGER_DIGITS) return false;
  if (frac.length > MAX_DECIMALS) return false;
  return true;
}

export function parseCalcAtoms(text) {
  const clean = String(text ?? '').trim();
  if (!clean || clean === '.') return 0n;
  if (!/^\d*(?:\.\d{0,6})?$/.test(clean)) return null;
  const [whole = '0', frac = ''] = clean.split('.');
  return BigInt(whole || '0') * SCALE + BigInt(frac.padEnd(MAX_DECIMALS, '0'));
}

export function formatCalcAtoms(atoms) {
  if (typeof atoms !== 'bigint' || atoms <= 0n) return '0';
  const whole = atoms / SCALE;
  const frac = (atoms % SCALE).toString().padStart(MAX_DECIMALS, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole.toString();
}

export function createCalcState(initial = '') {
  const clean = String(initial ?? '').trim();
  if (clean && isValidOperand(clean)) {
    return { tokens: [clean], justEvaluated: false };
  }
  return { tokens: ['0'], justEvaluated: false };
}

export function calcClear() {
  return { tokens: ['0'], justEvaluated: false };
}

export function setCalcValue(rawValue) {
  const clean = String(rawValue ?? '').trim();
  if (!clean || clean === '0') return calcClear();
  const normalized = clean.startsWith('.') ? `0${clean}` : clean;
  if (!isValidOperand(normalized)) return calcClear();
  return { tokens: [normalized], justEvaluated: false };
}

export function setCalcExpression(rawExpression) {
  const normalized = String(rawExpression ?? '')
    .trim()
    .replaceAll('➖', '−')
    .replaceAll('-', '−')
    .replaceAll('*', '×')
    .replaceAll('✕', '×')
    .replaceAll('/', '÷');
  const compact = normalized.replace(/\s+/g, '');
  if (!compact || compact.length > 256) {
    throw new Error('Invalid expression.');
  }
  const tokens = [];
  const pattern = /\d+(?:\.\d*)?|\.\d+|[+−×÷]/g;
  let consumed = 0;
  for (const match of compact.matchAll(pattern)) {
    if (match.index !== consumed) throw new Error('Invalid expression.');
    let token = match[0];
    if (token.startsWith('.')) token = `0${token}`;
    tokens.push(token);
    consumed = match.index + match[0].length;
  }
  if (consumed !== compact.length || tokens.length === 0) {
    throw new Error('Invalid expression.');
  }
  for (let i = 0; i < tokens.length; i += 1) {
    if (i % 2 === 0) {
      if (isOperator(tokens[i]) || !isValidOperand(tokens[i])) {
        throw new Error('Invalid expression.');
      }
    } else if (!isOperator(tokens[i])) {
      throw new Error('Invalid expression.');
    }
  }
  return { tokens, justEvaluated: false };
}

export function evaluateCalcState(state) {
  const tokens = Array.isArray(state?.tokens) && state.tokens.length > 0 ? state.tokens : ['0'];
  const expression = tokens.join(' ');
  const isExpression = tokens.length > 1;

  if (tokens.length === 1) {
    const raw = tokens[0] || '0';
    const f = fractionFromDecimal(raw);
    if (!f) {
      return {
        value: '0',
        expression,
        isExpression: false,
        atoms: null,
        numericValue: null,
        error: 'Enter a valid amount.',
      };
    }
    if (f.n < 0n) {
      return {
        value: formatFraction(f),
        expression,
        isExpression: false,
        atoms: null,
        numericValue: fractionToNumber(f),
        error: 'Amount cannot be negative.',
      };
    }
    const atoms = fractionToAtoms(f);
    if (atoms === null) {
      return {
        value: formatFraction(f),
        expression,
        isExpression: false,
        atoms: null,
        numericValue: fractionToNumber(f),
        error: 'Result must be exact to 6 decimals.',
      };
    }
    return {
      value: raw,
      expression,
      isExpression: false,
      atoms,
      numericValue: fractionToNumber(f),
      error: '',
    };
  }

  const trailingOp = isOperator(tokens[tokens.length - 1]);
  const evalTokens = trailingOp ? tokens.slice(0, -1) : tokens;
  const previewFraction = evalTokens.length === 1
    ? fractionFromDecimal(evalTokens[0])
    : evaluateInfixTokens(evalTokens);

  if (trailingOp) {
    return {
      value: previewFraction ? formatFraction(previewFraction) : '0',
      expression,
      isExpression: true,
      atoms: null,
      numericValue: previewFraction ? fractionToNumber(previewFraction) : null,
      error: 'Complete the expression.',
    };
  }

  if (!previewFraction) {
    return {
      value: '0',
      expression,
      isExpression: true,
      atoms: null,
      numericValue: null,
      error: 'Cannot divide by zero.',
    };
  }

  if (previewFraction.n < 0n) {
    return {
      value: formatFraction(previewFraction),
      expression,
      isExpression: true,
      atoms: null,
      numericValue: fractionToNumber(previewFraction),
      error: 'Amount cannot be negative.',
    };
  }

  const atoms = fractionToAtoms(previewFraction);
  if (atoms === null) {
    return {
      value: formatFraction(previewFraction),
      expression,
      isExpression: true,
      atoms: null,
      numericValue: fractionToNumber(previewFraction),
      error: 'Result must be exact to 6 decimals.',
    };
  }

  return {
    value: formatCalcAtoms(atoms),
    expression,
    isExpression: true,
    atoms,
    numericValue: fractionToNumber(previewFraction),
    error: '',
  };
}

export function calcDigit(state, key) {
  const tokens = Array.isArray(state?.tokens) && state.tokens.length > 0 ? [...state.tokens] : ['0'];
  const k = String(key ?? '').trim();
  if (k !== '.' && !/^[0-9]$/.test(k)) return state;

  if (state?.justEvaluated) {
    return { tokens: [k === '.' ? '0.' : k], justEvaluated: false };
  }

  const last = tokens[tokens.length - 1];
  if (isOperator(last)) {
    tokens.push(k === '.' ? '0.' : k);
    return { tokens, justEvaluated: false };
  }

  if (k === '.') {
    if (last.includes('.')) return state;
    tokens[tokens.length - 1] = last ? `${last}.` : '0.';
    return { tokens, justEvaluated: false };
  }

  const next = last === '0' ? k : `${last}${k}`;
  if (!isValidOperand(next)) return state;
  tokens[tokens.length - 1] = next;
  return { tokens, justEvaluated: false };
}

export function calcOp(state, rawOp) {
  const op = normalizeKey(rawOp);
  if (!isOperator(op)) return state;
  const tokens = Array.isArray(state?.tokens) && state.tokens.length > 0 ? [...state.tokens] : ['0'];
  const last = tokens[tokens.length - 1];

  if (isOperator(last)) {
    if (last === op) return { tokens, justEvaluated: false };
    tokens[tokens.length - 1] = op;
    return { tokens, justEvaluated: false };
  }

  if (last.endsWith('.')) {
    const trimmed = last.slice(0, -1);
    tokens[tokens.length - 1] = trimmed || '0';
  }
  tokens.push(op);
  return { tokens, justEvaluated: false };
}

export function calcBackspace(state) {
  const tokens = Array.isArray(state?.tokens) && state.tokens.length > 0 ? [...state.tokens] : ['0'];
  const last = tokens[tokens.length - 1];

  if (isOperator(last)) {
    tokens.pop();
    return { tokens: tokens.length > 0 ? tokens : ['0'], justEvaluated: false };
  }
  if (last.length > 1) {
    tokens[tokens.length - 1] = last.slice(0, -1);
    return { tokens, justEvaluated: false };
  }
  if (tokens.length > 1) {
    tokens.pop();
    return { tokens, justEvaluated: false };
  }
  return { tokens: ['0'], justEvaluated: false };
}

export function calcEquals(state) {
  const evaluated = evaluateCalcState(state);
  if (evaluated.error || evaluated.atoms === null) {
    return state;
  }
  const formatted = formatCalcAtoms(evaluated.atoms);
  return { tokens: [formatted], justEvaluated: true };
}

export function calcInputKey(state, rawKey) {
  const key = normalizeKey(rawKey);
  if (!key) return state;
  if (key === 'AC') return calcClear();
  if (key === '=') return calcEquals(state);
  if (key === '<') return calcBackspace(state);
  if (isOperator(key)) return calcOp(state, key);
  if (key === '.' || /^[0-9]$/.test(key)) return calcDigit(state, key);
  return state;
}

/**
 * Converts the evaluated calculator value in `unit` (`XPI`, `AVU`, or `USD`)
 * into exact XPI base units (atoms). `USD` routes through `USD -> AVU -> XPI`
 * via `convertUsdToAtoms`. Returns `null` when invalid or oracle rate is unavailable.
 */
export function convertCalcDisplayToXpiAtoms(evalResult, unit, rate) {
  if (!evalResult || evalResult.error || evalResult.atoms === null) return null;
  if (unit === 'XPI') return evalResult.atoms;
  const numeric = evalResult.numericValue;
  if (numeric === null || numeric < 0) return null;
  if (numeric === 0) return 0n;
  if (unit === 'AVU') return convertAvuToAtoms(numeric, rate);
  if (unit === 'USD') return convertUsdToAtoms(numeric, rate);
  return null;
}

/**
 * Formats live secondary conversion display text for the active calculator unit.
 * Never fabricates prices when `rate` is missing or `xpiAvailable === false`.
 */
export function formatSecondaryConversions(evalResult, unit, rate) {
  const numeric = evalResult?.numericValue;
  const hasValue = typeof numeric === 'number' && Number.isFinite(numeric) && numeric >= 0;
  const stale = rate?.stale === true;

  if (!rate) {
    if (unit === 'XPI') {
      return { text: '', unavailable: false, stale: false };
    }
    return { text: 'Oracle rate unavailable', unavailable: true, stale: false };
  }

  if (unit === 'XPI') {
    if (!hasValue || evalResult.atoms === null) {
      return { text: '', unavailable: false, stale };
    }
    if (rate.xpiAvailable === false || rate.avuPerXpi === null) {
      return { text: 'AVU / USD rate unavailable', unavailable: true, stale };
    }
    const avu = convertAtomsToAvu(evalResult.atoms, rate);
    const usd = convertAtomsToUsd(evalResult.atoms, rate);
    const parts = [];
    if (avu !== null) parts.push(formatAvuAmount(avu));
    if (usd !== null) parts.push(formatUsdAmount(usd));
    if (!parts.length) return { text: 'AVU / USD rate unavailable', unavailable: true, stale };
    return { text: `≈ ${parts.join(' · ')}`, unavailable: false, stale };
  }

  if (unit === 'AVU') {
    if (!hasValue) return { text: '', unavailable: false, stale };
    const parts = [];
    const xpiAtoms = convertAvuToAtoms(numeric, rate);
    if (xpiAtoms !== null) {
      parts.push(`${formatCalcAtoms(xpiAtoms)} XPI`);
    }
    const usd = convertAvuToUsd(numeric, rate);
    if (usd !== null) {
      parts.push(formatUsdAmount(usd));
    }
    if (xpiAtoms === null) {
      const suffix = usd !== null ? ` · ${formatUsdAmount(usd)}` : '';
      return { text: `XPI rate unavailable${suffix}`, unavailable: true, stale };
    }
    return { text: `≈ ${parts.join(' · ')}`, unavailable: false, stale };
  }

  // USD mode: USD -> AVU -> XPI
  if (!hasValue) return { text: '', unavailable: false, stale };
  const avu = convertUsdToAvu(numeric, rate);
  const xpiAtoms = convertUsdToAtoms(numeric, rate);
  const parts = [];
  if (avu !== null) parts.push(formatAvuAmount(avu));
  if (xpiAtoms !== null) parts.push(`${formatCalcAtoms(xpiAtoms)} XPI`);
  if (xpiAtoms === null) {
    const prefix = avu !== null ? `≈ ${formatAvuAmount(avu)} · ` : '';
    return { text: `${prefix}XPI rate unavailable`, unavailable: true, stale };
  }
  return { text: `≈ ${parts.join(' · ')}`, unavailable: false, stale };
}
