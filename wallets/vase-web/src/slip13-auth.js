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
export const ALLOWED_UNIVERSAL_AUTH_ACTIONS = Object.freeze(['login', 'signup', 'link', 'payout', 'login+payout']);
export const ALLOWED_AUTH_RESPONSE_MODES = Object.freeze(['fragment', 'post', 'message-channel']);
export const DEFAULT_POST_CALLBACK_TIMEOUT_MS = 10_000;
export const MAX_POST_CALLBACK_RETRIES = 1;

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

function createAuthError(code, message, extra = {}) {
  const err = new Error(message);
  err.code = code;
  Object.assign(err, extra);
  return err;
}

function normalizePayoutEntries(payouts) {
  if (!payouts) return [];
  const entries = Array.isArray(payouts) ? payouts : Object.entries(payouts);
  const normalized = [];
  for (const [rawChainId, rawDest] of entries) {
    const chainId = String(rawChainId ?? '').trim();
    const destination = String(rawDest ?? '').trim();
    if (!chainId || !destination || /[\r\n:]/.test(destination)) {
      throw createAuthError('INVALID_REQUEST', 'Invalid payout binding entry.');
    }
    normalized.push([chainId, destination]);
  }
  normalized.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return normalized;
}

export function canonicalAuthChallenge({
  origin,
  nonce,
  issuedAt,
  expiresAt,
  action = 'login',
  payouts,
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
  if (!ALLOWED_AUTH_ACTIONS.includes(action) && action !== 'login+payout') {
    throw new Error(`Unsupported authentication action: ${action}`);
  }
  const lines = [
    BROWSER_CONNECT_AUTH_TAG,
    `origin:${canonicalOrigin}`,
    `nonce:${nonce.trim()}`,
    `issuedAt:${issuedAt}`,
    `expiresAt:${expiresAt}`,
    `action:${action}`,
  ];
  if (action === 'login+payout') {
    const payoutEntries = normalizePayoutEntries(payouts);
    if (payoutEntries.length === 0) {
      throw createAuthError('INVALID_REQUEST', 'action=login+payout requires at least one payout destination.');
    }
    for (const [chainId, destination] of payoutEntries) {
      lines.push(`payout:${chainId}:${destination}`);
    }
  }
  return lines.join('\n');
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
  payouts,
  statement,
  index = 0,
  now = Date.now(),
  auxRand,
}) {
  const canonical = canonicalAuthChallenge({
    origin,
    nonce,
    issuedAt,
    expiresAt,
    action,
    payouts,
    statement,
  });
  if (Date.parse(expiresAt) <= now) {
    throw createAuthError('EXPIRED_REQUEST', 'Authentication challenge has expired.');
  }
  const keypair = deriveSlip13Keypair(seed, origin, index);
  try {
    const digest = taggedHash(BROWSER_CONNECT_AUTH_TAG, canonical);
    const sig = auxRand ? schnorr.sign(digest, keypair.privateKey, auxRand) : schnorr.sign(digest, keypair.privateKey);
    const result = {
      scheme: BROWSER_CONNECT_AUTH_TAG,
      pubkey: keypair.publicKeyHex,
      signature: bytesToHex(sig),
      origin: keypair.origin,
      nonce: nonce.trim(),
      issuedAt,
      expiresAt,
      action,
    };
    if (action === 'login+payout') {
      result.chainAddresses = Object.fromEntries(normalizePayoutEntries(payouts));
    }
    return result;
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
  payouts,
  chainAddresses,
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
      payouts: payouts ?? chainAddresses,
      statement,
    });
    return schnorr.verify(hexToBytes(signature), digest, hexToBytes(pubkey));
  } catch {
    return false;
  }
}

export function validateAuthCallbackUrl(rawOrigin, rawCallback, { allowLoopback = false } = {}) {
  let canonicalOrigin;
  try {
    canonicalOrigin = normalizeAuthOrigin(rawOrigin);
  } catch (err) {
    throw createAuthError('ORIGIN_MISMATCH', err.message);
  }
  const originUrl = new URL(canonicalOrigin);
  const isLoopback = (url) => url.protocol === 'http:'
    && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
  if (originUrl.protocol !== 'https:' && !(allowLoopback && isLoopback(originUrl))) {
    throw createAuthError('ORIGIN_MISMATCH', 'Authentication origin must use HTTPS.');
  }

  if (typeof rawCallback !== 'string' || !rawCallback.trim() || rawCallback.trim().length > 512) {
    throw createAuthError('CALLBACK_REJECTED', 'A valid HTTPS callback URL is required.');
  }
  let callbackUrl;
  try {
    callbackUrl = new URL(rawCallback.trim());
  } catch {
    throw createAuthError('CALLBACK_REJECTED', 'Callback must be a valid URL.');
  }
  if (
    callbackUrl.username
    || callbackUrl.password
    || callbackUrl.hash
    || (callbackUrl.protocol !== 'https:' && !(allowLoopback && isLoopback(callbackUrl)))
    || callbackUrl.origin !== originUrl.origin
  ) {
    throw createAuthError(
      'CALLBACK_REJECTED',
      'Callback URL must be an HTTPS URL on the exact requesting origin without credentials or fragments.',
    );
  }
  return { origin: canonicalOrigin, callback: callbackUrl.toString() };
}

