// Chain-agnostic SLIP-0013 per-origin BIP-340 Schnorr authentication
// for browser-connect/1 (`wallet_authenticate` / `browser-connect-auth/1`).
// Uses only @noble/curves/secp256k1 and @noble/hashes (zero extra deps).

import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { sha512 } from '@noble/hashes/sha512';
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';

export const BROWSER_CONNECT_PROTOCOL = 'browser-connect/1';
export const BROWSER_CONNECT_AUTH_TAG = 'browser-connect-auth/1';
export const ALLOWED_AUTH_ACTIONS = Object.freeze(['login', 'signup', 'link']);

const HARDENED_OFFSET = 0x80000000;
const SECP256K1_N = secp256k1.CURVE.n;
const BITCOIN_SEED_KEY = utf8ToBytes('Bitcoin seed');
const MIN_NONCE_LENGTH = 16;

function bytesToBigInt(bytes) {
  let result = 0n;
  for (let i = 0; i < bytes.length; i += 1) {
    result = (result << 8n) | BigInt(bytes[i]);
  }
  return result;
}

function bigIntToBytes32(value) {
  const out = new Uint8Array(32);
  let v = value;
  for (let i = 31; i >= 0; i -= 1) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

function ser32BE(index) {
  const out = new Uint8Array(4);
  const view = new DataView(out.buffer);
  view.setUint32(0, index >>> 0, false);
  return out;
}

function ser32LE(index) {
  const out = new Uint8Array(4);
  const view = new DataView(out.buffer);
  view.setUint32(0, index >>> 0, true);
  return out;
}

export function normalizeAuthOrigin(origin) {
  if (typeof origin !== 'string' || origin.trim().length === 0) {
    throw new Error('Authentication origin is required.');
  }
  let url;
  try {
    url = new URL(origin.trim());
  } catch {
    throw new Error('Invalid authentication origin.');
  }
  const isLocalhost = url.protocol === 'http:'
    && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
  if (url.protocol !== 'https:' && !isLocalhost) {
    throw new Error('Authentication origin must use HTTPS (or localhost HTTP).');
  }
  return url.origin;
}

/**
 * SLIP-0013 hardened derivation path for a given origin and key index:
 *   m / 13' / a' / b' / c' / d'
 * where (a, b, c, d) are the first four 31-bit little-endian uint32 values
 * of SHA256(index_le32 || utf8(origin)).
 */
export function slip13DerivationPath(origin, index = 0) {
  if (!Number.isSafeInteger(index) || index < 0 || index > 0xffffffff) {
    throw new RangeError('SLIP-0013 index must be an unsigned 32-bit integer.');
  }
  const canonicalOrigin = normalizeAuthOrigin(origin);
  const hash = sha256(concatBytes(ser32LE(index), utf8ToBytes(canonicalOrigin)));
  const view = new DataView(hash.buffer, hash.byteOffset, hash.byteLength);
  const a = view.getUint32(0, true) & 0x7fffffff;
  const b = view.getUint32(4, true) & 0x7fffffff;
  const c = view.getUint32(8, true) & 0x7fffffff;
  const d = view.getUint32(12, true) & 0x7fffffff;
  return {
    origin: canonicalOrigin,
    indices: [13, a, b, c, d],
    path: `m/13'/${a}'/${b}'/${c}'/${d}'`,
  };
}

function deriveHardenedChild(parentKey, parentChainCode, childIndex) {
  const data = concatBytes(
    new Uint8Array([0x00]),
    parentKey,
    ser32BE((childIndex | HARDENED_OFFSET) >>> 0),
  );
  const I = hmac(sha512, parentChainCode, data);
  const IL = I.slice(0, 32);
  const IR = I.slice(32, 64);
  const ilInt = bytesToBigInt(IL);
  const parentInt = bytesToBigInt(parentKey);
  if (ilInt === 0n || ilInt >= SECP256K1_N) {
    throw new Error('Derived SLIP-0013 key is out of range.');
  }
  const childInt = (ilInt + parentInt) % SECP256K1_N;
  if (childInt === 0n) {
    throw new Error('Derived SLIP-0013 key is zero.');
  }
  return {
    key: bigIntToBytes32(childInt),
    chainCode: IR,
  };
}

export function deriveSlip13Keypair(seed, origin, index = 0) {
  if (!(seed instanceof Uint8Array) || seed.byteLength < 16 || seed.byteLength > 64) {
    throw new Error('Master seed must be a Uint8Array between 16 and 64 bytes.');
  }
  const { origin: canonicalOrigin, indices, path } = slip13DerivationPath(origin, index);
  const master = hmac(sha512, BITCOIN_SEED_KEY, seed);
  let key = master.slice(0, 32);
  let chainCode = master.slice(32, 64);
  try {
    for (const childIndex of indices) {
      const next = deriveHardenedChild(key, chainCode, childIndex);
      key.fill(0);
      chainCode.fill(0);
      key = next.key;
      chainCode = next.chainCode;
    }
    const publicKey = schnorr.getPublicKey(key);
    return {
      privateKey: new Uint8Array(key),
      publicKey,
      publicKeyHex: bytesToHex(publicKey),
      origin: canonicalOrigin,
      path,
    };
  } finally {
    master.fill(0);
    key.fill(0);
    chainCode.fill(0);
  }
}

export function taggedHash(tag, message) {
  const tagDigest = sha256(utf8ToBytes(tag));
  const payload = typeof message === 'string' ? utf8ToBytes(message) : message;
  return sha256(concatBytes(tagDigest, tagDigest, payload));
}

export function canonicalAuthChallenge({
  origin,
  nonce,
  issuedAt,
  expiresAt,
  action = 'login',
}) {
  const canonicalOrigin = normalizeAuthOrigin(origin);
  if (typeof nonce !== 'string' || nonce.trim().length < MIN_NONCE_LENGTH) {
    throw new Error('Authentication nonce must be at least 16 characters.');
  }
  if (typeof issuedAt !== 'string' || Number.isNaN(Date.parse(issuedAt))) {
    throw new Error('Authentication issuedAt must be a valid RFC 3339 timestamp.');
  }
  if (typeof expiresAt !== 'string' || Number.isNaN(Date.parse(expiresAt))) {
    throw new Error('Authentication expiresAt must be a valid RFC 3339 timestamp.');
  }
  if (Date.parse(expiresAt) <= Date.parse(issuedAt)) {
    throw new Error('Authentication expiresAt must be after issuedAt.');
  }
  if (!ALLOWED_AUTH_ACTIONS.includes(action)) {
    throw new Error(`Unsupported authentication action: ${action}`);
  }
  return [
    BROWSER_CONNECT_AUTH_TAG,
    `origin:${canonicalOrigin}`,
    `nonce:${nonce.trim()}`,
    `issuedAt:${issuedAt}`,
    `expiresAt:${expiresAt}`,
    `action:${action}`,
  ].join('\n');
}

export function authChallengeDigest(challenge) {
  return taggedHash(BROWSER_CONNECT_AUTH_TAG, canonicalAuthChallenge(challenge));
}

export function signAuthChallenge({
  seed,
  origin,
  nonce,
  issuedAt,
  expiresAt,
  action = 'login',
  statement,
  index = 0,
  now = Date.now(),
}) {
  const canonical = canonicalAuthChallenge({
    origin,
    nonce,
    issuedAt,
    expiresAt,
    action,
    statement,
  });
  if (Date.parse(expiresAt) <= now) {
    throw new Error('Authentication challenge has expired.');
  }
  const keypair = deriveSlip13Keypair(seed, origin, index);
  try {
    const digest = taggedHash(BROWSER_CONNECT_AUTH_TAG, canonical);
    const sig = schnorr.sign(digest, keypair.privateKey);
    return {
      scheme: BROWSER_CONNECT_AUTH_TAG,
      pubkey: keypair.publicKeyHex,
      signature: bytesToHex(sig),
      origin: keypair.origin,
      nonce: nonce.trim(),
      issuedAt,
      expiresAt,
      action,
    };
  } finally {
    keypair.privateKey.fill(0);
  }
}

export function verifyAuthChallenge({
  pubkey,
  signature,
  origin,
  nonce,
  issuedAt,
  expiresAt,
  action = 'login',
  statement,
}) {
  if (typeof pubkey !== 'string' || !/^[0-9a-f]{64}$/i.test(pubkey)) return false;
  if (typeof signature !== 'string' || !/^[0-9a-f]{128}$/i.test(signature)) return false;
  try {
    const digest = authChallengeDigest({
      origin,
      nonce,
      issuedAt,
      expiresAt,
      action,
      statement,
    });
    return schnorr.verify(hexToBytes(signature), digest, hexToBytes(pubkey));
  } catch {
    return false;
  }
}
