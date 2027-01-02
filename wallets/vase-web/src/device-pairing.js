import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import {
  decodeWalletStateBundle,
  decodeWalletStateBundleFramed,
  encodePairingQrUri,
  encodeUniversalPairUrl,
  encodeWalletStateBundle,
  encodeWalletStateBundleFramed,
  formatDisplayPin,
  formatManualPairingCode,
  isUniversalPairUrl,
  isWalletStateBundleFramed,
  parsePairingCode,
  parsePairingCodeResult,
  parseUniversalPairUrl,
  receiveAccountOverRelay,
  sanitizeRelayBaseUrl,
  sendAccountOverRelay,
  SESSION_ID_HEX_REGEX,
  startCrossDevicePairingSession,
  SYNC_PAIRING_TTL_MS,
  WALLET_STATE_BUNDLE_MAGIC,
  WALLET_STATE_BUNDLE_MIN_READER_VERSION,
  WALLET_STATE_BUNDLE_SCHEMA_VERSION,
  WalletStateBundleVersionError,
} from '@givelotus/sync-pairing';
import {
  DEFAULT_VASE_SERVER_ORIGIN,
  LEGACY_PAIRING_BOUNCER_STORAGE_KEY,
  formatVaseServerDisplayHost,
  getVaseServerOrigin,
  resetVaseServerOrigin,
  sanitizeVaseServerOrigin,
  setVaseServerOrigin,
} from './server-config.js';
import {
  listContacts,
  normalizeContactLabel,
  normalizeContactNotes,
  saveContact,
  saveContactNotes,
} from './contacts.js';
import { normalizeCustomerInfo, saveCustomerProfile } from './customer-profile.js';
import {
  decryptRecipeVault,
  isValidEncryptedRecipeVault,
  loadEncryptedRecipeVault,
  saveEncryptedRecipeVault,
} from './password-vault.js';
import {
  cleanNote,
  cleanTag,
  getAllPaymentAnnotations,
  getPaymentAnnotation,
  savePaymentAnnotation,
} from './notes.js';
import { listPendingGifts, savePendingGift } from './pending-gifts-store.js';
import { listAllSwaps, mergeSwapRecords } from './cross-chain-swap.js';
import { theirLocks } from './swap-locks.js';
import { isV2Parcel } from './swap-parcel.js';
import { blockSender, getBlockedSenders } from './payreq-inbox.js';
import { getRawExtensionApi, sendRuntimeMessage } from '../extension/runtime-adapter.js';

export const VASE_PAIRING_APP_DOMAIN = 'vase-pair/v1';
export const VASE_PAIRING_SCHEME = 'vase-pair:v1';
export const DEFAULT_BOUNCER_BASE_URL = DEFAULT_VASE_SERVER_ORIGIN;
export const BOUNCER_URL_STORAGE_KEY = LEGACY_PAIRING_BOUNCER_STORAGE_KEY;
export const VASE_PAIRING_BUNDLE_FORMAT = 'vase-device-pairing-bundle/1';
export const VASE_EXTENSION_PAIR_CHANNEL = 'vase-extension-pair/1';

const SEED_HEX_REGEX = /^[0-9a-f]{64}$/;
const TXID_HEX_REGEX = /^[0-9a-f]{64}$/i;
const MAX_PAIRED_CONTACTS = 500;
const MAX_PAIRED_TX_NOTES = 1000;
const MAX_PAIRED_PENDING_GIFTS = 200;
const MAX_PAIRED_BLOCKED_SENDERS = 500;
// Proto3 optional extension field 12 (wire type 2: length-delimited UTF-8 JSON)
// and field 13 (wire type 2: length-delimited UTF-8 wallet name) appended after
// WalletStateBundle fields 1..11; older readers safely skip unknown fields.
const PENDING_SWAPS_PROTO_FIELD = 12;
const PENDING_SWAPS_PROTO_TAG = (PENDING_SWAPS_PROTO_FIELD << 3) | 2;
const WALLET_NAME_PROTO_FIELD = 13;
const WALLET_NAME_PROTO_TAG = (WALLET_NAME_PROTO_FIELD << 3) | 2;
const MAX_WALLET_NAME_LENGTH = 64;
const MAX_STATE_BUNDLE_BYTES = 256 * 1024;
// Tags, lengths and brackets of both fields, and a wallet name of 64 characters of 4 bytes.
const SWAPS_AND_NAME_OVERHEAD_BYTES = 32 + 4 * MAX_WALLET_NAME_LENGTH;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const FORBIDDEN_SWAP_SYNC_KEYS = new Set([
  'preimage',
  'preimageHex',
  'secret',
  'secretKey',
  'privateKey',
  '__proto__',
  'constructor',
  'prototype',
]);
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

function contactTimestampsStorageKey(checkpoint) {
  return typeof checkpoint === 'string' && checkpoint
    ? `vase-contact-timestamps:1:${checkpoint}`
    : '';
}

function txNoteTimestampsStorageKey(checkpoint) {
  return typeof checkpoint === 'string' && checkpoint
    ? `vase-payment-note-timestamps:1:${checkpoint}`
    : '';
}

function walletNameStorageKey(checkpoint) {
  return typeof checkpoint === 'string' && checkpoint
    ? `vase-wallet-name:1:${checkpoint}`
    : '';
}

export function normalizeWalletName(raw) {
  if (typeof raw !== 'string') return '';
  let cleaned = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d) {
      cleaned += ' ';
    } else if (code >= 0x20 && code !== 0x7f) {
      cleaned += raw[i];
    }
  }
  return cleaned.replace(/\s+/g, ' ').trim().slice(0, MAX_WALLET_NAME_LENGTH);
}

export function getStoredWalletName(checkpoint, storage) {
  const key = walletNameStorageKey(checkpoint);
  const store = resolveStorage(storage);
  if (!key || !store) return '';
  try {
    return normalizeWalletName(store.getItem(key) ?? '');
  } catch {
    return '';
  }
}

