const SEQUENTIAL_RUNS = [
  'abcdefghijklmnopqrstuvwxyz',
  'zyxwvutsrqponmlkjihgfedcba',
  '01234567890',
  '09876543210',
  'qwertyuiop',
  'asdfghjkl',
  'zxcvbnm',
];

const COMMON_WEAK_SUBSTRINGS = [
  'password',
  'passphrase',
  'lotus',
  'wallet',
  '123456',
  'qwerty',
  'letmein',
  'welcome',
  'admin',
];

function effectiveLength(password) {
  const chars = [...password];
  let score = 0;
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (i > 0 && ch === chars[i - 1]) {
      score += 0.25;
    } else if (i > 1 && ch === chars[i - 2]) {
      score += 0.5;
    } else {
      score += 1;
    }
  }
  const lower = password.toLowerCase();
  for (const run of SEQUENTIAL_RUNS) {
    for (let i = 0; i <= lower.length - 4; i++) {
      if (run.includes(lower.slice(i, i + 4))) {
        score -= 1.25;
      }
    }
  }
  for (const word of COMMON_WEAK_SUBSTRINGS) {
    if (lower.includes(word)) {
      score -= Math.min(word.length * 0.65, 4);
    }
  }
  const uniqueRatio = new Set(chars).size / Math.max(chars.length, 1);
  if (uniqueRatio < 0.45) {
    score *= uniqueRatio / 0.45;
  }
  return Math.max(0, score);
}

function characterPoolSize(password) {
  let pool = 0;
  if (/[a-z]/.test(password)) pool += 26;
  if (/[A-Z]/.test(password)) pool += 26;
  if (/[0-9]/.test(password)) pool += 10;
  if (/[\x20-\x2F\x3A-\x40\x5B-\x60\x7B-\x7E]/.test(password)) pool += 33;
  if (/[^\x20-\x7E]/.test(password)) pool += 64;
  return pool;
}

export function estimatePasswordStrength(password, minLength = 12) {
  const value = typeof password === 'string' ? password : '';
  const length = [...value].length;
  if (!length) {
    return {
      length: 0,
      minLength,
      bits: 0,
      level: 0,
      tier: 'empty',
      label: `At least ${minLength} characters`,
    };
  }
  const pool = characterPoolSize(value);
  const effLen = effectiveLength(value);
  const bits = pool > 1 ? Math.max(1, Math.round(effLen * Math.log2(pool))) : 0;

  if (length < minLength) {
    return {
      length,
      minLength,
      bits,
      level: 1,
      tier: 'short',
      label: `Too short · ${length}/${minLength} chars (~${bits} bits)`,
    };
  }
  if (bits < 48) {
    return {
      length,
      minLength,
      bits,
      level: 1,
      tier: 'weak',
      label: `Weak · ~${bits} bits — add length or variety`,
    };
  }
  if (bits < 70) {
    return {
      length,
      minLength,
      bits,
      level: 2,
      tier: 'fair',
      label: `Fair · ~${bits} bits`,
    };
  }
  if (bits < 90) {
    return {
      length,
      minLength,
      bits,
      level: 3,
      tier: 'good',
      label: `Good · ~${bits} bits`,
    };
  }
  return {
    length,
    minLength,
    bits,
    level: 4,
    tier: 'strong',
    label: `Strong · ~${bits} bits`,
  };
}
