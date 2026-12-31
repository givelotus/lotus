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
import { randomBytes } from '@noble/hashes/utils';
import {
  MIN_SWAP_TIMELOCK_MARGIN_SECONDS,
  assertSafeSwapTimelocks as sdkAssertSafeSwapTimelocks,
} from '@givelotus/browser-connect/wallet';
import {
  BCH_MAINNET,
  BCH_REGTEST,
  BCH_TESTNET,
  BTC_MAINNET,
  BTC_REGTEST,
  BTC_TESTNET,
  DOGE_MAINNET,
  DOGE_TESTNET,
  XEC_MAINNET,
  XEC_REGTEST,
  XEC_TESTNET,
  XPI_MAINNET,
  encodeAddress,
  privateKeyFromSecretBytes,
  publicFromPrivate,
} from '@givelotus/nakamoto';
import { notifyWalletStateDirty } from './state-sync-bus.js';
import { hasOwnLock, isOwnLockOpen, isSameLock, withLocksOf, withOpenClaims } from './swap-locks.js';

export const SWAP_MIN_TIMELOCK_MARGIN_SECONDS = MIN_SWAP_TIMELOCK_MARGIN_SECONDS;
export const SWAP_LEDGER_STORAGE_KEY = 'vase.crossChainSwaps.v1';
export const SWAP_STATES = Object.freeze([
  'created',
  'initiator_locked',
  'responder_locked',
  'counterparty_claimed',
  'claimed',
  'refunded',
  'failed',
]);

export const SWAP_CHAINS = Object.freeze({
  lotus: Object.freeze({
    descriptor: XPI_MAINNET,
    descriptors: Object.freeze({ mainnet: XPI_MAINNET, testnet: XPI_MAINNET, regtest: XPI_MAINNET }),
    encoding: null,
  }),
  bitcoincash: Object.freeze({
    descriptor: BCH_MAINNET,
    descriptors: Object.freeze({ mainnet: BCH_MAINNET, testnet: BCH_TESTNET, regtest: BCH_REGTEST }),
    encoding: 'cashaddr',
  }),
  bitcoin: Object.freeze({
    descriptor: BTC_MAINNET,
    descriptors: Object.freeze({ mainnet: BTC_MAINNET, testnet: BTC_TESTNET, regtest: BTC_REGTEST }),
    encoding: 'base58check',
  }),
  ecash: Object.freeze({
    descriptor: XEC_MAINNET,
    descriptors: Object.freeze({ mainnet: XEC_MAINNET, testnet: XEC_TESTNET, regtest: XEC_REGTEST }),
    encoding: 'cashaddr',
  }),
  dogecoin: Object.freeze({
    descriptor: DOGE_MAINNET,
    descriptors: Object.freeze({ mainnet: DOGE_MAINNET, testnet: DOGE_TESTNET, regtest: DOGE_TESTNET }),
    encoding: 'base58check',
  }),
});

const enc = new TextEncoder();
export const SWAP_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
/** Until Vase 2.8 a site could also pick an id with `.` or `:`. Its swaps still need their claim or refund. */
const KNOWN_SWAP_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
// secp256k1 group order
const CURVE_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

function assertSeed(seed) {
  if (!(seed instanceof Uint8Array) || seed.byteLength !== 32) {
    throw new TypeError('Swap derivation requires the 32-byte Lotus wallet seed.');
  }
}

export function assertSwapId(swapId) {
  if (typeof swapId !== 'string' || !KNOWN_SWAP_ID_RE.test(swapId)) {
    throw new TypeError('swapId must be 1-128 characters of [A-Za-z0-9_.:-].');
  }
}

function assertChain(chain) {
  if (typeof chain !== 'string' || !Object.hasOwn(SWAP_CHAINS, chain)) {
    throw new TypeError(`Unsupported swap chain: ${String(chain)}`);
  }
}