export function setStoredWalletName(checkpoint, rawName, storage) {
  const key = walletNameStorageKey(checkpoint);
  const store = resolveStorage(storage);
  const clean = normalizeWalletName(rawName);
  if (!key || !store) return clean;
  try {
    if (clean) {
      store.setItem(key, clean);
    } else {
      store.removeItem(key);
    }
  } catch {
    // Ignore storage quota errors for optional wallet name metadata.
  }
  return clean;
}

function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function readTimestampMap(key, storage) {
  const store = resolveStorage(storage);
  if (!key || !store) return Object.create(null);
  try {
    const raw = store.getItem(key);
    if (!raw) return Object.create(null);
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return Object.create(null);
    }
    const clean = Object.create(null);
    for (const [k, v] of Object.entries(parsed)) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
        clean[k] = Math.trunc(v);
      }
    }
    return clean;
  } catch {
    return Object.create(null);
  }
}

function writeTimestampMap(key, map, storage) {
  const store = resolveStorage(storage);
  if (!key || !store) return;
  try {
    const entries = Object.entries(map);
    if (entries.length === 0) {
      store.removeItem(key);
    } else {
      const plain = {};
      for (const [k, v] of entries) {
        if (!FORBIDDEN_KEYS.has(k)) plain[k] = v;
      }
      store.setItem(key, JSON.stringify(plain));
    }
  } catch {
    // Ignore storage quota errors for auxiliary merge metadata.
  }
}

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
 * Matches the interface expected by `@givelotus/sync-pairing`'s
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

  async createSession(signal) {
    const res = await this.fetchImpl(
      `${this.relayBaseUrl}/api/v1/pair/sessions`,
      {
        method: 'POST',
        headers: { Accept: 'application/json' },
        signal,
      },
    );
    if (!res.ok) {
      throw new Error(`Failed to create pairing session (${res.status}).`);
    }
    const data = await res.json().catch(() => ({}));
    if (
      typeof data?.session_id !== 'string' ||
      !SESSION_ID_HEX_REGEX.test(data.session_id)
    ) {
      throw new Error('Pairing bouncer returned a malformed session id.');
    }
    const expiresInSecs =
      typeof data.expires_in_secs === 'number' && data.expires_in_secs > 0
        ? data.expires_in_secs
        : Math.round(SYNC_PAIRING_TTL_MS / 1000);
    return {
      sessionId: data.session_id,
      expiresInSecs,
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

function sanitizeContactRecords(contacts, contactRecords, contactNotes, defaultTimestampMs) {
  const byId = new Map();
  const addRecord = (rec) => {
    if (byId.size >= MAX_PAIRED_CONTACTS) return;
    const name = normalizeContactLabel(rec.name ?? rec.label ?? '');
    const paymentCode = typeof rec.paymentCode === 'string' ? rec.paymentCode.trim() : '';
    const rawAddresses = Array.isArray(rec.addresses)
      ? rec.addresses
      : typeof rec.address === 'string'
        ? [rec.address]
        : [];
    const addresses = [];
    for (const rawAddr of rawAddresses) {
      const addr = typeof rawAddr === 'string' ? rawAddr.trim().toLowerCase() : '';
      if (addr && !FORBIDDEN_KEYS.has(addr) && !addresses.includes(addr)) {
        addresses.push(addr);
      }
    }
    const id =
      typeof rec.id === 'string' && rec.id.trim()
        ? rec.id.trim()
        : addresses[0] || paymentCode;
    if (!id || (!name && addresses.length === 0 && !paymentCode)) return;
    const notes = normalizeContactNotes(rec.notes ?? '');
    const updatedAtUnixMs =
      typeof rec.updatedAtUnixMs === 'number' && Number.isFinite(rec.updatedAtUnixMs) && rec.updatedAtUnixMs > 0
        ? Math.trunc(rec.updatedAtUnixMs)
        : defaultTimestampMs;
    byId.set(id, {
      id,
      name,
      paymentCode,
      addresses,
      notes,
      updatedAtUnixMs,
    });
  };

  if (Array.isArray(contactRecords)) {
    for (const item of contactRecords) {
      if (item && typeof item === 'object') addRecord(item);
    }
  }
  if (Array.isArray(contacts)) {
    for (const item of contacts) {
      if (item && typeof item === 'object') addRecord(item);
    }
  } else if (contacts && typeof contacts === 'object') {
    const notesMap =
      contactNotes && typeof contactNotes === 'object' && !Array.isArray(contactNotes)
        ? contactNotes
        : {};
    for (const [address, label] of Object.entries(sanitizeContactsRecord(contacts))) {
      if (byId.has(address)) continue;
      addRecord({
        id: address,
        name: label,
        addresses: [address],
        notes: typeof notesMap[address] === 'string' ? notesMap[address] : '',
        updatedAtUnixMs: defaultTimestampMs,
      });
    }
  }
  return [...byId.values()];
}

function sanitizeTxNoteRecords(txNotes, defaultTimestampMs) {
  const records = [];
  if (!txNotes) return records;
  if (Array.isArray(txNotes)) {
    for (const item of txNotes) {
      if (records.length >= MAX_PAIRED_TX_NOTES) break;
      if (!item || typeof item !== 'object') continue;
      const txid = typeof item.txid === 'string' ? item.txid.trim().toLowerCase() : '';
      if (!TXID_HEX_REGEX.test(txid) || FORBIDDEN_KEYS.has(txid)) continue;
      const note = cleanNote(item.note);
      const rawTags = Array.isArray(item.tags)
        ? item.tags
        : typeof item.tag === 'string' && item.tag
          ? [item.tag]
          : [];
      const tags = rawTags.map(cleanTag).filter(Boolean);
      if (!note && tags.length === 0) continue;
      const updatedAtUnixMs =
        typeof item.updatedAtUnixMs === 'number' && Number.isFinite(item.updatedAtUnixMs) && item.updatedAtUnixMs > 0
          ? Math.trunc(item.updatedAtUnixMs)
          : defaultTimestampMs;
      records.push({ txid, note, tags, updatedAtUnixMs });
    }
  } else if (typeof txNotes === 'object') {
    for (const [rawTxid, entry] of Object.entries(txNotes)) {
      if (records.length >= MAX_PAIRED_TX_NOTES) break;
      const txid = typeof rawTxid === 'string' ? rawTxid.trim().toLowerCase() : '';
      if (!TXID_HEX_REGEX.test(txid) || FORBIDDEN_KEYS.has(txid)) continue;
      if (!entry || typeof entry !== 'object') continue;
      const note = cleanNote(entry.note);
      const rawTags = Array.isArray(entry.tags)
        ? entry.tags
        : typeof entry.tag === 'string' && entry.tag
          ? [entry.tag]
          : [];
      const tags = rawTags.map(cleanTag).filter(Boolean);
      if (!note && tags.length === 0) continue;
      const updatedAtUnixMs =
        typeof entry.updatedAtUnixMs === 'number' && Number.isFinite(entry.updatedAtUnixMs) && entry.updatedAtUnixMs > 0
          ? Math.trunc(entry.updatedAtUnixMs)
          : defaultTimestampMs;
      records.push({ txid, note, tags, updatedAtUnixMs });
    }
  }
  return records;
}

function sanitizePendingGiftRecords(pendingGifts) {
  const records = [];
  if (!Array.isArray(pendingGifts)) return records;
  for (const item of pendingGifts) {
    if (records.length >= MAX_PAIRED_PENDING_GIFTS) break;
    if (!item || typeof item !== 'object') continue;
    const txid = typeof item.txid === 'string' ? item.txid.trim().toLowerCase() : '';
    if (!TXID_HEX_REGEX.test(txid)) continue;
    const vout = Number.isInteger(item.vout) && item.vout >= 0 ? item.vout : 0;
    const claimId =
      typeof item.claimId === 'string' && item.claimId.trim()
        ? item.claimId.trim()
        : typeof item.id === 'string' && item.id.trim()
          ? item.id.trim()
          : `${txid}:${vout}`;
    let amountAtoms;
    try {
      const rawAmt = item.amountAtoms ?? item.giftAtoms ?? 0n;
      amountAtoms = typeof rawAmt === 'bigint' ? rawAmt : BigInt(rawAmt);
      if (amountAtoms < 0n) amountAtoms = 0n;
    } catch {
      amountAtoms = 0n;
    }
    const rawHeight = Number(item.refundHeight ?? 0);
    const refundHeight = Number.isFinite(rawHeight) && rawHeight > 0 ? Math.trunc(rawHeight) : 0;
    const refundPrivkey =
      item.refundPrivkey instanceof Uint8Array
        ? item.refundPrivkey
        : new Uint8Array(0);
    const createdAtUnixMs =
      typeof item.createdAtUnixMs === 'number' && Number.isFinite(item.createdAtUnixMs) && item.createdAtUnixMs > 0
        ? Math.trunc(item.createdAtUnixMs)
        : typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) && item.createdAt > 0
          ? Math.trunc(item.createdAt)
          : 0;
    records.push({
      claimId,
      txid,
      vout,
      amountAtoms,
      refundHeight,
      refundPrivkey,
      theme: typeof item.theme === 'string' ? item.theme.trim().slice(0, 64) : '',
      note: cleanNote(item.note ?? ''),
      recipientLabel: typeof item.recipientLabel === 'string' ? item.recipientLabel.trim().slice(0, 128) : '',
      deleteToken: typeof item.deleteToken === 'string' ? item.deleteToken.trim().slice(0, 128) : '',
      createdAtUnixMs,
    });
  }
  return records;
}

function sanitizeBlockedSendersList(blockedSenders) {
  if (!Array.isArray(blockedSenders)) return [];
  const seen = new Set();
  for (const raw of blockedSenders) {
    if (seen.size >= MAX_PAIRED_BLOCKED_SENDERS) break;
    const clean = typeof raw === 'string' ? raw.trim() : '';
    if (!clean || FORBIDDEN_KEYS.has(clean)) continue;
    seen.add(clean);
  }
  return [...seen].sort();
}

function customerInfoToProto(profile) {
  const clean = normalizeCustomerInfo(profile);
  if (Object.keys(clean).length === 0) return undefined;
  return {
    name: clean.name ?? '',
    email: clean.email ?? '',
    phone: clean.phone ?? '',
    shippingLine1: clean.shippingAddress?.line1 ?? '',
    shippingLine2: clean.shippingAddress?.line2 ?? '',
    shippingCity: clean.shippingAddress?.city ?? '',
    shippingRegion: clean.shippingAddress?.region ?? '',
    shippingPostalCode: clean.shippingAddress?.postalCode ?? '',
    shippingCountry: clean.shippingAddress?.country ?? '',
  };
}

function protoToCustomerInfo(profile) {
  if (!profile) return {};
  return normalizeCustomerInfo({
    name: profile.name,
    email: profile.email,
    phone: profile.phone,
    shippingAddress: {
      line1: profile.shippingLine1,
      line2: profile.shippingLine2,
      city: profile.shippingCity,
      region: profile.shippingRegion,
      postalCode: profile.shippingPostalCode,
      country: profile.shippingCountry,
    },
  });
}

function serializeRecipeVaultBytes(passwordRecipesVault) {
  if (passwordRecipesVault instanceof Uint8Array) {
    return passwordRecipesVault.byteLength > 0 ? passwordRecipesVault : undefined;
  }
  if (!isValidEncryptedRecipeVault(passwordRecipesVault)) return undefined;
  const clean = {
    version: passwordRecipesVault.version,
    domain: passwordRecipesVault.domain,
    alg: passwordRecipesVault.alg,
    iv: passwordRecipesVault.iv,
    ciphertext: passwordRecipesVault.ciphertext,
  };
  return textEncoder.encode(JSON.stringify(clean));
}

function parseRecipeVaultBytes(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) return null;
  try {
    const parsed = JSON.parse(textDecoder.decode(bytes));
    if (!isValidEncryptedRecipeVault(parsed)) return null;
    return {
      version: parsed.version,
      domain: parsed.domain,
      alg: parsed.alg,
      iv: parsed.iv,
      ciphertext: parsed.ciphertext,
    };
  } catch {
    return null;
  }
}

