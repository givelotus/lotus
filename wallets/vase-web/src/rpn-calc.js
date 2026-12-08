const SCALE = 1_000_000n;
const MAX_DIGITS = 14;
const MAX_DECIMALS = 6;
const MAX_STACK = 8;

const ARITHMETIC_OPS = new Set(['+', '−', '×', '÷']);

function normalizeOp(op) {
  if (op === '+') return '+';
  if (op === '-' || op === '−') return '−';
  if (op === '*' || op === '×') return '×';
  if (op === '/' || op === '÷') return '÷';
  return null;
}

function isOpOrSwap(token) {
  return ARITHMETIC_OPS.has(token) || token === '⇅';
}

function getTape(state) {
  return Array.isArray(state?.tape) ? state.tape : [];
}

function evaluateRpnTape(tape) {
  const stack = [];
  for (const token of tape) {
    if (ARITHMETIC_OPS.has(token)) {
      if (stack.length < 2) return null;
      const x = stack.pop();
      const y = stack.pop();
      let result;
      if (token === '+') {
        result = y + x;
      } else if (token === '−') {
        result = y - x;
        if (result < 0n) return null;
      } else if (token === '×') {
        result = (y * x) / SCALE;
      } else {
        if (x === 0n) return null;
        result = (y * SCALE) / x;
      }
      stack.push(result);
    } else if (token === '⇅') {
      if (stack.length < 2) return null;
      const x = stack.pop();
      const y = stack.pop();
      stack.push(x, y);
    } else {
      const atoms = parseCalcAtoms(token);
      if (atoms === null) return null;
      stack.push(atoms);
    }
  }
  return stack;
}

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

export function formatRpnTape(state) {
  const tape = getTape(state);
  if (tape.length === 0) return '';
  if (state.replaceOnDigit || state.liftOnDigit) {
    return tape.join(' ');
  }
  return state.entry ? `${tape.join(' ')} ${state.entry}` : tape.join(' ');
}

export function createRpnState(initial = '') {
  return {
    stack: [],
    entry: initial && parseCalcAtoms(initial) !== null ? String(initial).trim() : '',
    replaceOnDigit: false,
    liftOnDigit: false,
    tape: [],
    error: '',
  };
}

export function rpnDigit(state, key) {
  let stack = state.stack;
  let tape = getTape(state);
  let entry = state.entry;

  if (state.liftOnDigit) {
    const lifted = parseCalcAtoms(state.entry);
    if (lifted !== null) {
      const rawStack = [...stack, lifted];
      const overflowed = rawStack.length > MAX_STACK;
      stack = rawStack.slice(-MAX_STACK);
      if (overflowed) {
        tape = stack.map(formatCalcAtoms);
      } else {
        const evalStack = evaluateRpnTape(tape);
        if (evalStack === null || evalStack.length !== stack.length) {
          tape = stack.map(formatCalcAtoms);
        }
      }
    }
    entry = '';
  } else if (state.replaceOnDigit) {
    entry = '';
    const evalStack = evaluateRpnTape(tape);
    if (evalStack === null || evalStack.length !== stack.length) {
      tape = stack.map(formatCalcAtoms);
    }
  }

  if (key === '.') {
    if (entry.includes('.')) return { ...state, stack, tape, error: '' };
    entry = entry ? `${entry}.` : '0.';
    return { ...state, stack, entry, replaceOnDigit: false, liftOnDigit: false, tape, error: '' };
  }
  if (!/^[0-9]$/.test(key)) return state;
  if (entry.includes('.')) {
    const [, frac] = entry.split('.');
    if (frac.length >= MAX_DECIMALS) return { ...state, stack, tape, error: '' };
  } else {
    if (entry === '0') entry = '';
    if (entry.length >= MAX_DIGITS) return { ...state, stack, tape, error: '' };
  }
  return { ...state, stack, entry: entry + key, replaceOnDigit: false, liftOnDigit: false, tape, error: '' };
}

export function rpnBackspace(state) {
  const tape = getTape(state);
  if (!state.replaceOnDigit && !state.liftOnDigit && state.entry.length > 0) {
    return { ...state, entry: state.entry.slice(0, -1), tape, error: '' };
  }

  const evalStack = evaluateRpnTape(tape);

  if (state.replaceOnDigit || state.liftOnDigit) {
    if (tape.length > 0 && evalStack !== null && evalStack.length === state.stack.length + 1) {
      const remaining = tape.slice(0, -1);
      const remEval = evaluateRpnTape(remaining);
      if (remaining.length === 0 || remEval === null || remEval.length === 0) {
        return { stack: [], entry: '', replaceOnDigit: false, liftOnDigit: false, tape: [], error: '' };
      }
      const last = remaining[remaining.length - 1];
      if (isOpOrSwap(last)) {
        return {
          stack: remEval.slice(0, -1),
          entry: formatCalcAtoms(remEval[remEval.length - 1]),
          replaceOnDigit: false,
          liftOnDigit: true,
          tape: remaining,
          error: '',
        };
      }
      return {
        stack: remEval.slice(0, -1),
        entry: last,
        replaceOnDigit: false,
        liftOnDigit: false,
        tape: remaining.slice(0, -1),
        error: '',
      };
    }

    if (tape.length > 0 && evalStack !== null && evalStack.length === state.stack.length && evalStack.length > 0) {
      const last = tape[tape.length - 1];
      if (isOpOrSwap(last)) {
        return {
          stack: evalStack.slice(0, -1),
          entry: formatCalcAtoms(evalStack[evalStack.length - 1]),
          replaceOnDigit: false,
          liftOnDigit: true,
          tape,
          error: '',
        };
      }
      return {
        stack: evalStack.slice(0, -1),
        entry: last,
        replaceOnDigit: false,
        liftOnDigit: false,
        tape: tape.slice(0, -1),
        error: '',
      };
    }

    return { ...state, entry: '', replaceOnDigit: false, liftOnDigit: false, tape, error: '' };
  }

  if (tape.length > 0 && evalStack !== null && evalStack.length === state.stack.length && evalStack.length > 0) {
    const last = tape[tape.length - 1];
    if (isOpOrSwap(last)) {
      return {
        stack: evalStack.slice(0, -1),
        entry: formatCalcAtoms(evalStack[evalStack.length - 1]),
        replaceOnDigit: false,
        liftOnDigit: true,
        tape,
        error: '',
      };
    }
    return {
      stack: evalStack.slice(0, -1),
      entry: last,
      replaceOnDigit: false,
      liftOnDigit: false,
      tape: tape.slice(0, -1),
      error: '',
    };
  }

  if (state.stack.length > 0) {
    const top = state.stack[state.stack.length - 1];
    const nextStack = state.stack.slice(0, -1);
    return {
      stack: nextStack,
      entry: formatCalcAtoms(top),
      replaceOnDigit: false,
      liftOnDigit: false,
      tape: nextStack.map(formatCalcAtoms),
      error: '',
    };
  }

  return { ...state, tape, error: '' };
}

