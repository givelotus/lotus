/**
 * Web Push (VAPID) client with BIP-340 Schnorr proof-of-possession anti-hijack
 * registration and privacy-preserving Coarse Location (OFF by default, deferred
 * 3-day first-use consent prompt, 5–15 km client-side noise).
 *
 * Targets canonical `/api/v1/push/*` routes via the unified Vase server config.
 */

import { schnorr } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';
import { getVaseServerEndpoints } from './server-config.js';

/** Exact user-facing consent copy displayed before requesting OS/browser location access. */
export const COARSE_LOCATION_CONSENT_COPY =
  'Lotus Vase would like to send coarse location data for you to help protect ' +
  'your wallet from teleportation, and also to send out localized notifications.';

/** Minimum delay after first launch before presenting the opt-in coarse-location prompt. */
export const COARSE_LOCATION_PROMPT_DELAY_MS = 3 * 24 * 60 * 60 * 1000;

/** Default client-side noise radius bounds (5 km to 15 km). */
export const DEFAULT_MIN_NOISE_METERS = 5000;
export const DEFAULT_MAX_NOISE_METERS = 15000;

const EARTH_RADIUS_METERS = 6371008.8;
const XONLY_HEX_REGEX = /^[0-9a-f]{64}$/;
const COMPRESSED_PUBKEY_HEX_REGEX = /^0[23][0-9a-f]{64}$/;
const TOPIC_HASH_HEX_REGEX = /^[0-9a-f]{64}$/;

export const PUSH_CONSENT_STORAGE_KEY = 'vase.push.coarseLocationConsent';
export const PUSH_FIRST_SEEN_STORAGE_KEY = 'vase.push.firstSeenAt';
export const PUSH_CONSENT_PROMPTED_STORAGE_KEY = 'vase.push.consentPrompted';
export const PUSH_DEVICE_ID_STORAGE_KEY = 'vase.push.deviceId';

function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function cryptoRandomUnit() {
  const buf = new Uint32Array(2);
  globalThis.crypto.getRandomValues(buf);
  // 53-bit uniform float in [0, 1)
  const hi = buf[0] >>> 5; // 27 bits
  const lo = buf[1] >>> 6; // 26 bits
  return (hi * 67108864 + lo) / 9007199254740992;
}

/**
 * Normalizes a 32-byte x-only or 33-byte compressed secp256k1 public key
 * (Uint8Array or hex string) to a 64-char lowercase x-only hex string.
 */
export function normalizeXOnlyPubkeyHex(pubkey) {
  let hex;
  if (pubkey instanceof Uint8Array) {
    if (pubkey.byteLength === 32) {
      hex = bytesToHex(pubkey);
    } else if (pubkey.byteLength === 33 && (pubkey[0] === 0x02 || pubkey[0] === 0x03)) {
      hex = bytesToHex(pubkey.subarray(1));
    } else {
      throw new Error('Public key must be 32-byte x-only or 33-byte compressed.');
    }
  } else if (typeof pubkey === 'string') {
    const clean = pubkey.trim().toLowerCase();
    if (XONLY_HEX_REGEX.test(clean)) {
      hex = clean;
    } else if (COMPRESSED_PUBKEY_HEX_REGEX.test(clean)) {
      hex = clean.slice(2);
    } else {
      throw new Error('Public key hex must be 64-hex x-only or 66-hex compressed.');
    }
  } else {
    throw new Error('Public key must be a Uint8Array or hex string.');
  }
  return hex;
}

/**
 * Computes the opaque Payment Code push topic hash:
 * `sha256("payreq:" + pubkeyXOnlyHex)` (64 lowercase hex chars).
 * Matches `web/lotus-net/hosting/members/go/internal/bip340.TopicHash("payreq", pk)`
 * and Dart Vase `payreqTopicHashForPaymentCode`.
 */
export function computePaymentCodeTopicHash(scanPubkey) {
  const pk = normalizeXOnlyPubkeyHex(scanPubkey);
  return bytesToHex(sha256(utf8ToBytes(`payreq:${pk}`)));
}

/**
 * Computes the 32-byte BIP-340 Schnorr proof-of-possession digest:
 * `sha256("lotus/push/v1:subscribe:" + deviceId + ":" + topicHash + ":" + nonce)`.
 */