/**
 * Collects all local wallet state for `checkpoint` so both Device Pairing and
 * Encrypted Cloud Backup (`StateCiphertext`) export the exact same rich bundle.
 */
export function collectLocalWalletState(checkpoint, storage, overrides = {}) {
  const contactList = listContacts(checkpoint, storage);
  const contactTs = readTimestampMap(contactTimestampsStorageKey(checkpoint), storage);
  const contactRecords = contactList.map((c) => ({
    id: c.address,
    name: c.label,
    paymentCode: '',
    addresses: [c.address],
    notes: c.notes ?? '',
    updatedAtUnixMs: contactTs[c.address] ?? 0,
  }));

  const annotations = getAllPaymentAnnotations(checkpoint, storage);
  const noteTs = readTimestampMap(txNoteTimestampsStorageKey(checkpoint), storage);
  const txNotes = Object.entries(annotations).map(([txid, ann]) => ({
    txid,
    note: ann.note ?? '',
    tags: ann.tag ? [ann.tag] : [],
    updatedAtUnixMs: noteTs[txid] ?? 0,
  }));

  const pendingGifts = listPendingGifts(checkpoint, storage);
  const pendingSwaps = listAllSwaps({ storage });
  const blockedSenders = getBlockedSenders(checkpoint, storage);
  const customServerUrl = getVaseServerOrigin(storage);
  const passwordRecipesVault =
    overrides.passwordRecipesVault !== undefined
      ? overrides.passwordRecipesVault
      : loadEncryptedRecipeVault(checkpoint, storage);
  const walletName =
    overrides.walletName !== undefined
      ? normalizeWalletName(overrides.walletName)
      : getStoredWalletName(checkpoint, storage);

  return {
    checkpoint,
    walletName,
    contactRecords: overrides.contactRecords ?? contactRecords,
    txNotes: overrides.txNotes ?? txNotes,
    shippingProfile: overrides.shippingProfile ?? null,
    pendingGifts: overrides.pendingGifts ?? pendingGifts,
    pendingSwaps: overrides.pendingSwaps ?? pendingSwaps,
    blockedSenders: overrides.blockedSenders ?? blockedSenders,
    preferences: {
      activeNetwork: checkpoint || '',
      displayUnit: overrides.preferences?.displayUnit ?? 'XPI',
      customServerUrl:
        overrides.preferences?.customServerUrl ??
        (customServerUrl === DEFAULT_VASE_SERVER_ORIGIN ? '' : customServerUrl),
    },
    passwordRecipesVault,
  };
}

