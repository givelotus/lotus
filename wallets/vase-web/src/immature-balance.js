export const LOTUS_COINBASE_MATURITY = 100;

const trackers = new WeakMap();

export function isImmatureCoinbase(coin, tipHeight, maturity = LOTUS_COINBASE_MATURITY) {
  if (!coin || !(coin.coinbase || coin.isCoinbase)) return false;
  const rawHeight = coin.height ?? coin.blockHeight;
  if (rawHeight === undefined || rawHeight === null || rawHeight === '') return false;
  const height = Number(rawHeight);
  if (!Number.isSafeInteger(tipHeight) || tipHeight < 0) return false;
  if (!Number.isSafeInteger(height) || height < 0) return false;
  return tipHeight + 1 - height < maturity;
}

export function sumImmatureCoinbase(coins, tipHeight, maturity = LOTUS_COINBASE_MATURITY) {
  if (!Array.isArray(coins) || !Number.isSafeInteger(tipHeight) || tipHeight < 0) return 0n;
  const seen = new Set();
  let total = 0n;
  for (const coin of coins) {
    if (!isImmatureCoinbase(coin, tipHeight, maturity)) continue;
    const key = typeof coin.txid === 'string' && Number.isInteger(coin.outIdx)
      ? `${coin.txid}:${coin.outIdx}`
      : undefined;
    if (key) {
      if (seen.has(key)) continue;
      seen.add(key);
    }
    const value = typeof coin.value === 'bigint' ? coin.value : BigInt(coin.value ?? 0);
    if (value > 0n) total += value;
  }
  return total;
}

function wrapReader(reader, state) {
  if (!reader || typeof reader.listUnspent !== 'function' || typeof reader.tipHeight !== 'function') {
    return reader;
  }
  let passTip;
  const passCoins = new Map();
  const originalTipHeight = reader.tipHeight.bind(reader);
  const track = (read) => async (root) => {
    const coins = await read(root);
    if (Number.isSafeInteger(passTip) && Array.isArray(coins)) {
      for (const coin of coins) {
        if (coin.tokenId || !isImmatureCoinbase(coin, passTip)) continue;
        const key = typeof coin.txid === 'string' && Number.isInteger(coin.outIdx)
          ? `${coin.txid}:${coin.outIdx}`
          : `${root}:${passCoins.size}`;
        const value = typeof coin.value === 'bigint' ? coin.value : BigInt(coin.value ?? 0);
        if (value > 0n) passCoins.set(key, value);
      }
      let sum = 0n;
      for (const value of passCoins.values()) sum += value;
      state.immature = sum;
    }
    return coins;
  };

  return {
    ...reader,
    async tipHeight() {
      const tip = await originalTipHeight();
      passTip = tip;
      passCoins.clear();
      state.immature = 0n;
      return tip;
    },
    listUnspent: track(reader.listUnspent.bind(reader)),
    ...(typeof reader.listAvailable === 'function' && { listAvailable: track(reader.listAvailable.bind(reader)) }),
  };
}

export function attachImmatureBalanceTracker(wallet) {
  if (!wallet || typeof wallet !== 'object') {
    return { getImmatureBalance: () => 0n };
  }
  const existing = trackers.get(wallet);
  if (existing) return existing;

  const state = { immature: 0n };

  if (typeof wallet.getImmatureBalance === 'function') {
    const tracker = {
      getImmatureBalance: () => {
        try {
          const val = wallet.getImmatureBalance();
          return typeof val === 'bigint' && val > 0n ? val : 0n;
        } catch {
          return 0n;
        }
      },
    };
    trackers.set(wallet, tracker);
    return tracker;
  }

  const indexer = wallet.indexer;
  if (indexer && typeof indexer === 'object') {
    if (typeof indexer.readSnapshot === 'function') {
      const originalReadSnapshot = indexer.readSnapshot.bind(indexer);
      indexer.readSnapshot = async (...args) => {
        const reader = await originalReadSnapshot(...args);
        return wrapReader(reader, state);
      };
    }
    if (typeof indexer.tipHeight === 'function' && typeof indexer.listUnspent === 'function') {
      const wrapped = wrapReader(indexer, state);
      indexer.tipHeight = wrapped.tipHeight;
      indexer.listUnspent = wrapped.listUnspent;
      if (wrapped.listAvailable) indexer.listAvailable = wrapped.listAvailable;
    }
  }

  const tracker = {
    getImmatureBalance: () => state.immature,
  };
  trackers.set(wallet, tracker);
  return tracker;
}
