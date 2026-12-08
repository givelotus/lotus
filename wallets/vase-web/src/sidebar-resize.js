export const SIDEBAR_WIDTH_STORAGE_KEY = 'vase.desktopSidebarWidth';
export const SIDEBAR_DEFAULT_WIDTH = 360;
export const SIDEBAR_MIN_WIDTH = 260;
export const SIDEBAR_MAX_WIDTH = 520;
export const SIDEBAR_MIN_RIGHT_PANE = 320;
export const SIDEBAR_KEYBOARD_STEP = 16;

function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function maxSidebarWidth(containerWidth) {
  if (typeof containerWidth === 'number' && Number.isFinite(containerWidth) && containerWidth > 0) {
    return Math.max(
      SIDEBAR_MIN_WIDTH,
      Math.min(SIDEBAR_MAX_WIDTH, Math.floor(containerWidth - SIDEBAR_MIN_RIGHT_PANE)),
    );
  }
  return SIDEBAR_MAX_WIDTH;
}

export function clampSidebarWidth(width, containerWidth) {
  const numeric = Number(width);
  const max = maxSidebarWidth(containerWidth);
  if (!Number.isFinite(numeric)) {
    return Math.round(Math.min(max, Math.max(SIDEBAR_MIN_WIDTH, SIDEBAR_DEFAULT_WIDTH)));
  }
  return Math.round(Math.min(max, Math.max(SIDEBAR_MIN_WIDTH, numeric)));
}

export function nextSidebarWidthForKey(currentWidth, key, containerWidth) {
  if (key === 'ArrowLeft') return clampSidebarWidth(currentWidth - SIDEBAR_KEYBOARD_STEP, containerWidth);
  if (key === 'ArrowRight') return clampSidebarWidth(currentWidth + SIDEBAR_KEYBOARD_STEP, containerWidth);
  if (key === 'Home') return clampSidebarWidth(SIDEBAR_MIN_WIDTH, containerWidth);
  if (key === 'End') return clampSidebarWidth(maxSidebarWidth(containerWidth), containerWidth);
  return null;
}

export function readStoredSidebarWidth(containerWidth, storage) {
  const store = resolveStorage(storage);
  if (!store) return clampSidebarWidth(SIDEBAR_DEFAULT_WIDTH, containerWidth);
  try {
    const raw = store.getItem(SIDEBAR_WIDTH_STORAGE_KEY);
    if (raw === null || raw === '') return clampSidebarWidth(SIDEBAR_DEFAULT_WIDTH, containerWidth);
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return clampSidebarWidth(SIDEBAR_DEFAULT_WIDTH, containerWidth);
    return clampSidebarWidth(parsed, containerWidth);
  } catch {
    return clampSidebarWidth(SIDEBAR_DEFAULT_WIDTH, containerWidth);
  }
}

export function writeStoredSidebarWidth(width, storage) {
  const store = resolveStorage(storage);
  if (!store) return false;
  try {
    const clamped = clampSidebarWidth(width);
    store.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(clamped));
    return true;
  } catch {
    return false;
  }
}
