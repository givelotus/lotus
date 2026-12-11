import { ZxcvbnFactory } from '@zxcvbn-ts/core';
import * as zxcvbnCommon from '@zxcvbn-ts/language-common';
import * as zxcvbnEn from '@zxcvbn-ts/language-en';

const LOG2_10 = Math.log2(10);
const BITS_PER_DICEWARE_WORD = 12.925;
const MAX_DISPLAY_BITS = 128;

const estimator = new ZxcvbnFactory({
  graphs: zxcvbnCommon.adjacencyGraphs,
  dictionary: {
    ...zxcvbnCommon.dictionary,
    ...zxcvbnEn.dictionary,
    userInputs: ['lotus', 'vase', 'xpi', 'rapture', 'snowstorm'],
  },
});

function passphraseEntropyCap(password) {
  const parts = password.trim().split(/[\s\-_.]+/).filter(Boolean);
  if (parts.length < 3) return Infinity;
  let wordParts = 0;
  let extraBits = 0;
  for (const part of parts) {
    if (/^[a-zA-Z]{2,}$/.test(part)) {
      wordParts += 1;
    } else if (/^[a-zA-Z]{2,}[0-9]{1,4}$/.test(part) || /^[0-9]{1,4}[a-zA-Z]{2,}$/.test(part)) {
      wordParts += 1;
      const digits = part.replace(/[^0-9]/g, '').length;
      extraBits += digits * Math.log2(10);
    } else if (/^[0-9]{1,4}$/.test(part)) {
      extraBits += part.length * Math.log2(10);
    } else {
      return Infinity;
    }
  }
  if (wordParts < 3) return Infinity;
  return Math.round(wordParts * BITS_PER_DICEWARE_WORD + extraBits);
}

function formatBits(bits) {
  if (bits >= MAX_DISPLAY_BITS) return `${MAX_DISPLAY_BITS}+ bits`;
  return `~${bits} bits`;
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

  const analyzed = estimator.check(value);
  const zxcvbnBits = Math.max(0, Math.round(analyzed.guessesLog10 * LOG2_10));
  const cap = passphraseEntropyCap(value);
  const bits = Number.isFinite(cap) ? Math.min(zxcvbnBits, cap) : zxcvbnBits;
  const formatted = formatBits(bits);

  if (length < minLength) {
    return {
      length,
      minLength,
      bits,
      level: 1,
      tier: 'short',
      label: `${length}/${minLength} chars · ${formatted}`,
    };
  }
  if (bits < 48) {
    return {
      length,
      minLength,
      bits,
      level: 1,
      tier: 'weak',
      label: formatted,
    };
  }
  if (bits < 70) {
    return {
      length,
      minLength,
      bits,
      level: 2,
      tier: 'fair',
      label: formatted,
    };
  }
  if (bits < 90) {
    return {
      length,
      minLength,
      bits,
      level: 3,
      tier: 'good',
      label: formatted,
    };
  }
  return {
    length,
    minLength,
    bits,
    level: 4,
    tier: 'strong',
    label: formatted,
  };
}
