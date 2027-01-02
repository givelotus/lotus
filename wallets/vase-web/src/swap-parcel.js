// Swap parcel, device-local unused secret list, sealed device-local active
// secret store, monotonic parcel persistence (save + read-back), and
// pre-signed fixed-fee-step transaction ladders for a user who starts a swap.
//
// Invariants:
// - One hash H is one swap with one lock of the user.
// - Secrets are generated randomly on this device, held in a device-local list
//   of UNUSED numbers (never synced to the account copy), removed and read back
//   before signing LOCK, and good once.
// - Plaintext secrets NEVER touch localStorage (always sealed with XChaCha20-Poly1305
//   under a key derived from the wallet seed).
// - When the user locks, Vase signs LOCK and all REFUND fee steps at once, saves
//   the parcel, reads it back to verify persistence, and only then sends LOCK.
// - A parcel holds signed transactions and NO private keys.

import { xchacha20poly1305 } from '@noble/ciphers/chacha';
import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes, randomBytes } from '@noble/hashes/utils';
import {
  buildAndSignHtlcClaimTx,
  buildAndSignHtlcLockTx,
  buildAndSignHtlcRefundTx,
  buildAndSignLotusHtlcSpendTx,
  lotusMoveCost,
  p2pkhContractOf,
} from './cross-chain-utxo.js';
import {
  FOREIGN_TX_SPECS,
  computeFixedForeignFeeSteps,
  computeFixedLotusFeeSteps,
} from './swap-policy.js';
import { notifyWalletStateDirty } from './state-sync-bus.js';

export const SWAP_LEDGER_STORAGE_KEY = 'vase.crossChainSwaps.v1';
export const UNUSED_SECRETS_STORAGE_KEY = 'vase.crossChainUnusedSecrets.v1';
export const ACTIVE_SECRETS_STORAGE_KEY = 'vase.crossChainActiveSecrets.v1';
export const FEE_STEPS_STORAGE_KEY = 'vase.crossChainFeeSteps.v1';

const HEX_32_RE = /^[0-9a-f]{64}$/;
const textEnc = new TextEncoder();
const textDec = new TextDecoder();

const FORBIDDEN_SECRET_KEYS = new Set([
  'preimage',
  'preimageHex',
  'secret',
  'secretKey',
  'privateKey',
  '__proto__',
  'constructor',
  'prototype',
]);

function defaultStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function assertSeed(seed) {
  if (!(seed instanceof Uint8Array) || seed.byteLength !== 32) {
    throw new TypeError('Swap secret store requires the 32-byte Lotus wallet seed.');
  }
}

function sealKey(seed, domain) {
  assertSeed(seed);
  return hmac(sha256, seed, textEnc.encode(`lotus/vase/swap-seal/v1/${domain}`));
}

function sealJson(seed, domain, value) {
  const key = sealKey(seed, domain);
  const nonce = randomBytes(24);
  const ciphertext = xchacha20poly1305(key, nonce).encrypt(textEnc.encode(JSON.stringify(value)));
  return `${bytesToHex(nonce)}:${bytesToHex(ciphertext)}`;
}

function unsealJson(seed, domain, box) {
  if (typeof box !== 'string') return null;
  const sep = box.indexOf(':');
  if (sep <= 0) return null;
  try {
    const nonce = hexToBytes(box.slice(0, sep));
    const ciphertext = hexToBytes(box.slice(sep + 1));
    const key = sealKey(seed, domain);
    const plain = xchacha20poly1305(key, nonce).decrypt(ciphertext);
    return JSON.parse(textDec.decode(plain));
  } catch {
    return null;
  }
}

function readRawMap(storage, key) {
  const out = Object.create(null);
  if (!storage) return out;
  try {
    const raw = storage.getItem(key);
    if (!raw) return out;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return out;
    for (const [k, v] of Object.entries(parsed)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      out[k] = v;
    }
  } catch {
    // unreadable storage
  }
  return out;
}

/**
 * When the browser has no room left, the oldest secrets that no swap uses give way, half of them at a time: any site can
 * ask for them without a question to the user, and a claim or a refund must always find room. Whoever asked for one
 * that is gone asks for a new one.
 */
