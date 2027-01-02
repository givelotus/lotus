// Cross-chain UTXO swap key derivation and storage helpers.
//
// New swaps (v2 parcels) live in `swap-parcel.js`: one hash H = one swap = one
// lock, secrets generated randomly on this device from an unused list, and
// fixed-fee transactions pre-signed at lock time.
//
// Deterministic `deriveForeignSwapKey` derives the wallet's own payout and
// lock keys from the 32-byte Lotus seed (keeping `lotus_getMultiChainAccounts`
// addresses unchanged). `deriveSwapSecret` is retained ONLY for finishing
// pre-update legacy swap records in `swap-legacy.js`.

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
import {
  SWAP_LEDGER_STORAGE_KEY,
  findParcel,
  isV2Parcel,
  mergeParcelPair,
  readAllSwapEntries,
  stripSecretFields,
} from './swap-parcel.js';
import { notifyWalletStateDirty } from './state-sync-bus.js';

export { SWAP_LEDGER_STORAGE_KEY };
export const SWAP_MIN_TIMELOCK_MARGIN_SECONDS = MIN_SWAP_TIMELOCK_MARGIN_SECONDS;

/** Dogecoin Core regtest (`CRegTestParams` in chainparams.cpp) uses P2PKH version 111 (`0x6f`), NOT testnet's 113 (`0x71`). */
export const DOGE_REGTEST = Object.freeze({
  ...DOGE_TESTNET,
  network: 'regtest',
  pubkeyHashVersion: 111,
  scriptHashVersion: 196,
  wifVersion: 239,
});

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
    descriptors: Object.freeze({ mainnet: DOGE_MAINNET, testnet: DOGE_TESTNET, regtest: DOGE_REGTEST }),
    encoding: 'base58check',
  }),
});

const enc = new TextEncoder();
export const SWAP_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
/** Pre-update Vase <= 2.8 allowed `.` and `:` in swapId. */
const KNOWN_SWAP_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
const CURVE_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

function defaultStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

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

/**
 * Legacy deterministic SHA-256 secret derivation. Retained ONLY for finishing
 * pre-update legacy swap records; new swaps draw random one-time secrets from
 * the device-local unused list in `swap-parcel.js`.
 */
export function deriveSwapSecret(seed, swapId) {
  assertSeed(seed);
  assertSwapId(swapId);
  const preimage = derive(seed, `secret/${swapId}`);
  return { preimageHex: toHex(preimage), hashLockHex: toHex(sha256(preimage)) };
}

/**
 * Deterministic foreign-chain key for `(chain, keyId, network)`.
 * Used for `lotus_getMultiChainAccounts` (`keyId = 'default-account'`) and
 * wallet-owned payout/lock addresses.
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

export function assertSafeSwapTimelocks(initiatorRefundUnix, responderRefundUnix, options = {}) {
  sdkAssertSafeSwapTimelocks(initiatorRefundUnix, responderRefundUnix, options);
  return true;
}

/** The states of a pre-update record that has, or had, a lock. */
const STATES_WITH_COINS = /_locked$|^(counterparty_)?claimed$|^refunded$/;
const hasCoins = (swap) => Boolean(swap && (swap.lockTxid || swap.lockId) && STATES_WITH_COINS.test(swap.state));

/** Whether a stored swap entry (v2 parcel or legacy record) still has open coins to watch. */
export function isSwapOpen(swap) {
  if (!swap || typeof swap !== 'object') return false;
  if (isV2Parcel(swap)) return !swap.settledAtMs;
  if (swap.legacySettledDeep === true) return false;
  if (swap.state === 'failed' || swap.state === 'created') return false;
  return Boolean(swap.lockTxid || swap.lockId || swap.lotusHtlcRoot || swap.htlcAddress || swap.redeemScriptHex || swap.counterparty);
}

