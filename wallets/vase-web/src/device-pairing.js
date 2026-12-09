import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import {
  encodePairingQrUri,
  encodeUniversalPairUrl,
  formatDisplayPin,
  formatManualPairingCode,
  isUniversalPairUrl,
  parsePairingCode,
  parsePairingCodeResult,
  parseUniversalPairUrl,
  receiveAccountOverRelay,
  sanitizeRelayBaseUrl,
  sendAccountOverRelay,
  SESSION_ID_HEX_REGEX,
  startCrossDevicePairingSession,
  SYNC_PAIRING_TTL_MS,
} from '@lotus/sync-pairing';
import {
  DEFAULT_VASE_SERVER_ORIGIN,
  LEGACY_PAIRING_BOUNCER_STORAGE_KEY,
  formatVaseServerDisplayHost,
  getVaseServerOrigin,
  resetVaseServerOrigin,
  sanitizeVaseServerOrigin,
  setVaseServerOrigin,
} from './server-config.js';
import { normalizeContactLabel, saveContact } from './contacts.js';
import { normalizeCustomerInfo, saveCustomerProfile } from './customer-profile.js';
import {
  decryptRecipeVault,
  isValidEncryptedRecipeVault,
  saveEncryptedRecipeVault,
} from './password-vault.js';
import { getRawExtensionApi, sendRuntimeMessage } from '../extension/runtime-adapter.js';

export const VASE_PAIRING_APP_DOMAIN = 'vase-pair/v1';
export const VASE_PAIRING_SCHEME = 'vase-pair:v1';
export const DEFAULT_BOUNCER_BASE_URL = DEFAULT_VASE_SERVER_ORIGIN;
export const BOUNCER_URL_STORAGE_KEY = LEGACY_PAIRING_BOUNCER_STORAGE_KEY;
export const VASE_PAIRING_BUNDLE_FORMAT = 'vase-device-pairing-bundle/1';
export const VASE_EXTENSION_PAIR_CHANNEL = 'vase-extension-pair/1';

const SEED_HEX_REGEX = /^[0-9a-f]{64}$/;
const MAX_PAIRED_CONTACTS = 500;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function getStoredBouncerBaseUrl(storage) {
  return getVaseServerOrigin(storage);
}

export function setStoredBouncerBaseUrl(rawUrl, storage) {
  return setVaseServerOrigin(rawUrl, storage);
}

export function generatePairingSessionId() {
  return bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
}

/**
 * Blind ephemeral pairing bouncer client targeting `/api/v1/pair/:sessionId`.
 * Matches the interface expected by `@lotus/sync-pairing`'s
 * `startCrossDevicePairingSession`, `sendAccountOverRelay`, and
 * `receiveAccountOverRelay`.
 */
export class BouncerPairingClient {
  constructor(bouncerBaseUrl, fetchImpl) {
    const clean = sanitizeRelayBaseUrl(bouncerBaseUrl);
    if (!clean) {
      throw new Error('Enter a valid http:// or https:// bouncer URL.');
    }
    this.relayBaseUrl = clean;
    this.fetchImpl = fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  }

  async createSession() {
    return {
      sessionId: generatePairingSessionId(),
      expiresInSecs: Math.round(SYNC_PAIRING_TTL_MS / 1000),
    };
  }

