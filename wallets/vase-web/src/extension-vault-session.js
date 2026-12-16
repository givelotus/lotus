import { bytesToHex, hexToBytes } from '@noble/hashes/utils';

export const VAULT_SESSION_STORAGE_KEY = 'vase.ext.unlockedVaultSession.v1';
export const DEFAULT_VAULT_SESSION_TTL_MS = 15 * 60 * 1000;

const SEED_HEX_RE = /^[0-9a-f]{64}$/;

export function isExtensionOriginProtocol(protocol = typeof globalThis !== 'undefined' ? globalThis.location?.protocol : undefined) {
  return typeof protocol === 'string' && /^(chrome-extension|moz-extension|safari-web-extension):$/i.test(protocol);
}

/**
 * Resolve cross-browser MV3 in-memory `storage.session` (Chrome 102+, Firefox 115+,
 * Safari 16.4+). Strictly fails closed (returns `null`) on non-extension web pages
 * and NEVER falls back to `storage.local` or `localStorage`.
 */
export function getExtensionSessionStorage(globalScope = typeof globalThis !== 'undefined' ? globalThis : {}) {
  if (!isExtensionOriginProtocol(globalScope?.location?.protocol)) {
    return null;
  }
  const session = globalScope?.browser?.storage?.session ?? globalScope?.chrome?.storage?.session ?? null;
  if (
    !session ||
    typeof session.get !== 'function' ||
    typeof session.set !== 'function' ||
    typeof session.remove !== 'function'
  ) {
    return null;
  }
  return session;
}

function isValidVaultSessionEntry(entry) {
  return Boolean(
    entry &&
      typeof entry === 'object' &&
      !Array.isArray(entry) &&
      entry.version === 1 &&
      typeof entry.seedHex === 'string' &&
      SEED_HEX_RE.test(entry.seedHex) &&
      typeof entry.checkpoint === 'string' &&
      entry.checkpoint.length > 0 &&
      typeof entry.expiresAt === 'number' &&
      Number.isFinite(entry.expiresAt),
  );
}

function resolveTtlMs(ttlMs) {
  return typeof ttlMs === 'number' && Number.isFinite(ttlMs) && ttlMs > 0
    ? ttlMs
    : DEFAULT_VAULT_SESSION_TTL_MS;
}

/**
 * Hydrate an unlocked vault session directly from a trusted in-memory payload
 * (e.g. forwarded by the MV3 Service Worker over the trusted `vase-silent`
 * runtime port into a Chrome offscreen document where `chrome.storage` is
 * unavailable). Strictly validates schema, expiry, checkpoint, and walletId.
 */
export function hydrateExtensionVaultSessionPayload(
  entry,
  {
    checkpoint,
    walletId,
    ttlMs = DEFAULT_VAULT_SESSION_TTL_MS,
    now = () => Date.now(),
  } = {},
) {
  if (!isValidVaultSessionEntry(entry)) return null;
  const currentMs = now();
  if (currentMs >= entry.expiresAt) return null;
  if (typeof checkpoint === 'string' && checkpoint && entry.checkpoint !== checkpoint) {
    return null;
  }
  if (typeof walletId === 'string' && walletId && entry.walletId && entry.walletId !== walletId) {
    return null;
  }
  const effectiveTtl = resolveTtlMs(ttlMs);
  const nextExpiresAt = currentMs + effectiveTtl;
  return {
    seed: hexToBytes(entry.seedHex),
    checkpoint: entry.checkpoint,
    walletId: entry.walletId ?? '',
    accountWallet: Boolean(entry.accountWallet),
    unlockedAt: typeof entry.unlockedAt === 'number' ? entry.unlockedAt : currentMs,
    expiresAt: nextExpiresAt,
  };
}

export async function saveExtensionVaultSession({
  seed,
  checkpoint,
  walletId = '',
  accountWallet = false,
  ttlMs = DEFAULT_VAULT_SESSION_TTL_MS,
  now = () => Date.now(),
  globalScope = typeof globalThis !== 'undefined' ? globalThis : {},
} = {}) {
  const session = getExtensionSessionStorage(globalScope);
  if (!session) return false;
  if (!(seed instanceof Uint8Array) || seed.byteLength !== 32) return false;
  if (typeof checkpoint !== 'string' || !checkpoint) return false;

  const currentMs = now();
  const effectiveTtl = resolveTtlMs(ttlMs);
  const entry = {
    version: 1,
    seedHex: bytesToHex(seed),
    checkpoint,
    walletId: typeof walletId === 'string' ? walletId : '',
    accountWallet: Boolean(accountWallet),
    unlockedAt: currentMs,
    expiresAt: currentMs + effectiveTtl,
  };
  try {
    await session.set({ [VAULT_SESSION_STORAGE_KEY]: entry });
    return true;
  } catch {
    return false;
  }
}

