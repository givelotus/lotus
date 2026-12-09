export const DEFAULT_ORACLE_ORIGIN = 'https://wallet.lotus.net';
export const ORACLE_RATES_ROUTE = '/api/v1/oracle/rates';
export const ATOMS_PER_XPI = 1_000_000n;

function positiveNumber(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function numberToPlainDecimalString(value) {
  if (typeof value === 'string') return value.trim();
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error('Oracle returned an invalid XPI price estimate.');
  }
  const str = value.toString();
  if (!/[eE]/.test(str)) return str;
  const [mantissa, expPart] = str.toLowerCase().split('e');
  const exp = Number.parseInt(expPart, 10);
  const [whole, frac = ''] = mantissa.split('.');
  const digits = whole + frac;
  const pointPos = whole.length + exp;
  if (pointPos <= 0) {
    return `0.${'0'.repeat(-pointPos)}${digits}`;
  }
  if (pointPos >= digits.length) {
    return `${digits}${'0'.repeat(pointPos - digits.length)}`;
  }
  return `${digits.slice(0, pointPos)}.${digits.slice(pointPos)}`;
}

function parseUsdRate(value) {
  const text = typeof value === 'number' ? numberToPlainDecimalString(value) : value;
  if (typeof text !== 'string' || !/^\d+(?:\.\d{1,36})?$/.test(text)) {
    throw new Error('Oracle returned an invalid XPI price estimate.');
  }
  const [whole, fraction = ''] = text.split('.');
  return {
    numerator: BigInt(whole + fraction),
    denominator: 10n ** BigInt(fraction.length),
  };
}

function normalizeAtUnixSec(at) {
  if (at === undefined || at === null || at === '') return null;
  if (at instanceof Date) {
    const ms = at.getTime();
    if (!Number.isFinite(ms) || ms <= 0) {
      throw new RangeError('Historical oracle timestamp must be a valid positive date.');
    }
    return Math.floor(ms / 1000);
  }
  const numeric = typeof at === 'string' ? Number(at.trim()) : at;
  if (typeof numeric !== 'number' || !Number.isFinite(numeric) || numeric <= 0) {
    throw new RangeError('Historical oracle timestamp must be a positive unix timestamp in seconds.');
  }
  return Math.floor(numeric);
}

function normalizeObservedAt(raw) {
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw.trim());
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : raw.trim();
  }
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    const ms = raw > 1e12 ? raw : raw * 1000;
    return new Date(ms).toISOString();
  }
  return null;
}

function extractSourceHost(origin) {
  try {
    const url = new URL(origin);
    return url.host || 'wallet.lotus.net';
  } catch {
    return 'wallet.lotus.net';
  }
}

export function buildOracleRatesUrl(origin = DEFAULT_ORACLE_ORIGIN, { at } = {}) {
  const baseOrigin = String(origin || DEFAULT_ORACLE_ORIGIN).trim().replace(/\/+$/, '');
  const unixSec = normalizeAtUnixSec(at);
  const query = unixSec !== null ? `?at=${unixSec}` : '';
  return `${baseOrigin}${ORACLE_RATES_ROUTE}${query}`;
}

/**
 * Parses a unified `GET /api/v1/oracle/rates` payload without ever fabricating
 * missing prices. Handles `stale` and `xpiAvailable: false` explicitly.
 */
