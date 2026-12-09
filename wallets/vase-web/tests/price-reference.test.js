import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_ORACLE_ORIGIN,
  ORACLE_RATES_ROUTE,
  buildOracleRatesUrl,
  convertAtomsToAvu,
  convertAtomsToUsd,
  convertAvuToAtoms,
  convertAvuToUsd,
  convertUsdToAtoms,
  convertUsdToAvu,
  fetchOracleRates,
  fetchXpiReferencePrice,
  formatAvuAmount,
  formatUsdAmount,
  formatXpiUsdEstimate,
  parseOracleRatesPayload,
} from '../src/price-reference.js';

test('defaults to https://wallet.lotus.net/api/v1/oracle/rates and supports ?at=<unix_sec>', async () => {
  assert.equal(DEFAULT_ORACLE_ORIGIN, 'https://wallet.lotus.net');
  assert.equal(ORACLE_RATES_ROUTE, '/api/v1/oracle/rates');
  assert.equal(buildOracleRatesUrl(), 'https://wallet.lotus.net/api/v1/oracle/rates');
  assert.equal(
    buildOracleRatesUrl('https://wallet.lotus.net/', { at: 1765200000 }),
    'https://wallet.lotus.net/api/v1/oracle/rates?at=1765200000',
  );
  assert.equal(
    buildOracleRatesUrl('https://custom.lotus.net/', { at: new Date('2026-12-08T00:00:00Z') }),
    'https://custom.lotus.net/api/v1/oracle/rates?at=1796688000',
  );
  assert.throws(() => buildOracleRatesUrl(DEFAULT_ORACLE_ORIGIN, { at: -5 }), RangeError);
  assert.throws(() => buildOracleRatesUrl(DEFAULT_ORACLE_ORIGIN, { at: 'not-a-timestamp' }), RangeError);

  const calls = [];
  const snapshot = await fetchOracleRates({
    at: 1765200000,
    fetcher: async (url, init) => {
      calls.push({ url, init });
      return {
        ok: true,
        json: async () => ({
          avuPerUsd: 6.25,
          avuPerXpi: 0.125,
          observedAt: '2026-12-08T12:00:00Z',
          stale: false,
        }),
      };
    },
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://wallet.lotus.net/api/v1/oracle/rates?at=1765200000');
  assert.equal(calls[0].init.cache, 'no-store');
  assert.equal(calls[0].init.credentials, 'omit');
  assert.equal(snapshot.avuPerUsd, 6.25);
  assert.equal(snapshot.avuPerXpi, 0.125);
  assert.equal(snapshot.xpiPerAvu, 8);
  assert.equal(snapshot.usdPerXpi, 0.02); // 0.125 / 6.25
  assert.equal(snapshot.xpiAvailable, true);
  assert.equal(snapshot.stale, false);
  assert.equal(snapshot.observedAt, '2026-12-08T12:00:00.000Z');
  assert.equal(snapshot.source, 'wallet.lotus.net');
});

test('derives avuPerXpi from xpiPerAvu and computes usdPerXpi = avuPerXpi / avuPerUsd', () => {
  const parsed = parseOracleRatesPayload({
    data: {
      avuPerUsd: '5',
      xpiPerAvu: '40',
      stale: true,
      observedAt: 1765200000,
    },
  });
  assert.equal(parsed.avuPerUsd, 5);
  assert.equal(parsed.xpiPerAvu, 40);
  assert.equal(parsed.avuPerXpi, 0.025);
  assert.equal(parsed.usdPerXpi, 0.005);
  assert.equal(parsed.xpiAvailable, true);
  assert.equal(parsed.stale, true);
  assert.equal(parsed.observedAt, new Date(1765200000 * 1000).toISOString());
});

test('handles xpiAvailable: false and stale cleanly with zero fabricated prices', async () => {
  const rate = await fetchOracleRates('https://wallet.lotus.net', async () => ({
    ok: true,
    json: async () => ({
      avuPerUsd: 6.25,
      avuPerXpi: 0.5,
      usdPerXpi: 0.08,
      xpiAvailable: false,
      stale: true,
      observedAt: '2026-12-08T12:00:00Z',
    }),
  }));

  assert.equal(rate.avuPerUsd, 6.25);
  assert.equal(rate.avuPerXpi, null);
  assert.equal(rate.xpiPerAvu, null);
  assert.equal(rate.usdPerXpi, null);
  assert.equal(rate.xpiAvailable, false);
  assert.equal(rate.stale, true);

  assert.equal(convertAvuToAtoms(1, rate), null);
  assert.equal(convertUsdToAtoms(10, rate), null);
  assert.equal(convertAtomsToAvu(1_000_000n, rate), null);
  assert.equal(convertAtomsToUsd(1_000_000n, rate), null);
  // AVU <-> USD still works when avuPerUsd is present
  assert.equal(convertUsdToAvu(2, rate), 12.5);
  assert.equal(convertAvuToUsd(12.5, rate), 2);

  // fetchXpiReferencePrice returns null when XPI is unavailable
  const xpiRef = await fetchXpiReferencePrice('https://wallet.lotus.net', async () => ({
    ok: true,
    json: async () => ({
      avuPerUsd: 6.25,
      xpiAvailable: false,
      stale: false,
    }),
  }));
  assert.equal(xpiRef, null);
});

test('converts USD -> AVU -> XPI and formats AVU/USD display estimates accurately', () => {
  const rate = {
    avuPerUsd: 6.25,
    avuPerXpi: 0.125,
    xpiPerAvu: 8,
    usdPerXpi: 0.02,
    xpiAvailable: true,
    stale: false,
  };
  // $10 -> 62.5 AVU -> 500 XPI -> 500_000_000 atoms
  assert.equal(convertUsdToAvu(10, rate), 62.5);
  assert.equal(convertAvuToAtoms(62.5, rate), 500_000_000n);
  assert.equal(convertUsdToAtoms(10, rate), 500_000_000n);
  assert.equal(convertAtomsToAvu(500_000_000n, rate), 62.5);
  assert.equal(convertAtomsToUsd(500_000_000n, rate), 10);

  assert.equal(formatAvuAmount(12.5), '12.50 AVU');
  assert.equal(formatAvuAmount(0.0042), '0.0042 AVU');
  assert.equal(formatUsdAmount(1234.5), '$1,234.50');
  assert.equal(formatUsdAmount(-3.25), '-$3.25');
  assert.equal(formatUsdAmount(0.0042), '$0.0042');
});

test('rejects HTTP errors and unusable oracle payloads', async () => {
  await assert.rejects(fetchOracleRates('https://wallet.lotus.net', async () => ({
    ok: false, status: 503,
  })), /503/);
  await assert.rejects(fetchOracleRates('https://wallet.lotus.net', async () => ({
    ok: true, json: async () => ({ stale: false }),
  })), /usable AVU or XPI/);
  await assert.rejects(fetchOracleRates('https://wallet.lotus.net', async () => ({
    ok: true, json: async () => null,
  })), /valid rates payload/);
});

test('formats display estimates using integer arithmetic for string and numeric rates', () => {
  assert.equal(formatXpiUsdEstimate(1_234_567n, '2.5'), '$3.09');
  assert.equal(formatXpiUsdEstimate(1_234_567n, 2.5), '$3.09');
  assert.equal(formatXpiUsdEstimate(1n, '100'), '$0.00');
  assert.equal(formatXpiUsdEstimate(1n, '5000'), '$0.01');
  assert.equal(formatXpiUsdEstimate(9_000_000_000_000_000n, '1.25'), '$11,250,000,000.00');
  const lowDifficultyRate = '0.000000000000000123456789';
  assert.equal(formatXpiUsdEstimate(1_000_000n, lowDifficultyRate), '$0.00');
  assert.equal(formatXpiUsdEstimate(100_000_000_000_000_000_000_000n, lowDifficultyRate), '$12.35');
  assert.throws(() => formatXpiUsdEstimate(1, '1'), /bigint/);
  assert.throws(() => formatXpiUsdEstimate(1_000_000n, 'NaN'), /invalid XPI price/);
  assert.throws(() => formatXpiUsdEstimate(1_000_000n, '0.' + '1'.repeat(37)), /invalid XPI price/);
});