function encodeProtoVarint(value) {
  let n = value >>> 0;
  const out = [];
  while (n >= 0x80) {
    out.push((n & 0x7f) | 0x80);
    n >>>= 7;
  }
  out.push(n);
  return Uint8Array.from(out);
}

function copySwapFields(raw, depth) {
  if (Array.isArray(raw)) {
    return depth > 0 ? raw.map((el) => (el && typeof el === 'object' ? copySwapFields(el, depth - 1) : el)) : [];
  }
  const item = {};
  for (const [k, v] of Object.entries(raw)) {
    if (FORBIDDEN_SWAP_SYNC_KEYS.has(k) || v === undefined) continue;
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || v === null) {
      item[k] = v;
    } else if (depth > 0 && typeof v === 'object') {
      item[k] = copySwapFields(v, depth - 1);
    }
  }
  return item;
}

function sanitizePendingSwapRecords(records) {
  if (!Array.isArray(records) || records.length === 0) return [];
  const clean = [];
  for (const raw of records) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    if (isV2Parcel(raw)) {
      clean.push(copySwapFields(raw, 3));
      continue;
    }
    if (typeof raw.swapId !== 'string' || !raw.swapId.trim()) continue;
    if (typeof raw.foreignChain !== 'string' || !raw.foreignChain.trim()) continue;
    clean.push(copySwapFields(raw, 2));
  }
  return clean;
}

/** A claimed swap has money while the own lock is still there, or when the other side has more than one lock. */
const isClaimedInPart = (swap) => Boolean(swap.state === 'claimed' && (swap.ownLockLeft || swap.claimDeepAtMs || theirLocks(swap).length > 1));
const swapHasMoney = (swap) => (isV2Parcel(swap)
  ? !swap.settledAtMs
  : !swap.legacySettledDeep && (isClaimedInPart(swap) || /_locked$|^counterparty_claimed$/.test(String(swap.state ?? ''))));
const jsonSize = (records) => textEncoder.encode(JSON.stringify(records)).byteLength;

/**
 * The bundle that `encode` makes with these notes, and the swaps and the name of the wallet behind it.
 * Swaps with locked money come before everything: a device that does not know one cannot claim it. When space
 * runs out the oldest notes stay on this device, and then the coins of the locks, which only a lock that never
 * came needs.
 */
function encodeWithSwaps(encode, txNotes, pendingSwaps, walletName) {
  const swaps = sanitizePendingSwapRecords(pendingSwaps);
  const locked = swaps.filter(swapHasMoney);
  const slim = locked.map(({ lockInputs: _inputs, lockParents: _parents, ...swap }) => swap);
  const fits = (notes, money) => {
    try {
      return encode(notes).byteLength + jsonSize(money) + SWAPS_AND_NAME_OVERHEAD_BYTES <= MAX_STATE_BUNDLE_BYTES;
    } catch {
      return false; // the notes alone are too long
    }
  };
  const money = fits([], locked) ? locked : slim;
  let notes = txNotes;
  if (!fits(notes, money)) {
    const newest = [...txNotes].sort((a, b) => b.updatedAtUnixMs - a.updatedAtUnixMs);
    let count = 0;
    let end = newest.length;
    while (count < end) {
      const middle = Math.ceil((count + end) / 2);
      if (fits(newest.slice(0, middle), money)) count = middle;
      else end = middle - 1;
    }
    notes = newest.slice(0, count);
  }
  const others = swaps.filter((swap) => !swapHasMoney(swap));
  return appendWalletNameProtoField(appendPendingSwapsProtoField(encode(notes), money, others), walletName);
}