export function writeRawMap(storage, key, map) {
  if (!storage) throw new Error('Browser storage is unavailable.');
  let keys = Object.keys(map).filter((k) => k !== '__proto__' && k !== 'constructor' && k !== 'prototype');
  for (;;) {
    try {
      storage.setItem(key, JSON.stringify(Object.fromEntries(keys.map((k) => [k, map[k]]))));
      return;
    } catch (err) {
      if (key === UNUSED_SECRETS_STORAGE_KEY) {
        if (keys.length < 2) throw err;
        keys = keys.slice(Math.ceil(keys.length / 2)); // in the order in which they were made
      } else {
        const unused = Object.entries(readRawMap(storage, UNUSED_SECRETS_STORAGE_KEY));
        if (unused.length === 0) throw err;
        const rest = unused.slice(Math.ceil(unused.length / 2));
        storage.setItem(UNUSED_SECRETS_STORAGE_KEY, JSON.stringify(Object.fromEntries(rest)));
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 1. Device-local list of UNUSED swap secrets (never synced, good once)
// ---------------------------------------------------------------------------

/**
 * Create a fresh random 32-byte secret S on this device, seal it under `seed`,
 * add it to the device-local unused list, verify read-back, and return only
 * `{ swapId, hashLockHex, algorithm: 'sha256' }`.
 */
export function prepareUnusedSecret({ seed, storage = defaultStorage(), chain = 'bitcoin', now = Date.now }) {
  assertSeed(seed);
  if (!storage) throw new Error('Browser storage is required to prepare a swap secret.');
  const preimage = randomBytes(32);
  const preimageHex = bytesToHex(preimage);
  const hashLockHex = bytesToHex(sha256(preimage));
  const swapId = `swap_${bytesToHex(randomBytes(16))}`;
  const map = readRawMap(storage, UNUSED_SECRETS_STORAGE_KEY);
  map[hashLockHex] = sealJson(seed, 'unused', {
    preimageHex,
    swapId,
    chain,
    createdAtMs: now(),
  });
  writeRawMap(storage, UNUSED_SECRETS_STORAGE_KEY, map);
  // Read back to verify the unused entry actually persisted.
  const verify = readRawMap(storage, UNUSED_SECRETS_STORAGE_KEY);
  if (typeof verify[hashLockHex] !== 'string') {
    throw new Error('Failed to save the prepared swap secret on this device.');
  }
  return { swapId, hashLockHex, algorithm: 'sha256' };
}

/** Check whether `hashLockHex` is currently in this device's unused secret list (without removing it). */
export function peekUnusedSecret({ seed, storage = defaultStorage(), hashLockHex }) {
  const hash = typeof hashLockHex === 'string' ? hashLockHex.trim().toLowerCase() : '';
  if (!HEX_32_RE.test(hash) || !storage) return null;
  const map = readRawMap(storage, UNUSED_SECRETS_STORAGE_KEY);
  const box = map[hash];
  if (typeof box !== 'string') return null;
  const opened = unsealJson(seed, 'unused', box);
  if (!opened || typeof opened.preimageHex !== 'string' || !HEX_32_RE.test(opened.preimageHex)) {
    return null;
  }
  if (bytesToHex(sha256(hexToBytes(opened.preimageHex))) !== hash) return null;
  return opened;
}

/**
 * Remove `hashLockHex` from this device's unused secret list, persist, and read
 * the list back to confirm removal BEFORE signing LOCK. Returns null if the hash
 * is not on the unused list (lost list, second device, old hash, or repeat request).
 */
export function consumeUnusedSecret({ seed, storage = defaultStorage(), hashLockHex }) {
  const hash = typeof hashLockHex === 'string' ? hashLockHex.trim().toLowerCase() : '';
  if (!HEX_32_RE.test(hash) || !storage) return null;
  const map = readRawMap(storage, UNUSED_SECRETS_STORAGE_KEY);
  const box = map[hash];
  if (typeof box !== 'string') return null;
  const opened = unsealJson(seed, 'unused', box);
  if (!opened || typeof opened.preimageHex !== 'string' || !HEX_32_RE.test(opened.preimageHex)) {
    return null;
  }
  if (bytesToHex(sha256(hexToBytes(opened.preimageHex))) !== hash) return null;

  delete map[hash];
  writeRawMap(storage, UNUSED_SECRETS_STORAGE_KEY, map);

  // Read back and verify the hash is really off the unused list before signing.
  const after = readRawMap(storage, UNUSED_SECRETS_STORAGE_KEY);
  if (Object.hasOwn(after, hash)) {
    throw new Error('Failed to remove swap secret from the unused list before signing.');
  }
  return opened;
}

// ---------------------------------------------------------------------------
// 2. Device-local sealed active secret store (never synced, never in parcel)
// ---------------------------------------------------------------------------

/** Seal an active initiator swap's secret on this device so auto-claim can sign CLAIM later. */
export function saveActiveSecret({ seed, storage = defaultStorage(), hashLockHex, preimageHex }) {
  const hash = typeof hashLockHex === 'string' ? hashLockHex.trim().toLowerCase() : '';
  const pre = typeof preimageHex === 'string' ? preimageHex.trim().toLowerCase() : '';
  if (!HEX_32_RE.test(hash) || !HEX_32_RE.test(pre)) throw new TypeError('Valid hash and preimage required.');
  if (bytesToHex(sha256(hexToBytes(pre))) !== hash) throw new Error('Preimage does not match hashLockHex.');
  const map = readRawMap(storage, ACTIVE_SECRETS_STORAGE_KEY);
  map[hash] = sealJson(seed, 'active', { preimageHex: pre });
  writeRawMap(storage, ACTIVE_SECRETS_STORAGE_KEY, map);
  const verify = readRawMap(storage, ACTIVE_SECRETS_STORAGE_KEY);
  if (typeof verify[hash] !== 'string') {
    throw new Error('Failed to save active swap secret on this device.');
  }
}

/** Whether this device can show the secret of a swap. Without browser storage there is nothing to ask: yes. */
export function isSecretHere(hashLockHex, { storage = defaultStorage() } = {}) {
  return !storage || Object.hasOwn(readRawMap(storage, ACTIVE_SECRETS_STORAGE_KEY), String(hashLockHex).toLowerCase());
}

/** Read an active initiator swap's secret on this device, or null if absent (another device / cleared store). */
export function loadActiveSecret({ seed, storage = defaultStorage(), hashLockHex }) {
  const hash = typeof hashLockHex === 'string' ? hashLockHex.trim().toLowerCase() : '';
  if (!HEX_32_RE.test(hash) || !storage) return null;
  const map = readRawMap(storage, ACTIVE_SECRETS_STORAGE_KEY);
  const opened = unsealJson(seed, 'active', map[hash]);
  if (!opened || typeof opened.preimageHex !== 'string' || !HEX_32_RE.test(opened.preimageHex)) {
    return null;
  }
  return bytesToHex(sha256(hexToBytes(opened.preimageHex))) === hash ? opened.preimageHex : null;
}

// ---------------------------------------------------------------------------
// 3. Monotonic parcel storage (one hash = one swap, facts written once)
// ---------------------------------------------------------------------------

export function stripSecretFields(value) {
  if (Array.isArray(value)) return value.map(stripSecretFields);
  if (!value || typeof value !== 'object') return value;
  const clean = {};
  for (const [k, v] of Object.entries(value)) {
    if (FORBIDDEN_SECRET_KEYS.has(k) || v === undefined) continue;
    clean[k] = stripSecretFields(v);
  }
  return clean;
}

export function isV2Parcel(record) {
  return Boolean(record && typeof record === 'object' && record.v === 2 && HEX_32_RE.test(String(record.hashLockHex ?? '')));
}

/**
 * Whether `record` is a stored swap from an older Vase version (origin/main, 2.8.11 and older).
 * Left stored as-is and shown with one plain-English line; never finished, claimed, refunded, converted, or synced.
 */
export function isPreUpdateSwap(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record) || isV2Parcel(record)) return false;
  if (typeof record.swapId !== 'string' || !record.swapId.trim()) return false;
  if (record.state === 'failed') return false;
  if (
    record.state === 'created' &&
    !record.lockTxid &&
    !record.lockId &&
    !record.htlcAddress &&
    !record.lotusHtlcRoot &&
    !record.redeemScriptHex &&
    !record.counterparty
  ) {
    return false;
  }
  return true;
}

/** Changes to v2 parcels that a full browser refused to write. Kept in memory while Vase is open. */
const unsavedParcels = new WeakMap();

const LOCK_TERMS = ['chain', 'amountAtoms', 'refundTimeUnix', 'senderPubkeyHex', 'recipientPubkeyHex'];
const lockTermsKey = (lock) => LOCK_TERMS.map((k) => String(lock?.[k] ?? '').toLowerCase()).join(':');
export const isSameLockTerms = (a, b) => Boolean(a && b) && lockTermsKey(a) === lockTermsKey(b);
export const lockCoinKey = (lock) =>
  (lock?.txid ? `${String(lock.chain ?? '').toLowerCase()}:${String(lock.txid).toLowerCase()}:${Number(lock.vout ?? 0)}` : null);

/** The fee-step key of a claim for a specific counterparty coin (order-independent across devices). */
export const claimStepKey = (hashLockHex, lock) =>
  `${String(hashLockHex).toLowerCase()}:claim:${String(lock.txid).toLowerCase()}:${Number(lock.vout ?? 0)}`;

const minTimestamp = (a, b) => {
  const x = Number.isFinite(a) && a > 0 ? a : null;
  const y = Number.isFinite(b) && b > 0 ? b : null;
  if (x && y) return Math.min(x, y);
  return x ?? y;
};

/** Normalize one counterparty lock entry on a v2 parcel. */
export function normalizeParcelLock(raw, fallbackHash = '') {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const chain = typeof raw.chain === 'string' ? raw.chain.trim().toLowerCase() : '';
  if (!chain) return null;
  const txid = typeof raw.txid === 'string' && HEX_32_RE.test(raw.txid.trim().toLowerCase()) ? raw.txid.trim().toLowerCase() : null;
  const vout = txid ? (Number.isInteger(raw.vout) && raw.vout >= 0 ? raw.vout : 0) : null;
  const hashLockHex = typeof raw.hashLockHex === 'string' && HEX_32_RE.test(raw.hashLockHex.trim().toLowerCase())
    ? raw.hashLockHex.trim().toLowerCase()
    : fallbackHash;
  const refundNum = raw.refundTimeUnix !== undefined && raw.refundTimeUnix !== null ? Number(raw.refundTimeUnix) : null;
  return {
    chain,
    hashLockHex,
    amountAtoms: raw.amountAtoms !== undefined && raw.amountAtoms !== null ? String(raw.amountAtoms) : null,
    refundTimeUnix: Number.isSafeInteger(refundNum) ? refundNum : null,
    senderPubkeyHex: typeof raw.senderPubkeyHex === 'string' ? raw.senderPubkeyHex.trim().toLowerCase() : '',
    recipientPubkeyHex: typeof raw.recipientPubkeyHex === 'string' ? raw.recipientPubkeyHex.trim().toLowerCase() : '',
    ...(txid ? { txid, vout } : {}),
    ...(raw.address ? { address: raw.address } : {}),
    ...(raw.root ? { root: raw.root } : {}),
    ...(raw.isSure ? { isSure: true } : {}),
    ...(raw.claimPayoutAddress ? { claimPayoutAddress: raw.claimPayoutAddress } : {}),
    ...(Array.isArray(raw.lotusClaimFees) ? { lotusClaimFees: raw.lotusClaimFees } : {}),
    ...(raw.spentDeepAtMs ? { spentDeepAtMs: raw.spentDeepAtMs } : {}),
    ...(raw.claimedDeep ? { claimedDeep: true } : {}),
  };
}

/** Two counterparty locks are the same lock if both name the same coin; without a coin, matching terms decide. */
export function isSameLock(a, b) {
  const [one, two] = [lockCoinKey(a), lockCoinKey(b)];
  return one && two ? one === two : lockTermsKey(a) === lockTermsKey(b);
}

function mergeOneLock(first, second) {
  const hasCoinA = Boolean(first.txid);
  const hasCoinB = Boolean(second.txid);
  const sameCoin = hasCoinA && hasCoinB && lockCoinKey(first) === lockCoinKey(second);
  const deepA = first.spentDeepAtMs;
  const deepB = second.spentDeepAtMs;
  const canKeepDeep = sameCoin || !hasCoinA || !hasCoinB;
  return {
    ...second,
    ...first,
    chain: first.chain || second.chain,
    hashLockHex: first.hashLockHex || second.hashLockHex,
    amountAtoms: first.amountAtoms ?? second.amountAtoms ?? null,
    refundTimeUnix: first.refundTimeUnix ?? second.refundTimeUnix ?? null,
    senderPubkeyHex: first.senderPubkeyHex || second.senderPubkeyHex || '',
    recipientPubkeyHex: first.recipientPubkeyHex || second.recipientPubkeyHex || '',
    ...(hasCoinA ? { txid: first.txid, vout: first.vout } : hasCoinB ? { txid: second.txid, vout: second.vout } : {}),
    ...(first.address || second.address ? { address: first.address || second.address } : {}),
    ...(first.root || second.root ? { root: first.root || second.root } : {}),
    ...(first.isSure || second.isSure ? { isSure: true } : {}),
    ...(first.claimPayoutAddress || second.claimPayoutAddress ? { claimPayoutAddress: first.claimPayoutAddress || second.claimPayoutAddress } : {}),
    ...(first.lotusClaimFees || second.lotusClaimFees ? { lotusClaimFees: first.lotusClaimFees ?? second.lotusClaimFees } : {}),
    ...(canKeepDeep && (deepA || deepB) ? { spentDeepAtMs: minTimestamp(deepA, deepB) } : {}),
    ...(canKeepDeep && (first.claimedDeep || second.claimedDeep) ? { claimedDeep: true } : {}),
  };
}

function joinTheirLocks(firstLocks, secondLocks, fallbackHash = '') {
  const list = [];
  const push = (raw) => {
    const lock = normalizeParcelLock(raw, fallbackHash);
    if (!lock) return;
    const idx = list.findIndex((known) => isSameLock(known, lock));
    if (idx >= 0) list[idx] = mergeOneLock(list[idx], lock);
    else list.push(lock);
  };
  for (const raw of firstLocks) push(raw);
  for (const raw of secondLocks) push(raw);
  return list;
}

/** All counterparty locks known for a v2 parcel, deduplicated and normalized. */
export function parcelTheirLocks(parcel) {
  if (!parcel || typeof parcel !== 'object') return [];
  const hash = String(parcel.hashLockHex ?? '').toLowerCase();
  const base = Array.isArray(parcel.theirLocks) ? parcel.theirLocks : [];
  const outKey = parcel.theirLockOutpoint?.txid
    ? lockCoinKey({ chain: parcel.theirTerms?.chain ?? parcel.theirChain, txid: parcel.theirLockOutpoint.txid, vout: parcel.theirLockOutpoint.vout ?? 0 })
    : null;
  const outBelongsToOtherLock = Boolean(
    outKey &&
      parcel.theirTerms &&
      base.some((lock) => lockCoinKey(lock) === outKey && !isSameLockTerms(lock, parcel.theirTerms)),
  );
  const primary = parcel.theirTerms && typeof parcel.theirTerms === 'object'
    ? [{
        ...parcel.theirTerms,
        ...(!outBelongsToOtherLock && parcel.theirLockOutpoint?.txid
          ? { txid: parcel.theirLockOutpoint.txid, vout: parcel.theirLockOutpoint.vout ?? 0 }
          : {}),
        ...(parcel.theirLockAddress ? { address: parcel.theirLockAddress } : {}),
        ...(parcel.theirLockRoot ? { root: parcel.theirLockRoot } : {}),
        ...(!outBelongsToOtherLock && parcel.isTheirLockSure ? { isSure: true } : {}),
        ...(parcel.claimPayoutAddress ? { claimPayoutAddress: parcel.claimPayoutAddress } : {}),
        ...(Array.isArray(parcel.lotusClaimFees) ? { lotusClaimFees: parcel.lotusClaimFees } : {}),
      }]
    : [];
  return joinTheirLocks(base, primary, hash);
}

/** Return a copy of `parcel` with `lock` added/updated in `theirLocks` without forgetting any existing lock. */
export function withParcelLock(parcel, lock) {
  const hash = String(parcel.hashLockHex ?? '').toLowerCase();
  const normalized = normalizeParcelLock(lock, hash);
  if (!normalized) return parcel;
  const nextLocks = joinTheirLocks(parcelTheirLocks(parcel), [normalized], hash);
  return {
    ...parcel,
    theirLocks: nextLocks,
  };
}

/** Whether every known counterparty lock on a v2 parcel has been confirmed deeply spent (claimed or refunded). */
export function allTheirLocksDone(parcel) {
  const locks = parcelTheirLocks(parcel);
  return locks.length > 0 && locks.every((lock) => Boolean(lock.spentDeepAtMs));
}

/** Read raw ledger entries (both v2 parcels and stored pre-update records) safely without prototype pollution. */
export function readAllSwapEntries({ storage = defaultStorage() } = {}) {
  const entries = readRawMap(storage, SWAP_LEDGER_STORAGE_KEY);
  for (const [hash, unsaved] of unsavedParcels.get(storage) ?? []) {
    entries[hash] = isV2Parcel(entries[hash]) ? mergeParcelPair(entries[hash], unsaved) : unsaved;
  }
  return entries;
}

export function writeSwapEntries(storage, entries) {
  writeRawMap(storage, SWAP_LEDGER_STORAGE_KEY, entries);
  unsavedParcels.delete(storage);
  notifyWalletStateDirty();
}

/** List all v2 parcels stored on this device. */
export function listParcels({ storage = defaultStorage() } = {}) {
  return Object.values(readAllSwapEntries({ storage }))
    .filter(isV2Parcel)
    .sort((a, b) => (a.createdAtMs ?? 0) - (b.createdAtMs ?? 0));
}

/** Find a stored pre-update swap record (never modified or deleted). */
export function findPreUpdateSwap({ swapId, hashLockHex } = {}, { storage = defaultStorage() } = {}) {
  const entries = readAllSwapEntries({ storage });
  const id = typeof swapId === 'string' ? swapId.trim() : '';
  const hash = typeof hashLockHex === 'string' ? hashLockHex.trim().toLowerCase() : '';
  if (id && isPreUpdateSwap(entries[id])) return stripSecretFields(entries[id]);
  for (const rec of Object.values(entries)) {
    if (!isPreUpdateSwap(rec)) continue;
    if (id && rec.swapId === id) return stripSecretFields(rec);
    if (HEX_32_RE.test(hash) && String(rec.hashLockHex ?? '').toLowerCase() === hash) return stripSecretFields(rec);
  }
  return null;
}

/**
 * Find a v2 parcel by hashLockHex, or without one by swapId alias or lockTxid. A hash names one swap: a site can give
 * two swaps the same id, and the other one is never the answer.
 */
export function findParcel({ hashLockHex, swapId, lockTxid } = {}, { storage = defaultStorage() } = {}) {
  const entries = readAllSwapEntries({ storage });
  const hash = typeof hashLockHex === 'string' ? hashLockHex.trim().toLowerCase() : '';
  if (HEX_32_RE.test(hash) && isV2Parcel(entries[hash])) {
    return stripSecretFields(entries[hash]);
  }
  const cleanSwapId = typeof swapId === 'string' ? swapId.trim() : '';
  const cleanTxid = typeof lockTxid === 'string' ? lockTxid.trim().toLowerCase() : '';
  for (const rec of Object.values(entries)) {
    if (!isV2Parcel(rec)) continue;
    if (HEX_32_RE.test(hash)) {
      if (rec.hashLockHex === hash) return stripSecretFields(rec);
      continue;
    }
    if (cleanSwapId && rec.swapId === cleanSwapId) return stripSecretFields(rec);
    if (cleanTxid && (rec.lockTxid === cleanTxid || rec.actualLockTxid === cleanTxid)) return stripSecretFields(rec);
  }
  return null;
}

/**
 * Merge two copies of the same v2 parcel: join all locks and claims of both copies,
 * never undo that the secret was shown or may be out, and never let "finished" or
 * "all claimed" of one copy win over a claim that waits or a lock still open in the other.
 */
export function mergeParcelPair(local, incoming) {
  const a = stripSecretFields(local);
  const b = stripSecretFields(incoming);
  const hash = String(a.hashLockHex ?? b.hashLockHex ?? '').toLowerCase();
  const dedupeTxs = (first = [], second = []) => {
    const byTxid = new Map();
    for (const tx of [...(Array.isArray(first) ? first : []), ...(Array.isArray(second) ? second : [])]) {
      if (tx && typeof tx.txid === 'string' && typeof tx.rawTxHex === 'string' && !byTxid.has(tx.txid)) {
        byTxid.set(tx.txid, tx);
      }
    }
    return [...byTxid.values()].sort((x, y) => Number(BigInt(x.feeAtoms ?? 0) - BigInt(y.feeAtoms ?? 0)));
  };

  const joinedLocks = joinTheirLocks(parcelTheirLocks(a), parcelTheirLocks(b), hash);
  const refundTxs = dedupeTxs(a.refundTxs, b.refundTxs);
  const claimTxs = dedupeTxs(a.claimTxs, b.claimTxs);
  const secretShownAtMs = minTimestamp(a.secretShownAtMs, b.secretShownAtMs);
  const secretLeftAtMs = minTimestamp(a.secretLeftAtMs, b.secretLeftAtMs);
  const ownLockSeenAtMs = minTimestamp(a.ownLockSeenAtMs, b.ownLockSeenAtMs);

  const primaryLock = joinedLocks[0] ?? null;
  const primaryTerms = a.theirTerms ?? b.theirTerms ?? (primaryLock
    ? {
        chain: primaryLock.chain,
        hashLockHex: primaryLock.hashLockHex || hash,
        amountAtoms: primaryLock.amountAtoms,
        refundTimeUnix: primaryLock.refundTimeUnix,
        senderPubkeyHex: primaryLock.senderPubkeyHex,
        recipientPubkeyHex: primaryLock.recipientPubkeyHex,
      }
    : null);
  const fitsPrimary = (out) => Boolean(
    out?.txid &&
      (!primaryTerms ||
        !joinedLocks.some((lock) => lockCoinKey(lock) === lockCoinKey({ chain: primaryTerms.chain, txid: out.txid, vout: out.vout ?? 0 }) && !isSameLockTerms(lock, primaryTerms))),
  );
  const primaryMatchingLock = primaryTerms
    ? joinedLocks.find((lock) => lock.txid && isSameLockTerms(lock, primaryTerms)) ?? null
    : primaryLock;
  const primaryOutpoint =
    (fitsPrimary(b.theirLockOutpoint) ? b.theirLockOutpoint : null) ??
    (fitsPrimary(a.theirLockOutpoint) ? a.theirLockOutpoint : null) ??
    (primaryMatchingLock?.txid ? { txid: primaryMatchingLock.txid, vout: primaryMatchingLock.vout ?? 0 } : null);

  // "Finished" or "all claimed" only counts from a copy that knows every lock, claim, and secret-out fact in the union.
  const copyKnowsAll = (copy) => {
    const known = parcelTheirLocks(copy);
    if (!joinedLocks.every((lock) => known.some((k) => (lock.txid ? lockCoinKey(k) === lockCoinKey(lock) : isSameLock(k, lock))))) {
      return false;
    }
    if (secretShownAtMs && !copy.secretShownAtMs) return false;
    if (secretLeftAtMs && !copy.secretLeftAtMs && !copy.secretShownAtMs) return false;
    const knownClaimLocks = new Set([
      ...(Array.isArray(copy.claimTxs) ? copy.claimTxs.map((tx) => tx.lockTxid).filter(Boolean) : []),
      ...known.map((lock) => lock.txid).filter(Boolean),
    ]);
    if (claimTxs.some((tx) => tx.lockTxid && !knownClaimLocks.has(tx.lockTxid))) return false;
    return true;
  };

  const settledAtMs = [a, b].find((copy) => copy.settledAtMs && copyKnowsAll(copy))?.settledAtMs ?? null;
  const claimDeepAtMs = [a, b].find((copy) => copy.claimDeepAtMs && copyKnowsAll(copy))?.claimDeepAtMs ?? null;

  return {
    ...b,
    ...a,
    v: 2,
    role: 'initiator',
    hashLockHex: hash,
    swapId: a.swapId ?? b.swapId,
    createdAtMs: Math.min(a.createdAtMs || Infinity, b.createdAtMs || Infinity) || Date.now(),
    lockTxid: a.lockTxid ?? b.lockTxid,
    lockVout: a.lockVout ?? b.lockVout ?? 0,
    lockTxHex: a.lockTxHex ?? b.lockTxHex,
    lockInputs: (Array.isArray(a.lockInputs) && a.lockInputs.length > 0) ? a.lockInputs : (b.lockInputs ?? []),
    // The newest look at the chain: a reorg can change the id of the lock again, also back to the first one.
    actualLockTxid: b.actualLockTxid ?? a.actualLockTxid ?? null,
    actualLockVout: (b.actualLockTxid ? b.actualLockVout : a.actualLockVout) ?? null,
    theirTerms: primaryTerms,
    theirLocks: joinedLocks,
    theirRefundUnix: a.theirRefundUnix ?? b.theirRefundUnix ?? primaryLock?.refundTimeUnix ?? null,
    theirAmountAtoms: a.theirAmountAtoms ?? b.theirAmountAtoms ?? primaryLock?.amountAtoms ?? null,
    isTheirLockSure: Boolean(a.isTheirLockSure || b.isTheirLockSure),
    theirLockOutpoint: primaryOutpoint,
    theirLockAddress: a.theirLockAddress ?? b.theirLockAddress ?? primaryLock?.address ?? null,
    theirLockRoot: a.theirLockRoot ?? b.theirLockRoot ?? primaryLock?.root ?? null,
    secretShownAtMs,
    secretLeftAtMs,
    ownLockSeenAtMs,
    claimDeepAtMs,
    // The newest look: a payment that was gone can come back.
    lockCoinGone: (b.lockCoinGone?.atMs ?? 0) > (a.lockCoinGone?.atMs ?? 0) ? b.lockCoinGone : (a.lockCoinGone ?? null),
    claimPayoutAddress: a.claimPayoutAddress ?? b.claimPayoutAddress ?? null,
    lotusRefundFees: a.lotusRefundFees ?? b.lotusRefundFees ?? null,
    lotusClaimFees: a.lotusClaimFees ?? b.lotusClaimFees ?? null,
    refundTxs,
    claimTxs,
    settledAtMs,
  };
}

/**
 * Save a v2 parcel to storage, immediately read it back to verify it actually
 * persisted (txid, inputs, refund steps, claim steps), and mark wallet state
 * dirty for encrypted account sync. Throws if write or read-back fails so LOCK
 * or CLAIM is never broadcast without a durable copy.
 */
export function saveParcel(parcel, { storage = defaultStorage(), verifyReadBack = true } = {}) {
  if (!isV2Parcel(parcel)) throw new TypeError('Valid v2 swap parcel with hashLockHex is required.');
  if (!storage) throw new Error('Browser storage is unavailable.');
  const hash = parcel.hashLockHex.toLowerCase();
  const entries = readAllSwapEntries({ storage });
  const existing = isV2Parcel(entries[hash]) ? entries[hash] : null;
  const merged = existing
    ? mergeParcelPair(existing, { ...parcel, hashLockHex: hash })
    : mergeParcelPair({ ...parcel, hashLockHex: hash, v: 2, role: 'initiator' }, { ...parcel, hashLockHex: hash, v: 2, role: 'initiator' });

  entries[hash] = merged;
  writeRawMap(storage, SWAP_LEDGER_STORAGE_KEY, entries);
  unsavedParcels.get(storage)?.delete(hash);

  if (verifyReadBack) {
    const reread = readRawMap(storage, SWAP_LEDGER_STORAGE_KEY)[hash];
    if (
      !isV2Parcel(reread) ||
      reread.hashLockHex !== hash ||
      reread.lockTxid !== merged.lockTxid ||
      (merged.lockInputs?.length ?? 0) !== (reread.lockInputs?.length ?? 0) ||
      (merged.refundTxs?.length ?? 0) > (reread.refundTxs?.length ?? 0) ||
      (merged.claimTxs?.length ?? 0) > (reread.claimTxs?.length ?? 0)
    ) {
      throw new Error('Swap parcel failed read-back verification after saving.');
    }
  }
  notifyWalletStateDirty();
  return merged;
}

/** Write a fact about a saved parcel down. Full storage keeps it in memory while Vase is open so nothing is forgotten. */
export function noteParcel(hashLockHex, facts, { storage = defaultStorage() } = {}) {
  const parcel = findParcel({ hashLockHex }, { storage });
  if (!parcel) return null;
  const hash = parcel.hashLockHex.toLowerCase();
  const next = mergeParcelPair(parcel, { ...parcel, ...facts, hashLockHex: hash });
  try {
    return saveParcel(next, { storage, verifyReadBack: false });
  } catch (err) {
    console.error('[vase] could not save the progress of a swap:', err);
    if (storage && typeof storage === 'object') {
      unsavedParcels.set(storage, new Map(unsavedParcels.get(storage)).set(hash, next));
    }
    notifyWalletStateDirty();
    return next;
  }
}

/** Remove a parcel from storage (only when deeply settled or expired after 1 year). */
export function removeParcel(hashLockHex, { storage = defaultStorage() } = {}) {
  const hash = typeof hashLockHex === 'string' ? hashLockHex.trim().toLowerCase() : '';
  if (!HEX_32_RE.test(hash) || !storage) return false;
  const entries = readRawMap(storage, SWAP_LEDGER_STORAGE_KEY);
  if (!Object.hasOwn(entries, hash)) return false;
  delete entries[hash];
  writeRawMap(storage, SWAP_LEDGER_STORAGE_KEY, entries);
  notifyWalletStateDirty();
  return true;
}

/** What full or missing storage could not take, until Vase is closed. */
const unsavedFeeSteps = new Map();

/**
 * Which fee step of a claim or refund waits, and since when: `{ txid, stepIndex, sentAtHeight, sentAtMs }` by ladder.
 * On this device and not in memory, so that a reload does not start the count of blocks again, and one entry at a time,
 * so that the checks of two swaps at once keep each other's.
 */
export function feeSteps({ storage = defaultStorage() } = {}) {
  const change = (key, step) => {
    unsavedFeeSteps.delete(key);
    try {
      const map = readRawMap(storage, FEE_STEPS_STORAGE_KEY);
      if (step) map[key] = step;
      else delete map[key];
      writeRawMap(storage, FEE_STEPS_STORAGE_KEY, map);
    } catch {
      if (step) unsavedFeeSteps.set(key, step);
    }
  };
  return {
    get: (key) => unsavedFeeSteps.get(key) ?? readRawMap(storage, FEE_STEPS_STORAGE_KEY)[key],
    set: change,
    delete: (key) => change(key, null),
    keys: () => [...Object.keys(readRawMap(storage, FEE_STEPS_STORAGE_KEY)), ...unsavedFeeSteps.keys()],
    /** The transactions that wait, each of which the next fee step replaces. */
    waitingTxids: () => [...Object.values(readRawMap(storage, FEE_STEPS_STORAGE_KEY)), ...unsavedFeeSteps.values()].map((step) => step?.txid).filter(Boolean),
  };
}

// ---------------------------------------------------------------------------
// 4. Pre-signing fixed-fee-step REFUND and CLAIM ladders
// ---------------------------------------------------------------------------

/** Compute the normal Lotus HTLC spend fee and fixed [10x, 100x] steps for a coin. */
export function computeLotusFixedSteps({ status, compiled, methodName, refundTimeUnix, amountAtoms, savedFees = null }) {
  const dust = BigInt(status.dustLimitAtoms);
  const value = BigInt(amountAtoms);
  if (Array.isArray(savedFees) && savedFees.length > 0) {
    const steps = savedFees
      .map((f) => BigInt(f))
      .filter((fee) => fee > 0n && value - fee >= dust)
      .map((feeAtoms) => ({ feeAtoms }));
    const first = steps[0]?.feeAtoms ?? 0n;
    const last = steps.at(-1)?.feeAtoms ?? 0n;
    return {
      steps,
      dustAtoms: dust,
      never: steps.length === 0,
      belowMinRelay: false,
      normalFeeAtoms: first,
      maxFeeAtoms: last,
      normalPayoutAtoms: value > first ? value - first : 0n,
      minPayoutAtoms: value > last ? value - last : 0n,
    };
  }
  const base = lotusMoveCost({ status, compiled, methodName, refundTimeUnix, amountAtoms: value });
  return computeFixedLotusFeeSteps({
    coinValueAtoms: value,
    normalFeeAtoms: base.leastFeeAtoms ?? base.feeAtoms,
    dustLimitAtoms: dust,
  });
}

/**
 * Sign all fixed-fee-step REFUND transactions for a lock (SIGHASH_ALL / Lotus FULL,
 * locktime = `refundTimeUnix`, paying `destinationAddress` / `destinationRoot`).
 */
export function signRefundLadder({
  chain,
  network = 'mainnet',
  lockTxid,
  lockVout = 0,
  amountAtoms,
  refundTimeUnix,
  htlcScript,
  compiled,
  status,
  secretKey,
  destinationAddress,
  destinationRoot,
  tokenPrefix,
  savedLotusFees = null,
}) {
  const value = BigInt(amountAtoms);
  if (chain === 'lotus') {
    const planInfo = computeLotusFixedSteps({
      status,
      compiled,
      methodName: 'refund',
      refundTimeUnix,
      amountAtoms: value,
      savedFees: savedLotusFees,
    });
    const txs = [];
    for (const step of planInfo.steps) {
      const signed = buildAndSignLotusHtlcSpendTx({
        artifact: compiled.artifact,
        coin: { flags: 0, value, branches: [compiled.root], paths: [[0]] },
        prevTxid: lockTxid,
        prevIndex: lockVout,
        methodName: 'refund',
        refundTimeUnix,
        secretKey,
        destinationRoot,
        chainId: status.binding.chainId,
        exactFeeAtoms: step.feeAtoms,
        feeParameters: {
          relayAtomsPerKcu: BigInt(status.feeRate.floorAtomsPerKcu ?? 1n),
          floorAtomsPerKcu: BigInt(status.feeRate.floorAtomsPerKcu ?? 1n),
          dustLimitAtoms: BigInt(status.dustLimitAtoms),
        },
      });
      txs.push({
        txid: signed.txid,
        rawTxHex: signed.rawTxHex,
        feeAtoms: step.feeAtoms.toString(),
        outputValueAtoms: (value - step.feeAtoms).toString(),
        lockTxid,
      });
    }
    return { txs, feeInfo: planInfo, lotusFees: txs.map((t) => t.feeAtoms) };
  }

  const feeInfo = computeFixedForeignFeeSteps({ chain, txKind: 'refund', coinValueSats: value });
  const txs = [];
  for (const step of feeInfo.steps) {
    const signed = buildAndSignHtlcRefundTx({
      chain,
      network,
      utxo: { txid: lockTxid, vout: lockVout, valueSats: value, ...(tokenPrefix ? { tokenPrefix } : {}) },
      htlcScript,
      refundTimeUnix,
      senderSecretKey: secretKey,
      destinationAddress,
      feeSats: step.feeAtoms,
    });
    txs.push({
      txid: signed.txid,
      rawTxHex: signed.rawTxHex,
      feeAtoms: step.feeAtoms.toString(),
      feeRate: step.feeRate.toString(),
      outputValueAtoms: signed.outputValueSats,
      lockTxid,
    });
  }
  return { txs, feeInfo, lotusFees: null };
}

/**
 * Sign all fixed-fee-step CLAIM transactions for their lock (SIGHASH_ALL / Lotus FULL,
 * locktime = 0, with 32-byte `preimageHex`, paying `destinationAddress` / `destinationRoot`).
 */
export function signClaimLadder({
  chain,
  network = 'mainnet',
  utxo,
  htlcScript,
  compiled,
  status,
  preimageHex,
  secretKey,
  destinationAddress,
  destinationRoot,
  savedLotusFees = null,
}) {
  const value = BigInt(utxo.valueAtoms ?? utxo.valueSats ?? utxo.value);
  if (chain === 'lotus') {
    const planInfo = computeLotusFixedSteps({
      status,
      compiled,
      methodName: 'claim',
      refundTimeUnix: 0,
      amountAtoms: value,
      savedFees: savedLotusFees,
    });
    const txs = [];
    for (const step of planInfo.steps) {
      const signed = buildAndSignLotusHtlcSpendTx({
        artifact: compiled.artifact,
        coin: utxo.coin ?? { flags: 0, value, branches: [compiled.root], paths: [[0]] },
        prevTxid: utxo.txid,
        prevIndex: utxo.vout,
        methodName: 'claim',
        preimageHex,
        secretKey,
        destinationRoot,
        chainId: status.binding.chainId,
        exactFeeAtoms: step.feeAtoms,
        feeParameters: {
          relayAtomsPerKcu: BigInt(status.feeRate.floorAtomsPerKcu ?? 1n),
          floorAtomsPerKcu: BigInt(status.feeRate.floorAtomsPerKcu ?? 1n),
          dustLimitAtoms: BigInt(status.dustLimitAtoms),
        },
      });
      txs.push({
        txid: signed.txid,
        rawTxHex: signed.rawTxHex,
        feeAtoms: step.feeAtoms.toString(),
        outputValueAtoms: (value - step.feeAtoms).toString(),
        lockTxid: utxo.txid,
        lockVout: utxo.vout ?? 0,
      });
    }
    return { txs, feeInfo: planInfo, lotusFees: txs.map((t) => t.feeAtoms) };
  }

  const feeInfo = computeFixedForeignFeeSteps({ chain, txKind: 'claim', coinValueSats: value });
  const txs = [];
  for (const step of feeInfo.steps) {
    const signed = buildAndSignHtlcClaimTx({
      chain,
      network,
      utxo: {
        txid: utxo.txid,
        vout: utxo.vout,
        valueSats: value,
        ...(utxo.tokenPrefix ? { tokenPrefix: utxo.tokenPrefix } : {}),
      },
      htlcScript,
      preimageHex,
      recipientSecretKey: secretKey,
      destinationAddress,
      feeSats: step.feeAtoms,
    });
    txs.push({
      txid: signed.txid,
      rawTxHex: signed.rawTxHex,
      feeAtoms: step.feeAtoms.toString(),
      feeRate: step.feeRate.toString(),
      outputValueAtoms: signed.outputValueSats,
      lockTxid: utxo.txid,
      lockVout: utxo.vout ?? 0,
    });
  }
  return { txs, feeInfo, lotusFees: null };
}

/** The coins that the lock of a swap spends. Records of before the update have a map of `txid:vout` to the value. */
export function lockCoinsOf(lockInputs) {
  if (Array.isArray(lockInputs)) return lockInputs.filter((coin) => coin?.txid);
  return Object.entries(lockInputs ?? {})
    .map(([id, valueAtoms]) => ({ txid: id.split(':')[0], vout: Number(id.split(':')[1]), valueAtoms: String(valueAtoms) }))
    .filter(({ txid }) => HEX_32_RE.test(txid));
}

/**
 * The refund time of a lock is over, and the lock is in no block and no mempool. Whoever kept a copy of it could still
 * mine it, after they took their own coins back, and the XPI wallet would reserve its coins for ever. So one of `coins`,
 * which the lock spends, goes back to the user, and no block can take the lock any more: the largest one that a node
 * takes, because a small one cannot pay a fee. It costs no more than half of the lock. `waitingTxid`: what spends the coin in the mempool. Another payment of the user stays as it is.
 * Returns the txid that a node has, or null.
 */
export async function takeBackLostLock({ key, chain, network, lockTxid, coins, amountAtoms, waitingTxid = null, secretKey, address, getWallet, sender, tipHeight, stepUpBlocks }) {
  if (chain === 'lotus') {
    if (waitingTxid) return null; // the wallet sends its own payments again by itself
    const wallet = await getWallet();
    return (await wallet?.takeBackSwapLock?.(lockTxid, coins, BigInt(amountAtoms))) ?? null;
  }
  const { steps } = computeFixedForeignFeeSteps({ chain, txKind: 'refund', coinValueSats: amountAtoms });
  const htlcContract = p2pkhContractOf({ chain, network, address });
  for (const coin of [...coins].sort((a, b) => Number(BigInt(b.valueAtoms) - BigInt(a.valueAtoms)))) {
    const value = BigInt(coin.valueAtoms);
    const txs = steps
      .filter(({ feeAtoms }) => value - feeAtoms >= FOREIGN_TX_SPECS[chain].dustSats)
      .map(({ feeAtoms }) => buildAndSignHtlcLockTx({
        chain, network, utxos: [{ ...coin, valueSats: value }], htlcContract, amountSats: value - feeAtoms, senderSecretKey: secretKey, feeSats: feeAtoms,
      }));
    if (waitingTxid && !txs.some(({ txid }) => txid === waitingTxid)) return null;
    const { acceptedTxid } = await sender.offerLadder({ key, chain, txs, tipHeight, stepUpBlocks });
    if (acceptedTxid) return acceptedTxid;
  }
  return null;
}
