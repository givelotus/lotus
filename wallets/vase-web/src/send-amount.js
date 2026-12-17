// Pure helpers for the Send amount field: over-balance guard and locale-aware grouping.
// The canonical amount string is always ASCII ("1234567.5"); grouping/decimal marks are display only.

const CANONICAL = /^(-?)(\d+)(\.(\d*))?$/;

function localeMarks(locale) {
  try {
    const parts = new Intl.NumberFormat(locale, { useGrouping: true, minimumFractionDigits: 1 }).formatToParts(1234567.5);
    return {
      decimal: parts.find((p) => p.type === 'decimal')?.value || '.',
      group: parts.find((p) => p.type === 'group')?.value || ',',
    };
  } catch {
    return { decimal: '.', group: ',' };
  }
}

/**
 * Group the integer part of a canonical decimal string using the locale's separators.
 * Non-numeric input is returned untouched. `empty` is returned for blank input.
 */
export function formatGroupedAmount(raw, { locale, empty = '', signed = false } = {}) {
  const str = String(raw ?? '').trim();
  if (!str) return empty;
  const match = CANONICAL.exec(str);
  if (!match || (match[1] && !signed)) return str;
  const [, sign, intPart, dotPart, fracPart] = match;
  let groupedInt;
  try {
    groupedInt = new Intl.NumberFormat(locale, { useGrouping: true }).format(BigInt(intPart));
  } catch {
    groupedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }
  if (!dotPart) return `${sign}${groupedInt}`;
  return `${sign}${groupedInt}${localeMarks(locale).decimal}${fracPart ?? ''}`;
}

/** Strip display grouping from typed/pasted text and map the locale decimal mark back to ".". */
export function normalizeTypedAmount(value, { locale } = {}) {
  const { decimal, group } = localeMarks(locale);
  let out = String(value ?? '').replace(/[\s_'\u00A0\u202F]/g, '');
  if (group && group !== decimal) out = out.split(group).join('');
  if (decimal !== '.') out = out.split(decimal).join('.');
  return out;
}

/**
 * Extract a canonical positive decimal amount string from clipboard text such as
 * "1,234.56", "1,234.56 XPI", "$25.50 USD", or "≈ 0.5 AVU".
 * Returns null if the clipboard text does not represent a numeric amount.
 */
export function parsePastedAmount(raw, { locale } = {}) {
  let cleaned = String(raw ?? '').trim();
  if (!cleaned) return null;
  cleaned = cleaned.replace(/^[≈~]\s*/, '');
  cleaned = cleaned.replace(/^(?:\$|USD|XPI|AVU)\s*/i, '');
  cleaned = cleaned.replace(/\s*(?:XPI|AVU|USD|\$)$/i, '');
  cleaned = normalizeTypedAmount(cleaned, { locale });
  if (/^\.\d+$/.test(cleaned)) cleaned = `0${cleaned}`;
  if (!/^\d+(?:\.\d+)?$/.test(cleaned)) return null;
  return cleaned;
}

/**
 * True when the typed amount is a positive number larger than the spendable balance.
 * Unknown balance and blank/zero amounts never trip the guard. If the amount cannot be
 * parsed (e.g. more precision than an atom), a well-formed positive number still trips it.
 */
export function amountExceedsBalance(amount, balance, parseAmount) {
  if (balance === undefined || balance === null) return false;
  const raw = String(amount ?? '').replace(/,/g, '').trim();
  if (!raw || raw === '.' || /^0+(?:\.0*)?$/.test(raw)) return false;
  try {
    return parseAmount(raw) > balance;
  } catch {
    return /^\d+(?:\.\d*)?$/.test(raw);
  }
}