export function rpnEnter(state) {
  const atoms = parseCalcAtoms(state.entry);
  if (atoms === null) {
    return { ...state, error: 'Enter a valid amount.' };
  }
  const formatted = formatCalcAtoms(atoms);
  const tape = getTape(state);
  const evalStack = evaluateRpnTape(tape);
  const alreadyOnTape = (state.replaceOnDigit || state.liftOnDigit)
    && evalStack !== null
    && evalStack.length === state.stack.length + 1
    && evalStack[evalStack.length - 1] === atoms;
  const rawStack = [...state.stack, atoms];
  const overflowed = rawStack.length > MAX_STACK;
  const nextStack = rawStack.slice(-MAX_STACK);
  let nextTape;
  if (overflowed) {
    nextTape = nextStack.map(formatCalcAtoms);
  } else if (alreadyOnTape) {
    nextTape = tape;
  } else {
    const baseTape = evalStack !== null && evalStack.length === state.stack.length
      ? tape
      : state.stack.map(formatCalcAtoms);
    nextTape = [...baseTape, formatted];
  }
  return {
    stack: nextStack,
    entry: formatted,
    replaceOnDigit: true,
    liftOnDigit: false,
    tape: nextTape,
    error: '',
  };
}

export function rpnSwap(state) {
  if (state.stack.length === 0) return { ...state, error: '' };
  const x = parseCalcAtoms(state.entry);
  if (x === null) return { ...state, error: 'Enter a valid amount.' };
  const y = state.stack[state.stack.length - 1];
  const tape = getTape(state);
  const evalStack = evaluateRpnTape(tape);
  const alreadyOnTape = (state.replaceOnDigit || state.liftOnDigit)
    && evalStack !== null
    && evalStack.length === state.stack.length + 1
    && evalStack[evalStack.length - 1] === x;
  const baseTape = evalStack !== null && (evalStack.length === state.stack.length || alreadyOnTape)
    ? tape
    : state.stack.map(formatCalcAtoms);
  const nextTape = alreadyOnTape
    ? [...baseTape, '⇅']
    : [...baseTape, formatCalcAtoms(x), '⇅'];
  return {
    stack: [...state.stack.slice(0, -1), x],
    entry: formatCalcAtoms(y),
    replaceOnDigit: false,
    liftOnDigit: true,
    tape: nextTape,
    error: '',
  };
}

export function rpnClear() {
  return createRpnState('');
}

export function rpnApplyOp(state, op) {
  const symbol = normalizeOp(op);
  if (!symbol) return state;

  if (state.stack.length === 0) {
    // Classic RPN convenience: pressing an operator with an empty stack pushes X first
    // so the user can enter Y and tap the operator, or shows a subtle hint.
    const x = parseCalcAtoms(state.entry);
    if (x === null || x === 0n) {
      return { ...state, error: 'Push a number with Enter first.' };
    }
    return rpnEnter(state);
  }
  const x = parseCalcAtoms(state.entry);
  if (x === null) return { ...state, error: 'Enter a valid amount.' };
  const y = state.stack[state.stack.length - 1];
  const rest = state.stack.slice(0, -1);

  let result;
  if (symbol === '+') {
    result = y + x;
  } else if (symbol === '−') {
    result = y - x;
    if (result < 0n) {
      return { ...state, error: 'Amount cannot be negative.' };
    }
  } else if (symbol === '×') {
    result = (y * x) / SCALE;
  } else {
    if (x === 0n) {
      return { ...state, error: 'Cannot divide by zero.' };
    }
    result = (y * SCALE) / x;
  }

  const tape = getTape(state);
  const evalStack = evaluateRpnTape(tape);
  const alreadyOnTape = (state.replaceOnDigit || state.liftOnDigit)
    && evalStack !== null
    && evalStack.length === state.stack.length + 1
    && evalStack[evalStack.length - 1] === x;
  const baseTape = evalStack !== null && (evalStack.length === state.stack.length || alreadyOnTape)
    ? tape
    : state.stack.map(formatCalcAtoms);
  const nextTape = alreadyOnTape
    ? [...baseTape, symbol]
    : [...baseTape, formatCalcAtoms(x), symbol];

  return {
    stack: rest,
    entry: formatCalcAtoms(result),
    replaceOnDigit: false,
    liftOnDigit: true,
    tape: nextTape,
    error: '',
  };
}
