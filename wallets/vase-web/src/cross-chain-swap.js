// Headless UTXO cross-chain swap helper.
//
// Runs behind the scenes for XPI <-> BCH/BTC/XEC/DOGE HTLC swaps. It adds no
// multichain balances or tabs to Vase. Every secret and key is derived from the
// 32-byte Lotus wallet seed, domain-separated per (chain, swapId), so an
// in-flight swap can be rebuilt from the Lotus Recovery Code alone. The ledger
// only stores non-secret swap metadata (secrets are re-derived on demand).

import { hmac } from '@noble/hashes/hmac';
import { ripemd160 } from '@noble/hashes/ripemd160';
import { sha256 } from '@noble/hashes/sha256';
import {
  BCH_MAINNET,
  BTC_MAINNET,
  DOGE_MAINNET,
  XEC_MAINNET,
  XPI_MAINNET,
  encodeAddress,
  privateKeyFromSecretBytes,
  publicFromPrivate,
} from '@givelotus/nakamoto';
import { notifyWalletStateDirty } from './state-sync-bus.js';

export const SWAP_MIN_TIMELOCK_MARGIN_SECONDS = 14_400;
export const SWAP_LEDGER_STORAGE_KEY = 'vase.crossChainSwaps.v1';
export const SWAP_STATES = Object.freeze([
  'created',
  'initiator_locked',
  'responder_locked',
  'claimed',
  'refunded',
  'failed',
]);

export const SWAP_CHAINS = Object.freeze({
  lotus: Object.freeze({ descriptor: XPI_MAINNET, encoding: null }),
  bitcoincash: Object.freeze({ descriptor: BCH_MAINNET, encoding: 'cashaddr' }),
  bitcoin: Object.freeze({ descriptor: BTC_MAINNET, encoding: 'base58check' }),
  ecash: Object.freeze({ descriptor: XEC_MAINNET, encoding: 'cashaddr' }),
  dogecoin: Object.freeze({ descriptor: DOGE_MAINNET, encoding: 'base58check' }),
});

const enc = new TextEncoder();
const SWAP_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
// secp256k1 group order
const CURVE_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

function assertSeed(seed) {
  if (!(seed instanceof Uint8Array) || seed.byteLength !== 32) {
    throw new TypeError('Swap derivation requires the 32-byte Lotus wallet seed.');
  }
}

function assertSwapId(swapId) {
  if (typeof swapId !== 'string' || !SWAP_ID_RE.test(swapId)) {
    throw new TypeError('swapId must be 1-128 characters of [A-Za-z0-9_.:-].');
  }
}

function assertChain(chain) {
  if (typeof chain !== 'string' || !Object.hasOwn(SWAP_CHAINS, chain)) {
    throw new TypeError(`Unsupported swap chain: ${String(chain)}`);
  }
}

function derive(seed, label) {
  return hmac(sha256, seed, enc.encode(`lotus/vase/cross-chain-swap/v1/${label}`));
}

/** SHA-256 hash-lock secret for a swap; the same (seed, swapId) always yields the same secret. */
export function deriveSwapSecret(seed, swapId) {
  assertSeed(seed);
  assertSwapId(swapId);
  const preimage = derive(seed, `secret/${swapId}`);
  return { preimageHex: toHex(preimage), hashLockHex: toHex(sha256(preimage)) };
}

/**
 * Deterministic foreign-chain HTLC key for (chain, swapId). Returns the secret
 * key bytes for claim/refund signing, the compressed pubkey, its hash160 and,
 * where the chain has a P2PKH form, the refund/claim address.
 */
export function deriveForeignSwapKey(seed, chain, swapId) {
  assertSeed(seed);
  assertChain(chain);
  assertSwapId(swapId);
  let secretBytes;
  for (let counter = 0; counter < 256; counter += 1) {
    const candidate = derive(seed, `key/${chain}/${swapId}/${counter}`);
    let scalar = 0n;
    for (const b of candidate) scalar = (scalar << 8n) | BigInt(b);
    if (scalar > 0n && scalar < CURVE_N) {
      secretBytes = candidate;
      break;
    }
  }
  if (!secretBytes) throw new Error('Swap key derivation failed.');
  const key = privateKeyFromSecretBytes(secretBytes, true);
  if (!key.ok) throw new Error('Swap key derivation failed.');
  const pub = publicFromPrivate(key.value);
  if (!pub.ok) throw new Error('Swap key derivation failed.');
  const publicKey = new Uint8Array(pub.value.compressed);
  const pubkeyHash = ripemd160(sha256(publicKey));
  const { descriptor, encoding } = SWAP_CHAINS[chain];
  let address = null;
  if (encoding) {
    const encoded = encodeAddress({ kind: 'p2pkh', hash: pubkeyHash }, descriptor, encoding);
    if (encoded.ok) address = encoded.value;
  }
  return {
    chain,
    swapId,
    secretKey: secretBytes,
    publicKey,
    publicKeyHex: toHex(publicKey),
    pubkeyHashHex: toHex(pubkeyHash),
    address,
  };
}

/** Refund timelocks must leave the initiator (T_A) at least 4h after the responder (T_B). */
export function assertSafeSwapTimelocks(initiatorRefundUnix, responderRefundUnix) {
  if (!Number.isSafeInteger(initiatorRefundUnix) || !Number.isSafeInteger(responderRefundUnix)) {
    throw new TypeError('Swap timelocks must be integer unix timestamps.');
  }
  if (initiatorRefundUnix < responderRefundUnix + SWAP_MIN_TIMELOCK_MARGIN_SECONDS) {
    throw new RangeError(
      `Unsafe swap timelocks: initiator refund must be at least ${SWAP_MIN_TIMELOCK_MARGIN_SECONDS}s after responder refund.`,
    );
  }
  return true;
}

