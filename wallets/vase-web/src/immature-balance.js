export const LOTUS_COINBASE_MATURITY = 100;

const trackers = new WeakMap();

export function coinbaseMaturityConfirmations(record, tipHeight, maturity = LOTUS_COINBASE_MATURITY) {
  if (!record || typeof record !== 'object') return null;
  if (Number.isSafeInteger(record.confirmations) && record.confirmations >= 0) {
    return Math.min(record.confirmations, maturity);
  }
  const rawHeight = record.height ?? record.blockHeight;
  if (rawHeight === undefined || rawHeight === null || rawHeight === '') return null;
  const height = Number(rawHeight);
  if (!Number.isSafeInteger(height) || height < 0) return null;
  if (!Number.isSafeInteger(tipHeight) || tipHeight < 0 || tipHeight < height) return null;
  return Math.min(tipHeight + 1 - height, maturity);
}

export function formatMaturingStatus(record, tipHeight, maturity = LOTUS_COINBASE_MATURITY) {
  const confirmations = coinbaseMaturityConfirmations(record, tipHeight, maturity);
  if (confirmations === null) return 'Maturing';
  return `Maturing (${confirmations}/${maturity})`;
}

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
  const passCoinbasePayouts = new Map();
  const originalTipHeight = reader.tipHeight.bind(reader);
  const recordCoins = (coins, label) => {
    if (!Number.isSafeInteger(passTip) || !Array.isArray(coins)) return;
    for (const coin of coins) {
      if (coin.tokenId || !(coin.coinbase || coin.isCoinbase)) continue;
      const rawHeight = coin.height ?? coin.blockHeight;
      const height = Number(rawHeight);
      const value = typeof coin.value === 'bigint' ? coin.value : BigInt(coin.value ?? 0);
      if (value <= 0n) continue;
      const key = typeof coin.txid === 'string' && Number.isInteger(coin.outIdx)
        ? `${coin.txid}:${coin.outIdx}`
        : `${label}:${passCoinbasePayouts.size}`;
      if (Number.isSafeInteger(height) && height >= 0) {
        passCoinbasePayouts.set(key, {
          txid: typeof coin.txid === 'string' ? coin.txid : '',
          height,
          value,
        });
      }
      if (isImmatureCoinbase(coin, passTip)) {
        passCoins.set(key, value);
      }
    }
    let sum = 0n;
    for (const value of passCoins.values()) sum += value;
    state.immature = sum;
    state.tipHeight = passTip;
    state.coinbasePayouts = [...passCoinbasePayouts.values()];
  };
  const track = (read) => async (root) => {
    const coins = await read(root);
    recordCoins(coins, root);
    return coins;
  };
  const trackMany = (readMany) => async (roots) => {
    const byRoot = await readMany(roots);
    if (byRoot && typeof byRoot.entries === 'function') {
      for (const [root, coins] of byRoot.entries()) recordCoins(coins, root);
    }
    return byRoot;
  };

  return {
    ...reader,
    async tipHeight() {
      const tip = await originalTipHeight();
      passTip = tip;
      state.tipHeight = tip;
      passCoins.clear();
      passCoinbasePayouts.clear();
      state.immature = 0n;
      state.coinbasePayouts = [];
      return tip;
    },
    listUnspent: track(reader.listUnspent.bind(reader)),
    ...(typeof reader.listAvailable === 'function' && { listAvailable: track(reader.listAvailable.bind(reader)) }),
    ...(typeof reader.listUnspentMany === 'function' && { listUnspentMany: trackMany(reader.listUnspentMany.bind(reader)) }),
    ...(typeof reader.listAvailableMany === 'function' && { listAvailableMany: trackMany(reader.listAvailableMany.bind(reader)) }),
  };
}

export function attachImmatureBalanceTracker(wallet) {
  if (!wallet || typeof wallet !== 'object') {
    return {
      getImmatureBalance: () => 0n,
      getTipHeight: () => null,
      getCoinbasePayouts: () => [],
    };
  }
  const existing = trackers.get(wallet);
  if (existing) return existing;

  const state = { immature: 0n, tipHeight: null, coinbasePayouts: [] };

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
      getTipHeight: () => state.tipHeight,
      getCoinbasePayouts: () => state.coinbasePayouts,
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
      if (wrapped.listUnspentMany) indexer.listUnspentMany = wrapped.listUnspentMany;
      if (wrapped.listAvailableMany) indexer.listAvailableMany = wrapped.listAvailableMany;
    }
  }

  const tracker = {
    getImmatureBalance: () => state.immature,
    getTipHeight: () => state.tipHeight,
    getCoinbasePayouts: () => state.coinbasePayouts,
  };
  trackers.set(wallet, tracker);
  return tracker;
}
