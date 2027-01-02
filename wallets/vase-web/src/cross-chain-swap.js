// Cross-chain UTXO swap key derivation and storage helpers.
//
// Swaps (v2 parcels) live in `swap-parcel.js`: one hash H = one swap = one
// lock, secrets generated randomly on this device from an unused list, and
// fixed-fee transactions pre-signed at lock time.
//
// Deterministic `deriveForeignSwapKey` derives the wallet's own payout and
// lock keys from the 32-byte Lotus seed (keeping `lotus_getMultiChainAccounts`
// addresses unchanged). Pre-update records from released Vase (2.8.11 and
// older) stay stored untouched, are never synced or merged, and show one plain
// notice in `open-swaps.js`.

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
  listParcels,
  mergeParcelPair,
  readAllSwapEntries,
  stripSecretFields,
  writeSwapEntries,
} from './swap-parcel.js';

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
  if (typeof swapId !== 'string' || !SWAP_ID_RE.test(swapId)) {
    throw new TypeError('swapId must be 1-128 characters of [A-Za-z0-9_-].');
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

/** Whether a stored v2 parcel still has open coins to watch. Pre-update records are not finished by Vase. */
export function isSwapOpen(swap) {
  return isV2Parcel(swap) && !swap.settledAtMs;
}

/** Return the stored v2 parcel (or read-only stored pre-update record) for `idOrHash`, or null if unknown. */
export function getSwapRecord(idOrHash, { storage = defaultStorage() } = {}) {
  if (typeof idOrHash !== 'string' || !idOrHash) return null;
  const parcel = findParcel({ hashLockHex: idOrHash, swapId: idOrHash }, { storage });
  if (parcel) return parcel;
  const entries = readAllSwapEntries({ storage });
  if (Object.hasOwn(entries, idOrHash)) return stripSecretFields(entries[idOrHash]);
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
  return listParcels({ storage }).filter((s) => !s.settledAtMs);
}

export function removePendingSwap(idOrHash, { storage = defaultStorage() } = {}) {
  if (!storage || typeof idOrHash !== 'string') return false;
  const entries = readAllSwapEntries({ storage });
  let keyToRemove = Object.hasOwn(entries, idOrHash) && isV2Parcel(entries[idOrHash]) ? idOrHash : null;
  if (!keyToRemove) {
    for (const [k, rec] of Object.entries(entries)) {
      if (isV2Parcel(rec) && (rec.swapId === idOrHash || rec.hashLockHex === idOrHash.toLowerCase())) {
        keyToRemove = k;
        break;
      }
    }
  }
  if (!keyToRemove) return false;
  delete entries[keyToRemove];
  writeSwapEntries(storage, entries);
  return true;
}

/**
 * Merge v2 swap parcels restored from encrypted cloud state (`StateCiphertext`)
 * or device pairing. Joins all locks and claims of both copies without letting
 * "not claimed" or "finished" of one copy win over an open lock or waiting claim
 * in the other. Pre-update records are ignored and local ones are left untouched.
 */
export function mergeSwapRecords(records, { storage = defaultStorage() } = {}) {
  if (!Array.isArray(records) || records.length === 0 || !storage) return 0;
  const entries = readAllSwapEntries({ storage });
  let imported = 0;

  for (const raw of records) {
    if (!isV2Parcel(raw)) continue;
    const hash = raw.hashLockHex.toLowerCase();
    const local = isV2Parcel(entries[hash]) ? entries[hash] : null;
    const normalizedIncoming = { ...raw, hashLockHex: hash, v: 2, role: 'initiator' };
    const next = local
      ? mergeParcelPair(local, normalizedIncoming)
      : mergeParcelPair(normalizedIncoming, normalizedIncoming);
    if (local && JSON.stringify(local) === JSON.stringify(next)) continue;
    entries[hash] = next;
    imported += 1;
  }

  if (imported > 0) {
    writeSwapEntries(storage, entries);
  }
  return imported;
}
