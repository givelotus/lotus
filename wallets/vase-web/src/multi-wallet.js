// Multi-wallet preferences, decryption, balance aggregation, and history merging
// for Vase Web's Merged Wallet View and dedicated Wallets management page.

import { createBackupClient, createBackupAssertionPool } from './account-backup-client.js';
import { unlockWalletEnvelope } from './account-wallet-envelope.js';

const PREFS_KEY_PREFIX = 'vase-multi-wallet-prefs:1:';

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

/**
 * Merge normalized Vase activity records (from `readActivity`) across multiple
 * wallets into a single chronological ledger.
 *
 * - Deduplicates by `txid` when a transaction touches multiple wallets owned by
 *   the same user (e.g. a consolidation sweep or a multi-seed spend), preserving
 *   all contributing `walletLabels` and combining the net signed delta.
 * - Sorts newest first: pending/unconfirmed first, then higher block height,
 *   then newer timestamp.
 */
export function mergeWalletHistories(entriesByWallet) {
  const byTxid = new Map();

  for (const group of entriesByWallet ?? []) {
    const walletId = group?.walletId || '';
    const walletLabel = group?.walletLabel || 'Default';
    for (const record of group?.items ?? []) {
      if (!record?.txid) continue;
      const existing = byTxid.get(record.txid);
      const signedDelta = record.direction === 'sent'
        ? -(typeof record.amount === 'bigint' ? record.amount : 0n)
        : (typeof record.amount === 'bigint' ? record.amount : 0n);

      if (!existing) {
        byTxid.set(record.txid, {
          ...record,
          walletId,
          walletLabel,
          walletLabels: [walletLabel],
          _signedDelta: signedDelta,
        });
      } else {
        const labels = existing.walletLabels.includes(walletLabel)
          ? existing.walletLabels
          : [...existing.walletLabels, walletLabel];
        const netDelta = existing._signedDelta + signedDelta;
        const direction = netDelta >= 0n ? 'received' : 'sent';
        const amount = netDelta >= 0n ? netDelta : -netDelta;
        const height = Math.max(existing.height ?? 0, record.height ?? 0) || existing.height || record.height;
        const timestamp = Math.max(existing.timestamp ?? 0, record.timestamp ?? 0) || existing.timestamp || record.timestamp;
        byTxid.set(record.txid, {
          ...existing,
          direction,
          amount,
          height,
          timestamp,
          walletLabel: labels.join(' + '),
          walletLabels: labels,
          _signedDelta: netDelta,
        });
      }
    }
  }

  const merged = [...byTxid.values()].map(({ _signedDelta: _unused, ...item }) => item);
  merged.sort((a, b) => {
    const aPending = a.state === 'pending' || !a.height;
    const bPending = b.state === 'pending' || !b.height;
    if (aPending !== bPending) return aPending ? -1 : 1;
    const heightDiff = (b.height ?? 0) - (a.height ?? 0);
    if (heightDiff !== 0) return heightDiff;
    const timeDiff = (b.timestamp ?? 0) - (a.timestamp ?? 0);
    if (timeDiff !== 0) return timeDiff;
    return String(a.txid).localeCompare(String(b.txid));
  });
  return merged;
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