export function computePushSubscribeProofDigest(deviceId, topicHash, nonce) {
  const cleanDevice = String(deviceId ?? '').trim();
  const cleanTopic = String(topicHash ?? '').trim().toLowerCase();
  const cleanNonce = String(nonce ?? '').trim();
  if (!cleanDevice || !TOPIC_HASH_HEX_REGEX.test(cleanTopic) || !cleanNonce) {
    throw new Error('Valid deviceId, 64-hex topicHash, and nonce are required.');
  }
  return sha256(
    utf8ToBytes(`lotus/push/v1:subscribe:${cleanDevice}:${cleanTopic}:${cleanNonce}`),
  );
}

/**
 * Signs a BIP-340 Schnorr proof-of-possession binding `(deviceId, topicHash, nonce)`
 * to the wallet's Payment Code scan private key.
 */
export function signPushSubscribeProof({
  secretKey,
  pubkeyXOnly,
  deviceId,
  topicHash,
  nonce,
}) {
  const skBytes =
    secretKey instanceof Uint8Array
      ? secretKey
      : typeof secretKey === 'string' && /^[0-9a-fA-F]{64}$/.test(secretKey.trim())
        ? hexToBytes(secretKey.trim().toLowerCase())
        : null;
  if (!skBytes || skBytes.byteLength !== 32) {
    throw new Error('A 32-byte secp256k1 secret key is required for push PoP.');
  }
  const derivedPubkeyHex = bytesToHex(schnorr.getPublicKey(skBytes));
  const resolvedPubkeyHex = pubkeyXOnly
    ? normalizeXOnlyPubkeyHex(pubkeyXOnly)
    : derivedPubkeyHex;
  if (resolvedPubkeyHex !== derivedPubkeyHex) {
    throw new Error('Provided pubkeyXOnly does not match secretKey.');
  }
  const resolvedTopicHash = topicHash
    ? String(topicHash).trim().toLowerCase()
    : computePaymentCodeTopicHash(resolvedPubkeyHex);
  const cleanNonce = String(nonce ?? '').trim();
  const digest = computePushSubscribeProofDigest(deviceId, resolvedTopicHash, cleanNonce);
  const sigBytes = schnorr.sign(digest, skBytes);
  return {
    pubkeyXOnly: resolvedPubkeyHex,
    nonce: cleanNonce,
    signature: bytesToHex(sigBytes),
    topicHash: resolvedTopicHash,
  };
}

/**
 * Verifies a BIP-340 Schnorr push subscription proof-of-possession.
 */
export function verifyPushSubscribeProof({ proof, deviceId }) {
  if (!proof || typeof proof !== 'object') return false;
  try {
    const pk = normalizeXOnlyPubkeyHex(proof.pubkeyXOnly);
    const topicHash = String(proof.topicHash ?? '').trim().toLowerCase();
    const expectedTopicHash = computePaymentCodeTopicHash(pk);
    if (topicHash !== expectedTopicHash) return false;
    const digest = computePushSubscribeProofDigest(deviceId, topicHash, proof.nonce);
    return schnorr.verify(proof.signature, digest, pk);
  } catch {
    return false;
  }
}

/**
 * Decodes a base64url VAPID public key into a Uint8Array for `PushManager.subscribe`.
 */
export function urlBase64ToUint8Array(base64Url) {
  const clean = String(base64Url ?? '').trim();
  if (!clean) throw new Error('VAPID public key is empty.');
  const padding = '='.repeat((4 - (clean.length % 4)) % 4);
  const base64 = (clean + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw =
    typeof globalThis.atob === 'function'
      ? globalThis.atob(base64)
      : Buffer.from(base64, 'base64').toString('binary');
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    out[i] = raw.charCodeAt(i);
  }
  return out;
}

export class PushApiError extends Error {
  constructor(status, message) {
    super(message || `Push API request failed (${status})`);
    this.status = status;
  }
}

/**
 * Fetches server push capabilities and VAPID public key from
 * `GET /api/v1/push/vapid-public-key`.
 */
