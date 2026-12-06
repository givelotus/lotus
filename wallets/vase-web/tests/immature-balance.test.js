import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LOTUS_V2_COINBASE_MATURITY,
  attachImmatureBalanceTracker,
  isImmatureCoinbase,
  sumImmatureCoinbase,
} from '../src/immature-balance.js';

test('isImmatureCoinbase matches Lotus 100-block coinbase maturity rule and rejects invalid heights', () => {
  assert.equal(LOTUS_V2_COINBASE_MATURITY, 100);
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