/** Return the stored swap record or v2 parcel for `idOrHash`, or null if unknown. */
export function getSwapRecord(idOrHash, { storage = defaultStorage() } = {}) {
  if (typeof idOrHash !== 'string' || !idOrHash) return null;
  const entries = readAllSwapEntries({ storage });
  if (Object.hasOwn(entries, idOrHash)) return stripSecretFields(entries[idOrHash]);
  const parcel = findParcel({ hashLockHex: idOrHash, swapId: idOrHash }, { storage });
  if (parcel) return parcel;
  for (const rec of Object.values(entries)) {
    if (rec && typeof rec === 'object' && rec.swapId === idOrHash) return stripSecretFields(rec);
  }
  return null;
}

export function hasSwapRecord(idOrHash, { storage = defaultStorage() } = {}) {
  return getSwapRecord(idOrHash, { storage }) !== null;
}

export function listAllSwaps({ storage = defaultStorage() } = {}) {
  return Object.values(readAllSwapEntries({ storage }))
    .filter((s) => s && typeof s === 'object' && (isV2Parcel(s) || typeof s.swapId === 'string'))
    .map(stripSecretFields)
    .sort((a, b) => (a.createdAtMs ?? 0) - (b.createdAtMs ?? 0));
}

export function listPendingSwaps({ storage = defaultStorage() } = {}) {
  return listAllSwaps({ storage }).filter((s) => {
    if (isV2Parcel(s)) return !s.settledAtMs;
    if (s.legacySettledDeep === true) return false;
    return s.state !== 'claimed' && s.state !== 'refunded' && s.state !== 'failed';
  });
}

export function removePendingSwap(idOrHash, { storage = defaultStorage() } = {}) {
  if (!storage || typeof idOrHash !== 'string') return false;
  const entries = readAllSwapEntries({ storage });
  let keyToRemove = Object.hasOwn(entries, idOrHash) ? idOrHash : null;
  if (!keyToRemove) {
    for (const [k, rec] of Object.entries(entries)) {
      if (rec?.swapId === idOrHash || rec?.hashLockHex === idOrHash.toLowerCase()) {
        keyToRemove = k;
        break;
      }
    }
  }
  if (!keyToRemove) return false;
  delete entries[keyToRemove];
  const plain = {};
  for (const [k, v] of Object.entries(entries)) plain[k] = v;
  storage.setItem(SWAP_LEDGER_STORAGE_KEY, JSON.stringify(plain));
  notifyWalletStateDirty();
  return true;
}

/**
 * Legacy pre-update record writer kept ONLY for testing/migrating pre-update
 * records; new swaps exclusively use v2 parcels in `swap-parcel.js`.
 */
export function savePendingSwap(record, { storage = defaultStorage() } = {}) {
  if (!record || typeof record !== 'object' || typeof record.swapId !== 'string') {
    throw new TypeError('Legacy swap record requires swapId.');
  }
  assertSwapId(record.swapId);
  if (record.initiatorRefundUnix !== undefined && record.responderRefundUnix !== undefined) {
    assertSafeSwapTimelocks(record.initiatorRefundUnix, record.responderRefundUnix);
  }
  const clean = stripSecretFields(record);
  const nowMs = Date.now();
  const entries = readAllSwapEntries({ storage });
  const existing = entries[clean.swapId];
  // Never overwrite an already-locked legacy record with a record that has no lock.
  if (existing && (existing.lockTxid || existing.lockId) && !clean.lockTxid && !clean.lockId) {
    return stripSecretFields(existing);
  }
  const next = {
    ...(existing ?? {}),
    ...clean,
    createdAtMs: existing?.createdAtMs ?? (Number(clean.createdAtMs) || nowMs),
    updatedAtMs: nowMs,
  };
  if (storage) {
    entries[clean.swapId] = next;
    const plain = {};
    for (const [k, v] of Object.entries(entries)) plain[k] = v;
    storage.setItem(SWAP_LEDGER_STORAGE_KEY, JSON.stringify(plain));
    notifyWalletStateDirty();
  }
  return next;
}

