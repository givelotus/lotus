import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchXpiReferencePrice, formatXpiUsdEstimate } from '../src/price-reference.js';

test('fetches the Explorer XPI energy-spend reference and validates its shape', async () => {
  let requested;
  const price = await fetchXpiReferencePrice('https://explorer.example/', async (url, init) => {
    requested = { url, init };
    return {
      ok: true,
      json: async () => ({ data: {
        asset: 'XPI', kind: 'energy_spend_reference', usd_per_xpi: '0.01250000',
        observed_at: '2026-12-05T00:00:00Z', window_blocks: '144',
      } }),
    };
  });
  assert.equal(requested.url, 'https://explorer.example/api/v1/explorer/price');
  assert.equal(requested.init.cache, 'no-store');
  assert.equal(requested.init.credentials, 'omit');
  assert.deepEqual(price, {
    usdPerXpi: '0.01250000', observedAt: '2026-12-05T00:00:00Z', windowBlocks: '144',
  });
});

test('accepts high-precision low-difficulty prices with more than 12 fractional digits and handles null', async () => {
  const lowDifficultyRate = '0.000000000000000123456789';
  const price = await fetchXpiReferencePrice('https://explorer.example', async () => ({
    ok: true,
    json: async () => ({ data: {
      asset: 'XPI', kind: 'energy_spend_reference', usd_per_xpi: lowDifficultyRate,
      observed_at: '2026-12-05T00:00:00Z', window_blocks: '144',
    } }),
  }));
  assert.equal(price.usdPerXpi, lowDifficultyRate);
  assert.equal(formatXpiUsdEstimate(1_000_000n, lowDifficultyRate), '$0.00');
  assert.equal(formatXpiUsdEstimate(100_000_000_000_000_000_000_000n, lowDifficultyRate), '$12.35');

  const unavailable = await fetchXpiReferencePrice('https://explorer.example', async () => ({
    ok: true,
    json: async () => ({ data: {
      asset: 'XPI', kind: 'energy_spend_reference', usd_per_xpi: null,
      observed_at: null, window_blocks: '0',
    } }),
  }));
  assert.equal(unavailable, null);
});

test('rejects unavailable, malformed, or non-reference price responses', async () => {
  await assert.rejects(fetchXpiReferencePrice('https://explorer.example', async () => ({
    ok: false, status: 503,
  })), /503/);
  await assert.rejects(fetchXpiReferencePrice('https://explorer.example', async () => ({
    ok: true, json: async () => ({ data: { asset: 'XPI', kind: 'spot', usd_per_xpi: '1' } }),
  })), /reference price/);
  await assert.rejects(fetchXpiReferencePrice('https://explorer.example', async () => ({
    ok: true, json: async () => ({ data: { asset: 'XPI', kind: 'energy_spend_reference', usd_per_xpi: 'NaN' } }),
  })), /invalid XPI price/);
  await assert.rejects(fetchXpiReferencePrice('https://explorer.example', async () => ({
    ok: true, json: async () => ({ data: { asset: 'XPI', kind: 'energy_spend_reference', usd_per_xpi: '0.' + '1'.repeat(37) } }),
  })), /invalid XPI price/);
});

test('formats display estimates using integer arithmetic and never rounds XPI atoms', () => {
  assert.equal(formatXpiUsdEstimate(1_234_567n, '2.5'), '$3.09');
  assert.equal(formatXpiUsdEstimate(1n, '100'), '$0.00');
  assert.equal(formatXpiUsdEstimate(1n, '5000'), '$0.01');
  assert.equal(formatXpiUsdEstimate(9_000_000_000_000_000n, '1.25'), '$11,250,000,000.00');
  assert.throws(() => formatXpiUsdEstimate(1, '1'), /bigint/);
});
