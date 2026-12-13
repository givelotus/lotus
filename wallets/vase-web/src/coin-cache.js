// Display-only data. The wallet SDK owns the spendable coin list and pending
// claims. In particular, SDK coins contain private keys and must never be
// serialized directly.
const namespace = 'vase-confirmed-coins:1';
const txidPattern = /^[a-f0-9]{64}$/;
const maxAtoms = 1n << 62n;
const maxEncoding = 4 * 1024 * 1024;

export function coinCacheKey({ network, chainId, checkpoint, address }) {
  return [namespace, network, chainId, checkpoint, address].join(':');
}

function inspect(rows) {
  if (!Array.isArray(rows)) throw new Error('Invalid coin rows');
  const outpoints = new Set();
  let balance = 0n;
  for (const row of rows) {
    if (!row || typeof row.txid !== 'string' || !txidPattern.test(row.txid) || !Number.isInteger(row.outIdx)
        || row.outIdx < 0 || row.outIdx > 0xffffffff || typeof row.value !== 'string'
        || !/^[1-9][0-9]{0,18}$/.test(row.value)) throw new Error('Invalid cached coin');
    const value = BigInt(row.value);
    const outpoint = row.txid + ':' + row.outIdx;
    if (value > maxAtoms || outpoints.has(outpoint)) throw new Error('Invalid cached outpoint');
    outpoints.add(outpoint);
    balance += value;
  }
  return balance;
}

export function cachedBalance(identity) {
  try {
    const value = localStorage.getItem(coinCacheKey(identity));
    if (!value || value.length > maxEncoding) return undefined;
    return inspect(JSON.parse(value));
  } catch {
    return undefined;
  }
}

export function cacheConfirmedCoins(identity, coins, balance) {
  try {
    const rows = coins.filter(coin => coin.state === 'unspent' && !coin.tokenId
      && (coin.txStatus === undefined || coin.txStatus === 'confirmed'))
      .map(({ txid, outIdx, value }) => ({ txid, outIdx, value: value.toString() }));
    if (inspect(rows) !== balance) return;
    const encoded = JSON.stringify(rows);
    if (encoded.length > maxEncoding) return;
    // One storage write publishes the entire completed snapshot. A failed
    // quota/storage write preserves the previous snapshot.
    localStorage.setItem(coinCacheKey(identity), encoded);
  } catch {
    // An unavailable display cache must not prevent wallet sync or spending.
  }
}