/** Legacy pre-update record patcher kept ONLY for pre-update record tests. */
export function updateSwapState(swapId, state, patch = {}, { storage = defaultStorage() } = {}) {
  assertSwapId(swapId);
  const entries = readAllSwapEntries({ storage });
  const existing = entries[swapId];
  if (!existing || isV2Parcel(existing)) return null;
  const next = {
    ...existing,
    ...stripSecretFields(patch),
    state,
    updatedAtMs: Date.now(),
  };
  if (storage) {
    entries[swapId] = next;
    const plain = {};
    for (const [k, v] of Object.entries(entries)) plain[k] = v;
    storage.setItem(SWAP_LEDGER_STORAGE_KEY, JSON.stringify(plain));
    notifyWalletStateDirty();
  }
  return next;
}

/**
 * Merge swap parcels / legacy records restored from encrypted cloud state
 * (`StateCiphertext`) or device pairing. Two copies of a v2 parcel are joined
 * field by field; facts are written once and never erased. Secret fields are
 * stripped defensively.
 */
export function mergeSwapRecords(records, { storage = defaultStorage() } = {}) {
  if (!Array.isArray(records) || records.length === 0 || !storage) return 0;
  const entries = readAllSwapEntries({ storage });
  let imported = 0;

  for (const raw of records) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    // First check if this exact parcel already exists and is unchanged.
    if (isV2Parcel(raw)) {
      const hash = raw.hashLockHex.toLowerCase();
      const local = isV2Parcel(entries[hash]) ? entries[hash] : null;
      const next = local ? mergeParcelPair(local, { ...raw, hashLockHex: hash }) : stripSecretFields({ ...raw, hashLockHex: hash, v: 2, role: 'initiator' });
      if (local && JSON.stringify(local) === JSON.stringify(next)) continue;
      entries[hash] = next;
      imported += 1;
      continue;
    }
    // Pre-update legacy record merge (monotonic: never overwrite a locked swap with an older copy).
    if (typeof raw.swapId !== 'string' || !KNOWN_SWAP_ID_RE.test(raw.swapId)) continue;
    if (typeof raw.foreignChain !== 'string' || !Object.hasOwn(SWAP_CHAINS, raw.foreignChain)) continue;
    const local = entries[raw.swapId];
    if (isV2Parcel(local)) continue;
    const clean = stripSecretFields(raw);
    const localTs = Number(local?.updatedAtMs ?? 0);
    const incomingTs = Number(clean.updatedAtMs ?? 0);
    let next;
    if (local && incomingTs < localTs) {
      next = {
        ...clean,
        ...local,
        counterparty: local.counterparty ?? clean.counterparty,
        moreLocks: local.moreLocks || clean.moreLocks ? { ...(clean.moreLocks ?? {}), ...(local.moreLocks ?? {}) } : undefined,
      };
    } else {
      next = {
        ...(local ?? {}),
        ...clean,
        counterparty: clean.counterparty ?? local?.counterparty,
        lockTxid: clean.lockTxid ?? local?.lockTxid,
        // A copy from before the lock never makes Vase forget the lock, whatever clock it was made with.
        state: hasCoins(local) && !STATES_WITH_COINS.test(clean.state) ? local.state : clean.state,
        createdAtMs: local?.createdAtMs ?? (Number(clean.createdAtMs) || Date.now()),
        updatedAtMs: Math.max(localTs, incomingTs) || Date.now(),
      };
    }
    if (local && JSON.stringify(local) === JSON.stringify(next)) continue;
    entries[raw.swapId] = next;
    imported += 1;
  }

  if (imported > 0) {
    const plain = {};
    for (const [k, v] of Object.entries(entries)) plain[k] = v;
    storage.setItem(SWAP_LEDGER_STORAGE_KEY, JSON.stringify(plain));
    notifyWalletStateDirty();
  }
  return imported;
}
