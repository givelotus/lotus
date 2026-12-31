// Multi-wallet preferences, decryption, balance aggregation, and history merging
// for Vase Web's Merged Wallet View and dedicated Wallets management page.

import { newestFirst } from './activity.js';
import { runWithSnapshotRetry } from './sync-retry.js';
import { createBackupClient, createBackupAssertionPool } from './account-backup-client.js';
import { unlockWalletEnvelope } from './account-wallet-envelope.js';

const PREFS_KEY_PREFIX = 'vase-multi-wallet-prefs:1:';
const SWEEP_ATTEMPTS = 3;
// The wallet raises these before a payment leaves, when the fee or the coins changed after planning.
const NOT_SENT = new Set(['LotusFeeChangedError', 'LotusInsufficientFundsError', 'LotusSnapshotExpired']);

/**
 * Load per-network multi-wallet preferences (mergedView toggle and
 * defaultReceiveWalletId) from storage.
 */
export function loadMultiWalletPrefs(checkpoint, storage = globalThis.localStorage) {
  if (!checkpoint || !storage) {
    return { mergedView: false, defaultReceiveWalletId: '' };
  }
  try {
    const raw = storage.getItem(`${PREFS_KEY_PREFIX}${checkpoint}`);
    if (!raw) return { mergedView: false, defaultReceiveWalletId: '' };
    const parsed = JSON.parse(raw);
    return {
      mergedView: Boolean(parsed?.mergedView),
      defaultReceiveWalletId: typeof parsed?.defaultReceiveWalletId === 'string'
        ? parsed.defaultReceiveWalletId.trim()
        : '',
    };
  } catch {
    return { mergedView: false, defaultReceiveWalletId: '' };
  }
}

/**
 * Persist per-network multi-wallet preferences to storage.
 */
export function saveMultiWalletPrefs(checkpoint, prefs, storage = globalThis.localStorage) {
  const clean = {
    mergedView: Boolean(prefs?.mergedView),
    defaultReceiveWalletId: typeof prefs?.defaultReceiveWalletId === 'string'
      ? prefs.defaultReceiveWalletId.trim()
      : '',
  };
  if (!checkpoint || !storage) return clean;
  try {
    storage.setItem(`${PREFS_KEY_PREFIX}${checkpoint}`, JSON.stringify(clean));
  } catch {
    // Non-fatal if storage quota is exceeded or unavailable.
  }
  return clean;
}

/**
 * Sum spendable and immature balances across multiple wallet summaries.
 */
export function sumWalletBalances(summaries) {
  let spendable = 0n;
  let immature = 0n;
  for (const item of summaries ?? []) {
    if (!item) continue;
    if (typeof item.spendable === 'bigint') spendable += item.spendable;
    if (typeof item.immature === 'bigint') immature += item.immature;
  }
  return {
    spendable,
    immature,
    total: spendable + immature,
  };
}

/** One row for a transaction that several of the person's wallets report. */
function combineRecords(rows) {
  const records = rows.map(row => row.record);
  const settled = records.find(record => record.state === 'confirmed') ?? records[0];
  const shared = {
    state: settled.state,
    txStatus: settled.state === 'confirmed' ? settled.txStatus : records.find(record => record.txStatus)?.txStatus,
    height: records.find(record => record.height)?.height,
    timestamp: settled.timestamp ?? records.find(record => record.timestamp)?.timestamp,
  };
  // A wallet that made the payment recorded what was paid, to whom, and the fee. The other
  // wallets only see their own coins leave or arrive.
  const payment = records.find(record => record.direction === 'sent' && record.fee !== undefined);
  if (payment) {
    const moved = !payment.purpose && records.some(record => record.direction === 'received');
    return moved
      ? { ...payment, ...shared, purpose: 'wallet-transfer', moved: payment.value, value: payment.fee }
      : { ...payment, ...shared };
  }
  const net = records.reduce((sum, { direction, value }) => sum + (direction === 'sent' ? -value : value), 0n);
  const direction = net < 0n ? 'sent' : 'received';
  return {
    ...(records.find(record => record.direction === direction) ?? records[0]),
    ...shared,
    direction,
    value: net < 0n ? -net : net,
  };
}

