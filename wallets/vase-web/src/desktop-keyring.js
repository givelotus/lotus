const TAURI_PROTOCOL_RE = /^tauri:$/i;
const TAURI_HOST_RE = /^tauri\.localhost$/i;
const DESKTOP_KEYRING_SLOT_RE = /^device-kek:[a-f0-9]{12,64}$/;
const HEX_SLOT_SUFFIX_RE = /^[a-f0-9]{12,64}$/;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const encoder = new TextEncoder();

export function isTauriOrigin(loc = globalThis.location, win = globalThis) {
  if (typeof loc?.protocol === 'string' && TAURI_PROTOCOL_RE.test(loc.protocol)) {
    return true;
  }
  if (typeof loc?.hostname === 'string' && TAURI_HOST_RE.test(loc.hostname)) {
    return true;
  }
  return typeof win?.__TAURI_INTERNALS__?.invoke === 'function';
}

export function resolveTauriInvoke(tauriInvoke, win = globalThis) {
  if (typeof tauriInvoke === 'function') return tauriInvoke;
  if (typeof win?.__TAURI_INTERNALS__?.invoke === 'function') {
    return (cmd, args) => win.__TAURI_INTERNALS__.invoke(cmd, args);
  }
  return null;
}

export function hasTauriIpc(win = globalThis, tauriInvoke) {
  return resolveTauriInvoke(tauriInvoke, win) !== null;
}

export function isValidDesktopKeyringSlot(slot) {
  return typeof slot === 'string' && DESKTOP_KEYRING_SLOT_RE.test(slot);
}

export async function desktopKeyringSlot(checkpoint, cryptoApi = globalThis.crypto) {
  if (typeof checkpoint !== 'string' || !checkpoint) {
    throw new Error('Wallet network checkpoint is unavailable.');
  }
  const normalized = checkpoint.trim().toLowerCase();
  if (HEX_SLOT_SUFFIX_RE.test(normalized)) {
    return `device-kek:${normalized}`;
  }
  if (!cryptoApi?.subtle) {
    throw new Error('WebCrypto is unavailable for deriving a keyring slot.');
  }
  const digest = new Uint8Array(await cryptoApi.subtle.digest('SHA-256', encoder.encode(normalized)));
  let hex = '';
  for (let i = 0; i < digest.length; i += 1) {
    hex += digest[i].toString(16).padStart(2, '0');
  }
  return `device-kek:${hex}`;
}

function decodeBase64url32(value) {
  if (typeof value !== 'string' || !BASE64URL_RE.test(value) || value.length % 4 === 1) {
    throw new TypeError('Invalid keyring device KEK encoding.');
  }
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4);
  const raw = atob(padded);
  const bytes = Uint8Array.from(raw, ch => ch.charCodeAt(0));
  if (bytes.byteLength !== 32) {
    bytes.fill(0);
    throw new TypeError('Unexpected keyring device KEK length.');
  }
  return bytes;
}

export async function isDesktopKeyringAvailable({ tauriInvoke, win = globalThis } = {}) {
  const invoke = resolveTauriInvoke(tauriInvoke, win);
  if (!invoke) return false;
  try {
    return Boolean(await invoke('keyring_is_available'));
  } catch {
    return false;
  }
}

export async function getOrCreateDesktopKek(slot, { tauriInvoke, win = globalThis } = {}) {
  if (!isValidDesktopKeyringSlot(slot)) {
    throw new Error('Invalid OS keyring slot.');
  }
  const invoke = resolveTauriInvoke(tauriInvoke, win);
  if (!invoke) {
    throw new Error('Desktop OS keyring IPC is unavailable.');
  }
  const encoded = await invoke('keyring_get_or_create_kek', { slot });
  return decodeBase64url32(encoded);
}

export async function getDesktopKek(slot, { tauriInvoke, win = globalThis } = {}) {
  if (!isValidDesktopKeyringSlot(slot)) {
    throw new Error('Invalid OS keyring slot.');
  }
  const invoke = resolveTauriInvoke(tauriInvoke, win);
  if (!invoke) {
    throw new Error('Desktop OS keyring IPC is unavailable.');
  }
  const encoded = await invoke('keyring_get_kek', { slot });
  if (encoded === null || encoded === undefined) return null;
  return decodeBase64url32(encoded);
}

export async function deleteDesktopKek(slot, { tauriInvoke, win = globalThis } = {}) {
  if (!isValidDesktopKeyringSlot(slot)) {
    throw new Error('Invalid OS keyring slot.');
  }
  const invoke = resolveTauriInvoke(tauriInvoke, win);
  if (!invoke) return false;
  return Boolean(await invoke('keyring_delete_kek', { slot }));
}
