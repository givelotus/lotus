const SCALE = 1_000_000n;
const MAX_DIGITS = 14;
const MAX_DECIMALS = 6;
const MAX_STACK = 8;

export function parseCalcAtoms(text) {
  const clean = String(text ?? '').trim();
  if (!clean || clean === '.') return 0n;
  if (!/^\d*(?:\.\d{0,6})?$/.test(clean)) return null;
  const [whole = '0', frac = ''] = clean.split('.');
  return BigInt(whole || '0') * SCALE + BigInt(frac.padEnd(MAX_DECIMALS, '0'));
}

export function formatCalcAtoms(atoms) {
  if (atoms <= 0n) return '0';
  const whole = atoms / SCALE;
  const frac = (atoms % SCALE).toString().padStart(MAX_DECIMALS, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole.toString();
}

export function createRpnState(initial = '') {
  return {
    stack: [],
    entry: initial && parseCalcAtoms(initial) !== null ? String(initial).trim() : '',
    replaceOnDigit: false,
    error: '',
  };
}

export function rpnDigit(state, key) {
  let entry = state.replaceOnDigit ? '' : state.entry;
  if (key === '.') {
    if (entry.includes('.')) return { ...state, error: '' };
    entry = entry ? `${entry}.` : '0.';
    return { ...state, entry, replaceOnDigit: false, error: '' };
  }
  if (!/^[0-9]$/.test(key)) return state;
  if (entry.includes('.')) {
    const [, frac] = entry.split('.');
    if (frac.length >= MAX_DECIMALS) return { ...state, error: '' };
  } else {
    if (entry === '0') entry = '';
    if (entry.length >= MAX_DIGITS) return { ...state, error: '' };
  }
  return { ...state, entry: entry + key, replaceOnDigit: false, error: '' };
}

export function rpnBackspace(state) {
  if (state.replaceOnDigit) {
    return { ...state, entry: '', replaceOnDigit: false, error: '' };
  }
  if (state.entry.length > 0) {
    return { ...state, entry: state.entry.slice(0, -1), error: '' };
  }
  if (state.stack.length > 0) {
    const top = state.stack[state.stack.length - 1];
    return {
      stack: state.stack.slice(0, -1),
      entry: formatCalcAtoms(top),
      replaceOnDigit: false,
      error: '',
    };
  }
  return { ...state, error: '' };
}

export function rpnEnter(state) {
  const atoms = parseCalcAtoms(state.entry);
  if (atoms === null) {
    return { ...state, error: 'Enter a valid amount.' };
  }
  const nextStack = [...state.stack, atoms].slice(-MAX_STACK);
  return {
    stack: nextStack,
    entry: formatCalcAtoms(atoms),
    replaceOnDigit: true,
    error: '',
  };
}

export function rpnSwap(state) {
  if (state.stack.length === 0) return { ...state, error: '' };
  const x = parseCalcAtoms(state.entry);
  if (x === null) return { ...state, error: 'Enter a valid amount.' };
  const y = state.stack[state.stack.length - 1];
  return {
    stack: [...state.stack.slice(0, -1), x],
    entry: formatCalcAtoms(y),
    replaceOnDigit: true,
    error: '',
  };
}

export function rpnClear() {
  return createRpnState('');
}

export function rpnApplyOp(state, op) {
  if (state.stack.length === 0) {
    // Classic RPN convenience: pressing an operator with an empty stack pushes X first
    // so the user can enter Y and tap the operator, or shows a subtle hint.
    const x = parseCalcAtoms(state.entry);
    if (x === null || x === 0n) {
      return { ...state, error: 'Push a number with Enter first.' };
    }
    return {
      stack: [x],
      entry: formatCalcAtoms(x),
      replaceOnDigit: true,
      error: '',
    };
  }
  const x = parseCalcAtoms(state.entry);
  if (x === null) return { ...state, error: 'Enter a valid amount.' };
  const y = state.stack[state.stack.length - 1];
  const rest = state.stack.slice(0, -1);

  let result;
  if (op === '+') {
    result = y + x;
  } else if (op === '-' || op === '−') {
    result = y - x;
    if (result < 0n) {
      return { ...state, error: 'Amount cannot be negative.' };
    }
  } else if (op === '*' || op === '×') {
    result = (y * x) / SCALE;
  } else if (op === '/' || op === '÷') {
    if (x === 0n) {
      return { ...state, error: 'Cannot divide by zero.' };
    }
    result = (y * SCALE) / x;
  } else {
    return state;
  }

  return {
    stack: rest,
    entry: formatCalcAtoms(result),
    replaceOnDigit: true,
    error: '',
  };
}
