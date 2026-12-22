const MIN_UNIX_SECONDS = 1_000_000_000; // Sep 2001 — excludes small practice sequence IDs (1, 2, 3...)
const MS_THRESHOLD = 1_000_000_000_000; // ~Sep 2001 in ms — distinguishes ms from s

/**
 * Normalizes a Unix timestamp (seconds or milliseconds) to epoch milliseconds.
 * Returns null for missing, invalid, or non-epoch sequence values.
 */
export function normalizeTimestampMs(value) {
  if (value === undefined || value === null || value === '') return null;
  const num = typeof value === 'bigint' ? Number(value) : Number(value);
  if (!Number.isFinite(num) || num < MIN_UNIX_SECONDS) return null;
  return num >= MS_THRESHOLD ? Math.trunc(num) : Math.trunc(num * 1000);
}

/**
 * Extracts the best available Unix timestamp (in ms) from a payment record.
 * Prefers on-chain block/mempool timestamp, falling back to local recordedAt.
 */
export function paymentTimestampMs(record) {
  if (!record || typeof record !== 'object') return null;
  return normalizeTimestampMs(record.timestamp) ?? normalizeTimestampMs(record.recordedAt);
}

function calendarDayKey(date, locale, timeZone) {
  const parts = new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    ...(timeZone ? { timeZone } : {}),
  }).formatToParts(date);
  let year = '';
  let month = '';
  let day = '';
  for (const part of parts) {
    if (part.type === 'year') year = part.value;
    else if (part.type === 'month') month = part.value;
    else if (part.type === 'day') day = part.value;
  }
  return { year, key: `${year}-${month}-${day}` };
}

/**
 * Formats a payment timestamp in the user's local timezone using Intl.DateTimeFormat.
 * - Today: "Today, 2:54 PM"
 * - Same year: "Dec 8, 2:54 PM"
 * - Earlier year: "Dec 8, 2025, 2:54 PM"
 * - Full tooltip / receipt: "Dec 8, 2026, 2:54 PM"
 */
export function formatPaymentTimestamp(
  value,
  { now = Date.now(), locale = undefined, timeZone = undefined } = {},
) {
  const ms = normalizeTimestampMs(value);
  if (ms === null) return { short: '', full: '', iso: '' };

  const date = new Date(ms);
  const nowDate = new Date(now);
  const tzOpts = timeZone ? { timeZone } : {};

  const timeStr = new Intl.DateTimeFormat(locale, {
    hour: 'numeric',
    minute: '2-digit',
    ...tzOpts,
  }).format(date);

  const dateDay = calendarDayKey(date, locale, timeZone);
  const nowDay = calendarDayKey(nowDate, locale, timeZone);

  let short;
  if (dateDay.key === nowDay.key) {
    short = `Today, ${timeStr}`;
  } else if (dateDay.year === nowDay.year) {
    const monthDay = new Intl.DateTimeFormat(locale, {
      month: 'short',
      day: 'numeric',
      ...tzOpts,
    }).format(date);
    short = `${monthDay}, ${timeStr}`;
  } else {
    const monthDayYear = new Intl.DateTimeFormat(locale, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      ...tzOpts,
    }).format(date);
    short = `${monthDayYear}, ${timeStr}`;
  }

  const full = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
    ...tzOpts,
  }).format(date);

  return {
    short,
    full,
    iso: date.toISOString(),
  };
}