export function parseOracleRatesPayload(envelope, { source = 'wallet.lotus.net' } = {}) {
  const data = envelope && typeof envelope === 'object' && envelope.data && typeof envelope.data === 'object'
    ? envelope.data
    : envelope;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('Oracle did not return a valid rates payload.');
  }

  const avuPerUsd = positiveNumber(data.avuPerUsd ?? data.avu_per_usd);
  const explicitXpiUnavailable = data.xpiAvailable === false || data.xpi_available === false;

  let avuPerXpi = null;
  let xpiPerAvu = null;
  let usdPerXpi = null;

  if (!explicitXpiUnavailable) {
    const directAvuPerXpi = positiveNumber(data.avuPerXpi ?? data.avu_per_xpi);
    const directXpiPerAvu = positiveNumber(data.xpiPerAvu ?? data.xpi_per_avu);
    avuPerXpi = directAvuPerXpi ?? (directXpiPerAvu !== null ? 1 / directXpiPerAvu : null);
    xpiPerAvu = directXpiPerAvu ?? (avuPerXpi !== null ? 1 / avuPerXpi : null);

    const directUsdPerXpi = positiveNumber(data.usdPerXpi ?? data.usd_per_xpi);
    if (avuPerXpi !== null && avuPerUsd !== null) {
      const derived = avuPerXpi / avuPerUsd;
      usdPerXpi = Number.isFinite(derived) && derived > 0 ? derived : null;
    } else {
      usdPerXpi = directUsdPerXpi;
    }
  }

  const xpiAvailable = !explicitXpiUnavailable && (avuPerXpi !== null || usdPerXpi !== null);
  const stale = data.stale === true;
  const observedAt = normalizeObservedAt(data.observedAt ?? data.observed_at ?? data.fetchedAt ?? data.fetched_at);
  const resolvedSource = typeof data.source === 'string' && data.source.trim()
    ? data.source.trim()
    : source;

  if (avuPerUsd === null && avuPerXpi === null && usdPerXpi === null && !explicitXpiUnavailable) {
    throw new Error('Oracle did not return any usable AVU or XPI reference rates.');
  }

  return {
    avuPerUsd,
    avuPerXpi,
    xpiPerAvu,
    usdPerXpi,
    xpiAvailable,
    stale,
    observedAt,
    source: resolvedSource,
  };
}

/**
 * Fetches latest or historical (`?at=<unix_sec>`) AVU / XPI / USD rates from
 * `GET /api/v1/oracle/rates` on the unified Vase server (default `https://wallet.lotus.net`).
 */
export async function fetchOracleRates(originOrOptions = DEFAULT_ORACLE_ORIGIN, maybeFetcher = fetch) {
  let origin = DEFAULT_ORACLE_ORIGIN;
  let at;
  let fetcher = maybeFetcher;

  if (originOrOptions && typeof originOrOptions === 'object') {
    origin = originOrOptions.origin || DEFAULT_ORACLE_ORIGIN;
    at = originOrOptions.at;
    fetcher = originOrOptions.fetcher || fetch;
  } else if (typeof originOrOptions === 'string' && originOrOptions.trim()) {
    origin = originOrOptions.trim();
  }

  const url = buildOracleRatesUrl(origin, { at });
  const response = await fetcher(url, {
    method: 'GET',
    cache: 'no-store',
    credentials: 'omit',
    headers: { accept: 'application/json' },
  });
  if (!response.ok) {
    throw new Error(`Oracle rates request failed (${response.status}).`);
  }
  const envelope = await response.json();
  return parseOracleRatesPayload(envelope, { source: extractSourceHost(origin) });
}

/**
 * Fetches the active XPI reference rate snapshot from `GET /api/v1/oracle/rates`.
 * Returns `null` when XPI pricing is unavailable (`xpiAvailable: false` or missing),
 * never fabricating a price.
 */
export async function fetchXpiReferencePrice(origin = DEFAULT_ORACLE_ORIGIN, fetcher = fetch, options = {}) {
  const snapshot = await fetchOracleRates({
    origin: origin || DEFAULT_ORACLE_ORIGIN,
    at: options?.at,
    fetcher,
  });
  if (!snapshot.xpiAvailable || snapshot.usdPerXpi === null) {
    return null;
  }
  return snapshot;
}

export function convertAvuToAtoms(avuAmount, rate) {
  if (typeof avuAmount !== 'number' || !Number.isFinite(avuAmount) || avuAmount < 0) return null;
  const avuPerXpi = positiveNumber(rate?.avuPerXpi);
  if (avuPerXpi === null || rate?.xpiAvailable === false) return null;
  if (avuAmount === 0) return 0n;
  const atomsNumber = (avuAmount / avuPerXpi) * Number(ATOMS_PER_XPI);
  if (!Number.isFinite(atomsNumber) || atomsNumber < 0) return null;
  return BigInt(Math.round(atomsNumber));
}

export function convertAtomsToAvu(atoms, rate) {
  if (typeof atoms !== 'bigint') return null;
  const avuPerXpi = positiveNumber(rate?.avuPerXpi);
  if (avuPerXpi === null || rate?.xpiAvailable === false) return null;
  return (Number(atoms) / Number(ATOMS_PER_XPI)) * avuPerXpi;
}