export async function restoreExtensionVaultSession({
  checkpoint,
  walletId,
  ttlMs = DEFAULT_VAULT_SESSION_TTL_MS,
  now = () => Date.now(),
  globalScope = typeof globalThis !== 'undefined' ? globalThis : {},
} = {}) {
  const session = getExtensionSessionStorage(globalScope);
  if (!session) return null;

  let entry;
  try {
    const stored = await session.get(VAULT_SESSION_STORAGE_KEY);
    entry = stored?.[VAULT_SESSION_STORAGE_KEY];
  } catch {
    return null;
  }
  if (entry === undefined || entry === null) return null;

  const currentMs = now();
  if (!isValidVaultSessionEntry(entry) || currentMs >= entry.expiresAt) {
    try {
      await session.remove(VAULT_SESSION_STORAGE_KEY);
    } catch {
      // Ignore transient cleanup error.
    }
    return null;
  }

  if (typeof checkpoint === 'string' && checkpoint && entry.checkpoint !== checkpoint) {
    return null;
  }
  if (typeof walletId === 'string' && walletId && entry.walletId && entry.walletId !== walletId) {
    return null;
  }

  const effectiveTtl = resolveTtlMs(ttlMs);
  const nextExpiresAt = currentMs + effectiveTtl;
  try {
    await session.set({
      [VAULT_SESSION_STORAGE_KEY]: {
        ...entry,
        expiresAt: nextExpiresAt,
      },
    });
  } catch {
    // Non-fatal: keep existing entry expiry if refresh write fails.
  }

  return {
    seed: hexToBytes(entry.seedHex),
    checkpoint: entry.checkpoint,
    walletId: entry.walletId ?? '',
    accountWallet: Boolean(entry.accountWallet),
    unlockedAt: typeof entry.unlockedAt === 'number' ? entry.unlockedAt : currentMs,
    expiresAt: nextExpiresAt,
  };
}

export async function touchExtensionVaultSession({
  checkpoint,
  walletId,
  ttlMs = DEFAULT_VAULT_SESSION_TTL_MS,
  now = () => Date.now(),
  globalScope = typeof globalThis !== 'undefined' ? globalThis : {},
} = {}) {
  const session = getExtensionSessionStorage(globalScope);
  if (!session) return false;

  let entry;
  try {
    const stored = await session.get(VAULT_SESSION_STORAGE_KEY);
    entry = stored?.[VAULT_SESSION_STORAGE_KEY];
  } catch {
    return false;
  }
  if (entry === undefined || entry === null) return false;

  const currentMs = now();
  if (!isValidVaultSessionEntry(entry) || currentMs >= entry.expiresAt) {
    try {
      await session.remove(VAULT_SESSION_STORAGE_KEY);
    } catch {
      // Ignore transient cleanup error.
    }
    return false;
  }

  const effectiveTtl = resolveTtlMs(ttlMs);
  const updated = {
    ...entry,
    ...(typeof checkpoint === 'string' && checkpoint ? { checkpoint } : {}),
    ...(typeof walletId === 'string' && walletId ? { walletId } : {}),
    expiresAt: currentMs + effectiveTtl,
  };
  try {
    await session.set({ [VAULT_SESSION_STORAGE_KEY]: updated });
    return true;
  } catch {
    return false;
  }
}

export async function clearExtensionVaultSession({
  globalScope = typeof globalThis !== 'undefined' ? globalThis : {},
} = {}) {
  const session = getExtensionSessionStorage(globalScope);
  if (!session) return false;
  try {
    await session.remove(VAULT_SESSION_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

export function subscribeExtensionVaultSessionCleared(
  onCleared,
  { globalScope = typeof globalThis !== 'undefined' ? globalThis : {} } = {},
) {
  if (typeof onCleared !== 'function' || !isExtensionOriginProtocol(globalScope?.location?.protocol)) {
    return () => {};
  }
  const storage = globalScope?.browser?.storage ?? globalScope?.chrome?.storage;
  const onChanged = storage?.onChanged;
  if (!onChanged || typeof onChanged.addListener !== 'function') {
    return () => {};
  }
  const listener = (changes, areaName) => {
    if (
      areaName === 'session' &&
      changes &&
      Object.prototype.hasOwnProperty.call(changes, VAULT_SESSION_STORAGE_KEY) &&
      changes[VAULT_SESSION_STORAGE_KEY]?.newValue === undefined
    ) {
      onCleared();
    }
  };
  onChanged.addListener(listener);
  return () => {
    try {
      onChanged.removeListener?.(listener);
    } catch {
      // Ignore cleanup errors.
    }
  };
}