function normalizeNetwork(network = 'mainnet') {
  const net = typeof network === 'string' ? network.trim().toLowerCase() : 'mainnet';
  if (net === 'main' || net === 'mainnet') return 'mainnet';
  if (net === 'test' || net === 'testnet') return 'testnet';
  if (net === 'regtest') return 'regtest';
  throw new TypeError(`Unsupported swap network: ${String(network)}`);
}

function derive(seed, label) {
  return hmac(sha256, seed, enc.encode(`lotus/vase/cross-chain-swap/v1/${label}`));
}

/** Generate a fresh wallet-chosen random swap ID matching the SDK grammar. */
export function generateSwapId() {
  return `swap_${toHex(randomBytes(16))}`;
}

/** SHA-256 hash-lock secret for a swap; the same (seed, swapId) always yields the same secret. */
export function deriveSwapSecret(seed, swapId) {
  assertSeed(seed);
  assertSwapId(swapId);
  const preimage = derive(seed, `secret/${swapId}`);
  return { preimageHex: toHex(preimage), hashLockHex: toHex(sha256(preimage)) };
}

/**
 * Deterministic foreign-chain HTLC key for (chain, swapId, network). Returns the
 * secret key bytes for claim/refund signing, the compressed pubkey, its 32-byte
 * x-only pubkey (for Lotus BIP-340), its hash160 and, where the chain has a
 * P2PKH form, the refund/claim address encoded for `network`.
 */
export function deriveForeignSwapKey(seed, chain, swapId, network = 'mainnet') {
  assertSeed(seed);
  assertChain(chain);
  assertSwapId(swapId);
  const net = normalizeNetwork(network);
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
  const { descriptors, encoding } = SWAP_CHAINS[chain];
  const descriptor = descriptors[net];
  let address = null;
  if (encoding && descriptor) {
    const encoded = encodeAddress({ kind: 'p2pkh', hash: pubkeyHash }, descriptor, encoding);
    if (encoded.ok) address = encoded.value;
  }
  const publicKeyHex = toHex(publicKey);
  return {
    chain,
    network: net,
    swapId,
    secretKey: secretBytes,
    publicKey,
    publicKeyHex,
    xOnlyPubkeyHex: publicKeyHex.slice(2),
    pubkeyHashHex: toHex(pubkeyHash),
    address,
  };
}

/**
 * Refund timelocks must be Unix timestamps (>= 500_000_000) leaving the
 * initiator (T_A) at least 4h (or `options.minMarginSeconds`) after the
 * responder (T_B). Delegates directly to the SDK rule.
 */
