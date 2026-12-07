import { formatXpi } from './profile.js';

const ATOMS_PER_XPI = 1_000_000n;

function groupDigits(whole) {
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function toBigIntAtoms(atoms) {
  return typeof atoms === 'bigint' ? atoms : BigInt(atoms);
}

/**
 * Formats an XPI atom balance for everyday UI display:
 * - Zero displays as "0" / "XPI".
 * - Whole amounts (>= 1 XPI) floor toward zero with thousands separators (no decimal noise).
 * - Non-zero sub-1-XPI amounts keep trimmed decimals so small test payments never look like 0.
 */
export function formatWholeXpiParts(atoms) {
  const value = toBigIntAtoms(atoms);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const sign = negative ? '-' : '';
  if (abs === 0n) {
    return { amount: '0', unit: 'XPI' };
  }
  if (abs < ATOMS_PER_XPI) {
    const raw = formatXpi(abs);
    const [num, unit = 'XPI'] = raw.split(' ');
    return { amount: `${sign}${num}`, unit };
  }
  const whole = abs / ATOMS_PER_XPI;
  return { amount: `${sign}${groupDigits(whole.toString())}`, unit: 'XPI' };
}

export function formatWholeXpi(atoms) {
  const { amount, unit } = formatWholeXpiParts(atoms);
  return `${amount} ${unit}`;
}

/**
 * Formats full on-chain atom precision with thousands separators for accounting/detail screens.
 */
export function formatGroupedExactXpi(atoms) {
  const raw = formatXpi(atoms);
  const [num, unit = 'XPI'] = raw.split(' ');
  const [whole, frac] = num.split('.');
  return `${groupDigits(whole)}${frac ? `.${frac}` : ''} ${unit}`;
}