function appendPendingSwapsProtoField(baseBytes, money, others) {
  // Swaps with locked money first, then the newest, as many as fit next to the wallet name.
  const newestFirst = (a, b) => (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0);
  let room = MAX_STATE_BUNDLE_BYTES - baseBytes.byteLength - SWAPS_AND_NAME_OVERHEAD_BYTES;
  const fitting = [];
  for (const swap of [...money.sort(newestFirst), ...others.sort(newestFirst)]) {
    const json = JSON.stringify(swap);
    const size = textEncoder.encode(json).byteLength + 1;
    if (size > room) continue; // a shorter one can still fit
    room -= size;
    fitting.push(json);
  }
  if (fitting.length === 0) return baseBytes;
  const payload = textEncoder.encode(`[${fitting.join(',')}]`);
  const lenBytes = encodeProtoVarint(payload.byteLength);
  const totalLen = baseBytes.byteLength + 1 + lenBytes.byteLength + payload.byteLength;
  const combined = new Uint8Array(totalLen);
  combined.set(baseBytes, 0);
  combined[baseBytes.byteLength] = PENDING_SWAPS_PROTO_TAG;
  combined.set(lenBytes, baseBytes.byteLength + 1);
  combined.set(payload, baseBytes.byteLength + 1 + lenBytes.byteLength);
  return combined;
}

function readLengthDelimitedProtoField(protoBytes, targetFieldNumber) {
  if (!(protoBytes instanceof Uint8Array) || protoBytes.byteLength === 0) return null;
  let offset = 0;
  const readVarint = () => {
    let result = 0n;
    let shift = 0n;
    while (offset < protoBytes.byteLength) {
      const b = protoBytes[offset++];
      result |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) return result;
      shift += 7n;
      if (shift > 63n) return null;
    }
    return null;
  };
  let found = null;
  while (offset < protoBytes.byteLength) {
    const tag = readVarint();
    if (tag === null) break;
    const fieldNumber = Number(tag >> 3n);
    const wireType = Number(tag & 7n);
    if (wireType === 0) {
      if (readVarint() === null) break;
    } else if (wireType === 1) {
      offset += 8;
    } else if (wireType === 2) {
      const lenBig = readVarint();
      if (lenBig === null) break;
      const len = Number(lenBig);
      if (len < 0 || offset + len > protoBytes.byteLength) break;
      if (fieldNumber === targetFieldNumber) {
        found = protoBytes.subarray(offset, offset + len);
      }
      offset += len;
    } else if (wireType === 5) {
      offset += 4;
    } else {
      break;
    }
  }
  return found;
}

function appendWalletNameProtoField(baseBytes, walletName) {
  const clean = normalizeWalletName(walletName);
  if (!clean) return baseBytes;
  const payload = textEncoder.encode(clean);
  const lenBytes = encodeProtoVarint(payload.byteLength);
  const totalLen = baseBytes.byteLength + 1 + lenBytes.byteLength + payload.byteLength;
  if (totalLen > MAX_STATE_BUNDLE_BYTES) {
    throw new Error(`WalletStateBundle with wallet name exceeds ${MAX_STATE_BUNDLE_BYTES} bytes.`);
  }
  const combined = new Uint8Array(totalLen);
  combined.set(baseBytes, 0);
  combined[baseBytes.byteLength] = WALLET_NAME_PROTO_TAG;
  combined.set(lenBytes, baseBytes.byteLength + 1);
  combined.set(payload, baseBytes.byteLength + 1 + lenBytes.byteLength);
  return combined;
}

function readWalletNameProtoField(protoBytes) {
  const found = readLengthDelimitedProtoField(protoBytes, WALLET_NAME_PROTO_FIELD);
  if (!found || found.byteLength === 0) return '';
  try {
    return normalizeWalletName(textDecoder.decode(found));
  } catch {
    return '';
  }
}

function readPendingSwapsProtoField(protoBytes) {
  const found = readLengthDelimitedProtoField(protoBytes, PENDING_SWAPS_PROTO_FIELD);
  if (!found || found.byteLength === 0) return [];
  try {
    const parsed = JSON.parse(textDecoder.decode(found));
    return sanitizePendingSwapRecords(parsed);
  } catch {
    return [];
  }
}

/**
 * Builds a raw `WalletStateBundle` protobuf payload (without the `"VSB\x01"`
 * pairing header). Used for Cloud Backup `StateCiphertext` (where `seed` is
 * optional because `SeedCiphertext` already carries it).
 */