export function assertSafeSwapTimelocks(initiatorRefundUnix, responderRefundUnix, options = {}) {
  sdkAssertSafeSwapTimelocks(initiatorRefundUnix, responderRefundUnix, options);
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

/** The lock script of Vase until 2.8: that of the SDK without its check of the size of the secret. */
const EARLIER_LOCK_RE = /^63a820[0-9a-f]{64}8821(0[23][0-9a-f]{64})ac67(?:5[1-9a-f]|60|0[1-5](?:[0-9a-f]{2}){1,5})b17521(0[23][0-9a-f]{64})ac68$/;

/** Vase until 2.8 saved the script of its lock, and not the keys in it. Without them no refund can be made. */
function withLockKeys(swap) {
  const keys = swap?.recipientPubkeyHex ? null : EARLIER_LOCK_RE.exec(swap?.redeemScriptHex);
  return keys ? { ...swap, lockChain: swap.foreignChain, recipientPubkeyHex: keys[1], senderPubkeyHex: keys[2] } : swap;
}

/** The swaps whose last update a full browser storage refused. Vase works with them for as long as it is open. */
const unsavedSwaps = new WeakMap();

function readLedger(storage) {
  if (!storage) return {};
  let ledger = {};
  try {
    const parsed = JSON.parse(storage.getItem(SWAP_LEDGER_STORAGE_KEY) ?? '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      ledger = Object.fromEntries(Object.entries(parsed).map(([swapId, swap]) => [swapId, withLockKeys(swap)]));
    }
  } catch {
    // nothing that can be read
  }
  for (const [swapId, unsaved] of unsavedSwaps.get(storage) ?? []) {
    const saved = ledger[swapId]; // another window can have saved it since
    ledger[swapId] = saved?.updatedAtMs > unsaved.updatedAtMs ? withLocksOf(saved, unsaved) : unsaved;
  }
  return ledger;
}

function writeLedger(storage, ledger) {
  storage?.setItem(SWAP_LEDGER_STORAGE_KEY, JSON.stringify(ledger));
  if (storage) unsavedSwaps.delete(storage);
  notifyWalletStateDirty();
}

/** `writeLedger`, for a swap that must go on when the browser storage is full: it is kept while Vase is open. */
function writeLedgerOrKeep(storage, ledger, swapId) {
  try {
    writeLedger(storage, ledger);
  } catch (err) {
    unsavedSwaps.set(storage, new Map(unsavedSwaps.get(storage)).set(swapId, ledger[swapId]));
    notifyWalletStateDirty();
    throw err;
  }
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

/** Allocate a fresh random swap ID guaranteed not to collide with any recorded swap. */
export function allocateSwapId({ storage = defaultStorage() } = {}) {
  const ledger = readLedger(storage);
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const candidate = generateSwapId();
    if (!Object.hasOwn(ledger, candidate)) {
      return candidate;
    }
  }
  throw new Error('Failed to allocate a unique swap ID.');
}

/** Return the stored ledger record for `swapId`, or `null` if unknown. */
export function getSwapRecord(swapId, { storage = defaultStorage() } = {}) {
  if (typeof swapId !== 'string' || !swapId) return null;
  const ledger = readLedger(storage);
  return Object.hasOwn(ledger, swapId) ? { ...ledger[swapId] } : null;
}

/** Whether `swapId` has already been recorded in the swap ledger (in any state). */
export function hasSwapRecord(swapId, { storage = defaultStorage() } = {}) {
  return getSwapRecord(swapId, { storage }) !== null;
}

/**
 * The id under which Vase knows the swap that a site asks about: `swapId`, or that of the swap with this hash or
 * lock. The site can have forgotten the id of the wallet, for example in another browser, and send its own.
 */
export function knownSwapId(swapId, { hashLockHex, lockId, role }, { storage = defaultStorage() } = {}) {
  if (hasSwapRecord(swapId, { storage })) return swapId;
  const txid = /^[0-9a-f]{64}/i.exec(lockId)?.[0].toLowerCase();
  const found = listAllSwaps({ storage }).filter((swap) =>
    (!role || (swap.role ?? role) === role) && ((hashLockHex && swap.hashLockHex === hashLockHex) || (txid && swap.lockTxid === txid)));
  return (found.find(hasOwnLock) ?? found[0])?.swapId ?? swapId;
}

/** Persist a pending swap (non-secret metadata only) and mark wallet state dirty for cloud sync. */
export function savePendingSwap(swap, { storage = defaultStorage(), now = Date.now, keepUnsaved = false } = {}) {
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
  // A page can ask two things under one id. The claim or refund of a lock that Vase did not know is no
  // swap to watch: it never takes the place of one that has coins of the user in a lock.
  if (existing?.lockTxid && !swap.lockTxid) return { ...existing };
  const record = {
    ...stripSecretSwapFields(swap),
    state,
    createdAtMs: existing?.createdAtMs ?? now(),
    updatedAtMs: now(),
  };
  ledger[swap.swapId] = record;
  if (keepUnsaved) writeLedgerOrKeep(storage, ledger, swap.swapId);
  else writeLedger(storage, ledger);
  return { ...record };
}

export function listAllSwaps({ storage = defaultStorage() } = {}) {
  return Object.values(readLedger(storage))
    .filter((s) => s && typeof s === 'object' && typeof s.swapId === 'string')
    .sort((a, b) => (a.createdAtMs ?? 0) - (b.createdAtMs ?? 0));
}

export function listPendingSwaps({ storage = defaultStorage() } = {}) {
  return listAllSwaps({ storage })
    .filter((s) => isOwnLockOpen(s) || (s.state !== 'claimed' && s.state !== 'refunded' && s.state !== 'failed'));
}

export function updateSwapState(swapId, state, patch = {}, { storage = defaultStorage(), now = Date.now } = {}) {
  if (!SWAP_STATES.includes(state)) throw new TypeError(`Unknown swap state: ${state}`);
  const ledger = readLedger(storage);
  const existing = ledger[swapId];
  if (!existing) return null;
  const record = withOpenClaims({ ...existing, ...stripSecretSwapFields(patch), swapId, state, updatedAtMs: now() });
  // We have the coins of the other side. That says nothing about our own lock: see `isOwnLockOpen`.
  if (record.state === 'claimed' && existing.state !== 'claimed') record.ownLockLeft = hasOwnLock(record) && !record.ourLockTaken;
  ledger[swapId] = record;
  writeLedgerOrKeep(storage, ledger, swapId);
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
 * device pairing. A copy never overwrites a newer local update, whichever wallet
 * was just opened: a copy from before a lock would make Vase forget the lock. The locks of
 * the other side are never forgotten, whichever copy is newer: each device can know another one.
 * Strips any secret fields defensively.
 */
export function mergeSwapRecords(records, { storage = defaultStorage() } = {}) {
  if (!Array.isArray(records) || records.length === 0) return 0;
  const ledger = readLedger(storage);
  let imported = 0;
  for (const raw of records) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    if (typeof raw.swapId !== 'string' || !KNOWN_SWAP_ID_RE.test(raw.swapId)) continue;
    if (typeof raw.foreignChain !== 'string' || !Object.hasOwn(SWAP_CHAINS, raw.foreignChain)) continue;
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
    if (local && incomingUpdated < localUpdated) {
      // Only the older copy can know the lock of the user, when this device lost it and claimed with the site.
      const knowsMore = !hasOwnLock(local) && hasOwnLock(raw) && local.hashLockHex === raw.hashLockHex;
      const known = knowsMore
        ? { ...withLockKeys(stripSecretSwapFields(raw)), ...local, state: local.state === 'created' && SWAP_STATES.includes(raw.state) ? raw.state : local.state }
        : local;
      const merged = withLocksOf(known, raw);
      if (merged === local) continue;
      ledger[raw.swapId] = merged;
      imported += 1;
      continue;
    }
    const known = typeof raw.state === 'string' && SWAP_STATES.includes(raw.state) ? raw.state : 'created';
    // The clock of another device can be ahead: a swap with a lock never goes back to `created`.
    const state = known === 'created' && local ? local.state : known;
    const isOtherLock = Boolean(local?.counterparty && raw.counterparty) && !isSameLock(local.counterparty, raw.counterparty);
    const record = {
      // What a copy does not know (an older Vase left out the other side's lock) is never erased.
      ...local,
      // The progress of the claim belongs to the lock: `withLocksOf` keeps both together.
      ...(isOtherLock ? { claimTxid: null, pendingClaimTxid: null, counterpartyRefundTxid: null } : {}),
      ...stripSecretSwapFields(raw),
      swapId: raw.swapId,
      foreignChain: raw.foreignChain,
      state,
      createdAtMs: local?.createdAtMs ?? (incomingCreated || Date.now()),
      updatedAtMs: Math.max(localUpdated, incomingUpdated) || Date.now(),
    };
    // A copy that does not know every lock can say `claimed` too early.
    ledger[raw.swapId] = withOpenClaims(local ? withLocksOf(record, local) : record);
    imported += 1;
  }
  if (imported > 0) {
    writeLedger(storage, ledger);
  }
  return imported;
}