export async function fetchPushCapabilities({
  serverOrigin,
  fetchImpl = globalThis.fetch,
} = {}) {
  const endpoints = getVaseServerEndpoints(serverOrigin);
  const res = await fetchImpl(endpoints.pushVapidPublicKey, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new PushApiError(res.status, `Failed to fetch VAPID public key (${res.status})`);
  }
  const data = await res.json();
  return {
    vapidPublicKey: typeof data?.vapidPublicKey === 'string' ? data.vapidPublicKey.trim() : '',
    transports: Array.isArray(data?.transports) ? data.transports.map(String) : [],
  };
}

/**
 * Requests a single-use anti-hijack challenge nonce from
 * `POST /api/v1/push/challenge` (falling back to `GET` on 405).
 */
export async function fetchPushChallenge({
  serverOrigin,
  deviceId,
  fetchImpl = globalThis.fetch,
} = {}) {
  const endpoints = getVaseServerEndpoints(serverOrigin);
  let res = await fetchImpl(endpoints.pushChallenge, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(deviceId ? { deviceId } : {}),
  });
  if (res.status === 405) {
    res = await fetchImpl(endpoints.pushChallenge, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
  }
  if (!res.ok) {
    throw new PushApiError(res.status, `Failed to fetch push challenge (${res.status})`);
  }
  const data = await res.json();
  const nonce = typeof data?.nonce === 'string' ? data.nonce.trim() : '';
  if (!nonce) {
    throw new Error('Push challenge response is missing a nonce.');
  }
  return {
    nonce,
    expiresAt: typeof data?.expiresAt === 'string' ? data.expiresAt : '',
  };
}

/**
 * Subscribes the browser `ServiceWorkerRegistration.pushManager` using the
 * server's VAPID public key and returns `{ endpoint, p256dh, authSecret }`.
 */
export async function subscribeBrowserPushManager({
  registration,
  vapidPublicKey,
}) {
  if (!registration?.pushManager) {
    throw new Error('Browser PushManager is not available.');
  }
  let sub = await registration.pushManager.getSubscription();
  if (!sub) {
    sub = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
    });
  }
  const json = typeof sub.toJSON === 'function' ? sub.toJSON() : sub;
  const endpoint = String(json?.endpoint ?? '').trim();
  const p256dh = String(json?.keys?.p256dh ?? '').trim();
  const authSecret = String(json?.keys?.auth ?? '').trim();
  if (!endpoint || !p256dh || !authSecret) {
    throw new Error('Browser PushSubscription is missing endpoint or encryption keys.');
  }
  return { endpoint, p256dh, authSecret };
}

/**
 * Registers a Web Push (VAPID) subscription bound to the wallet's opaque
 * Payment Code topic hash with BIP-340 Schnorr proof-of-possession against:
 *   1. `GET /api/v1/push/vapid-public-key` (when using `registration`)
 *   2. `POST /api/v1/push/challenge`
 *   3. `POST /api/v1/push/subscriptions`
 */
export async function registerWebPushSubscription({
  serverOrigin,
  deviceId,
  endpoint,
  p256dh,
  authSecret,
  registration,
  secretKey,
  pubkeyXOnly,
  topicHash,
  location = null,
  storage,
  fetchImpl = globalThis.fetch,
}) {
  const resolvedDeviceId = deviceId || getOrCreatePushDeviceId(storage);
  let subEndpoint = endpoint;
  let subP256dh = p256dh;
  let subAuthSecret = authSecret;

  if ((!subEndpoint || !subP256dh || !subAuthSecret) && registration) {
    const caps = await fetchPushCapabilities({ serverOrigin, fetchImpl });
    if (!caps.vapidPublicKey) {
      throw new Error('Server did not advertise a VAPID public key.');
    }
    const browserSub = await subscribeBrowserPushManager({
      registration,
      vapidPublicKey: caps.vapidPublicKey,
    });
    subEndpoint = browserSub.endpoint;
    subP256dh = browserSub.p256dh;
    subAuthSecret = browserSub.authSecret;
  }

  if (!subEndpoint || !subP256dh || !subAuthSecret) {
    throw new Error('Web Push subscription requires endpoint, p256dh, and authSecret.');
  }

  const { nonce } = await fetchPushChallenge({
    serverOrigin,
    deviceId: resolvedDeviceId,
    fetchImpl,
  });

  const proof = signPushSubscribeProof({
    secretKey,
    pubkeyXOnly,
    deviceId: resolvedDeviceId,
    topicHash,
    nonce,
  });

  const body = {
    deviceId: resolvedDeviceId,
    transport: 'vapid',
    endpoint: subEndpoint,
    p256dh: subP256dh,
    authSecret: subAuthSecret,
    topics: [proof.topicHash],
    proof,
  };
  if (location && Number.isFinite(location.lat) && Number.isFinite(location.lon)) {
    body.location = { lat: location.lat, lon: location.lon };
  }

  const endpoints = getVaseServerEndpoints(serverOrigin);
  const res = await fetchImpl(endpoints.pushSubscriptions, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new PushApiError(res.status, `Failed to register push subscription (${res.status})`);
  }
  const data = await res.json();
  return {
    deviceId: typeof data?.deviceId === 'string' ? data.deviceId : resolvedDeviceId,
    topics: typeof data?.topics === 'number' ? data.topics : 1,
    expiresAt: typeof data?.expiresAt === 'string' ? data.expiresAt : '',
    topicHash: proof.topicHash,
    proof,
  };
}

