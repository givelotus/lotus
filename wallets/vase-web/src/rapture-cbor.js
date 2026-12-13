import { LOTUS_MAX_MONEY } from '@givelotus/nakamoto/lotus';
import { gcm } from '@noble/ciphers/aes';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';

/** Current supported Rapture deterministic CBOR schema version for blind inbox envelopes. */
export const PAYREQ_ENVELOPE_VERSION = 1;

/** Compact CBOR `type_id` for peer-to-peer payment requests. */
export const PAYREQ_KIND_CODE_PAYMENT_REQUEST = 1;

/** Compact CBOR `type_id` for peer-to-peer E2E payment receipts. */
export const PAYREQ_KIND_CODE_PAYMENT_RECEIPT = 2;

/** Compact CBOR `type_id` for GiftClaim claimed notifications. */
export const PAYREQ_KIND_CODE_GIFT_CLAIMED = 3;

/** Human-readable kind string for peer-to-peer payment requests. */
export const PAYREQ_KIND_PAYMENT_REQUEST = 'payment_request';

/** Human-readable kind string for peer-to-peer payment receipts. */
export const PAYREQ_KIND_PAYMENT_RECEIPT = 'payment_receipt';

/** Human-readable kind string for GiftClaim claimed notifications. */
export const PAYREQ_KIND_GIFT_CLAIMED = 'gift_claimed';

/** Binary ECIES ciphertext format version prefix. */
export const PAYREQ_CIPHER_VERSION = 1;

/** Maximum serialized ciphertext payload accepted by the blind inbox (8 KiB). */
export const PAYREQ_MAX_CIPHERTEXT_BYTES = 8 * 1024;

/** Default 7-day TTL in seconds for blind inbox envelopes. */
export const PAYREQ_DEFAULT_TTL_SECONDS = 7 * 24 * 60 * 60;

const MAX_UINT32 = 0xffffffff;
const MAX_TIMESTAMP_NANOS = 999_999_999;
const MAX_CBOR_DEPTH = 32;
const MAX_SIGNED_INT64 = (1n << 63n) - 1n;
const SECP256K1_N = secp256k1.CURVE.n;

const HEX32_RE = /^[0-9a-f]{32}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const HEX128_RE = /^[0-9a-f]{128}$/;

const CASHADDR_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const PAYMENT_CODE_PAYLOAD_SYMBOLS = 103;
const PAYMENT_CODE_BODY_SYMBOLS = 1 + PAYMENT_CODE_PAYLOAD_SYMBOLS + 8;
const PAYMENT_CODE_CHECKSUM_CONSTANTS = Object.freeze({
  xpi: 0xb70061479en,
  txpi: 0xadda0f1635n,
  rxpi: 0x8172b45d63n,
});
const POLYMOD_GENERATORS = [
  0x98f2bc8e61n,
  0x79b76d99e2n,
  0xf33e5fb3c4n,
  0xae2eabe2a8n,
  0x1e4f43e470n,
];

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

/**
 * Thrown when an incoming Rapture CBOR envelope declares a `min_reader_version`
 * greater than this reader's supported schema version.
 */
export class PayreqUnsupportedVersionError extends Error {
  constructor(minReaderVersion, supportedVersion) {
    super(
      `Envelope requires reader version ${minReaderVersion} `
      + `(this wallet supports up to v${supportedVersion})`,
    );
    this.name = 'PayreqUnsupportedVersionError';
    this.minReaderVersion = minReaderVersion;
    this.supportedVersion = supportedVersion;
  }
}

