const PRICE_ROUTE = '/api/v1/explorer/price';
const ATOMS_PER_XPI = 1_000_000n;

function parseUsdRate(value) {
  if (typeof value !== 'string' || !/^\d+(?:\.\d{1,36})?$/.test(value)) {
    throw new Error('Explorer returned an invalid XPI price estimate.');
  }
  const [whole, fraction = ''] = value.split('.');
  return {
    numerator: BigInt(whole + fraction),
    denominator: 10n ** BigInt(fraction.length),
  };
}

export async function fetchXpiReferencePrice(explorerOrigin, fetcher = fetch) {
  const origin = String(explorerOrigin).replace(/\/$/, '');
  const response = await fetcher(`${origin}${PRICE_ROUTE}`, {
    method: 'GET',
    cache: 'no-store',
    credentials: 'omit',
    headers: { accept: 'application/json' },
  });
  if (!response.ok) throw new Error(`Explorer price request failed (${response.status}).`);
  const envelope = await response.json();
  const data = envelope?.data ?? envelope;
  if (!data || data.asset !== 'XPI' || data.kind !== 'energy_spend_reference') {
    throw new Error('Explorer did not return an XPI reference price.');
  }
  if (data.usd_per_xpi === null) return null;
  parseUsdRate(data.usd_per_xpi);
  return {
    usdPerXpi: data.usd_per_xpi,
    observedAt: typeof data.observed_at === 'string' ? data.observed_at : null,
    windowBlocks: typeof data.window_blocks === 'string' ? data.window_blocks : null,
  };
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