export function buildVaseStateBundleBytes({
  seed = undefined,
  checkpoint = '',
  walletName = '',
  contacts = {},
  contactRecords = null,
  contactNotes = {},
  txNotes = [],
  shippingProfile = null,
  pendingGifts = [],
  pendingSwaps = [],
  blockedSenders = [],
  preferences = null,
  passwordRecipesVault = null,
  exportedAtMs = Date.now(),
}) {
  const cleanContacts = sanitizeContactRecords(
    contacts,
    contactRecords,
    contactNotes,
    exportedAtMs,
  );
  const cleanTxNotes = sanitizeTxNoteRecords(txNotes, exportedAtMs);
  const cleanProfile = customerInfoToProto(shippingProfile);
  const cleanPendingGifts = sanitizePendingGiftRecords(pendingGifts);
  const cleanBlocked = sanitizeBlockedSendersList(blockedSenders);
  const activeNetwork =
    typeof preferences?.activeNetwork === 'string' && preferences.activeNetwork.trim()
      ? preferences.activeNetwork.trim()
      : typeof checkpoint === 'string'
        ? checkpoint.trim()
        : '';
  const cleanPrefs =
    activeNetwork || preferences?.displayUnit || preferences?.customServerUrl
      ? {
          activeNetwork,
          displayUnit:
            typeof preferences?.displayUnit === 'string'
              ? preferences.displayUnit.trim()
              : '',
          customServerUrl:
            typeof preferences?.customServerUrl === 'string'
              ? sanitizeVaseServerOrigin(preferences.customServerUrl) || ''
              : '',
        }
      : undefined;
  const recipeVaultBytes = serializeRecipeVaultBytes(passwordRecipesVault);

  const encode = (notes) => encodeWalletStateBundle({
    schemaVersion: WALLET_STATE_BUNDLE_SCHEMA_VERSION,
    minReaderVersion: WALLET_STATE_BUNDLE_MIN_READER_VERSION,
    seed,
    contacts: cleanContacts,
    txNotes: notes,
    customerProfile: cleanProfile,
    pendingGifts: cleanPendingGifts,
    blockedSenders: cleanBlocked,
    preferences: cleanPrefs,
    encryptedRecipeVault: recipeVaultBytes,
    exportedAtUnixMs: exportedAtMs,
  });
  return encodeWithSwaps(encode, cleanTxNotes, pendingSwaps, walletName);
}

/**
 * Encodes a Device Pairing payload as `"VSB\x01"` + `WalletStateBundle` protobuf bytes.
 */
export function buildVasePairingBundle({
  seed,
  checkpoint,
  walletName = '',
  contacts = {},
  contactRecords = null,
  contactNotes = {},
  txNotes = [],
  shippingProfile = null,
  pendingGifts = [],
  pendingSwaps = [],
  blockedSenders = [],
  preferences = null,
  passwordRecipesVault = null,
  exportedAtMs = Date.now(),
}) {
  if (!(seed instanceof Uint8Array) || seed.byteLength !== 32) {
    throw new Error('Unlocked 32-byte wallet seed is required for pairing.');
  }
  if (typeof checkpoint !== 'string' || !checkpoint.trim()) {
    throw new Error('Network checkpoint is required for pairing.');
  }
  const cleanContacts = sanitizeContactRecords(
    contacts,
    contactRecords,
    contactNotes,
    exportedAtMs,
  );
  const cleanTxNotes = sanitizeTxNoteRecords(txNotes, exportedAtMs);
  const cleanProfile = customerInfoToProto(shippingProfile);
  const cleanPendingGifts = sanitizePendingGiftRecords(pendingGifts);
  const cleanBlocked = sanitizeBlockedSendersList(blockedSenders);
  const cleanPrefs = {
    activeNetwork:
      typeof preferences?.activeNetwork === 'string' && preferences.activeNetwork.trim()
        ? preferences.activeNetwork.trim()
        : checkpoint.trim(),
    displayUnit:
      typeof preferences?.displayUnit === 'string' ? preferences.displayUnit.trim() : '',
    customServerUrl:
      typeof preferences?.customServerUrl === 'string'
        ? sanitizeVaseServerOrigin(preferences.customServerUrl) || ''
        : '',
  };
  const recipeVaultBytes = serializeRecipeVaultBytes(passwordRecipesVault);

  const encode = (notes) => encodeWalletStateBundleFramed({
    schemaVersion: WALLET_STATE_BUNDLE_SCHEMA_VERSION,
    minReaderVersion: WALLET_STATE_BUNDLE_MIN_READER_VERSION,
    seed,
    contacts: cleanContacts,
    txNotes: notes,
    customerProfile: cleanProfile,
    pendingGifts: cleanPendingGifts,
    blockedSenders: cleanBlocked,
    preferences: cleanPrefs,
    encryptedRecipeVault: recipeVaultBytes,
    exportedAtUnixMs: exportedAtMs,
  });
  return encodeWithSwaps(encode, cleanTxNotes, pendingSwaps, walletName);
}

function parsedFromProtoBundle(decoded, expectedCheckpoint, { requireSeed = true } = {}) {
  if (requireSeed && (!(decoded.seed instanceof Uint8Array) || decoded.seed.byteLength !== 32)) {
    throw new Error('Paired bundle is missing a valid wallet seed.');
  }
  const activeNetwork = decoded.preferences?.activeNetwork?.trim() || '';
  if (
    expectedCheckpoint &&
    activeNetwork &&
    SEED_HEX_REGEX.test(activeNetwork) &&
    SEED_HEX_REGEX.test(expectedCheckpoint.trim()) &&
    activeNetwork !== expectedCheckpoint.trim()
  ) {
    throw new Error('This paired wallet belongs to a different Lotus network.');
  }
  const contactsMap = {};
  const contactRecords = [];
  for (const c of decoded.contacts ?? []) {
    if (contactRecords.length >= MAX_PAIRED_CONTACTS) break;
    const name = normalizeContactLabel(c.name);
    const notes = normalizeContactNotes(c.notes);
    const addresses = (c.addresses ?? [])
      .map((a) => (typeof a === 'string' ? a.trim().toLowerCase() : ''))
      .filter((a) => a && !FORBIDDEN_KEYS.has(a));
    contactRecords.push({
      id: c.id || addresses[0] || c.paymentCode || '',
      name,
      paymentCode: c.paymentCode || '',
      addresses,
      notes,
      updatedAtUnixMs: c.updatedAtUnixMs || 0,
    });
    if (name) {
      for (const addr of addresses) {
        if (!FORBIDDEN_KEYS.has(addr) && Object.keys(contactsMap).length < MAX_PAIRED_CONTACTS) {
          contactsMap[addr] = name;
        }
      }
    }
  }
  const passwordRecipesVault = parseRecipeVaultBytes(decoded.encryptedRecipeVault);
  return {
    ...(decoded.seed ? { seed: decoded.seed } : {}),
    checkpoint: activeNetwork || expectedCheckpoint?.trim() || '',
    contacts: contactsMap,
    contactRecords,
    txNotes: sanitizeTxNoteRecords(decoded.txNotes, decoded.exportedAtUnixMs || 0),
    shippingProfile: protoToCustomerInfo(decoded.customerProfile),
    pendingGifts: sanitizePendingGiftRecords(decoded.pendingGifts),
    blockedSenders: sanitizeBlockedSendersList(decoded.blockedSenders),
    preferences: decoded.preferences ?? null,
    exportedAtUnixMs: decoded.exportedAtUnixMs || 0,
    ...(passwordRecipesVault ? { passwordRecipesVault } : {}),
  };
}

