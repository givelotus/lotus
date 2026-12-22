export const AUTO_LOCK_STORAGE_KEY = 'vase.autoLockMinutes.v1';
export const DEFAULT_AUTO_LOCK_MINUTES = 15;
export const DEFAULT_AUTO_LOCK_MS = DEFAULT_AUTO_LOCK_MINUTES * 60 * 1000;

export const AUTO_LOCK_OPTIONS = Object.freeze([
  Object.freeze({ minutes: 5, label: '5 min' }),
  Object.freeze({ minutes: 15, label: '15 min' }),
  Object.freeze({ minutes: 30, label: '30 min' }),
]);

const ALLOWED_AUTO_LOCK_MINUTES = new Set(AUTO_LOCK_OPTIONS.map((opt) => opt.minutes));

function resolveStorage(storage) {
  if (storage) return storage;
  try {
    return typeof globalThis !== 'undefined' ? globalThis.localStorage ?? null : null;
  } catch {
    return null;
  }
}

export function normalizeAutoLockMinutes(raw) {
  const numeric = typeof raw === 'number' ? raw : Number.parseInt(String(raw ?? ''), 10);
  return ALLOWED_AUTO_LOCK_MINUTES.has(numeric) ? numeric : DEFAULT_AUTO_LOCK_MINUTES;
}

export function getAutoLockMinutes(storage) {
  const store = resolveStorage(storage);
  if (!store || typeof store.getItem !== 'function') return DEFAULT_AUTO_LOCK_MINUTES;
  try {
    return normalizeAutoLockMinutes(store.getItem(AUTO_LOCK_STORAGE_KEY));
  } catch {
    return DEFAULT_AUTO_LOCK_MINUTES;
  }
}

export function setAutoLockMinutes(minutes, storage) {
  const normalized = normalizeAutoLockMinutes(minutes);
  const store = resolveStorage(storage);
  if (store && typeof store.setItem === 'function') {
    try {
      store.setItem(AUTO_LOCK_STORAGE_KEY, String(normalized));
    } catch {
      // Ignore restricted storage environments; in-memory preference still applies.
    }
  }
  return normalized;
}

export function getAutoLockTimeoutMs(storage) {
  return getAutoLockMinutes(storage) * 60 * 1000;
}

/**
 * Determine whether `visibilitychange` should lock the wallet.
 *
 * Brief tab switches (especially on mobile between an app like xpi.win and
 * wallet.lotus.net) MUST NOT immediately lock the wallet when `hidden === true`.
 * Instead, the configured idle `deadline` (default 15 minutes) governs locking
 * both via timer and when returning to a tab after the deadline has passed.
 */
export function shouldAutoLockOnVisibilityChange({
  hidden,
  now = Date.now(),
  deadline = 0,
  busy = false,
} = {}) {
  if (hidden) return false;
  if (busy) return false;
  return typeof deadline === 'number' && Number.isFinite(deadline) && deadline > 0 && now >= deadline;
}