/**
 * Unregisters a device push subscription (all topics, or a specific `topicHash`)
 * via `DELETE /api/v1/push/subscriptions/:deviceId`.
 */
export async function unregisterWebPushSubscription({
  serverOrigin,
  deviceId,
  topicHash,
  fetchImpl = globalThis.fetch,
}) {
  if (!deviceId) {
    throw new Error('deviceId is required to unregister push subscription.');
  }
  const endpoints = getVaseServerEndpoints(serverOrigin);
  const res = await fetchImpl(endpoints.pushSubscription(deviceId, topicHash), {
    method: 'DELETE',
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new PushApiError(res.status, `Failed to unregister push subscription (${res.status})`);
  }
  const data = await res.json().catch(() => ({}));
  return typeof data?.deleted === 'number' ? data.deleted : 0;
}

/**
 * Computes great-circle distance in meters between two WGS-84 coordinates.
 */
export function haversineMeters(lat1, lon1, lat2, lon2) {
  const degToRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * degToRad;
  const dLon = (lon2 - lon1) * degToRad;
  const rLat1 = lat1 * degToRad;
  const rLat2 = lat2 * degToRad;
  const sinDLat = Math.sin(dLat / 2);
  const sinDLon = Math.sin(dLon / 2);
  let a = sinDLat * sinDLat + Math.cos(rLat1) * Math.cos(rLat2) * sinDLon * sinDLon;
  if (a > 1) a = 1;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.sqrt(a));
}

/**
 * Adds local client-side random noise (5–15 km offset by default) to raw GPS
 * coordinates before any location leaves the device.
 */
export function addCoarseLocationNoise({
  lat,
  lon,
  minRadiusMeters = DEFAULT_MIN_NOISE_METERS,
  maxRadiusMeters = DEFAULT_MAX_NOISE_METERS,
  random = cryptoRandomUnit,
}) {
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
    throw new RangeError('lat must be within [-90, 90]');
  }
  if (!Number.isFinite(lon) || lon < -180 || lon > 180) {
    throw new RangeError('lon must be within [-180, 180]');
  }
  if (
    !Number.isFinite(minRadiusMeters) ||
    !Number.isFinite(maxRadiusMeters) ||
    minRadiusMeters <= 0 ||
    maxRadiusMeters < minRadiusMeters
  ) {
    throw new RangeError('invalid noise radius bounds');
  }

  const distanceMeters =
    minRadiusMeters + random() * (maxRadiusMeters - minRadiusMeters);
  const bearing = random() * 2 * Math.PI;
  const angularDistance = distanceMeters / EARTH_RADIUS_METERS;

  const degToRad = Math.PI / 180;
  const radToDeg = 180 / Math.PI;

  const lat1 = lat * degToRad;
  const lon1 = lon * degToRad;

  const sinLat2 = Math.max(
    -1,
    Math.min(
      1,
      Math.sin(lat1) * Math.cos(angularDistance) +
        Math.cos(lat1) * Math.sin(angularDistance) * Math.cos(bearing),
    ),
  );
  const lat2 = Math.asin(sinLat2);

  const y = Math.sin(bearing) * Math.sin(angularDistance) * Math.cos(lat1);
  const x = Math.cos(angularDistance) - Math.sin(lat1) * Math.sin(lat2);
  let lon2 = (lon1 + Math.atan2(y, x)) * radToDeg;

  while (lon2 > 180) lon2 -= 360;
  while (lon2 < -180) lon2 += 360;

  return {
    lat: Math.max(-90, Math.min(90, lat2 * radToDeg)),
    lon: lon2,
  };
}