/**
 * Merge activity records (from `readActivity`) of several wallets into one ledger, one row per
 * transaction. A payment is shown as the wallet that made it recorded it: sent, with the amount
 * and fee. A payment from one of the wallets to another costs the person only its fee.
 */
export function mergeWalletHistories(entriesByWallet) {
  const byTxid = new Map();
  for (const { walletId = '', walletLabel = 'Default', items = [] } of entriesByWallet) {
    for (const record of items) {
      const rows = byTxid.get(record.txid) ?? [];
      rows.push({ record, walletId, walletLabel });
      byTxid.set(record.txid, rows);
    }
  }
  return [...byTxid.values()].map((rows) => {
    const walletLabels = [...new Set(rows.map(row => row.walletLabel))];
    return {
      ...(rows.length === 1 ? rows[0].record : combineRecords(rows)),
      walletId: rows[0].walletId,
      walletLabel: walletLabels.join(' + '),
      walletLabels,
    };
  }).sort(newestFirst);
}

/**
 * Send everything a wallet can spend to `recipient`, less the network fee. One payment holds a
 * limited number of coins, so a wallet with more is emptied in several. Coins still maturing and
 * coins worth less than the fee they add stay. Returns what arrives; `onSent` hears each payment.
 */
export async function sweepWallet(wallet, recipient, onSent = () => {}) {
  let swept = 0n;
  for (let attempt = 1; ;) {
    const max = await runWithSnapshotRetry(() => wallet.planMaxSend());
    if (!max) return swept;
    try {
      await wallet.sendNative({ recipient: { raw: recipient }, value: max.value, expectedFee: max.fee });
    } catch (failure) {
      if (!NOT_SENT.has(failure?.name) || attempt >= SWEEP_ATTEMPTS) throw failure;
      attempt += 1;
      continue;
    }
    attempt = 1;
    swept += max.value;
    onSent(swept);
  }
}

/**
 * Decrypt secondary cloud wallets' seeds using the active unlocked Lotus
 * account session. Caller owns the returned `Uint8Array` seeds and MUST zero
 * them via `zeroSeedMap` on lock, signout, network switch, or unmount.
 */
export async function decryptCloudWalletSeeds({
  authority,
  auth,
  chain,
  credential,
  backups,
  excludeWalletId = '',
}) {
  const seeds = new Map();
  if (!authority || !auth || !chain || !credential || !Array.isArray(backups)) {
    return seeds;
  }
  const targets = backups.filter(
    (row) => row && !row.deleted && row.scope?.WalletID && row.scope.WalletID !== excludeWalletId,
  );
  if (!targets.length) return seeds;

  const assertionPool = createBackupAssertionPool(authority, auth);
  const api = createBackupClient(authority, auth, chain, { assertionPool });
  try {
    for (const record of targets) {
      let opened = null;
      try {
        const remote = await api.get(record.scope);
        opened = await unlockWalletEnvelope(remote.scope, remote.envelope, credential);
        if (opened?.seed instanceof Uint8Array && opened.seed.length >= 16) {
          seeds.set(record.scope.WalletID, new Uint8Array(opened.seed));
        }
      } catch {
        // Non-fatal: skip backups that cannot be unlocked by the current credential.
      } finally {
        opened?.seed?.fill?.(0);
        opened?.dek?.fill?.(0);
      }
    }
  } finally {
    assertionPool.clear();
    api.close();
  }
  return seeds;
}

export function zeroSeedMap(seedMap) {
  if (!(seedMap instanceof Map)) return;
  for (const seed of seedMap.values()) {
    seed?.fill?.(0);
  }
  seedMap.clear();
}
