// Display-only data. The wallet SDK owns the spendable coin list and pending
// claims. In particular, SDK coins contain private keys and must never be
// serialized directly.
const namespace = 'vase-confirmed-coins:1';
const balanceSnapshotNamespace = 'vase-balance-snapshot:1';
const checkpointSnapshotNamespace = 'vase-balance-checkpoint:1';
const txidPattern = /^[a-f0-9]{64}$/;
const maxAtoms = 1n << 62n;
const maxEncoding = 4 * 1024 * 1024;

export function coinCacheKey({ network, chainId, checkpoint, address }) {
  return [namespace, network, chainId, checkpoint, address].join(':');
}

export function balanceSnapshotKey({ network, chainId, checkpoint, address }) {
  return [balanceSnapshotNamespace, network, chainId, checkpoint, address].join(':');
}

export function checkpointBalanceKey(checkpoint) {
  return [checkpointSnapshotNamespace, checkpoint].join(':');
}

function parseNonNegativeAtoms(value) {
  if (typeof value !== 'string' || !/^(?:0|[1-9][0-9]{0,18})$/.test(value)) {
    throw new Error('Invalid cached balance amount');
  }
  const atoms = BigInt(value);
  if (atoms < 0n || atoms > maxAtoms) throw new Error('Invalid cached balance bounds');
  return atoms;
}

function parseBalanceSnapshot(raw) {
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid cached balance snapshot');
  }
  const spendable = parseNonNegativeAtoms(parsed.spendable);
  const immature = parseNonNegativeAtoms(parsed.immature ?? '0');
  const tipHeight = parsed.tipHeight === null || parsed.tipHeight === undefined
    ? null
    : (Number.isSafeInteger(parsed.tipHeight) && parsed.tipHeight >= 0 ? parsed.tipHeight : null);
  return { spendable, immature, tipHeight };
}

export function cachedBalanceSnapshot(identity) {
  try {
    const value = localStorage.getItem(balanceSnapshotKey(identity));
    if (!value || value.length > 4096) return undefined;
    return parseBalanceSnapshot(value);
  } catch {
    return undefined;
  }
}

export function cachedCheckpointBalanceSnapshot(checkpoint) {
  if (typeof checkpoint !== 'string' || !checkpoint) return undefined;
  try {
    const value = localStorage.getItem(checkpointBalanceKey(checkpoint));
    if (!value || value.length > 4096) return undefined;
    return parseBalanceSnapshot(value);
  } catch {
    return undefined;
  }
}

export function cacheBalanceSnapshot(identity, { spendable, immature = 0n, tipHeight = null }) {
  try {
    if (typeof spendable !== 'bigint' || spendable < 0n || spendable > maxAtoms) return;
    if (typeof immature !== 'bigint' || immature < 0n || immature > maxAtoms) return;
    const safeTip = Number.isSafeInteger(tipHeight) && tipHeight >= 0 ? tipHeight : null;
    const encoded = JSON.stringify({
      spendable: spendable.toString(),
      immature: immature.toString(),
      tipHeight: safeTip,
    });
    localStorage.setItem(balanceSnapshotKey(identity), encoded);
    if (identity?.checkpoint) {
      localStorage.setItem(checkpointBalanceKey(identity.checkpoint), encoded);
    }
  } catch {
    // An unavailable display cache must not prevent wallet sync or spending.
  }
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