/**
 * Returns `true`, `false`, or `null` (unanswered — OFF by default).
 */
export function getCoarseLocationConsent(storage) {
  const store = resolveStorage(storage);
  try {
    const raw = store?.getItem?.(PUSH_CONSENT_STORAGE_KEY);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
  } catch {
    // Ignore storage failures.
  }
  return null;
}

/**
 * Returns whether Coarse Location is currently enabled (strictly OFF by default).
 */
export function isCoarseLocationEnabled(storage) {
  return getCoarseLocationConsent(storage) === true;
}

/**
 * Persists the user's Coarse Location preference and marks the deferred prompt
 * as answered so it never re-prompts.
 */
export function setCoarseLocationConsent(enabled, storage) {
  const store = resolveStorage(storage);
  const val = Boolean(enabled);
  try {
    store?.setItem?.(PUSH_CONSENT_STORAGE_KEY, val ? 'true' : 'false');
    store?.setItem?.(PUSH_CONSENT_PROMPTED_STORAGE_KEY, 'true');
  } catch {
    // Ignore storage failures.
  }
  return val;
}

export function getFirstSeenAt(storage) {
  const store = resolveStorage(storage);
  try {
    const raw = store?.getItem?.(PUSH_FIRST_SEEN_STORAGE_KEY);
    if (!raw) return null;
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : null;
  } catch {
    return null;
  }
}

export function setFirstSeenAt(timestampMs, storage) {
  const store = resolveStorage(storage);
  const iso = new Date(timestampMs).toISOString();
  try {
    store?.setItem?.(PUSH_FIRST_SEEN_STORAGE_KEY, iso);
  } catch {
    // Ignore storage failures.
  }
  return timestampMs;
}

export function getConsentPrompted(storage) {
  const store = resolveStorage(storage);
  try {
    return store?.getItem?.(PUSH_CONSENT_PROMPTED_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setConsentPrompted(prompted, storage) {
  const store = resolveStorage(storage);
  try {
    store?.setItem?.(PUSH_CONSENT_PROMPTED_STORAGE_KEY, prompted ? 'true' : 'false');
  } catch {
    // Ignore storage failures.
  }
}

/**
 * Evaluates whether Vase should show the deferred Coarse Location consent modal:
 * - OFF by default on fresh installs.
 * - Records `firstSeenAt` on day 0 and returns `false`.
 * - Never re-prompts once the user has answered or toggled manually.
 * - Returns `true` only once `now - firstSeenAt >= 3 days` and unanswered.
 */
export function shouldPromptCoarseLocation({ storage, now = Date.now() } = {}) {
  const existing = getCoarseLocationConsent(storage);
  if (existing !== null) return false;
  if (getConsentPrompted(storage)) return false;

  const firstSeen = getFirstSeenAt(storage);
  if (firstSeen === null) {
    setFirstSeenAt(now, storage);
    return false;
  }
  return now - firstSeen >= COARSE_LOCATION_PROMPT_DELAY_MS;
}

/**
 * Returns or generates a persistent opaque device identifier (`vase-<32-hex>`).
 */
export function getOrCreatePushDeviceId(storage) {
  const store = resolveStorage(storage);
  try {
    const existing = store?.getItem?.(PUSH_DEVICE_ID_STORAGE_KEY);
    if (existing && existing.length >= 8) {
      return existing;
    }
  } catch {
    // Ignore storage failures.
  }
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  const generated = `vase-${bytesToHex(bytes)}`;
  try {
    store?.setItem?.(PUSH_DEVICE_ID_STORAGE_KEY, generated);
  } catch {
    // Ignore storage failures.
  }
  return generated;
}
