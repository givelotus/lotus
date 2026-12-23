import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  cacheBalanceSnapshot,
  cachedBalance,
  cachedBalanceSnapshot,
  cachedCheckpointBalanceSnapshot,
  cacheConfirmedCoins,
  coinCacheKey,
} from '../src/coin-cache.js';

const identity = {
  network: 'test-network', chainId: '01'.repeat(32), checkpoint: '02'.repeat(32),
  address: 'wallet-one',
};
const coin = { txid: 'ab'.repeat(32), outIdx: 1, value: 9007199254740993n,
  origin: 'receive', state: 'unspent', secret: Uint8Array.of(42) };
let storage;
beforeEach(() => {
  storage = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
    },
  });
});

test('stores only public confirmed native outpoints and exact values', () => {
  cacheConfirmedCoins(identity, [
    coin,
    { ...coin, outIdx: 2, state: 'pending' },
    { ...coin, outIdx: 3, txStatus: 'unconfirmed' },
    { ...coin, outIdx: 4, txStatus: 'frozen' },
    { ...coin, outIdx: 5, tokenId: 'cc'.repeat(32) },
  ], coin.value);
  assert.deepEqual(JSON.parse(storage.get(coinCacheKey(identity))), [
    { txid: coin.txid, outIdx: 1, value: coin.value.toString() },
  ]);
  assert.equal(cachedBalance(identity), coin.value);
});

test('isolates wallet, network, chain ID and checkpoint', () => {
  cacheConfirmedCoins(identity, [coin], coin.value);
  for (const field of Object.keys(identity)) {
    assert.equal(cachedBalance({ ...identity, [field]: 'different' }), undefined);
  }
});

test('replaces whole snapshot, including a verified empty set', () => {
  cacheConfirmedCoins(identity, [coin], coin.value);
  cacheConfirmedCoins(identity, [], 0n);
  assert.equal(cachedBalance(identity), 0n);
});

test('inconsistent snapshots and storage failures preserve last complete snapshot', () => {
  cacheConfirmedCoins(identity, [coin], coin.value);
  cacheConfirmedCoins(identity, [], coin.value);
  assert.equal(cachedBalance(identity), coin.value);
  globalThis.localStorage.setItem = () => { throw new Error('Quota exceeded'); };
  cacheConfirmedCoins(identity, [], 0n);
  assert.equal(cachedBalance(identity), coin.value);
  globalThis.localStorage.getItem = () => { throw new Error('Storage unavailable'); };
  assert.equal(cachedBalance(identity), undefined);
});

test('rejects malformed records, invalid amounts and duplicate outpoints', () => {
  const key = coinCacheKey(identity);
  const row = { txid: coin.txid, outIdx: coin.outIdx, value: coin.value.toString() };
  for (const value of ['{', '{}', JSON.stringify([{ ...row, value: '-1' }]),
    JSON.stringify([{ ...row, value: 1 }]), JSON.stringify([{ ...row, value: '9999999999999999999' }]),
    JSON.stringify([{ ...row, outIdx: -1 }]), JSON.stringify([row, row])]) {
    storage.set(key, value);
    assert.equal(cachedBalance(identity), undefined);
  }
});

test('caches spendable and immature coinbase balances per identity and per checkpoint for offline display', () => {
  cacheBalanceSnapshot(identity, {
    spendable: 5_000_000n,
    immature: 26_000_000_000n,
    tipHeight: 1234,
  });
  assert.deepEqual(cachedBalanceSnapshot(identity), {
    spendable: 5_000_000n,
    immature: 26_000_000_000n,
    tipHeight: 1234,
  });
  assert.deepEqual(cachedCheckpointBalanceSnapshot(identity.checkpoint), {
    spendable: 5_000_000n,
    immature: 26_000_000_000n,
    tipHeight: 1234,
  });
  assert.equal(cachedBalanceSnapshot({ ...identity, checkpoint: 'ff'.repeat(32) }), undefined);
});
