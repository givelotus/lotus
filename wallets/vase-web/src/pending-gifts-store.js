import { notifyWalletStateDirty } from './state-sync-bus.js';

function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function pendingGiftsStorageKey(checkpoint) {
  return typeof checkpoint === 'string' && checkpoint ? `vase-pending-gifts:1:${checkpoint}` : '';
}

export function listPendingGifts(checkpoint, storage) {
  const key = pendingGiftsStorageKey(checkpoint);
  const store = resolveStorage(storage);
  if (!key || !store) return [];
  try {
    const raw = store.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item) => item && typeof item === 'object' && typeof item.txid === 'string');
  } catch {
    return [];
  }
}

export function savePendingGift(checkpoint, giftRecord, storage) {
  const key = pendingGiftsStorageKey(checkpoint);
  const store = resolveStorage(storage);
  if (!key || !store || !giftRecord?.txid) return false;

  // Never persist claimSecret or raw #k to localStorage.
  const sanitized = {
    id: giftRecord.id || `${giftRecord.txid}:${giftRecord.vout ?? 0}`,
    txid: giftRecord.txid,
    vout: giftRecord.vout ?? 0,
    network: giftRecord.network,
    giftAtoms: String(giftRecord.giftAtoms),
    claimPubkeyHex: giftRecord.claimPubkeyHex,
    refundPubkeyHex: giftRecord.refundPubkeyHex,
    refundHeight: String(giftRecord.refundHeight),
    refundIndex: giftRecord.refundIndex ?? 0,
    note: giftRecord.note || '',
    recipientLabel: giftRecord.recipientLabel || '',
    createdAt: giftRecord.createdAt || Date.now(),
    status: giftRecord.status || 'pending',
  };

  const existing = listPendingGifts(checkpoint, store);
  const prior = existing.find((entry) => entry.id === sanitized.id);
  if (prior) {
    if (!sanitized.note && prior.note) sanitized.note = prior.note;
    if (!sanitized.recipientLabel && prior.recipientLabel) sanitized.recipientLabel = prior.recipientLabel;
    if (prior.createdAt) sanitized.createdAt = prior.createdAt;
  }
  const filtered = existing.filter((entry) => entry.id !== sanitized.id);
  filtered.unshift(sanitized);
  try {
    store.setItem(key, JSON.stringify(filtered));
    if (storage === undefined) notifyWalletStateDirty();
    return true;
  } catch {
    return false;
  }
}

export function updatePendingGiftStatus(checkpoint, id, status, storage) {
  const key = pendingGiftsStorageKey(checkpoint);
  const store = resolveStorage(storage);
  if (!key || !store || !id) return false;
  const existing = listPendingGifts(checkpoint, store);
  let updated = false;
  const next = existing.map((entry) => {
    if (entry.id !== id) return entry;
    updated = true;
    return { ...entry, status };
  });
  if (!updated) return false;
  try {
    store.setItem(key, JSON.stringify(next));
    if (storage === undefined) notifyWalletStateDirty();
    return true;
  } catch {
    return false;
  }
}

export function nextGiftRefundIndex(checkpoint, storage) {
  const existing = listPendingGifts(checkpoint, storage);
  let maxIdx = -1;
  for (const item of existing) {
    if (Number.isInteger(item.refundIndex) && item.refundIndex > maxIdx) {
      maxIdx = item.refundIndex;
    }
  }
  return maxIdx + 1;
}
