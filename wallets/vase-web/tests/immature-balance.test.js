import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  LOTUS_COINBASE_MATURITY,
  attachImmatureBalanceTracker,
  coinbaseMaturityConfirmations,
  formatMaturingStatus,
  isImmatureCoinbase,
  sumImmatureCoinbase,
} from '../src/immature-balance.js';

test('isImmatureCoinbase matches Lotus 100-block coinbase maturity rule and rejects invalid heights', () => {
  assert.equal(LOTUS_COINBASE_MATURITY, 100);
  // Mined at height 100: at tip 100, next block is 101 -> 101 - 100 = 1 < 100 (immature)
  assert.equal(isImmatureCoinbase({ coinbase: true, height: 100 }, 100), true);
  // At tip 198, next block is 199 -> 199 - 100 = 99 < 100 (immature)
  assert.equal(isImmatureCoinbase({ coinbase: true, height: 100 }, 198), true);
  // At tip 199, next block is 200 -> 200 - 100 = 100 (mature)
  assert.equal(isImmatureCoinbase({ coinbase: true, height: 100 }, 199), false);
  // Regular (non-coinbase) UTXO is never immature
  assert.equal(isImmatureCoinbase({ coinbase: false, height: 100 }, 100), false);
  // Unconfirmed (-1), missing, null, empty-string, or negative tip heights are rejected
  assert.equal(isImmatureCoinbase({ coinbase: true, height: -1 }, 100), false);
  assert.equal(isImmatureCoinbase({ coinbase: true, height: undefined }, 100), false);
  assert.equal(isImmatureCoinbase({ coinbase: true, blockHeight: null }, 100), false);
  assert.equal(isImmatureCoinbase({ coinbase: true, height: '' }, 100), false);
  assert.equal(isImmatureCoinbase({ coinbase: true, height: 100 }, -1), false);
});

test('sumImmatureCoinbase deduplicates outpoints and ignores mature, invalid, and non-positive coins', () => {
  const coins = [
    { txid: 'a'.repeat(64), outIdx: 0, value: 260_000_000n, height: 150, coinbase: true },
    { txid: 'a'.repeat(64), outIdx: 0, value: 260_000_000n, height: 150, coinbase: true }, // duplicate
    { txid: 'b'.repeat(64), outIdx: 0, value: 260_000_000n, height: 151, coinbase: true },
    { txid: 'c'.repeat(64), outIdx: 0, value: 260_000_000n, height: 50, coinbase: true },  // mature at tip 155
    { txid: 'd'.repeat(64), outIdx: 0, value: 100_000_000n, height: 155, coinbase: false }, // regular tx
    { txid: 'e'.repeat(64), outIdx: 0, value: 0n, height: 155, coinbase: true },          // zero value
    { txid: 'f'.repeat(64), outIdx: 0, value: -10n, height: 155, coinbase: true },        // negative value
    { txid: '1'.repeat(64), outIdx: 0, value: 260_000_000n, height: -1, coinbase: true }, // unconfirmed
    { txid: '2'.repeat(64), outIdx: 0, value: 260_000_000n, blockHeight: null, coinbase: true }, // null height
  ];
  assert.equal(sumImmatureCoinbase(coins, 155), 520_000_000n);
  assert.equal(sumImmatureCoinbase(coins, -1), 0n);
});