export function convertUsdToAvu(usdAmount, rate) {
  if (typeof usdAmount !== 'number' || !Number.isFinite(usdAmount)) return null;
  const avuPerUsd = positiveNumber(rate?.avuPerUsd);
  if (avuPerUsd === null) return null;
  return usdAmount * avuPerUsd;
}

export function convertAvuToUsd(avuAmount, rate) {
  if (typeof avuAmount !== 'number' || !Number.isFinite(avuAmount)) return null;
  const avuPerUsd = positiveNumber(rate?.avuPerUsd);
  if (avuPerUsd === null) return null;
  return avuAmount / avuPerUsd;
}

/**
 * Converts a non-negative USD amount into Lotus base units (atoms) via
 * `USD -> AVU -> XPI` (`avuPerUsd` and `avuPerXpi`) when available, falling back
 * to `usdPerXpi`. Returns `null` if XPI rate is unavailable.
 */
export function convertUsdToAtoms(usdAmount, rate) {
  if (typeof usdAmount !== 'number' || !Number.isFinite(usdAmount) || usdAmount < 0) return null;
  if (rate?.xpiAvailable === false) return null;
  if (usdAmount === 0) return 0n;

  const avuPerUsd = positiveNumber(rate?.avuPerUsd);
  const avuPerXpi = positiveNumber(rate?.avuPerXpi);
  if (avuPerUsd !== null && avuPerXpi !== null) {
    const avu = usdAmount * avuPerUsd;
    return convertAvuToAtoms(avu, { avuPerXpi, xpiAvailable: true });
  }

  const usdPerXpi = positiveNumber(rate?.usdPerXpi);
  if (usdPerXpi === null) return null;
  const atomsNumber = (usdAmount / usdPerXpi) * Number(ATOMS_PER_XPI);
  if (!Number.isFinite(atomsNumber) || atomsNumber < 0) return null;
  return BigInt(Math.round(atomsNumber));
}

export function convertAtomsToUsd(atoms, rate) {
  if (typeof atoms !== 'bigint' || rate?.xpiAvailable === false) return null;
  const avuPerUsd = positiveNumber(rate?.avuPerUsd);
  const avuPerXpi = positiveNumber(rate?.avuPerXpi);
  const usdPerXpi = (avuPerXpi !== null && avuPerUsd !== null)
    ? avuPerXpi / avuPerUsd
    : positiveNumber(rate?.usdPerXpi);
  if (usdPerXpi === null) return null;
  return (Number(atoms) / Number(ATOMS_PER_XPI)) * usdPerXpi;
}

export function formatAvuAmount(avuAmount) {
  if (typeof avuAmount !== 'number' || !Number.isFinite(avuAmount)) return '0.00 AVU';
  const negative = avuAmount < 0;
  const absVal = Math.abs(avuAmount);
  const sign = negative ? '-' : '';
  if (absVal > 0 && absVal < 0.01) {
    const raw = absVal.toFixed(6).replace(/0+$/, '');
    const trimmed = raw.endsWith('.') ? `${raw}00` : raw;
    return `${sign}${trimmed} AVU`;
  }
  return `${sign}${absVal.toFixed(2)} AVU`;
}

export function formatUsdAmount(usdAmount) {
  if (typeof usdAmount !== 'number' || !Number.isFinite(usdAmount)) return '$0.00';
  const negative = usdAmount < 0;
  const absVal = Math.abs(usdAmount);
  const sign = negative ? '-' : '';
  if (absVal > 0 && absVal < 0.01) {
    const raw = absVal.toFixed(6).replace(/0+$/, '');
    const trimmed = raw.endsWith('.') ? `${raw}00` : raw;
    return `${sign}$${trimmed}`;
  }
  const [whole, frac] = absVal.toFixed(2).split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}$${grouped}.${frac}`;
}

/** Display-only conversion. The returned estimate must never feed transaction amounts. */
export function formatXpiUsdEstimate(atoms, usdPerXpi) {
  if (typeof atoms !== 'bigint' || atoms < 0n) throw new TypeError('XPI atoms must be a nonnegative bigint.');
  const rate = parseUsdRate(usdPerXpi);
  const numerator = atoms * rate.numerator * 100n;
  const denominator = ATOMS_PER_XPI * rate.denominator;
  const cents = (numerator + denominator / 2n) / denominator;
  const dollars = (cents / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `$${dollars}.${(cents % 100n).toString().padStart(2, '0')}`;
}