export function encodeBase64UrlJson(value) {
  const bytes = utf8ToBytes(JSON.stringify(value));
  let base64;
  if (typeof globalThis.Buffer === 'function') {
    base64 = globalThis.Buffer.from(bytes).toString('base64');
  } else {
    let binary = '';
    for (let i = 0; i < bytes.length; i += 1) {
      binary += String.fromCharCode(bytes[i]);
    }
    base64 = globalThis.btoa(binary);
  }
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function buildAuthFragmentUrl({
  callback,
  origin,
  state,
  status = 'ok',
  result,
  error,
  allowLoopback = false,
}) {
  const { callback: cleanCallback } = validateAuthCallbackUrl(origin, callback, { allowLoopback });
  const cleanState = String(state ?? '').trim();
  if (!cleanState) {
    throw createAuthError('INVALID_REQUEST', 'state is required for callback delivery.');
  }
  const params = new URLSearchParams();
  params.set('state', cleanState);
  if (status === 'ok') {
    if (!result || typeof result !== 'object') {
      throw createAuthError('INTERNAL_ERROR', 'Missing authentication result payload.');
    }
    params.set('status', 'ok');
    params.set('result', encodeBase64UrlJson(result));
  } else {
    params.set('status', 'error');
    params.set('code', String(error?.code || 'INTERNAL_ERROR'));
    params.set('message', String(error?.message || 'Authentication failed.'));
  }
  return `${cleanCallback}#${params.toString()}`;
}

export async function postAuthCallback({
  callback,
  origin,
  state,
  status = 'ok',
  result,
  error,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_POST_CALLBACK_TIMEOUT_MS,
  maxRetries = MAX_POST_CALLBACK_RETRIES,
  allowLoopback = false,
}) {
  const { callback: cleanCallback } = validateAuthCallbackUrl(origin, callback, { allowLoopback });
  const cleanState = String(state ?? '').trim();
  if (!cleanState) {
    throw createAuthError('INVALID_REQUEST', 'state is required for callback delivery.');
  }
  if (typeof fetchImpl !== 'function') {
    throw createAuthError('INTERNAL_ERROR', 'Fetch API is unavailable.');
  }

  const body = status === 'ok'
    ? {
        protocol: BROWSER_CONNECT_PROTOCOL,
        state: cleanState,
        status: 'ok',
        result,
      }
    : {
        protocol: BROWSER_CONNECT_PROTOCOL,
        state: cleanState,
        status: 'error',
        error: {
          code: String(error?.code || 'INTERNAL_ERROR'),
          message: String(error?.message || 'Authentication failed.'),
        },
      };

  const allowedRetries = Math.min(Math.max(0, Math.trunc(maxRetries)), MAX_POST_CALLBACK_RETRIES);
  let lastError;

  for (let attempt = 1; attempt <= 1 + allowedRetries; attempt += 1) {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller && timeoutMs > 0
      ? setTimeout(() => controller.abort(new Error('Callback request timed out.')), timeoutMs)
      : null;
    try {
      const response = await fetchImpl(cleanCallback, {
        method: 'POST',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'Cache-Control': 'no-store',
        },
        body: JSON.stringify(body),
        signal: controller?.signal,
      });

      if (response.status >= 200 && response.status < 300) {
        return {
          ok: true,
          status: response.status,
          attempts: attempt,
        };
      }

      // Normative rule: MUST NOT retry 4xx responses.
      if (response.status >= 400 && response.status < 500) {
        throw createAuthError(
          'CALLBACK_HTTP_ERROR',
          `Site rejected the sign-in response (HTTP ${response.status}).`,
          { httpStatus: response.status, attempts: attempt, retryable: false },
        );
      }

      lastError = createAuthError(
        'CALLBACK_HTTP_ERROR',
        `Site callback returned HTTP ${response.status}.`,
        { httpStatus: response.status, attempts: attempt, retryable: true },
      );
    } catch (err) {
      if (err?.retryable === false) throw err;
      lastError = err?.code
        ? err
        : createAuthError('NETWORK_ERROR', err?.message || 'Unable to reach site callback.', { attempts: attempt });
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  throw lastError ?? createAuthError('NETWORK_ERROR', 'Unable to deliver sign-in response.');
}

export async function deliverAuthResponse({
  responseMode = 'fragment',
  callback,
  origin,
  state,
  status = 'ok',
  result,
  error,
  port,
  requestId,
  fetchImpl,
  timeoutMs = DEFAULT_POST_CALLBACK_TIMEOUT_MS,
  maxRetries = MAX_POST_CALLBACK_RETRIES,
  allowLoopback = false,
}) {
  if (responseMode === 'message-channel') {
    if (!port || typeof port.postMessage !== 'function') {
      throw createAuthError('INTERNAL_ERROR', 'MessagePort is required for extension delivery.');
    }
    const envelope = status === 'ok'
      ? { protocol: BROWSER_CONNECT_PROTOCOL, id: requestId, result }
      : {
          protocol: BROWSER_CONNECT_PROTOCOL,
          id: requestId,
          error: {
            code: String(error?.code || 'INTERNAL_ERROR'),
            message: String(error?.message || 'Authentication failed.'),
          },
        };
    port.postMessage(envelope);
    return { mode: 'message-channel', id: requestId };
  }

  if (responseMode === 'fragment') {
    const redirectUrl = buildAuthFragmentUrl({
      callback,
      origin,
      state,
      status,
      result,
      error,
      allowLoopback,
    });
    return { mode: 'fragment', redirectUrl };
  }

  if (responseMode === 'post') {
    const delivery = await postAuthCallback({
      callback,
      origin,
      state,
      status,
      result,
      error,
      fetchImpl,
      timeoutMs,
      maxRetries,
      allowLoopback,
    });
    return { mode: 'post', ...delivery };
  }

  throw createAuthError('INVALID_REQUEST', `Unsupported responseMode: ${responseMode}`);
}