test('attachImmatureBalanceTracker observes snapshot indexer reads and resets as coinbases mature', async () => {
  let tip = 150;
  const mockWallet = {
    indexer: {
      async readSnapshot() {
        return {
          snapshotIdentity: `snap-${tip}`,
          async tipHeight() { return tip; },
          async listUnspent(root) {
            if (root === 'r0') {
              return [
                { txid: '1'.repeat(64), outIdx: 0, value: 260_000_000n, height: 140, coinbase: true },
                { txid: '2'.repeat(64), outIdx: 0, value: 50_000_000n, height: 145, coinbase: false },
              ];
            }
            return [];
          },
        };
      },
    },
  };

  const tracker = attachImmatureBalanceTracker(mockWallet);
  assert.equal(tracker.getImmatureBalance(), 0n);

  // Sync 1 at tip 150 -> coinbase at 140 is immature
  const reader1 = await mockWallet.indexer.readSnapshot();
  await reader1.tipHeight();
  await reader1.listUnspent('r0');
  await reader1.listUnspent('r1');
  assert.equal(tracker.getImmatureBalance(), 260_000_000n);

  // Sync 2 at tip 239 -> coinbase at 140 is now mature (239 + 1 - 140 === 100)
  tip = 239;
  const reader2 = await mockWallet.indexer.readSnapshot();
  await reader2.tipHeight();
  await reader2.listUnspent('r0');
  assert.equal(tracker.getImmatureBalance(), 0n);
});

test('formatMaturingStatus displays N/100 progress when height and tip are known and falls back gracefully', () => {
  // Mined at height 100, tip 141 => 141 + 1 - 100 = 42 confirmations
  assert.equal(coinbaseMaturityConfirmations({ height: 100, maturing: true }, 141), 42);
  assert.equal(formatMaturingStatus({ height: 100, maturing: true }, 141), 'Maturing (42/100)');
  // First confirmation at tip === height
  assert.equal(formatMaturingStatus({ height: 100, maturing: true }, 100), 'Maturing (1/100)');
  // Explicit confirmations field takes precedence
  assert.equal(formatMaturingStatus({ confirmations: 73, maturing: true }, null), 'Maturing (73/100)');
  // Clamps at maturity ceiling
  assert.equal(formatMaturingStatus({ height: 100, maturing: true }, 250), 'Maturing (100/100)');
  // Graceful fallback when height or tip is missing, negative, or tip < height
  assert.equal(formatMaturingStatus({ maturing: true }, 141), 'Maturing');
  assert.equal(formatMaturingStatus({ height: 100, maturing: true }, null), 'Maturing');
  assert.equal(formatMaturingStatus({ height: 100, maturing: true }, undefined), 'Maturing');
  assert.equal(formatMaturingStatus({ height: -1, maturing: true }, 141), 'Maturing');
  assert.equal(formatMaturingStatus({ height: 200, maturing: true }, 141), 'Maturing');
});

test('Vase UI polish: receipt card, single-banner gating, and maturity progress wiring', () => {
  const liveWallet = readFileSync(new URL('../src/LiveWallet.vue', import.meta.url), 'utf8');
  const walletAccess = readFileSync(new URL('../src/WalletAccess.vue', import.meta.url), 'utf8');
  const activityList = readFileSync(new URL('../src/ActivityList.vue', import.meta.url), 'utf8');

  // Payment Details hero + structured receipt card without raw txid textarea or redundant bottom back button
  assert.match(liveWallet, /data-testid="receipt-hero-amount"/);
  assert.match(liveWallet, /data-testid="receipt-card"/);
  assert.doesNotMatch(liveWallet, /<textarea[^>]*id="live-txid"/);
  assert.match(liveWallet, /<data[\s\S]*?id="live-txid"/);
  assert.match(liveWallet, /aria-label="Copy transaction ID"/);
  assert.match(liveWallet, />Explorer ↗</);
  assert.doesNotMatch(liveWallet, />Back to payments<\/button>/);

  // Banner stacking prevented: passkey prompt gated by !showUpdateBanner and rendered in home-only slot
  assert.match(walletAccess, /!showUpdateBanner\.value/);
  assert.match(walletAccess, /<template #home-prompt>[\s\S]*?data-testid="passkey-prompt-banner"/);
  assert.match(liveWallet, /<slot name="home-prompt"\s*\/>/);

  // ActivityList displays Maturing (N/100) using tipHeight passed from LiveWallet
  assert.match(activityList, /formatMaturingStatus\(record,\s*props\.tipHeight\)/);
  assert.match(liveWallet, /:tip-height="tipHeight"/);
});
