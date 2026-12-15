import { XPI_DECIMALS } from './format'

export interface AmountSeparators {
  decimal: string
  group: string
}

const separatorCache = new Map<string, AmountSeparators>()

/** Resolve the locale's decimal and grouping separators via `Intl.NumberFormat`. */
export function getAmountSeparators(locale: string): AmountSeparators {
  const cached = separatorCache.get(locale)
  if (cached) return cached
  let decimal = '.'
  let group = ','
  try {
    const parts = new Intl.NumberFormat(locale, {
      useGrouping: true,
      minimumFractionDigits: 1,
    }).formatToParts(1234567.5)
    decimal = parts.find((p) => p.type === 'decimal')?.value ?? decimal
    group = parts.find((p) => p.type === 'group')?.value ?? group
  } catch {
    // invalid locale tag: keep en-US separators
  }
  const result = { decimal, group }
  separatorCache.set(locale, result)
  return result
}

export interface SanitizeAmountOptions {
  locale: string
  maxDecimals?: number
  maxIntegerDigits?: number
}

/**
 * Reduce free-form typed/pasted text to a canonical, locale-independent decimal string
 * (`"1234.5"`, `"12."`, `"0.5"`, or `""`). Group separators and letters are dropped;
 * both the locale decimal separator and `.` (when it is not the locale group separator)
 * count as the decimal point.
 */
export function sanitizeAmountInput(raw: string, options: SanitizeAmountOptions): string {
  const { locale, maxDecimals = XPI_DECIMALS, maxIntegerDigits = 21 } = options
  const { decimal, group } = getAmountSeparators(locale)
  const limit = Math.max(0, Math.min(XPI_DECIMALS, maxDecimals))
  let whole = ''
  let frac = ''
  let hasDot = false
  for (const ch of raw) {
    if (ch >= '0' && ch <= '9') {
      if (hasDot) frac += ch
      else whole += ch
    } else if (!hasDot && limit > 0 && (ch === decimal || (ch === '.' && group !== '.'))) {
      hasDot = true
    }
  }
  whole = whole.replace(/^0+(?=\d)/, '').slice(0, maxIntegerDigits)
  frac = frac.slice(0, limit)
  if (!hasDot) return whole
  return `${whole === '' ? '0' : whole}.${frac}`
}

/** Format a canonical decimal string for display with locale grouping, preserving a trailing decimal point. */
export function formatAmountDisplay(canonical: string, locale: string): string {
  if (canonical === '') return ''
  const { decimal } = getAmountSeparators(locale)
  const [whole = '', frac] = canonical.split('.')
  let groupedWhole = whole
  try {
    groupedWhole = new Intl.NumberFormat(locale, {
      useGrouping: true,
      maximumFractionDigits: 0,
    }).format(BigInt(whole === '' ? '0' : whole))
  } catch {
    groupedWhole = whole
  }
  return frac === undefined ? groupedWhole : `${groupedWhole}${decimal}${frac}`
}

/** Normalize a `modelValue` (string or number) into the canonical decimal string. */
export function normalizeAmountModel(
  value: string | number | null | undefined,
  options: SanitizeAmountOptions,
): string {
  if (value === null || value === undefined || value === '') return ''
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) return ''
    // Canonical decimal strings use '.', which sanitize accepts for any locale
    // where '.' is not the grouping separator; force that via en-US semantics.
    return sanitizeAmountInput(value.toFixed(XPI_DECIMALS).replace(/\.?0+$/, ''), {
      ...options,
      locale: 'en-US',
    })
  }
  return sanitizeAmountInput(value, { ...options, locale: 'en-US' })
}
