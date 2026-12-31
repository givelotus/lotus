import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  loadMultiWalletPrefs,
  mergeWalletHistories,
  saveMultiWalletPrefs,
  sumWalletBalances,
  zeroSeedMap,
} from '../src/multi-wallet.js';

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    clear: () => { map.clear(); },
  };
}

test('loadMultiWalletPrefs and saveMultiWalletPrefs persist mergedView and defaultReceiveWalletId per checkpoint', () => {
  const storage = memoryStorage();
  const cpA = 'aa'.repeat(32);
  const cpB = 'bb'.repeat(32);

  assert.deepEqual(loadMultiWalletPrefs(cpA, storage), {
    mergedView: false,
    defaultReceiveWalletId: '',
  });

  saveMultiWalletPrefs(cpA, { mergedView: true, defaultReceiveWalletId: '  wallet-123  ' }, storage);
  assert.deepEqual(loadMultiWalletPrefs(cpA, storage), {
    mergedView: true,
    defaultReceiveWalletId: 'wallet-123',
  });
  assert.deepEqual(loadMultiWalletPrefs(cpB, storage), {
    mergedView: false,
    defaultReceiveWalletId: '',
  });
});

test('sumWalletBalances aggregates spendable, immature, and total atoms across wallets', () => {
  const summed = sumWalletBalances([
    { spendable: 1_500_000n, immature: 500_000n },
    { spendable: 2_250_000n, immature: 0n },
    { spendable: 0n, immature: 1_000_000n },
  ]);
  assert.deepEqual(summed, {
    spendable: 3_750_000n,
    immature: 1_500_000n,
    total: 5_250_000n,
  });
});

test('mergeWalletHistories lists each payment once, pending first, then the newest block', () => {
  const merged = mergeWalletHistories([
    { walletId: 'w1', walletLabel: 'Main Wallet', items: [
      { txid: 'older', direction: 'received', value: 1000n, height: 10, timestamp: 1000, state: 'confirmed' },
      { txid: 'moved', direction: 'sent', value: 4950n, fee: 50n, recipient: 'xpi1', height: 20, state: 'confirmed' },
    ] },
    { walletId: 'w2', walletLabel: 'Mining Rig', items: undefined },
    { walletId: 'w3', walletLabel: 'Savings', items: [
      { txid: 'moved', direction: 'received', value: 4950n, height: 20, state: 'confirmed' },
      { txid: 'waiting', direction: 'received', value: 2500n, state: 'pending', txStatus: 'unconfirmed' },
    ] },
  ]);
  assert.deepEqual(merged.map(({ txid, direction, value, walletLabel }) => ({ txid, direction, value, walletLabel })), [
    { txid: 'waiting', direction: 'received', value: 2500n, walletLabel: 'Savings' },
    { txid: 'moved', direction: 'sent', value: 50n, walletLabel: 'Main Wallet + Savings' },
    { txid: 'older', direction: 'received', value: 1000n, walletLabel: 'Main Wallet' },
  ]);
});

test('zeroSeedMap wipes every decrypted seed buffer and clears the map', () => {
  const seedA = new Uint8Array(32).fill(0xab);
  const seedB = new Uint8Array(32).fill(0xcd);
  const map = new Map([['a', seedA], ['b', seedB]]);
  zeroSeedMap(map);
  assert.equal(map.size, 0);
  assert.ok(seedA.every((b) => b === 0));
  assert.ok(seedB.every((b) => b === 0));
});
