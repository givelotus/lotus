/**
 * 1 XPI = 1,000,000 atoms (6 decimal places in Lotus).
 */
export const ATOMS_PER_XPI = 1_000_000n;
export const XPI_DECIMALS = 6;

export interface FormatXpiOptions {
  atoms?: bigint | number | string;
  xpi?: number | string;
  maxDecimals?: number;
  minDecimals?: number;
  showUnit?: boolean;
  showSign?: boolean;
  locale?: string;
}

/**
 * Parse a raw atoms value (bigint, integer number, or integer string) safely into bigint.
 */
export function parseAtoms(atoms: bigint | number | string): bigint {
  if (typeof atoms === "bigint") {
    return atoms;
  }
  if (typeof atoms === "number") {
    if (!Number.isFinite(atoms)) {
      return 0n;
    }
    return BigInt(Math.trunc(atoms));
  }
  const trimmed = atoms.trim();
  if (!/^-?\d+$/.test(trimmed)) {
    return 0n;
  }
  return BigInt(trimmed);
}

/**
 * Convert raw atoms to a decimal XPI string with up to 6 fractional digits.
 */
export function atomsToXpiString(atoms: bigint | number | string): string {
  const value = parseAtoms(atoms);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / ATOMS_PER_XPI;
  const frac = (abs % ATOMS_PER_XPI).toString().padStart(XPI_DECIMALS, "0");
  const trimmedFrac = frac.replace(/0+$/, "");
  const sign = negative ? "-" : "";
  return trimmedFrac.length > 0 ? `${sign}${whole.toString()}.${trimmedFrac}` : `${sign}${whole.toString()}`;
}

/**
 * Format an XPI amount for human display. Always formats in XPI (never raw atoms).
 */
export function formatXpi(options: FormatXpiOptions): string {
  const {
    atoms,
    xpi,
    maxDecimals = 6,
    minDecimals = 0,
    showUnit = true,
    showSign = false,
    locale = "en-US",
  } = options;

  const clampedMax = Math.max(0, Math.min(XPI_DECIMALS, maxDecimals));
  const clampedMin = Math.max(0, Math.min(clampedMax, minDecimals));

  let rawDecimal: string;
  if (atoms !== undefined) {
    rawDecimal = atomsToXpiString(atoms);
  } else if (xpi !== undefined) {
    const num = typeof xpi === "number" ? xpi : Number(xpi);
    rawDecimal = Number.isFinite(num) ? num.toFixed(XPI_DECIMALS) : "0";
  } else {
    rawDecimal = "0";
  }

  const numericValue = Number(rawDecimal);
  const safeValue = Number.isFinite(numericValue) ? numericValue : 0;

  const formatter = new Intl.NumberFormat(locale, {
    minimumFractionDigits: clampedMin,
    maximumFractionDigits: clampedMax,
    signDisplay: showSign ? "exceptZero" : "auto",
  });

  const formatted = formatter.format(safeValue);
  return showUnit ? `${formatted} XPI` : formatted;
}

/**
 * Truncate a Lotus address (e.g. `xpi1...`) for compact display while preserving prefix and checksum tail.
 */
export function truncateAddress(
  address: string,
  startChars = 12,
  endChars = 6,
): string {
  const trimmed = address.trim();
  if (trimmed.length <= startChars + endChars + 3) {
    return trimmed;
  }
  return `${trimmed.slice(0, startChars)}…${trimmed.slice(-endChars)}`;
}

/**
 * Build a `lotus:` payment/address deep-link URI.
 */
export function buildLotusUri(
  address: string,
  amountXpi?: number | string,
): string {
  const cleaned = address.trim().replace(/^lotus:/i, "");
  const base = `lotus:${cleaned}`;
  if (amountXpi === undefined || amountXpi === "") {
    return base;
  }
  const num = typeof amountXpi === "number" ? amountXpi : Number(amountXpi);
  if (!Number.isFinite(num) || num <= 0) {
    return base;
  }
  return `${base}?amount=${encodeURIComponent(String(num))}`;
}

/**
 * Convert a canonical decimal XPI string (e.g. `"12.5"`, `"12."`, `".5"`) into raw atoms
 * using exact integer math (never floating point). Digits beyond 6 decimals are truncated.
 * Returns `null` when the input is empty or not a plain non-negative decimal.
 */
export function xpiStringToAtoms(value: string): bigint | null {
  const trimmed = (value ?? "").trim();
  const match = /^(\d*)(?:\.(\d*))?$/.exec(trimmed);
  if (!match || (match[1] === "" && (match[2] ?? "") === "")) {
    return null;
  }
  const whole = match[1] === "" ? "0" : match[1];
  const frac = (match[2] ?? "").slice(0, XPI_DECIMALS).padEnd(XPI_DECIMALS, "0");
  return BigInt(whole) * ATOMS_PER_XPI + BigInt(frac);
}
