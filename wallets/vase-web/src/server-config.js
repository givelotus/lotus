/**
 * Unified Vase server origin configuration driving all canonical `/api/v1/*`
 * backend services:
 * - `/api/v1/oracle/rates`
 * - `/api/v1/pair/:sessionId`
 * - `/api/v1/push/{vapid-public-key,challenge,subscriptions}`
 * - `/api/v1/payreq/{inbox,tokens}`
 * - `/api/v1/backups` & `/api/v1/backup-profiles`
 *
 * Defaults to `https://wallet.lotus.net` (matching Dart Vase `VaseServerConfig`).
 */

export const DEFAULT_VASE_SERVER_ORIGIN = 'https://wallet.lotus.net';
export const VASE_SERVER_ORIGIN_STORAGE_KEY = 'vase-server-origin:1';
export const LEGACY_PAIRING_BOUNCER_STORAGE_KEY = 'vase-pairing-bouncer-url:1';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function isLoopbackHost(host) {
  return LOOPBACK_HOSTS.has(String(host ?? '').trim().toLowerCase());
}

/**
 * Validates and normalizes a user-supplied Vase server origin.
 * Accepts HTTPS origins (any host) or HTTP origins on loopback hosts only
 * (`localhost`, `127.0.0.1`, `::1`) for local development.
 * Returns a clean `scheme://host[:port]` string without trailing slash, or null.
 */
export function sanitizeVaseServerOrigin(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return null;
  const candidate = trimmed.includes('://') ? trimmed : `https://${trimmed}`;
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (!parsed.hostname || parsed.username || parsed.password) {
    return null;
  }
  if (parsed.search || parsed.hash) {
    return null;
  }
  if (parsed.pathname && !/^\/+$/.test(parsed.pathname)) {
    return null;
  }
  if (parsed.protocol === 'http:' && !isLoopbackHost(parsed.hostname)) {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }
  return parsed.origin;
}

/**
 * Returns a concise human-readable host (plus non-default port) for Settings display.
 */
export function formatVaseServerDisplayHost(origin = DEFAULT_VASE_SERVER_ORIGIN) {
  const clean = sanitizeVaseServerOrigin(origin) ?? DEFAULT_VASE_SERVER_ORIGIN;
  try {
    const parsed = new URL(clean);
    return parsed.host || clean;
  } catch {
    return clean;
  }
}

/**
 * Reads the persisted unified Vase server origin (falling back to any previously
 * stored pairing bouncer origin, then `https://wallet.lotus.net`).
 */
export function getVaseServerOrigin(storage) {
  const store = resolveStorage(storage);
  try {
    const raw =
      store?.getItem?.(VASE_SERVER_ORIGIN_STORAGE_KEY) ??
      store?.getItem?.(LEGACY_PAIRING_BOUNCER_STORAGE_KEY);
    const clean = sanitizeVaseServerOrigin(raw);
    if (clean) return clean;
  } catch {
    // Ignore storage access failures.
  }
  return DEFAULT_VASE_SERVER_ORIGIN;
}

/**
 * Validates and persists the unified Vase server origin. Passing an empty string
 * or `DEFAULT_VASE_SERVER_ORIGIN` resets to the default server.
 */
export function setVaseServerOrigin(rawOrigin, storage) {
  const store = resolveStorage(storage);
  const trimmed = typeof rawOrigin === 'string' ? rawOrigin.trim() : '';
  if (!trimmed) {
    return resetVaseServerOrigin(store);
  }
  const clean = sanitizeVaseServerOrigin(trimmed);
  if (!clean) {
    throw new Error(
      'Enter a valid HTTPS server URL (or http://localhost for development).',
    );
  }
  if (clean === DEFAULT_VASE_SERVER_ORIGIN) {
    return resetVaseServerOrigin(store);
  }
  try {
    store?.setItem?.(VASE_SERVER_ORIGIN_STORAGE_KEY, clean);
    store?.removeItem?.(LEGACY_PAIRING_BOUNCER_STORAGE_KEY);
  } catch {
    // Ignore storage access failures.
  }
  return clean;
}

/**
 * Clears any custom server override and restores `DEFAULT_VASE_SERVER_ORIGIN`.
 */
export function resetVaseServerOrigin(storage) {
  const store = resolveStorage(storage);
  try {
    store?.removeItem?.(VASE_SERVER_ORIGIN_STORAGE_KEY);
    store?.removeItem?.(LEGACY_PAIRING_BOUNCER_STORAGE_KEY);
  } catch {
    // Ignore storage access failures.
  }
  return DEFAULT_VASE_SERVER_ORIGIN;
}

/**
 * Builds the canonical `/api/v1/<service>/<resource>` endpoint map for a given
 * server origin (or the currently persisted origin when omitted).
 */
export function getVaseServerEndpoints(originOrStorage) {
  const origin =
    typeof originOrStorage === 'string'
      ? sanitizeVaseServerOrigin(originOrStorage) ?? DEFAULT_VASE_SERVER_ORIGIN
      : getVaseServerOrigin(originOrStorage);
  return Object.freeze({
    origin,
    displayHost: formatVaseServerDisplayHost(origin),
    oracleRates: `${origin}/api/v1/oracle/rates`,
    oracleRatesAt(unixSec) {
      return `${origin}/api/v1/oracle/rates?at=${encodeURIComponent(String(unixSec))}`;
    },
    pairBase: `${origin}/api/v1/pair`,
    pairSession(sessionId) {
      return `${origin}/api/v1/pair/${encodeURIComponent(sessionId)}`;
    },
    pushVapidPublicKey: `${origin}/api/v1/push/vapid-public-key`,
    pushChallenge: `${origin}/api/v1/push/challenge`,
    pushSubscriptions: `${origin}/api/v1/push/subscriptions`,
    pushSubscription(deviceId, topicHash) {
      const query = topicHash
        ? `?topicHash=${encodeURIComponent(topicHash)}`
        : '';
      return `${origin}/api/v1/push/subscriptions/${encodeURIComponent(deviceId)}${query}`;
    },
    payreqInbox: `${origin}/api/v1/payreq/inbox`,
    payreqTokens: `${origin}/api/v1/payreq/tokens`,
    claims: `${origin}/api/v1/claims`,
    claimRecord(id) {
      return `${origin}/api/v1/claims/${encodeURIComponent(id)}`;
    },
    backups: `${origin}/api/v1/backups`,
    backupProfiles: `${origin}/api/v1/backup-profiles`,
    backupRecord(profileId, walletId) {
      return `${origin}/api/v1/backups/${encodeURIComponent(profileId)}/${encodeURIComponent(walletId)}`;
    },
  });
}
