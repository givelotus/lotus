import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { computeBalanceDiff, formatSignedExactXpi } from '../src/balance-diff.js';

test('formatSignedExactXpi formats positive, negative, and zero atom deltas with exact precision', () => {
  assert.equal(formatSignedExactXpi(0n), '0 XPI');
  assert.equal(formatSignedExactXpi(12_500_000n), '+12.50 XPI');
  assert.equal(formatSignedExactXpi(-1_250_000_000n), '\u22121,250.00 XPI');
  assert.equal(formatSignedExactXpi(-1500n), '\u22120.0015 XPI');
});

test('computeBalanceDiff computes Send confirmation balance impact accurately', () => {
  const diff = computeBalanceDiff({
    kind: 'send',
    amountAtoms: 25_000_000n, // 25 XPI
    feeAtoms: 2_500n, // 0.0025 XPI
  });

  assert.equal(diff.kind, 'send');
  assert.equal(diff.rows[0].label, 'You send');
  assert.equal(diff.rows[0].deltaAtoms, -25_000_000n);
  assert.equal(diff.rows[0].formatted, '\u221225.00 XPI');
  assert.equal(diff.rows[0].tone, 'debit');

  assert.equal(diff.rows[1].label, 'Network fee');
  assert.equal(diff.rows[1].deltaAtoms, -2_500n);
  assert.equal(diff.rows[1].formatted, '\u22120.0025 XPI');
  assert.equal(diff.rows[1].tone, 'fee');

  assert.equal(diff.net.label, 'Net balance change');
  assert.equal(diff.net.deltaAtoms, -25_002_500n);
  assert.equal(diff.net.formatted, '\u221225.0025 XPI');
  assert.equal(diff.net.tone, 'negative');
});

test('computeBalanceDiff computes Gift Claim and Gift Refund balance impact with and without fee quote', () => {
  const claim = computeBalanceDiff({
    kind: 'gift-claim',
    amountAtoms: 100_000_000n, // 100 XPI
    feeAtoms: 5_000n, // 0.005 XPI
  });
  assert.equal(claim.rows[0].label, 'You receive');
  assert.equal(claim.rows[0].formatted, '+100.00 XPI');
  assert.equal(claim.rows[1].label, 'Network fee');
  assert.equal(claim.rows[1].formatted, '\u22120.005 XPI');
  assert.equal(claim.net.deltaAtoms, 99_995_000n);
  assert.equal(claim.net.formatted, '+99.995 XPI');
  assert.equal(claim.net.tone, 'positive');

  const refund = computeBalanceDiff({
    kind: 'gift-refund',
    amountAtoms: 50_000_000n,
    feeAtoms: 4_000n,
  });
  assert.equal(refund.heading, 'Reclaim balance impact');
  assert.equal(refund.rows[0].label, 'You receive');
  assert.equal(refund.net.deltaAtoms, 49_996_000n);
  assert.equal(refund.net.formatted, '+49.996 XPI');

  const unquoted = computeBalanceDiff({
    kind: 'gift-claim',
    amountAtoms: 10_000_000n,
    feeAtoms: null,
  });
  assert.equal(unquoted.rows[0].formatted, '+10.00 XPI');
  assert.equal(unquoted.rows[1].deltaAtoms, null);
  assert.equal(unquoted.net.formatted, '+10.00 XPI (less fee)');
});

test('computeBalanceDiff rejects invalid kinds and negative atom amounts', () => {
  assert.throws(() => computeBalanceDiff({ kind: 'send', amountAtoms: -1n, feeAtoms: 0n }));
  assert.throws(() => computeBalanceDiff({ kind: 'send', amountAtoms: 100n, feeAtoms: -5n }));
  assert.throws(() => computeBalanceDiff({ kind: 'unknown', amountAtoms: 100n, feeAtoms: 1n }));
});

test('LiveWallet.vue and GiftClaimView.vue render BalanceDiffCard before signing', () => {
  const liveWallet = readFileSync(new URL('../src/LiveWallet.vue', import.meta.url), 'utf8');
  const giftClaim = readFileSync(new URL('../src/GiftClaimView.vue', import.meta.url), 'utf8');
  assert.match(liveWallet, /<BalanceDiffCard[\s\S]*kind="send"/);
  assert.match(giftClaim, /<BalanceDiffCard[\s\S]*kind="gift-claim"/);
  assert.match(giftClaim, /<BalanceDiffCard[\s\S]*kind="gift-refund"/);
});