export function bytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function hexToBytes(hex) {
  if (typeof hex !== 'string' || hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) {
    throw new Error('Invalid hex string');
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToBase64(bytes) {
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function base64ToBytes(b64) {
  if (typeof b64 !== 'string') throw new Error('Invalid base64 ciphertext');
  const trimmed = b64.trim();
  if (!trimmed || trimmed.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(trimmed)) {
    throw new Error('Invalid base64 ciphertext');
  }
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    const buf = Buffer.from(trimmed, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const binary = atob(trimmed);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function randomBytes(length) {
  const out = new Uint8Array(length);
  globalThis.crypto.getRandomValues(out);
  return out;
}

function bytesToBigInt(bytes) {
  let acc = 0n;
  for (let i = 0; i < bytes.length; i += 1) {
    acc = (acc << 8n) | BigInt(bytes[i]);
  }
  return acc;
}

function randomSecp256k1Scalar() {
  for (;;) {
    const candidate = randomBytes(32);
    const scalar = bytesToBigInt(candidate);
    if (scalar > 0n && scalar < SECP256K1_N) return candidate;
  }
}

function concatBytes(...chunks) {
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function polymod40(values) {
  let c = 1n;
  for (const d of values) {
    const c0 = c >> 35n;
    c = ((c & 0x07ffffffffn) << 5n) ^ BigInt(d);
    for (let i = 0; i < 5; i += 1) {
      if ((c0 >> BigInt(i)) & 1n) c ^= POLYMOD_GENERATORS[i];
    }
  }
  return c;
}

function isValidXOnlySecp256k1Key(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== 32) return false;
  try {
    const compressed = new Uint8Array(33);
    compressed[0] = 2;
    compressed.set(bytes, 1);
    secp256k1.ProjectivePoint.fromHex(compressed);
    return true;
  } catch {
    return false;
  }
}

/**
 * Decodes a Lotus Payment Code address (`xpi1z...`, `txpi1z...`, `rxpi1z...`)
 * into `{ hrp, scanPublicKey, spendPublicKey }`, or returns `null` if invalid.
 */
export function decodePaymentCodeAddress(address) {
  if (typeof address !== 'string') return null;
  const trimmed = address.trim();
  if (!trimmed) return null;
  if (trimmed !== trimmed.toLowerCase() && trimmed !== trimmed.toUpperCase()) return null;
  const text = trimmed.toLowerCase();
  const split = text.lastIndexOf('1');
  if (split <= 0) return null;
  const hrp = text.slice(0, split);
  const checksumConstant = PAYMENT_CODE_CHECKSUM_CONSTANTS[hrp];
  if (checksumConstant === undefined) return null;
  const body = text.slice(split + 1);
  if (body.length !== PAYMENT_CODE_BODY_SYMBOLS) return null;
  const symbols = new Array(body.length);
  for (let i = 0; i < body.length; i += 1) {
    const idx = CASHADDR_CHARSET.indexOf(body[i]);
    if (idx < 0) return null;
    symbols[i] = idx;
  }
  if (polymod40(symbols) !== checksumConstant) return null;
  if (symbols[0] !== 2) return null;
  let p = 0n;
  for (let i = 1; i < 1 + PAYMENT_CODE_PAYLOAD_SYMBOLS; i += 1) {
    p = p * 32n + BigInt(symbols[i]);
  }
  if ((p & 7n) !== 0n) return null;
  p >>= 3n;
  const payload = new Uint8Array(64);
  for (let i = 63; i >= 0; i -= 1) {
    payload[i] = Number(p & 255n);
    p >>= 8n;
  }
  const scanPublicKey = payload.slice(0, 32);
  const spendPublicKey = payload.slice(32, 64);
  if (!isValidXOnlySecp256k1Key(scanPublicKey) || !isValidXOnlySecp256k1Key(spendPublicKey)) {
    return null;
  }
  return { hrp, scanPublicKey, spendPublicKey };
}

/**
 * Encodes `{ scanPublicKey, spendPublicKey }` (two 32-byte x-only keys) into a
 * Lotus Payment Code address (`xpi1z...`, `txpi1z...`, or `rxpi1z...`).
 */
export function encodePaymentCodeAddress(hrp, { scanPublicKey, spendPublicKey }) {
  const checksumConstant = PAYMENT_CODE_CHECKSUM_CONSTANTS[hrp];
  if (checksumConstant === undefined) {
    throw new Error(`Unsupported Lotus Payment Code HRP: ${hrp}`);
  }
  if (!isValidXOnlySecp256k1Key(scanPublicKey) || !isValidXOnlySecp256k1Key(spendPublicKey)) {
    throw new Error('Expected valid 32-byte x-only scanPublicKey and spendPublicKey');
  }
  const payload = concatBytes(scanPublicKey, spendPublicKey);
  let p = 0n;
  for (let i = 0; i < 64; i += 1) {
    p = (p << 8n) | BigInt(payload[i]);
  }
  p <<= 3n;
  const payloadSymbols = new Array(PAYMENT_CODE_PAYLOAD_SYMBOLS);
  for (let i = PAYMENT_CODE_PAYLOAD_SYMBOLS - 1; i >= 0; i -= 1) {
    payloadSymbols[i] = Number(p & 31n);
    p >>= 5n;
  }
  const data = [2, ...payloadSymbols];
  const mod = polymod40([...data, 0, 0, 0, 0, 0, 0, 0, 0]) ^ checksumConstant;
  const checksum = new Array(8);
  for (let i = 0; i < 8; i += 1) {
    checksum[i] = Number((mod >> BigInt(5 * (7 - i))) & 31n);
  }
  const body = [...data, ...checksum].map(s => CASHADDR_CHARSET[s]).join('');
  return `${hrp}1${body}`;
}

// ---------------------------------------------------------------------------
// Restricted canonical deterministic RFC 8949 CBOR codec (Rapture CBOR v1)
// ---------------------------------------------------------------------------

function writeCborHead(chunks, majorType, argInput) {
  const prefix = majorType << 5;
  const arg = typeof argInput === 'bigint' ? argInput : BigInt(argInput);
  if (arg < 0n || arg > 0xffffffffffffffffn) {
    throw new Error(`CBOR unsigned argument out of range: ${arg}`);
  }
  if (arg < 24n) {
    chunks.push(Uint8Array.of(prefix | Number(arg)));
  } else if (arg <= 0xffn) {
    chunks.push(Uint8Array.of(prefix | 24, Number(arg)));
  } else if (arg <= 0xffffn) {
    const n = Number(arg);
    chunks.push(Uint8Array.of(prefix | 25, (n >> 8) & 0xff, n & 0xff));
  } else if (arg <= 0xffffffffn) {
    const n = Number(arg);
    chunks.push(
      Uint8Array.of(
        prefix | 26,
        (n >>> 24) & 0xff,
        (n >>> 16) & 0xff,
        (n >>> 8) & 0xff,
        n & 0xff,
      ),
    );
  } else {
    const buf = new Uint8Array(9);
    buf[0] = prefix | 27;
    const view = new DataView(buf.buffer);
    view.setBigUint64(1, arg, false);
    chunks.push(buf);
  }
}

function parseUnsignedIntKey(rawKey) {
  if (typeof rawKey === 'number') {
    if (!Number.isInteger(rawKey) || rawKey < 0 || !Number.isSafeInteger(rawKey)) {
      throw new Error(`Rapture deterministic CBOR maps require unsigned integer keys, got: ${rawKey}`);
    }
    return BigInt(rawKey);
  }
  if (typeof rawKey === 'bigint') {
    if (rawKey < 0n || rawKey > MAX_SIGNED_INT64) {
      throw new Error(`Rapture deterministic CBOR maps require unsigned integer keys, got: ${rawKey}`);
    }
    return rawKey;
  }
  if (typeof rawKey === 'string' && /^(0|[1-9][0-9]*)$/.test(rawKey)) {
    const parsed = BigInt(rawKey);
    if (parsed <= MAX_SIGNED_INT64) return parsed;
  }
  throw new Error(`Rapture deterministic CBOR maps require unsigned integer keys, got: ${String(rawKey)}`);
}

function encodeCborValue(chunks, value) {
  if (value === null) {
    chunks.push(Uint8Array.of(0xf6));
    return;
  }
  if (typeof value === 'boolean') {
    chunks.push(Uint8Array.of(value ? 0xf5 : 0xf4));
    return;
  }
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || !Number.isSafeInteger(value)) {
      throw new Error(`Floats and non-safe numbers are forbidden in Rapture CBOR: ${value}`);
    }
    if (value >= 0) {
      writeCborHead(chunks, 0, value);
    } else {
      writeCborHead(chunks, 1, -1 - value);
    }
    return;
  }
  if (typeof value === 'bigint') {
    if (value >= 0n) {
      if (value > MAX_SIGNED_INT64) {
        throw new Error(`CBOR uint64 exceeds signed 64-bit range: ${value}`);
      }
      writeCborHead(chunks, 0, value);
    } else {
      const mag = -1n - value;
      if (mag > MAX_SIGNED_INT64) {
        throw new Error(`CBOR nint64 exceeds signed 64-bit range: ${value}`);
      }
      writeCborHead(chunks, 1, mag);
    }
    return;
  }
  if (value instanceof Uint8Array) {
    writeCborHead(chunks, 2, value.length);
    chunks.push(value);
    return;
  }
  if (typeof value === 'string') {
    const encoded = UTF8_ENCODER.encode(value);
    writeCborHead(chunks, 3, encoded.length);
    chunks.push(encoded);
    return;
  }
  if (Array.isArray(value)) {
    writeCborHead(chunks, 4, value.length);
    for (let i = 0; i < value.length; i += 1) {
      encodeCborValue(chunks, value[i]);
    }
    return;
  }
  if (value instanceof Map || (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
    const rawEntries = value instanceof Map ? [...value.entries()] : Object.entries(value);
    const entries = rawEntries.map(([k, v]) => [parseUnsignedIntKey(k), v]);
    entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    for (let i = 1; i < entries.length; i += 1) {
      if (entries[i][0] === entries[i - 1][0]) {
        throw new Error(`Duplicate CBOR map key: ${entries[i][0]}`);
      }
    }
    writeCborHead(chunks, 5, entries.length);
    for (const [k, v] of entries) {
      writeCborHead(chunks, 0, k);
      encodeCborValue(chunks, v);
    }
    return;
  }
  throw new Error(`Unsupported CBOR type: ${typeof value}`);
}

/**
 * Encodes a value using restricted canonical deterministic RFC 8949 CBOR
 * aligned with Rapture deterministic CBOR v1 (`common.cddl`).
 */
export function cborEncode(value) {
  const chunks = [];
  encodeCborValue(chunks, value);
  return concatBytes(...chunks);
}

class CborReader {
  constructor(bytes) {
    this.bytes = bytes;
    this.offset = 0;
  }

  readByte() {
    if (this.offset >= this.bytes.length) {
      throw new Error('Unexpected end of CBOR input');
    }
    return this.bytes[this.offset++];
  }

  readBytes(length) {
    if (length < 0 || this.offset + length > this.bytes.length) {
      throw new Error('Truncated CBOR byte sequence');
    }
    const slice = this.bytes.slice(this.offset, this.offset + length);
    this.offset += length;
    return slice;
  }

  readUintBigInt(additional) {
    if (additional < 24) return BigInt(additional);
    if (additional === 24) {
      const v = this.readByte();
      if (v < 24) throw new Error('Non-canonical CBOR uint8 encoding');
      return BigInt(v);
    }
    if (additional === 25) {
      const b = this.readBytes(2);
      const v = (b[0] << 8) | b[1];
      if (v <= 0xff) throw new Error('Non-canonical CBOR uint16 encoding');
      return BigInt(v);
    }
    if (additional === 26) {
      const b = this.readBytes(4);
      const v = ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
      if (v <= 0xffff) throw new Error('Non-canonical CBOR uint32 encoding');
      return BigInt(v);
    }
    if (additional === 27) {
      const b = this.readBytes(8);
      const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
      const v = view.getBigUint64(0, false);
      if (v > MAX_SIGNED_INT64) {
        throw new Error('CBOR uint64 exceeds signed 64-bit range');
      }
      if (v <= 0xffffffffn) throw new Error('Non-canonical CBOR uint64 encoding');
      return v;
    }
    if (additional === 31) {
      throw new Error('Indefinite-length CBOR items are forbidden');
    }
    throw new Error(`Unsupported CBOR additional info: ${additional}`);
  }

  readLength(additional) {
    const len = this.readUintBigInt(additional);
    if (len > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error('CBOR length exceeds safe integer range');
    }
    return Number(len);
  }

  readValue(depth = 0) {
    if (depth > MAX_CBOR_DEPTH) {
      throw new Error('CBOR nesting depth exceeded');
    }
    const initial = this.readByte();
    const major = initial >> 5;
    const additional = initial & 0x1f;

    switch (major) {
      case 0: {
        const v = this.readUintBigInt(additional);
        return v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v;
      }
      case 1: {
        const mag = this.readUintBigInt(additional);
        const signed = -1n - mag;
        return signed >= BigInt(Number.MIN_SAFE_INTEGER) ? Number(signed) : signed;
      }
      case 2: {
        const len = this.readLength(additional);
        return this.readBytes(len);
      }
      case 3: {
        const len = this.readLength(additional);
        return UTF8_DECODER.decode(this.readBytes(len));
      }
      case 4: {
        const len = this.readLength(additional);
        const arr = new Array(len);
        for (let i = 0; i < len; i += 1) {
          arr[i] = this.readValue(depth + 1);
        }
        return arr;
      }
      case 5: {
        const len = this.readLength(additional);
        const map = new Map();
        let previousKey = null;
        for (let i = 0; i < len; i += 1) {
          const rawKey = this.readValue(depth + 1);
          const isValidNum = typeof rawKey === 'number' && Number.isInteger(rawKey) && rawKey >= 0;
          const isValidBig = typeof rawKey === 'bigint' && rawKey >= 0n;
          if (!isValidNum && !isValidBig) {
            throw new Error('Rapture deterministic CBOR maps allow only unsigned integer keys');
          }
          const keyBig = typeof rawKey === 'bigint' ? rawKey : BigInt(rawKey);
          if (previousKey !== null && keyBig <= previousKey) {
            throw new Error('CBOR map keys must be strictly ascending without duplicates');
          }
          previousKey = keyBig;
          map.set(rawKey, this.readValue(depth + 1));
        }
        return map;
      }
      case 6:
        throw new Error('CBOR tags are forbidden in Rapture profile');
      case 7:
        if (additional === 20) return false;
        if (additional === 21) return true;
        if (additional === 22) return null;
        throw new Error(`Forbidden CBOR simple/float value in Rapture profile: ${additional}`);
      default:
        throw new Error(`Unsupported CBOR major type: ${major}`);
    }
  }
}

/**
 * Decodes a single restricted canonical deterministic CBOR item from `bytes`.
 * CBOR maps decode as `Map<number, unknown>` preserving strictly ascending uint key order.
 */
export function cborDecode(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
    throw new Error('Empty CBOR payload');
  }
  const reader = new CborReader(bytes);
  const value = reader.readValue(0);
  if (reader.offset !== bytes.length) {
    throw new Error('Trailing bytes after CBOR payload');
  }
  return value;
}

// ---------------------------------------------------------------------------
// Topic hashes, BIP-340 auth headers, and sealed-sender digests
// ---------------------------------------------------------------------------

/** Computes `sha256("payreq:" + xOnlyPubkeyHex)` as lowercase 64-hex. */
export function payreqTopicHashFromPubkeyHex(xOnlyPubkeyHex) {
  const normalized = typeof xOnlyPubkeyHex === 'string' ? xOnlyPubkeyHex.trim().toLowerCase() : '';
  if (!HEX64_RE.test(normalized)) {
    throw new Error('Expected 64-char hex x-only public key');
  }
  return bytesToHex(sha256(UTF8_ENCODER.encode(`payreq:${normalized}`)));
}

/** Computes `sha256("payreq:" + xOnlyPubkeyHex)` from a 32-byte x-only pubkey. */
export function payreqTopicHashHex(xOnlyPubkey32) {
  if (!(xOnlyPubkey32 instanceof Uint8Array) || xOnlyPubkey32.length !== 32) {
    throw new Error('Expected 32-byte x-only public key');
  }
  return payreqTopicHashFromPubkeyHex(bytesToHex(xOnlyPubkey32));
}

/** Computes `sha256("lotus/vase-msg/v1:" || innerPayloadCborBytes)`. */
export function payreqSealedSenderDigest(innerPayloadCborBytes) {
  return sha256(concatBytes(UTF8_ENCODER.encode('lotus/vase-msg/v1:'), innerPayloadCborBytes));
}

/** Computes `sha256("lotus/payreq/v1:pull:" + topicHash + ":" + timestamp)`. */
export function payreqPullAuthDigest(topicHashHex, timestamp) {
  const normalizedTopic = typeof topicHashHex === 'string' ? topicHashHex.trim().toLowerCase() : '';
  if (!HEX64_RE.test(normalizedTopic)) {
    throw new Error('Expected 64-char hex topic hash');
  }
  return sha256(UTF8_ENCODER.encode(`lotus/payreq/v1:pull:${normalizedTopic}:${timestamp}`));
}

/** Signs `GET`/`DELETE` blind inbox & `POST /api/v1/payreq/tokens` auth headers using BIP-340 Schnorr. */
export function signPayreqInboxAuthHeaders({
  secretKey,
  xOnlyPubkey,
  topicHashHex,
  timestampSeconds,
  auxRand,
}) {
  const expectedTopic = payreqTopicHashHex(xOnlyPubkey);
  const normalizedTopic = typeof topicHashHex === 'string' ? topicHashHex.trim().toLowerCase() : '';
  if (normalizedTopic !== expectedTopic) {
    throw new Error('Topic hash does not match x-only public key');
  }
  const timestamp = String(timestampSeconds);
  const digest = payreqPullAuthDigest(normalizedTopic, timestamp);
  const signature = schnorr.sign(digest, secretKey, auxRand ?? randomBytes(32));
  return {
    'X-Lotus-Pubkey': bytesToHex(xOnlyPubkey),
    'X-Lotus-Timestamp': timestamp,
    'X-Lotus-Signature': bytesToHex(signature),
  };
}

/** Verifies BIP-340 Schnorr blind inbox auth headers for `topicHashHex`. */
export function verifyPayreqInboxAuthHeaders(headers, { topicHashHex }) {
  if (!headers || typeof headers !== 'object') return false;
  const pubkeyHex = typeof headers['X-Lotus-Pubkey'] === 'string'
    ? headers['X-Lotus-Pubkey'].trim().toLowerCase()
    : '';
  const timestamp = typeof headers['X-Lotus-Timestamp'] === 'string'
    ? headers['X-Lotus-Timestamp'].trim()
    : '';
  const sigHex = typeof headers['X-Lotus-Signature'] === 'string'
    ? headers['X-Lotus-Signature'].trim().toLowerCase()
    : '';
  if (!timestamp || !HEX64_RE.test(pubkeyHex) || !HEX128_RE.test(sigHex)) {
    return false;
  }
  const normalizedTopic = typeof topicHashHex === 'string' ? topicHashHex.trim().toLowerCase() : '';
  if (payreqTopicHashFromPubkeyHex(pubkeyHex) !== normalizedTopic) {
    return false;
  }
  try {
    const digest = payreqPullAuthDigest(normalizedTopic, timestamp);
    return schnorr.verify(hexToBytes(sigHex), digest, hexToBytes(pubkeyHex));
  } catch {
    return false;
  }
}

/** Generates a random 16-byte lowercase hex message identifier. */
export function generatePayreqId() {
  return bytesToHex(randomBytes(16));
}

// ---------------------------------------------------------------------------
// Rapture Deterministic CBOR v1 Envelopes (payment_request & payment_receipt)
// ---------------------------------------------------------------------------

function kindStringToCode(kind) {
  if (kind === PAYREQ_KIND_PAYMENT_REQUEST) return PAYREQ_KIND_CODE_PAYMENT_REQUEST;
  if (kind === PAYREQ_KIND_PAYMENT_RECEIPT) return PAYREQ_KIND_CODE_PAYMENT_RECEIPT;
  if (kind === PAYREQ_KIND_GIFT_CLAIMED) return PAYREQ_KIND_CODE_GIFT_CLAIMED;
  return null;
}

function kindCodeToString(code) {
  if (code === PAYREQ_KIND_CODE_PAYMENT_REQUEST) return PAYREQ_KIND_PAYMENT_REQUEST;
  if (code === PAYREQ_KIND_CODE_PAYMENT_RECEIPT) return PAYREQ_KIND_PAYMENT_RECEIPT;
  if (code === PAYREQ_KIND_CODE_GIFT_CLAIMED) return PAYREQ_KIND_GIFT_CLAIMED;
  return `kind_${code}`;
}

function isPaymentAmountKind(code) {
  return code === PAYREQ_KIND_CODE_PAYMENT_REQUEST || code === PAYREQ_KIND_CODE_PAYMENT_RECEIPT;
}

function toDate(value) {
  if (value instanceof Date) return value;
  if (typeof value === 'string' || typeof value === 'number') return new Date(value);
  throw new Error('Invalid timestamp value');
}

function encodeRaptureTimestamp(dateInput) {
  const dt = toDate(dateInput);
  const ms = dt.getTime();
  if (!Number.isFinite(ms)) throw new Error('Invalid timestamp');
  const secs = Math.floor(ms / 1000);
  const nanos = (ms - secs * 1000) * 1_000_000;
  return new Map([
    [0, secs],
    [1, nanos],
  ]);
}

function decodeRaptureTimestamp(value) {
  if (value instanceof Map) {
    const secs = value.get(0);
    const nanos = value.get(1);
    if (
      typeof secs !== 'number'
      || !Number.isInteger(secs)
      || typeof nanos !== 'number'
      || !Number.isInteger(nanos)
      || nanos < 0
      || nanos > MAX_TIMESTAMP_NANOS
    ) {
      throw new Error('Invalid Rapture CBOR timestamp');
    }
    return new Date(secs * 1000 + Math.trunc(nanos / 1_000_000));
  }
  if (typeof value === 'string') {
    const dt = new Date(value);
    if (!Number.isFinite(dt.getTime())) throw new Error('Invalid ISO timestamp');
    return dt;
  }
  if (typeof value === 'number' && Number.isInteger(value)) {
    return new Date(value * 1000);
  }
  throw new Error('Invalid envelope timestamp');
}

export function isValidPayreqAmount(amount) {
  if (typeof amount === 'bigint') return amount > 0n && amount <= LOTUS_MAX_MONEY;
  return Number.isSafeInteger(amount) && amount > 0;
}

function requirePayreqAmount(amount) {
  if (!isValidPayreqAmount(amount)) {
    throw new RangeError('Enter a positive amount within the Lotus limit.');
  }
  return typeof amount === 'bigint' && amount <= BigInt(Number.MAX_SAFE_INTEGER)
    ? Number(amount)
    : amount;
}

/**
 * Constructs a `payment_request` envelope (`type_id = 1`).
 */
export function createPaymentRequestEnvelope({
  id = generatePayreqId(),
  amountSats,
  replyDestination,
  memo = '',
  tag = '',
  sender = {},
  createdAt = new Date(),
  ttlSeconds = PAYREQ_DEFAULT_TTL_SECONDS,
}) {
  const amount = requirePayreqAmount(amountSats);
  const reply = typeof replyDestination === 'string' ? replyDestination.trim() : '';
  if (!reply) throw new Error('replyDestination must be a non-empty string');
  const created = toDate(createdAt);
  const expires = new Date(created.getTime() + ttlSeconds * 1000);
  const body = { amountSats: amount, replyDestination: reply };
  if (typeof memo === 'string' && memo.length > 0) body.memo = memo;
  if (typeof tag === 'string' && tag.length > 0) body.tag = tag;
  return {
    v: PAYREQ_ENVELOPE_VERSION,
    minReaderVersion: PAYREQ_ENVELOPE_VERSION,
    kind: PAYREQ_KIND_PAYMENT_REQUEST,
    kindCode: PAYREQ_KIND_CODE_PAYMENT_REQUEST,
    id: String(id).trim(),
    createdAt: created,
    expiresAt: expires,
    sender: {
      name: typeof sender?.name === 'string' && sender.name.trim() ? sender.name.trim() : undefined,
      paymentCode: typeof sender?.paymentCode === 'string' && sender.paymentCode.trim()
        ? sender.paymentCode.trim()
        : undefined,
    },
    body,
    stamp: '',
    senderVerified: false,
    senderSignature: null,
  };
}

/**
 * Constructs a `payment_receipt` envelope (`type_id = 2`).
 */
export function createPaymentReceiptEnvelope({
  id = generatePayreqId(),
  amountSats,
  txid,
  note = '',
  tag = '',
  replyDestination = '',
  sender = {},
  createdAt = new Date(),
  ttlSeconds = PAYREQ_DEFAULT_TTL_SECONDS,
}) {
  const amount = requirePayreqAmount(amountSats);
  const cleanTxid = typeof txid === 'string' ? txid.trim().toLowerCase() : '';
  if (!cleanTxid) throw new Error('txid must be a non-empty string');
  const created = toDate(createdAt);
  const expires = new Date(created.getTime() + ttlSeconds * 1000);
  const body = { amountSats: amount, txid: cleanTxid };
  if (typeof note === 'string' && note.length > 0) body.memo = note;
  if (typeof tag === 'string' && tag.length > 0) body.tag = tag;
  if (typeof replyDestination === 'string' && replyDestination.trim()) {
    body.replyDestination = replyDestination.trim();
  }
  return {
    v: PAYREQ_ENVELOPE_VERSION,
    minReaderVersion: PAYREQ_ENVELOPE_VERSION,
    kind: PAYREQ_KIND_PAYMENT_RECEIPT,
    kindCode: PAYREQ_KIND_CODE_PAYMENT_RECEIPT,
    id: String(id).trim(),
    createdAt: created,
    expiresAt: expires,
    sender: {
      name: typeof sender?.name === 'string' && sender.name.trim() ? sender.name.trim() : undefined,
      paymentCode: typeof sender?.paymentCode === 'string' && sender.paymentCode.trim()
        ? sender.paymentCode.trim()
        : undefined,
    },
    body,
    stamp: '',
    senderVerified: false,
    senderSignature: null,
  };
}

/**
 * Constructs a `gift_claimed` envelope (`type_id = 3`) for bi-directional contact
 * pairing when a recipient sweeps a GiftClaim link.
 */
export function createGiftClaimedEnvelope({
  id = generatePayreqId(),
  claimTxid,
  fundingTxid = '',
  recipientPaymentCode,
  recipientName = '',
  createdAt = new Date(),
  ttlSeconds = PAYREQ_DEFAULT_TTL_SECONDS,
}) {
  const cleanClaimTxid = typeof claimTxid === 'string' ? claimTxid.trim().toLowerCase() : '';
  if (!HEX64_RE.test(cleanClaimTxid)) {
    throw new Error('claimTxid must be a 64-char hex string');
  }
  const cleanRecipientCode = typeof recipientPaymentCode === 'string' ? recipientPaymentCode.trim() : '';
  if (!cleanRecipientCode) {
    throw new Error('recipientPaymentCode is required');
  }
  const cleanFundingTxid = typeof fundingTxid === 'string' ? fundingTxid.trim().toLowerCase() : '';
  const created = toDate(createdAt);
  const expires = new Date(created.getTime() + ttlSeconds * 1000);
  const body = {
    txid: cleanClaimTxid,
    replyDestination: cleanRecipientCode,
  };
  if (HEX64_RE.test(cleanFundingTxid)) body.fundingTxid = cleanFundingTxid;
  if (typeof recipientName === 'string' && recipientName.trim()) {
    body.recipientName = recipientName.trim().slice(0, 40);
  }
  return {
    v: PAYREQ_ENVELOPE_VERSION,
    minReaderVersion: PAYREQ_ENVELOPE_VERSION,
    kind: PAYREQ_KIND_GIFT_CLAIMED,
    kindCode: PAYREQ_KIND_CODE_GIFT_CLAIMED,
    id: String(id).trim(),
    createdAt: created,
    expiresAt: expires,
    sender: {
      name: typeof recipientName === 'string' && recipientName.trim() ? recipientName.trim().slice(0, 40) : undefined,
      paymentCode: cleanRecipientCode,
    },
    body,
    stamp: '',
    senderVerified: false,
    senderSignature: null,
  };
}

/**
 * Encodes an envelope into Rapture deterministic CBOR v1 framing:
 * `{ 0: type_id, 1: schema_version, 2: min_reader_version, 3: bstr(innerPayload), 4?: bstr64(sealedSenderSig) }`.
 *
 * When `senderSecretKey` is provided, signs `sha256("lotus/vase-msg/v1:" || innerPayloadCborBytes)`
 * with BIP-340 Schnorr and attaches the 64-byte signature at outer key `4` (inside ECIES).
 */
export function encodePayreqEnvelopeCbor(envelope, { senderSecretKey, sigAuxRand } = {}) {
  const cborBody = new Map();
  const body = envelope?.body ?? {};
  for (const [key, value] of Object.entries(body)) {
    if (value === null || value === undefined) continue;
    if (key === 'amountSats') {
      cborBody.set(0, requirePayreqAmount(value));
    } else if (key === 'memo' || key === 'note') {
      if (typeof value === 'string' && value.length > 0) cborBody.set(1, value);
    } else if (key === 'tag') {
      if (typeof value === 'string' && value.length > 0) cborBody.set(2, value);
    } else if (key === 'replyDestination') {
      if (typeof value === 'string' && value.length > 0) cborBody.set(3, value);
    } else if (key === 'txid') {
      if (typeof value === 'string') {
        const lower = value.trim().toLowerCase();
        if (HEX64_RE.test(lower)) {
          cborBody.set(4, hexToBytes(lower));
        } else if (lower.length > 0) {
          cborBody.set(4, lower);
        }
      }
    } else if (key === 'fundingTxid') {
      if (typeof value === 'string') {
        const lower = value.trim().toLowerCase();
        if (HEX64_RE.test(lower)) cborBody.set(5, hexToBytes(lower));
        else if (lower.length > 0) cborBody.set(5, lower);
      }
    } else if (key === 'recipientName') {
      if (typeof value === 'string' && value.length > 0) cborBody.set(6, value);
    } else if (/^(0|[1-9][0-9]*)$/.test(key)) {
      const numKey = Number(key);
      if (numKey >= 5) cborBody.set(numKey, value);
    }
  }

  const rawId = typeof envelope?.id === 'string' ? envelope.id.trim() : '';
  const lowerId = rawId.toLowerCase();
  const encodedId = HEX32_RE.test(lowerId) ? hexToBytes(lowerId) : rawId;

  const innerPayload = new Map();
  innerPayload.set(0, encodedId);
  innerPayload.set(1, encodeRaptureTimestamp(envelope.createdAt));
  innerPayload.set(2, encodeRaptureTimestamp(envelope.expiresAt));
  if (typeof envelope?.sender?.name === 'string' && envelope.sender.name.length > 0) {
    innerPayload.set(3, envelope.sender.name);
  }
  if (typeof envelope?.sender?.paymentCode === 'string' && envelope.sender.paymentCode.length > 0) {
    innerPayload.set(4, envelope.sender.paymentCode);
  }
  innerPayload.set(5, cborBody);

  const innerBytes = cborEncode(innerPayload);

  let sealedSig = null;
  if (senderSecretKey instanceof Uint8Array && senderSecretKey.length === 32) {
    const digest = payreqSealedSenderDigest(innerBytes);
    sealedSig = schnorr.sign(digest, senderSecretKey, sigAuxRand ?? randomBytes(32));
  } else if (envelope?.senderSignature instanceof Uint8Array && envelope.senderSignature.length === 64) {
    sealedSig = envelope.senderSignature;
  }

  const resolvedKindCode = envelope?.kindCode ?? kindStringToCode(envelope?.kind) ?? 0;
  const outerEnvelope = new Map();
  outerEnvelope.set(0, resolvedKindCode);
  outerEnvelope.set(1, envelope?.v ?? PAYREQ_ENVELOPE_VERSION);
  outerEnvelope.set(2, envelope?.minReaderVersion ?? PAYREQ_ENVELOPE_VERSION);
  outerEnvelope.set(3, innerBytes);
  if (sealedSig) {
    outerEnvelope.set(4, sealedSig);
  }

  return cborEncode(outerEnvelope);
}

/**
 * Decodes a Rapture deterministic CBOR v1 envelope.
 * Enforces `min_reader_version <= supportedVersion` and verifies any sealed-sender
 * BIP-340 signature at outer key `4` against `sender.paymentCode`'s scan public key.
 */
export function decodePayreqEnvelopeCbor(bytes, { supportedVersion = PAYREQ_ENVELOPE_VERSION } = {}) {
  const decoded = cborDecode(bytes);
  if (!(decoded instanceof Map)) {
    throw new Error('Rapture CBOR envelope must be a uint-keyed map');
  }

  const typeIdRaw = decoded.get(0);
  const schemaVersionRaw = decoded.get(1);
  const minReaderVersionRaw = decoded.get(2);
  const payloadBytesRaw = decoded.get(3);

  if (typeof typeIdRaw !== 'number' || !Number.isInteger(typeIdRaw) || typeIdRaw < 0 || typeIdRaw > MAX_UINT32) {
    throw new Error('Invalid Rapture CBOR type_id');
  }
  if (
    typeof schemaVersionRaw !== 'number'
    || !Number.isInteger(schemaVersionRaw)
    || schemaVersionRaw < 1
    || schemaVersionRaw > MAX_UINT32
  ) {
    throw new Error('Invalid Rapture CBOR schema_version');
  }
  if (
    typeof minReaderVersionRaw !== 'number'
    || !Number.isInteger(minReaderVersionRaw)
    || minReaderVersionRaw < 1
    || minReaderVersionRaw > MAX_UINT32
    || minReaderVersionRaw > schemaVersionRaw
  ) {
    throw new Error('Invalid Rapture CBOR min_reader_version');
  }
  if (minReaderVersionRaw > supportedVersion) {
    throw new PayreqUnsupportedVersionError(minReaderVersionRaw, supportedVersion);
  }
  if (!(payloadBytesRaw instanceof Uint8Array) || payloadBytesRaw.length === 0) {
    throw new Error('Rapture CBOR envelope payload must be bstr');
  }

  const innerDecoded = cborDecode(payloadBytesRaw);
  if (!(innerDecoded instanceof Map)) {
    throw new Error('Rapture CBOR payload must be a uint-keyed map');
  }

  const idRaw = innerDecoded.get(0);
  const createdRaw = innerDecoded.get(1);
  const expiresRaw = innerDecoded.get(2);
  const senderNameRaw = innerDecoded.get(3);
  const senderPayCodeRaw = innerDecoded.get(4);
  const bodyRaw = innerDecoded.get(5);

  let idStr;
  if (idRaw instanceof Uint8Array && idRaw.length === 16) {
    idStr = bytesToHex(idRaw);
  } else if (typeof idRaw === 'string' && idRaw.trim().length > 0) {
    idStr = idRaw.trim();
  } else {
    throw new Error('Invalid Rapture CBOR uuid-16 id');
  }

  const createdAt = decodeRaptureTimestamp(createdRaw);
  const expiresAt = decodeRaptureTimestamp(expiresRaw);

  const parsedBody = {};
  if (bodyRaw instanceof Map) {
    for (const [k, val] of bodyRaw.entries()) {
      if (k === 0) {
        parsedBody.amountSats = isPaymentAmountKind(typeIdRaw) ? requirePayreqAmount(val) : val;
      } else if (k === 1) {
        parsedBody.memo = val;
      } else if (k === 2) {
        parsedBody.tag = val;
      } else if (k === 3) {
        parsedBody.replyDestination = val;
      } else if (k === 4) {
        if (val instanceof Uint8Array) {
          if (val.length !== 32) {
            throw new Error('txid must be a 32-byte digest-32');
          }
          parsedBody.txid = bytesToHex(val);
        } else {
          parsedBody.txid = val;
        }
      } else if (k === 5) {
        if (val instanceof Uint8Array) {
          if (val.length !== 32) {
            throw new Error('fundingTxid must be a 32-byte digest-32');
          }
          parsedBody.fundingTxid = bytesToHex(val);
        } else {
          parsedBody.fundingTxid = val;
        }
      } else if (k === 6) {
        parsedBody.recipientName = val;
      }
      // Additive unknown unsigned-int keys are ignored cleanly.
    }
  } else if (bodyRaw !== undefined && bodyRaw !== null) {
    throw new Error('Rapture CBOR payload body must be a map');
  }

  const senderPayCode = typeof senderPayCodeRaw === 'string' ? senderPayCodeRaw : undefined;
  const sealedSigRaw = decoded.get(4);
  let sealedSig = null;
  let senderVerified = false;
  if (sealedSigRaw instanceof Uint8Array && sealedSigRaw.length === 64) {
    sealedSig = sealedSigRaw;
    if (senderPayCode && senderPayCode.trim().length > 0) {
      const decodedSender = decodePaymentCodeAddress(senderPayCode);
      if (decodedSender) {
        const digest = payreqSealedSenderDigest(payloadBytesRaw);
        try {
          senderVerified = schnorr.verify(sealedSig, digest, decodedSender.scanPublicKey);
        } catch {
          senderVerified = false;
        }
      }
    }
  }

  return {
    v: schemaVersionRaw,
    minReaderVersion: minReaderVersionRaw,
    kind: kindCodeToString(typeIdRaw),
    kindCode: typeIdRaw,
    id: idStr,
    createdAt,
    expiresAt,
    sender: {
      name: typeof senderNameRaw === 'string' ? senderNameRaw : undefined,
      paymentCode: senderPayCode,
    },
    body: parsedBody,
    stamp: '',
    senderVerified,
    senderSignature: sealedSig,
  };
}

function decodeLegacyJsonEnvelope(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Envelope must be a JSON object');
  }
  const { v, kind, id, createdAt, expiresAt, body, sender } = raw;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) {
    throw new Error('Invalid envelope version');
  }
  if (typeof kind !== 'string' || !kind.trim()) {
    throw new Error('Invalid envelope kind');
  }
  if (typeof id !== 'string' || !id.trim()) {
    throw new Error('Invalid envelope id');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error('Envelope body must be a JSON object');
  }
  const trimmedKind = kind.trim();
  const kindCode = kindStringToCode(trimmedKind);
  const parsedBody = { ...body };
  if (isPaymentAmountKind(kindCode) && Object.hasOwn(parsedBody, 'amountSats')) {
    const amount = parsedBody.amountSats;
    const exactAmount = typeof amount === 'string' && /^[1-9][0-9]*$/.test(amount)
      ? BigInt(amount)
      : amount;
    parsedBody.amountSats = requirePayreqAmount(exactAmount);
  }
  return {
    v,
    minReaderVersion: PAYREQ_ENVELOPE_VERSION,
    kind: trimmedKind,
    kindCode,
    id: id.trim(),
    createdAt: decodeRaptureTimestamp(createdAt),
    expiresAt: decodeRaptureTimestamp(expiresAt),
    sender: {
      name: typeof sender?.name === 'string' ? sender.name : undefined,
      paymentCode: typeof sender?.paymentCode === 'string' ? sender.paymentCode : undefined,
    },
    body: parsedBody,
    stamp: '',
    senderVerified: false,
    senderSignature: null,
  };
}

// ---------------------------------------------------------------------------
// Compact Binary ECIES: [0x01][33B ephPub][12B nonce][AES-256-GCM ct + 16B tag]
// ---------------------------------------------------------------------------

function deriveEciesAesKey(sharedX, ephemeralPubkey33, recipientXOnlyHex) {
  const info = UTF8_ENCODER.encode(`lotus/payreq/v1:ecies-aes256gcm:${recipientXOnlyHex}`);
  return hkdf(sha256, sharedX, ephemeralPubkey33, info, 32);
}

/**
 * Encrypts `envelope` as Rapture deterministic CBOR v1 into a raw binary ECIES blob:
 * `[0x01][33B compressed ephemeral pubkey][12B GCM nonce][AES-256-GCM ciphertext + 16B tag]`.
 */
export function encryptPayreqEnvelopeBytes({
  envelope,
  recipientXOnlyPubkey,
  senderSecretKey,
  sigAuxRand,
  ephemeralSecret,
  nonce,
}) {
  if (!(recipientXOnlyPubkey instanceof Uint8Array) || recipientXOnlyPubkey.length !== 32) {
    throw new Error('Expected 32-byte x-only recipient public key');
  }
  const generatedEphemeral = !ephemeralSecret;
  const ephSecret = ephemeralSecret ?? randomSecp256k1Scalar();
  const ephPub33 = secp256k1.getPublicKey(ephSecret, true);

  // Lift 32-byte x-only pubkey with even Y (0x02 prefix), matching Dart Vase & Nakamoto ecdh.
  const recipientCompressed = new Uint8Array(33);
  recipientCompressed[0] = 0x02;
  recipientCompressed.set(recipientXOnlyPubkey, 1);

  const sharedPoint = secp256k1.getSharedSecret(ephSecret, recipientCompressed, true);
  const sharedX = sharedPoint.slice(1, 33);
  const recipientHex = bytesToHex(recipientXOnlyPubkey);
  const aesKey = deriveEciesAesKey(sharedX, ephPub33, recipientHex);

  const iv = nonce ?? randomBytes(12);
  if (!(iv instanceof Uint8Array) || iv.length !== 12) {
    throw new Error('AES-GCM nonce must be 12 bytes');
  }
  const aad = concatBytes(
    Uint8Array.of(PAYREQ_CIPHER_VERSION),
    ephPub33,
    recipientXOnlyPubkey,
  );
  const plaintext = encodePayreqEnvelopeCbor(envelope, { senderSecretKey, sigAuxRand });
  const encrypted = gcm(aesKey, iv, aad).encrypt(plaintext);

  // Zero sensitive ephemeral intermediates.
  sharedX.fill(0);
  aesKey.fill(0);
  if (generatedEphemeral) ephSecret.fill(0);

  const blob = concatBytes(
    Uint8Array.of(PAYREQ_CIPHER_VERSION),
    ephPub33,
    iv,
    encrypted,
  );
  if (blob.length > PAYREQ_MAX_CIPHERTEXT_BYTES) {
    throw new Error('Encrypted envelope exceeds 8 KiB blind inbox limit');
  }
  return blob;
}

/** Encrypts `envelope` and returns base64 ciphertext for HTTP transport. */
export function encryptPayreqEnvelope(params) {
  return bytesToBase64(encryptPayreqEnvelopeBytes(params));
}

/**
 * Decrypts a raw binary ECIES blob into a Rapture deterministic CBOR v1 envelope.
 */
export function decryptPayreqEnvelopeBytes({
  blob,
  recipientSecretKey,
  recipientXOnlyPubkey,
  supportedVersion = PAYREQ_ENVELOPE_VERSION,
}) {
  if (
    !(recipientSecretKey instanceof Uint8Array)
    || recipientSecretKey.length !== 32
    || !(recipientXOnlyPubkey instanceof Uint8Array)
    || recipientXOnlyPubkey.length !== 32
  ) {
    throw new Error('Expected 32-byte recipient keypair');
  }
  if (!(blob instanceof Uint8Array) || blob.length < 62 || blob.length > PAYREQ_MAX_CIPHERTEXT_BYTES) {
    throw new Error('Ciphertext length out of bounds');
  }
  if (blob[0] !== PAYREQ_CIPHER_VERSION) {
    throw new Error(`Unsupported ciphertext version: ${blob[0]}`);
  }
  const ephPub33 = blob.slice(1, 34);
  const iv = blob.slice(34, 46);
  const ciphertextWithTag = blob.slice(46);

  const sharedPoint = secp256k1.getSharedSecret(recipientSecretKey, ephPub33, true);
  const sharedX = sharedPoint.slice(1, 33);
  const recipientHex = bytesToHex(recipientXOnlyPubkey);
  const aesKey = deriveEciesAesKey(sharedX, ephPub33, recipientHex);
  const aad = concatBytes(
    Uint8Array.of(PAYREQ_CIPHER_VERSION),
    ephPub33,
    recipientXOnlyPubkey,
  );

  let plaintext;
  try {
    plaintext = gcm(aesKey, iv, aad).decrypt(ciphertextWithTag);
  } catch {
    throw new Error('Failed to authenticate encrypted envelope');
  } finally {
    sharedX.fill(0);
    aesKey.fill(0);
  }

  if (plaintext.length > 0 && plaintext[0] === 0x7b) {
    return decodeLegacyJsonEnvelope(JSON.parse(UTF8_DECODER.decode(plaintext)));
  }
  return decodePayreqEnvelopeCbor(plaintext, { supportedVersion });
}

/** Decrypts a base64 ECIES ciphertext into a decoded envelope. */
export function decryptPayreqEnvelope({
  ciphertextBase64,
  recipientSecretKey,
  recipientXOnlyPubkey,
  supportedVersion = PAYREQ_ENVELOPE_VERSION,
}) {
  const blob = base64ToBytes(ciphertextBase64);
  return decryptPayreqEnvelopeBytes({
    blob,
    recipientSecretKey,
    recipientXOnlyPubkey,
    supportedVersion,
  });
}