  async postMessage(sessionId, body, signal) {
    if (!SESSION_ID_HEX_REGEX.test(sessionId)) {
      return { seq: 0, status: 400 };
    }
    const res = await this.fetchImpl(
      `${this.relayBaseUrl}/api/v1/pair/${encodeURIComponent(sessionId)}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(body),
        signal,
      },
    );
    if (!res.ok) {
      return { seq: 0, status: res.status };
    }
    const data = await res.json().catch(() => ({}));
    return {
      seq: typeof data?.seq === 'number' ? data.seq : 0,
      status: res.status,
    };
  }

  async pollMessages(sessionId, role, after, signal) {
    if (!SESSION_ID_HEX_REGEX.test(sessionId)) {
      return { messages: [], status: 400 };
    }
    const res = await this.fetchImpl(
      `${this.relayBaseUrl}/api/v1/pair/${encodeURIComponent(sessionId)}?role=${encodeURIComponent(role)}&after=${after}`,
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal,
      },
    );
    if (!res.ok) {
      return { messages: [], status: res.status };
    }
    const data = await res.json().catch(() => ({}));
    const raw = Array.isArray(data?.messages) ? data.messages : [];
    const messages = raw.filter(
      (m) => m && m.role !== role && typeof m.seq === 'number' && m.seq > after,
    );
    return { messages, status: res.status };
  }

  async deleteSession(sessionId) {
    if (!SESSION_ID_HEX_REGEX.test(sessionId)) return;
    try {
      await this.fetchImpl(
        `${this.relayBaseUrl}/api/v1/pair/${encodeURIComponent(sessionId)}`,
        { method: 'DELETE' },
      );
    } catch {
      // Best-effort cleanup; bouncer TTL guarantees expiry.
    }
  }
}

function sanitizeContactsRecord(contacts) {
  const clean = {};
  if (!contacts || typeof contacts !== 'object' || Array.isArray(contacts)) {
    return clean;
  }
  let count = 0;
  for (const [rawAddress, rawLabel] of Object.entries(contacts)) {
    if (count >= MAX_PAIRED_CONTACTS) break;
    const address = typeof rawAddress === 'string' ? rawAddress.trim().toLowerCase() : '';
    const label = normalizeContactLabel(rawLabel);
    if (!address || !label || FORBIDDEN_KEYS.has(address)) continue;
    clean[address] = label;
    count += 1;
  }
  return clean;
}

export function buildVasePairingBundle({
  seed,
  checkpoint,
  contacts = {},
  shippingProfile = null,
  passwordRecipesVault = null,
  exportedAtMs = Date.now(),
}) {
  if (!(seed instanceof Uint8Array) || seed.byteLength !== 32) {
    throw new Error('Unlocked 32-byte wallet seed is required for pairing.');
  }
  if (typeof checkpoint !== 'string' || !checkpoint.trim()) {
    throw new Error('Network checkpoint is required for pairing.');
  }
  const cleanContacts = sanitizeContactsRecord(contacts);
  const cleanShipping = normalizeCustomerInfo(shippingProfile);
  const cleanRecipesVault = isValidEncryptedRecipeVault(passwordRecipesVault)
    ? {
        version: passwordRecipesVault.version,
        domain: passwordRecipesVault.domain,
        alg: passwordRecipesVault.alg,
        iv: passwordRecipesVault.iv,
        ciphertext: passwordRecipesVault.ciphertext,
      }
    : null;
  return {
    format: VASE_PAIRING_BUNDLE_FORMAT,
    version: 1,
    exportedAtMs,
    checkpoint: checkpoint.trim(),
    seedHex: bytesToHex(seed),
    ...(Object.keys(cleanContacts).length > 0 ? { contacts: cleanContacts } : {}),
    ...(Object.keys(cleanShipping).length > 0 ? { shippingProfile: cleanShipping } : {}),
    ...(cleanRecipesVault ? { passwordRecipesVault: cleanRecipesVault } : {}),
  };
}

export function parseVasePairingBundle(raw, expectedCheckpoint) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Received an invalid Vase pairing bundle.');
  }
  if (raw.format !== VASE_PAIRING_BUNDLE_FORMAT || raw.version !== 1) {
    throw new Error('Unsupported Vase pairing bundle format.');
  }
  if (typeof raw.seedHex !== 'string' || !SEED_HEX_REGEX.test(raw.seedHex)) {
    throw new Error('Paired bundle is missing a valid wallet seed.');
  }
  if (typeof raw.checkpoint !== 'string' || !raw.checkpoint.trim()) {
    throw new Error('Paired bundle is missing its network checkpoint.');
  }
  if (expectedCheckpoint && raw.checkpoint.trim() !== expectedCheckpoint.trim()) {
    throw new Error('This paired wallet belongs to a different Lotus network.');
  }
  const passwordRecipesVault = isValidEncryptedRecipeVault(raw.passwordRecipesVault)
    ? {
        version: raw.passwordRecipesVault.version,
        domain: raw.passwordRecipesVault.domain,
        alg: raw.passwordRecipesVault.alg,
        iv: raw.passwordRecipesVault.iv,
        ciphertext: raw.passwordRecipesVault.ciphertext,
      }
    : null;
  return {
    seed: hexToBytes(raw.seedHex),
    checkpoint: raw.checkpoint.trim(),
    contacts: sanitizeContactsRecord(raw.contacts),
    shippingProfile: normalizeCustomerInfo(raw.shippingProfile),
    ...(passwordRecipesVault ? { passwordRecipesVault } : {}),
  };
}

export async function applyVasePairingBundleData(
  checkpoint,
  seed,
  { contacts = {}, shippingProfile = {}, passwordRecipesVault = null } = {},
  storage,
) {
  let contactsImported = 0;
  for (const [address, label] of Object.entries(sanitizeContactsRecord(contacts))) {
    if (saveContact(checkpoint, address, label, storage)) {
      contactsImported += 1;
    }
  }
  let shippingImported = false;
  const normalizedShipping = normalizeCustomerInfo(shippingProfile);
  if (Object.keys(normalizedShipping).length > 0) {
    await saveCustomerProfile(seed, checkpoint, normalizedShipping, storage);
    shippingImported = true;
  }
  let passwordRecipesImported = false;
  if (isValidEncryptedRecipeVault(passwordRecipesVault)) {
    // Verify the encrypted recipe vault decrypts cleanly under the paired seed before storing.
    await decryptRecipeVault(seed, passwordRecipesVault);
    saveEncryptedRecipeVault(checkpoint, passwordRecipesVault, storage);
    passwordRecipesImported = true;
  }
  return { contactsImported, shippingImported, passwordRecipesImported };
}

/**
 * Scanner validator for `Scanner.vue`: accepts zero-secret Lotus Universal
 * pairing links (`https://xpi.cash/p?...`, `https://wallet.lotus.net/pair?...`)
 * as well as `vase-pair:v1` QR URIs, and throws a clear error on cross-app
 * domain mismatch, embedded secrets in universal links, or invalid QR data.
 */
export function parseVasePairingScan(rawText) {
  if (isUniversalPairUrl(rawText)) {
    const universal = parseUniversalPairUrl(rawText, { scheme: VASE_PAIRING_SCHEME });
    if (!universal.ok) {
      if (universal.reason === 'domain-mismatch') {
        throw new Error(
          `This QR code belongs to another app (${universal.actualScheme}) and cannot be paired with Vase.`,
        );
      }
      if (universal.reason === 'secret-in-url') {
        throw new Error('This pairing link embeds a PIN in the URL and was rejected for safety.');
      }
      throw new Error('Not a valid Vase pairing QR code.');
    }
    return {
      sessionId: universal.value.sessionId,
      pin: '',
      scheme: universal.value.scheme ?? VASE_PAIRING_SCHEME,
      ...(universal.value.relayBaseUrl ? { relayBaseUrl: universal.value.relayBaseUrl } : {}),
      isUniversalLink: true,
    };
  }
  const res = parsePairingCodeResult(rawText, { scheme: VASE_PAIRING_SCHEME });
  if (!res.ok) {
    if (res.reason === 'domain-mismatch') {
      throw new Error(
        `This QR code belongs to another app (${res.actualScheme}) and cannot be paired with Vase.`,
      );
    }
    throw new Error('Not a valid Vase pairing QR code.');
  }
  return res.value;
}

export async function startVasePairingSenderSession({
  bouncerBaseUrl,
  fetchImpl,
  signal,
} = {}) {
  const client = new BouncerPairingClient(
    bouncerBaseUrl ?? getStoredBouncerBaseUrl(),
    fetchImpl,
  );
  const session = await startCrossDevicePairingSession({
    client,
    host: 's',
    scheme: VASE_PAIRING_SCHEME,
    signal,
  });
  return { client, ...session };
}

export async function sendVaseDeviceBundle({
  client,
  sessionId,
  pin,
  seed,
  checkpoint,
  contacts,
  shippingProfile,
  passwordRecipesVault,
  signal,
  pollIntervalMs,
  timeoutMs,
  onPhase,
  onNewPin,
}) {
  const bundle = buildVasePairingBundle({
    seed,
    checkpoint,
    contacts,
    shippingProfile,
    passwordRecipesVault,
  });
  return sendAccountOverRelay({
    client,
    sessionId,
    pin,
    bundle,
    appDomain: VASE_PAIRING_APP_DOMAIN,
    signal,
    pollIntervalMs,
    timeoutMs,
    onPhase,
    onNewPin,
  });
}

export async function receiveVaseDeviceBundle({
  bouncerBaseUrl,
  sessionId,
  pin,
  expectedCheckpoint,
  fetchImpl,
  signal,
  pollIntervalMs,
  timeoutMs,
  onPhase,
}) {
  const client = new BouncerPairingClient(
    bouncerBaseUrl ?? getStoredBouncerBaseUrl(),
    fetchImpl,
  );
  const res = await receiveAccountOverRelay({
    client,
    sessionId,
    pin,
    appDomain: VASE_PAIRING_APP_DOMAIN,
    signal,
    pollIntervalMs,
    timeoutMs,
    onPhase,
  });
  if (!res.ok) {
    return res;
  }
  try {
    const parsed = parseVasePairingBundle(res.bundle, expectedCheckpoint);
    return { ok: true, ...parsed };
  } catch (error) {
    return {
      ok: false,
      reason: 'invalid-bundle',
      message: error instanceof Error ? error.message : 'Invalid Vase pairing bundle.',
    };
  }
}

export function isVaseWebAppOrigin(origin) {
  if (typeof origin !== 'string' || !origin) return false;
  try {
    const parsed = new URL(origin);
    if (parsed.origin !== origin) return false;
    if (parsed.protocol === 'https:' && parsed.hostname === 'wallet.lotus.net') {
      return true;
    }
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Navigation-only hint from a fresh Vase browser extension asking the
 * background worker to focus/open `wallet.lotus.net` on `Pair / Add Device`.
 * Never transmits or requests wallet secrets.
 */
export async function requestWebPairingNavigation(scope = globalThis) {
  if (!getRawExtensionApi(scope)) return false;
  try {
    const reply = await sendRuntimeMessage(
      {
        channel: VASE_EXTENSION_PAIR_CHANNEL,
        type: 'open-web-pairing',
      },
      scope,
    );
    return reply?.ok === true;
  } catch {
    return false;
  }
}

/**
 * Handles the navigation-only message posted by `extension/content.js` on
 * `wallet.lotus.net` to open `More -> Pair / Add Device`.
 */
export function handleWebPairingNavigationMessage(event, onOpenPairing, win = globalThis.window) {
  const data = event?.data;
  if (
    !win ||
    event.source !== win ||
    event.origin !== win.location?.origin ||
    !isVaseWebAppOrigin(win.location?.origin) ||
    win.top !== win ||
    data?.channel !== VASE_EXTENSION_PAIR_CHANNEL ||
    data.direction !== 'to-pwa' ||
    data.type !== 'open-pairing-ui'
  ) {
    return false;
  }
  onOpenPairing?.();
  return true;
}

export {
  encodePairingQrUri,
  encodeUniversalPairUrl,
  formatDisplayPin,
  formatManualPairingCode,
  formatVaseServerDisplayHost,
  getVaseServerOrigin,
  isUniversalPairUrl,
  parsePairingCode,
  parsePairingCodeResult,
  parseUniversalPairUrl,
  resetVaseServerOrigin,
  sanitizeRelayBaseUrl,
  sanitizeVaseServerOrigin,
  setVaseServerOrigin,
};
