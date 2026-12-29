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

const GROUPS = { ',': /^[1-9]\d{0,2}(?:,\d{3})+$/, '.': /^[1-9]\d{0,2}(?:\.\d{3})+$/ };
const PAIRED_GROUPS = /^[1-9]\d?(?:,\d{2})+,\d{3}$/; // 12,34,567

/**
 * The canonical amount ("1234.5") of typed or pasted text. A comma or dot may never just be deleted:
 * "2,5" would become 25, and a payment cannot be taken back. A single mark is the decimal mark,
 * unless it is the mark with which `locale` groups thousands and three digits follow it.
 * Text that is not a number comes back unchanged, and the caller refuses it.
 */
export function normalizeTypedAmount(value, { locale } = {}) {
  const { group } = localeMarks(locale);
  let text = String(value ?? '').replace(/[\s_'\u00A0\u202F]/g, '');
  if (group !== ',' && group !== '.') text = text.split(group).join('');
  if (!/^[\d.,]+$/.test(text)) return text;
  const last = Math.max(text.lastIndexOf(','), text.lastIndexOf('.'));
  if (last < 0) return text;
  const mark = text[last];
  const other = mark === ',' ? '.' : ',';
  const isWhole = (part, by) => GROUPS[by].test(part) || (by === ',' && PAIRED_GROUPS.test(part));
  const single = text.indexOf(mark) === last;
  if (isWhole(text, mark) && (!single || mark === group)) return text.split(mark).join('');
  const whole = text.slice(0, last);
  if (!single || (whole.includes(other) && !isWhole(whole, other))) return text;
  return `${whole.split(other).join('') || '0'}.${text.slice(last + 1)}`;
}

/** The rule for a field that does not say how it read the text: "1,234" is not clear and stays refused. */
export function normalizeClearAmount(value) {
  const text = String(value ?? '').trim();
  if (!/^[\d.,]+$/.test(text) || GROUPS[','].test(text)) return text;
  return normalizeTypedAmount(text, { locale: 'en-US' }).replace(/^(\d+)\.$/, '$1');
}

/**
 * One edit of a field that shows `amount` grouped. `typed` is the text of the user while it holds a
 * mark that can be read in two ways; the field then shows it unchanged, because grouping it on every
 * key would mix the marks of the user with those of the field.
 */
export function editTypedAmount({ typed, amount }, value, { locale } = {}) {
  let text = String(value ?? '');
  const { decimal, group } = localeMarks(locale);
  const shown = shownTypedAmount({ typed, amount }, { locale });
  if (shown !== typed) {
    // Only what this edit put in is the text of the user; the rest has the marks of the field.
    let start = 0;
    while (start < Math.min(shown.length, text.length) && shown[start] === text[start]) start += 1;
    let end = 0;
    while (end < Math.min(shown.length, text.length) - start && shown.at(-1 - end) === text.at(-1 - end)) end += 1;
    const ungroup = (part) => part.split(group).join('');
    text = ungroup(text.slice(0, start)) + text.slice(start, text.length - end) + ungroup(text.slice(text.length - end));
  }
  const marks = text.replace(/[^.,]/g, '');
  const next = normalizeTypedAmount(text, { locale });
  return { typed: marks && marks !== decimal ? text : null, amount: next };
}

/** What the field of `editTypedAmount` shows. An amount set from elsewhere replaces the typed text. */
export function shownTypedAmount({ typed, amount }, { locale } = {}) {
  return typed !== null && normalizeTypedAmount(typed, { locale }) === amount ? typed : formatGroupedAmount(amount, { locale });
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
  return /^\d+(?:\.\d*)?$/.test(cleaned) ? cleaned.replace(/\.$/, '') : null;
}

const PREFIX_NETWORKS = Object.freeze({
  xpi: 'Lotus mainnet',
  txpi: 'Lotus testnet',
  rxpi: 'Local Lotus network (regtest)',
});

/**
 * Explain why a non-empty Send recipient cannot be paid on the active network.
 * Returns an empty string while the user is still typing a short contact name or handle.
 */
export function describeRecipientValidationError(raw, {
  expectedPrefix = 'xpi',
  networkName = 'this network',
  focused = false,
  hasSuggestions = false,
  isHandle = false,
} = {}) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed || isHandle) return '';
  const lower = trimmed.toLowerCase();
  const expected = String(expectedPrefix || 'xpi').toLowerCase();

  for (const [prefix, label] of Object.entries(PREFIX_NETWORKS)) {
    if (lower.startsWith(`${prefix}1`) && prefix !== expected) {
      return `That is a ${label} (${prefix}1…) address. This wallet is on ${networkName} (expects ${expected}1…).`;
    }
  }
  if (lower.startsWith('lotus_')) {
    return `That is a Lotus Legacy (lotus_…) address. This wallet expects a ${expected}1… address.`;
  }
  if (hasSuggestions) return '';
  if (focused && trimmed.length < 12 && !lower.startsWith(`${expected}1`)) return '';
  return `Enter a valid ${expected}1… address, payment code, or handle.`;
}

/**
 * True when the typed amount is a positive number larger than the spendable balance.
 * Unknown balance and blank/zero amounts never trip the guard. If the amount cannot be
 * parsed (e.g. more precision than an atom), a well-formed positive number still trips it.
 */
export function amountExceedsBalance(amount, balance, parseAmount) {
  if (balance === undefined || balance === null) return false;
  const raw = normalizeTypedAmount(amount, { locale: 'en-US' });
  if (!raw || raw === '.' || /^0+(?:\.0*)?$/.test(raw)) return false;
  try {
    return parseAmount(raw) > balance;
  } catch {
    return /^\d+(?:\.\d*)?$/.test(raw);
  }
}