/**
 * Decodes a raw `WalletStateBundle` protobuf payload (without the `"VSB\x01"`
 * pairing header), e.g. from Cloud Backup `StateCiphertext`.
 */
export function parseVaseStateBundleBytes(bytes, expectedCheckpoint = '') {
  const decoded = decodeWalletStateBundle(bytes);
  return {
    ...parsedFromProtoBundle(decoded, expectedCheckpoint, { requireSeed: false }),
    pendingSwaps: readPendingSwapsProtoField(bytes),
    walletName: readWalletNameProtoField(bytes),
  };
}

/**
 * Decodes either a `"VSB\x01"`-framed `WalletStateBundle` protobuf payload OR
 * a legacy JSON (`{` / `0x7b`) pairing bundle for full backwards compatibility.
 */
export function parseVasePairingBundle(raw, expectedCheckpoint) {
  // 1. New `"VSB\x01"` protobuf wire format
  if (isWalletStateBundleFramed(raw)) {
    const decoded = decodeWalletStateBundleFramed(raw);
    const body = raw.subarray(WALLET_STATE_BUNDLE_MAGIC.byteLength);
    return {
      ...parsedFromProtoBundle(decoded, expectedCheckpoint, { requireSeed: true }),
      pendingSwaps: readPendingSwapsProtoField(body),
      walletName: readWalletNameProtoField(body),
    };
  }

  // 2. Legacy JSON fallback (either raw UTF-8 bytes starting with '{' (0x7b) or already parsed object)
  let obj = raw;
  if (raw instanceof Uint8Array) {
    if (raw.byteLength === 0 || raw[0] !== 0x7b) {
      throw new Error('Unsupported Vase pairing bundle format.');
    }
    try {
      obj = JSON.parse(textDecoder.decode(raw));
    } catch {
      throw new Error('Received an invalid Vase pairing bundle.');
    }
  }

  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error('Received an invalid Vase pairing bundle.');
  }
  if (obj.format !== VASE_PAIRING_BUNDLE_FORMAT || obj.version !== 1) {
    throw new Error('Unsupported Vase pairing bundle format.');
  }
  if (typeof obj.seedHex !== 'string' || !SEED_HEX_REGEX.test(obj.seedHex)) {
    throw new Error('Paired bundle is missing a valid wallet seed.');
  }
  if (typeof obj.checkpoint !== 'string' || !obj.checkpoint.trim()) {
    throw new Error('Paired bundle is missing its network checkpoint.');
  }
  if (expectedCheckpoint && obj.checkpoint.trim() !== expectedCheckpoint.trim()) {
    throw new Error('This paired wallet belongs to a different Lotus network.');
  }
  const passwordRecipesVault = isValidEncryptedRecipeVault(obj.passwordRecipesVault)
    ? {
        version: obj.passwordRecipesVault.version,
        domain: obj.passwordRecipesVault.domain,
        alg: obj.passwordRecipesVault.alg,
        iv: obj.passwordRecipesVault.iv,
        ciphertext: obj.passwordRecipesVault.ciphertext,
      }
    : null;
  const cleanContacts = sanitizeContactsRecord(obj.contacts);
  const exportedAtUnixMs =
    typeof obj.exportedAtMs === 'number' && Number.isFinite(obj.exportedAtMs)
      ? Math.trunc(obj.exportedAtMs)
      : 0;
  const contactRecords = Object.entries(cleanContacts).map(([address, label]) => ({
    id: address,
    name: label,
    paymentCode: '',
    addresses: [address],
    notes: '',
    updatedAtUnixMs: exportedAtUnixMs,
  }));
  return {
    seed: hexToBytes(obj.seedHex),
    checkpoint: obj.checkpoint.trim(),
    contacts: cleanContacts,
    contactRecords,
    txNotes: [],
    shippingProfile: normalizeCustomerInfo(obj.shippingProfile),
    pendingGifts: [],
    blockedSenders: [],
    preferences: { activeNetwork: obj.checkpoint.trim(), displayUnit: '', customServerUrl: '' },
    exportedAtUnixMs,
    ...(passwordRecipesVault ? { passwordRecipesVault } : {}),
  };
}

/**
 * Merges imported wallet state into local storage by ID + `updated_at_unix_ms`.
 * Never silently clobbers newer local entries unless `replaceWallet: true`.
 */