// ---------------------------------------------------------------------------
// Persistent ledger
// ---------------------------------------------------------------------------

function defaultStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function readLedger(storage) {
  if (!storage) return {};
  try {
    const parsed = JSON.parse(storage.getItem(SWAP_LEDGER_STORAGE_KEY) ?? '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeLedger(storage, ledger) {
  storage?.setItem(SWAP_LEDGER_STORAGE_KEY, JSON.stringify(ledger));
  notifyWalletStateDirty();
}

const FORBIDDEN_SWAP_KEYS = new Set([
  'preimage',
  'preimageHex',
  'secret',
  'secretKey',
  'privateKey',
  '__proto__',
  'constructor',
  'prototype',
]);

function stripSecretSwapFields(swap) {
  const clean = {};
  for (const [k, v] of Object.entries(swap)) {
    if (FORBIDDEN_SWAP_KEYS.has(k) || v === undefined) continue;
    clean[k] = v;
  }
  return clean;
}

/** Persist a pending swap (non-secret metadata only) and mark wallet state dirty for cloud sync. */
export function savePendingSwap(swap, { storage = defaultStorage(), now = Date.now } = {}) {
  if (!swap || typeof swap !== 'object') throw new TypeError('swap record required');
  assertSwapId(swap.swapId);
  assertChain(swap.foreignChain);
  if (Number.isSafeInteger(swap.initiatorRefundUnix) && Number.isSafeInteger(swap.responderRefundUnix)) {
    assertSafeSwapTimelocks(swap.initiatorRefundUnix, swap.responderRefundUnix);
  }
  const state = swap.state ?? 'created';
  if (!SWAP_STATES.includes(state)) throw new TypeError(`Unknown swap state: ${state}`);
  const ledger = readLedger(storage);
  const existing = ledger[swap.swapId];
  const record = {
    ...stripSecretSwapFields(swap),
    state,
    createdAtMs: existing?.createdAtMs ?? now(),
    updatedAtMs: now(),
  };
  ledger[swap.swapId] = record;
  writeLedger(storage, ledger);
  return { ...record };
}

export function listAllSwaps({ storage = defaultStorage() } = {}) {
  return Object.values(readLedger(storage))
    .filter((s) => s && typeof s === 'object' && typeof s.swapId === 'string')
    .sort((a, b) => (a.createdAtMs ?? 0) - (b.createdAtMs ?? 0));
}

export function listPendingSwaps({ storage = defaultStorage() } = {}) {
  return listAllSwaps({ storage })
    .filter((s) => s.state !== 'claimed' && s.state !== 'refunded' && s.state !== 'failed');
}

export function updateSwapState(swapId, state, patch = {}, { storage = defaultStorage(), now = Date.now } = {}) {
  if (!SWAP_STATES.includes(state)) throw new TypeError(`Unknown swap state: ${state}`);
  const ledger = readLedger(storage);
  const existing = ledger[swapId];
  if (!existing) return null;
  const record = { ...existing, ...stripSecretSwapFields(patch), swapId, state, updatedAtMs: now() };
  ledger[swapId] = record;
  writeLedger(storage, ledger);
  return { ...record };
}

export function removePendingSwap(swapId, { storage = defaultStorage() } = {}) {
  const ledger = readLedger(storage);
  if (!Object.hasOwn(ledger, swapId)) return false;
  delete ledger[swapId];
  writeLedger(storage, ledger);
  return true;
}

/**
 * Merge swap records restored from encrypted cloud state (`StateCiphertext`) or
 * device pairing without overwriting newer local updates unless `replaceWallet`
 * is true. Strips any secret fields defensively.
 */
export function mergeSwapRecords(records, { storage = defaultStorage(), replaceWallet = false } = {}) {
  if (!Array.isArray(records) || records.length === 0) return 0;
  const ledger = readLedger(storage);
  let imported = 0;
  for (const raw of records) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    if (typeof raw.swapId !== 'string' || !SWAP_ID_RE.test(raw.swapId)) continue;
    if (typeof raw.foreignChain !== 'string' || !Object.hasOwn(SWAP_CHAINS, raw.foreignChain)) continue;
    const state = typeof raw.state === 'string' && SWAP_STATES.includes(raw.state) ? raw.state : 'created';
    const incomingUpdated =
      typeof raw.updatedAtMs === 'number' && Number.isFinite(raw.updatedAtMs)
        ? Math.trunc(raw.updatedAtMs)
        : 0;
    const incomingCreated =
      typeof raw.createdAtMs === 'number' && Number.isFinite(raw.createdAtMs)
        ? Math.trunc(raw.createdAtMs)
        : incomingUpdated;
    const local = ledger[raw.swapId];
    const localUpdated =
      typeof local?.updatedAtMs === 'number' && Number.isFinite(local.updatedAtMs)
        ? Math.trunc(local.updatedAtMs)
        : 0;
    if (!replaceWallet && local && localUpdated > 0 && incomingUpdated > 0 && incomingUpdated < localUpdated) {
      continue;
    }
    ledger[raw.swapId] = {
      ...stripSecretSwapFields(raw),
      swapId: raw.swapId,
      foreignChain: raw.foreignChain,
      state,
      createdAtMs: local?.createdAtMs ?? (incomingCreated || Date.now()),
      updatedAtMs: Math.max(localUpdated, incomingUpdated) || Date.now(),
    };
    imported += 1;
  }
  if (imported > 0) {
    writeLedger(storage, ledger);
  }
  return imported;
}