export async function applyVasePairingBundleData(
  checkpoint,
  seed,
  {
    walletName = '',
    contacts = {},
    contactRecords = null,
    txNotes = [],
    shippingProfile = {},
    pendingGifts = [],
    pendingSwaps = [],
    blockedSenders = [],
    preferences = null,
    passwordRecipesVault = null,
    exportedAtUnixMs = 0,
    replaceWallet = false,
  } = {},
  storage,
) {
  // First, so that nothing else in the copy can keep an open swap from this device.
  const pendingSwapsImported = mergeSwapRecords(pendingSwaps, { storage });

  let contactsImported = 0;
  const contactTsKey = contactTimestampsStorageKey(checkpoint);
  const contactTsMap = readTimestampMap(contactTsKey, storage);
  let contactTsDirty = false;

  const incomingContacts = sanitizeContactRecords(
    contacts,
    contactRecords,
    {},
    exportedAtUnixMs || 0,
  );
  for (const record of incomingContacts) {
    const primaryAddresses = record.addresses.length > 0 ? record.addresses : [];
    for (const address of primaryAddresses) {
      const localTs = contactTsMap[address] ?? 0;
      const incomingTs = record.updatedAtUnixMs || 0;
      if (!replaceWallet && localTs > 0 && incomingTs > 0 && incomingTs < localTs) {
        continue;
      }
      if (record.name && saveContact(checkpoint, address, record.name, storage)) {
        contactsImported += 1;
        if (incomingTs > 0) {
          contactTsMap[address] = incomingTs;
          contactTsDirty = true;
        }
      }
      if (record.notes) {
        saveContactNotes(checkpoint, address, record.notes, storage);
      }
    }
  }
  if (contactTsDirty) {
    writeTimestampMap(contactTsKey, contactTsMap, storage);
  }

  let txNotesImported = 0;
  const noteTsKey = txNoteTimestampsStorageKey(checkpoint);
  const noteTsMap = readTimestampMap(noteTsKey, storage);
  let noteTsDirty = false;
  for (const record of sanitizeTxNoteRecords(txNotes, exportedAtUnixMs || 0)) {
    const existing = getPaymentAnnotation(checkpoint, record.txid, storage);
    const localTs = noteTsMap[record.txid] ?? 0;
    const incomingTs = record.updatedAtUnixMs || 0;
    if (!replaceWallet && existing && localTs > 0 && incomingTs > 0 && incomingTs < localTs) {
      continue;
    }
    const ok = savePaymentAnnotation(
      checkpoint,
      record.txid,
      {
        note: record.note || existing?.note || '',
        tag: record.tags[0] || existing?.tag || '',
        referenceAvuPerXpi: existing?.referenceAvuPerXpi ?? null,
        referenceAvuPerUsd: existing?.referenceAvuPerUsd ?? null,
        referenceUsdPerXpi: existing?.referenceUsdPerXpi ?? null,
      },
      storage,
    );
    if (ok) {
      txNotesImported += 1;
      if (incomingTs > 0) {
        noteTsMap[record.txid] = incomingTs;
        noteTsDirty = true;
      }
    }
  }
  if (noteTsDirty) {
    writeTimestampMap(noteTsKey, noteTsMap, storage);
  }

  let pendingGiftsImported = 0;
  const existingGifts = new Map(
    listPendingGifts(checkpoint, storage).map((g) => [g.id, g]),
  );
  for (const gift of sanitizePendingGiftRecords(pendingGifts)) {
    const local = existingGifts.get(gift.claimId);
    if (
      !replaceWallet &&
      local &&
      typeof local.createdAt === 'number' &&
      gift.createdAtUnixMs > 0 &&
      gift.createdAtUnixMs <= local.createdAt
    ) {
      continue;
    }
    const saved = savePendingGift(
      checkpoint,
      {
        id: gift.claimId,
        txid: gift.txid,
        vout: gift.vout,
        giftAtoms: gift.amountAtoms.toString(),
        refundHeight: String(gift.refundHeight),
        recipientLabel: gift.recipientLabel || local?.recipientLabel || '',
        note: gift.note,
        createdAt: gift.createdAtUnixMs || Date.now(),
        status: local?.status || 'pending',
      },
      storage,
    );
    if (saved) pendingGiftsImported += 1;
  }

  let blockedSendersImported = 0;
  const existingBlocked = new Set(getBlockedSenders(checkpoint, storage));
  for (const sender of sanitizeBlockedSendersList(blockedSenders)) {
    if (!existingBlocked.has(sender)) {
      blockSender(checkpoint, sender, storage);
      existingBlocked.add(sender);
      blockedSendersImported += 1;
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
    // A browser with two wallets can put the vault of the other wallet in the copy. This wallet
    // cannot open it, so it is left out; the rest of the copy still counts.
    const opens = await decryptRecipeVault(seed, passwordRecipesVault).then(() => true, () => false);
    if (opens) {
      saveEncryptedRecipeVault(checkpoint, passwordRecipesVault, storage);
      passwordRecipesImported = true;
    }
  }

  if (preferences?.customServerUrl) {
    const cleanServer = sanitizeVaseServerOrigin(preferences.customServerUrl);
    if (cleanServer) {
      try {
        setVaseServerOrigin(cleanServer, storage);
      } catch {
        // Ignore invalid server preference.
      }
    }
  }

  const cleanWalletName = normalizeWalletName(walletName);
  if (cleanWalletName || replaceWallet) {
    setStoredWalletName(checkpoint, cleanWalletName, storage);
  }

  return {
    ...(cleanWalletName ? { walletName: cleanWalletName } : {}),
    contactsImported,
    txNotesImported,
    pendingGiftsImported,
    ...(pendingSwapsImported > 0 ? { pendingSwapsImported } : {}),
    blockedSendersImported,
    shippingImported,
    passwordRecipesImported,
  };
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
  contactRecords,
  contactNotes,
  txNotes,
  shippingProfile,
  pendingGifts,
  blockedSenders,
  preferences,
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
    contactRecords,
    contactNotes,
    txNotes,
    shippingProfile,
    pendingGifts,
    blockedSenders,
    preferences,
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
      reason:
        error instanceof WalletStateBundleVersionError
          ? 'unsupported-version'
          : 'invalid-bundle',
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
  decodeWalletStateBundle,
  decodeWalletStateBundleFramed,
  encodePairingQrUri,
  encodeUniversalPairUrl,
  encodeWalletStateBundle,
  encodeWalletStateBundleFramed,
  formatDisplayPin,
  formatManualPairingCode,
  formatVaseServerDisplayHost,
  getVaseServerOrigin,
  isUniversalPairUrl,
  isWalletStateBundleFramed,
  parsePairingCode,
  parsePairingCodeResult,
  parseUniversalPairUrl,
  resetVaseServerOrigin,
  sanitizeRelayBaseUrl,
  sanitizeVaseServerOrigin,
  setVaseServerOrigin,
  WALLET_STATE_BUNDLE_MAGIC,
  WalletStateBundleVersionError,
};
