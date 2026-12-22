import {
  PAYREQ_DEFAULT_TTL_SECONDS,
  PAYREQ_KIND_CODE_GIFT_CLAIMED,
  PAYREQ_KIND_CODE_PAYMENT_RECEIPT,
  PAYREQ_KIND_CODE_PAYMENT_REQUEST,
  PAYREQ_KIND_GIFT_CLAIMED,
  PAYREQ_KIND_PAYMENT_RECEIPT,
  PAYREQ_KIND_PAYMENT_REQUEST,
  createGiftClaimedEnvelope,
  createPaymentReceiptEnvelope,
  createPaymentRequestEnvelope,
  decodePaymentCodeAddress,
  decryptPayreqEnvelope,
  encryptPayreqEnvelope,
  generatePayreqId,
  isValidPayreqAmount,
  payreqTopicHashHex,
  signPayreqInboxAuthHeaders,
} from './rapture-cbor.js';
import { savePaymentNote } from './notes.js';

export const DEFAULT_PAYREQ_SERVER_ORIGIN = 'https://wallet.lotus.net';
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export class PayreqApiError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.name = 'PayreqApiError';
    this.statusCode = statusCode;
  }
}

function trimTrailingSlash(origin) {
  const cleaned = typeof origin === 'string' && origin.trim()
    ? origin.trim()
    : DEFAULT_PAYREQ_SERVER_ORIGIN;
  return cleaned.replace(/\/+$/, '');
}

function normalizeSenderKey(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function resolvePaymentCodeScanKey(recipientPaymentCode) {
  if (typeof recipientPaymentCode === 'string') {
    const decoded = decodePaymentCodeAddress(recipientPaymentCode);
    if (!decoded) {
      throw new Error('Invalid Lotus Payment Code address');
    }
    return decoded.scanPublicKey;
  }
  if (recipientPaymentCode?.scanPublicKey instanceof Uint8Array) {
    return recipientPaymentCode.scanPublicKey;
  }
  if (recipientPaymentCode instanceof Uint8Array && recipientPaymentCode.length === 32) {
    return recipientPaymentCode;
  }
  throw new Error('Expected a Lotus Payment Code address or 32-byte scan public key');
}

function resolveWalletPaymentCodeKeys(keys) {
  const scanSecret = keys?.scanSecret;
  const scanPublicKey = keys?.code?.scanPublicKey ?? keys?.scanPublicKey;
  if (!(scanSecret instanceof Uint8Array) || scanSecret.length !== 32) {
    throw new Error('Expected 32-byte scanSecret key');
  }
  if (!(scanPublicKey instanceof Uint8Array) || scanPublicKey.length !== 32) {
    throw new Error('Expected 32-byte scanPublicKey');
  }
  return { scanSecret, scanPublicKey };
}

// ---------------------------------------------------------------------------
// Canonical /api/v1/payreq/... endpoint builders
// ---------------------------------------------------------------------------

export function payreqInboxUrl(serverOrigin = DEFAULT_PAYREQ_SERVER_ORIGIN, topicHash = '', id = '') {
  const base = `${trimTrailingSlash(serverOrigin)}/api/v1/payreq/inbox`;
  if (!topicHash) return base;
  if (!id) return `${base}/${encodeURIComponent(topicHash)}`;
  return `${base}/${encodeURIComponent(topicHash)}/${encodeURIComponent(id)}`;
}

export function payreqTokensUrl(serverOrigin = DEFAULT_PAYREQ_SERVER_ORIGIN) {
  return `${trimTrailingSlash(serverOrigin)}/api/v1/payreq/tokens`;
}

// ---------------------------------------------------------------------------
// Blind Inbox HTTP operations (POST/GET/DELETE /api/v1/payreq/inbox, POST /api/v1/payreq/tokens)
// ---------------------------------------------------------------------------

/**
 * Encrypts `envelope` to `recipientPaymentCode` (with optional sealed-sender BIP-340
 * signature when `senderSecretKey` is supplied) and delivers it via `POST /api/v1/payreq/inbox`.
 */
export async function sendPayreqEnvelope({
  serverOrigin = DEFAULT_PAYREQ_SERVER_ORIGIN,
  recipientPaymentCode,
  envelope,
  senderSecretKey,
  contactToken = '',
  stamp = '',
  ttlSeconds = PAYREQ_DEFAULT_TTL_SECONDS,
  fetchImpl = globalThis.fetch,
}) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('Fetch implementation is required');
  }
  const recipientScanKey = resolvePaymentCodeScanKey(recipientPaymentCode);
  const topicHash = payreqTopicHashHex(recipientScanKey);
  const ciphertext = encryptPayreqEnvelope({
    envelope,
    recipientXOnlyPubkey: recipientScanKey,
    senderSecretKey,
  });

  const headers = { 'Content-Type': 'application/json' };
  const cleanToken = typeof contactToken === 'string' ? contactToken.trim() : '';
  if (cleanToken) headers['X-Lotus-Contact-Token'] = cleanToken;
  const cleanStamp = typeof stamp === 'string' ? stamp.trim() : '';
  if (cleanStamp) headers['X-Lotus-Stamp'] = cleanStamp;

  const response = await fetchImpl(payreqInboxUrl(serverOrigin), {
    method: 'POST',
    headers,
    body: JSON.stringify({
      topicHash,
      ciphertext,
      ttlSeconds,
    }),
  });
  if (!response.ok) {
    throw new PayreqApiError(response.status, 'Failed to deliver encrypted message');
  }
  const decoded = await response.json();
  if (!decoded || typeof decoded !== 'object' || typeof decoded.id !== 'string' || !decoded.id) {
    throw new Error('Invalid inbox POST response');
  }
  return {
    id: decoded.id,
    expiresAt: typeof decoded.expiresAt === 'string' ? new Date(decoded.expiresAt) : null,
  };
}

/**
 * Fetches and decrypts pending blind inbox items for `keys` via BIP-340
 * authenticated `GET /api/v1/payreq/inbox/{topicHash}`.
 */
export async function fetchPayreqInbox({
  serverOrigin = DEFAULT_PAYREQ_SERVER_ORIGIN,
  keys,
  clock = () => Date.now(),
  fetchImpl = globalThis.fetch,
}) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('Fetch implementation is required');
  }
  const { scanSecret, scanPublicKey } = resolveWalletPaymentCodeKeys(keys);
  const topicHash = payreqTopicHashHex(scanPublicKey);
  const timestampSeconds = Math.floor(clock() / 1000);
  const authHeaders = signPayreqInboxAuthHeaders({
    secretKey: scanSecret,
    xOnlyPubkey: scanPublicKey,
    topicHashHex: topicHash,
    timestampSeconds,
  });

  const response = await fetchImpl(payreqInboxUrl(serverOrigin, topicHash), {
    method: 'GET',
    headers: authHeaders,
  });
  if (!response.ok) {
    throw new PayreqApiError(response.status, 'Failed to fetch blind inbox');
  }
  const decoded = await response.json();
  const rawItems = Array.isArray(decoded)
    ? decoded
    : (decoded && typeof decoded === 'object' && Array.isArray(decoded.items) ? decoded.items : []);

  const results = [];
  for (const raw of rawItems) {
    if (!raw || typeof raw !== 'object') continue;
    const { id, ciphertext } = raw;
    if (typeof id !== 'string' || !id || typeof ciphertext !== 'string' || !ciphertext) continue;
    try {
      const envelope = decryptPayreqEnvelope({
        ciphertextBase64: ciphertext,
        recipientSecretKey: scanSecret,
        recipientXOnlyPubkey: scanPublicKey,
      });
      results.push({ id, envelope });
    } catch {
      // Ignore malformed or undecryptable items without blocking valid ones.
    }
  }
  return results;
}

/**
 * Acknowledges and deletes a handled item from the blind inbox via BIP-340
 * authenticated `DELETE /api/v1/payreq/inbox/{topicHash}/{id}`.
 */
export async function acknowledgePayreqItem({
  serverOrigin = DEFAULT_PAYREQ_SERVER_ORIGIN,
  keys,
  id,
  clock = () => Date.now(),
  fetchImpl = globalThis.fetch,
}) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('Fetch implementation is required');
  }
  const { scanSecret, scanPublicKey } = resolveWalletPaymentCodeKeys(keys);
  const topicHash = payreqTopicHashHex(scanPublicKey);
  const timestampSeconds = Math.floor(clock() / 1000);
  const authHeaders = signPayreqInboxAuthHeaders({
    secretKey: scanSecret,
    xOnlyPubkey: scanPublicKey,
    topicHashHex: topicHash,
    timestampSeconds,
  });

  const response = await fetchImpl(payreqInboxUrl(serverOrigin, topicHash, id), {
    method: 'DELETE',
    headers: authHeaders,
  });
  if (!response.ok) {
    throw new PayreqApiError(response.status, 'Failed to delete inbox item');
  }
  return { deleted: true, id };
}

/**
 * Issues a recipient-signed contact allowlist token via BIP-340 authenticated
 * `POST /api/v1/payreq/tokens` so trusted contacts bypass stranger anti-spam gates.
 */
export async function issueContactAllowlistToken({
  serverOrigin = DEFAULT_PAYREQ_SERVER_ORIGIN,
  keys,
  ttlSeconds,
  clock = () => Date.now(),
  fetchImpl = globalThis.fetch,
}) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('Fetch implementation is required');
  }
  const { scanSecret, scanPublicKey } = resolveWalletPaymentCodeKeys(keys);
  const topicHash = payreqTopicHashHex(scanPublicKey);
  const timestampSeconds = Math.floor(clock() / 1000);
  const authHeaders = signPayreqInboxAuthHeaders({
    secretKey: scanSecret,
    xOnlyPubkey: scanPublicKey,
    topicHashHex: topicHash,
    timestampSeconds,
  });

  const payload = { topicHash };
  if (Number.isInteger(ttlSeconds) && ttlSeconds > 0) {
    payload.ttlSeconds = ttlSeconds;
  }

  const response = await fetchImpl(payreqTokensUrl(serverOrigin), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders,
    },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    throw new PayreqApiError(response.status, 'Failed to issue contact allowlist token');
  }
  const decoded = await response.json();
  if (!decoded || typeof decoded !== 'object' || typeof decoded.contactToken !== 'string' || !decoded.contactToken) {
    throw new Error('Invalid contact token response');
  }
  return {
    contactToken: decoded.contactToken,
    topicHash: decoded.topicHash ?? topicHash,
    expiresAt: typeof decoded.expiresAt === 'string' ? new Date(decoded.expiresAt) : null,
  };
}

/**
 * Bounces an E2E-encrypted `payment_request` envelope to a contact's Payment Code inbox.
 */
export async function sendPaymentRequest({
  serverOrigin = DEFAULT_PAYREQ_SERVER_ORIGIN,
  recipientPaymentCode,
  amountSats,
  replyDestination,
  memo = '',
  tag = '',
  senderName = '',
  senderPaymentCode = '',
  senderSecretKey,
  contactToken = '',
  stamp = '',
  ttlSeconds = PAYREQ_DEFAULT_TTL_SECONDS,
  fetchImpl = globalThis.fetch,
}) {
  const envelope = createPaymentRequestEnvelope({
    id: generatePayreqId(),
    amountSats,
    replyDestination,
    memo,
    tag,
    sender: {
      name: senderName || undefined,
      paymentCode: senderPaymentCode || undefined,
    },
    ttlSeconds,
  });
  return sendPayreqEnvelope({
    serverOrigin,
    recipientPaymentCode,
    envelope,
    senderSecretKey,
    contactToken,
    stamp,
    ttlSeconds,
    fetchImpl,
  });
}

/**
 * Bounces an E2E-encrypted `payment_receipt` envelope on Send so the recipient
 * receives the sender's private note and can add the sender to Contacts in 1 tap.
 */
export async function sendPaymentReceipt({
  serverOrigin = DEFAULT_PAYREQ_SERVER_ORIGIN,
  recipientPaymentCode,
  amountSats,
  txid,
  note = '',
  tag = '',
  replyDestination = '',
  senderName = '',
  senderPaymentCode = '',
  senderSecretKey,
  contactToken = '',
  stamp = '',
  ttlSeconds = PAYREQ_DEFAULT_TTL_SECONDS,
  fetchImpl = globalThis.fetch,
}) {
  const envelope = createPaymentReceiptEnvelope({
    id: generatePayreqId(),
    amountSats,
    txid,
    note,
    tag,
    replyDestination: replyDestination || senderPaymentCode || '',
    sender: {
      name: senderName || undefined,
      paymentCode: senderPaymentCode || undefined,
    },
    ttlSeconds,
  });
  return sendPayreqEnvelope({
    serverOrigin,
    recipientPaymentCode,
    envelope,
    senderSecretKey,
    contactToken,
    stamp,
    ttlSeconds,
    fetchImpl,
  });
}

/**
 * Bounces a sealed-sender E2E `gift_claimed` receipt to the GiftClaim sender's
 * `/api/v1/payreq/inbox` for bi-directional contact pairing.
 */
export async function sendGiftClaimedReceipt({
  serverOrigin = DEFAULT_PAYREQ_SERVER_ORIGIN,
  senderPaymentCode,
  claimTxid,
  fundingTxid = '',
  recipientName = '',
  recipientPaymentCode,
  recipientSecretKey,
  contactToken = '',
  stamp = '',
  ttlSeconds = PAYREQ_DEFAULT_TTL_SECONDS,
  fetchImpl = globalThis.fetch,
}) {
  const envelope = createGiftClaimedEnvelope({
    id: generatePayreqId(),
    claimTxid,
    fundingTxid,
    recipientPaymentCode,
    recipientName,
    ttlSeconds,
  });
  return sendPayreqEnvelope({
    serverOrigin,
    recipientPaymentCode: senderPaymentCode,
    envelope,
    senderSecretKey: recipientSecretKey,
    contactToken,
    stamp,
    ttlSeconds,
    fetchImpl,
  });
}

// ---------------------------------------------------------------------------
// Local Sender Blocklist (persisted in localStorage per wallet checkpoint)
// ---------------------------------------------------------------------------

export function blockedSendersStorageKey(checkpoint) {
  return typeof checkpoint === 'string' && checkpoint ? `vase-blocked-senders:1:${checkpoint}` : '';
}

export function getBlockedSenders(checkpoint, storage) {
  const key = blockedSendersStorageKey(checkpoint);
  const store = resolveStorage(storage);
  if (!key || !store) return [];
  try {
    const raw = store.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.blocked) ? parsed.blocked : []);
    const seen = new Set();
    for (const entry of list) {
      const clean = normalizeSenderKey(entry);
      if (clean && !FORBIDDEN_KEYS.has(clean)) seen.add(clean);
    }
    return [...seen].sort();
  } catch {
    return [];
  }
}

function writeBlockedSenders(checkpoint, list, storage) {
  const key = blockedSendersStorageKey(checkpoint);
  const store = resolveStorage(storage);
  if (!key || !store) return false;
  try {
    if (list.length === 0) {
      store.removeItem(key);
    } else {
      store.setItem(key, JSON.stringify({ version: 1, blocked: [...list].sort() }));
    }
    return true;
  } catch {
    return false;
  }
}

export function isSenderBlocked(checkpoint, senderPaymentCode, storage) {
  const clean = normalizeSenderKey(senderPaymentCode);
  if (!clean) return false;
  return getBlockedSenders(checkpoint, storage).includes(clean);
}

export function blockSender(checkpoint, senderPaymentCode, storage) {
  const clean = normalizeSenderKey(senderPaymentCode);
  if (!clean || FORBIDDEN_KEYS.has(clean)) return getBlockedSenders(checkpoint, storage);
  const current = new Set(getBlockedSenders(checkpoint, storage));
  current.add(clean);
  const next = [...current].sort();
  writeBlockedSenders(checkpoint, next, storage);
  return next;
}

export function unblockSender(checkpoint, senderPaymentCode, storage) {
  const clean = normalizeSenderKey(senderPaymentCode);
  if (!clean) return getBlockedSenders(checkpoint, storage);
  const next = getBlockedSenders(checkpoint, storage).filter((item) => item !== clean);
  writeBlockedSenders(checkpoint, next, storage);
  return next;
}

// ---------------------------------------------------------------------------
// Contact Allowlist Token Store (persisted in localStorage per wallet checkpoint)
// ---------------------------------------------------------------------------

export function contactTokensStorageKey(checkpoint) {
  return typeof checkpoint === 'string' && checkpoint ? `vase-payreq-tokens:1:${checkpoint}` : '';
}

function readContactTokensMap(checkpoint, storage) {
  const key = contactTokensStorageKey(checkpoint);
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
    for (const [rawAddr, entry] of Object.entries(parsed)) {
      const addr = normalizeSenderKey(rawAddr);
      if (!addr || FORBIDDEN_KEYS.has(addr) || !entry || typeof entry !== 'object') continue;
      if (typeof entry.contactToken !== 'string' || !entry.contactToken.trim()) continue;
      clean[addr] = {
        contactToken: entry.contactToken.trim(),
        expiresAt: typeof entry.expiresAt === 'string' ? entry.expiresAt : null,
      };
    }
    return clean;
  } catch {
    return Object.create(null);
  }
}

function writeContactTokensMap(checkpoint, map, storage) {
  const key = contactTokensStorageKey(checkpoint);
  const store = resolveStorage(storage);
  if (!key || !store) return false;
  try {
    const entries = Object.entries(map);
    if (entries.length === 0) {
      store.removeItem(key);
    } else {
      const plain = {};
      for (const [addr, entry] of entries) {
        if (!FORBIDDEN_KEYS.has(addr)) plain[addr] = entry;
      }
      store.setItem(key, JSON.stringify(plain));
    }
    return true;
  } catch {
    return false;
  }
}

export function saveContactAllowlistToken(checkpoint, recipientPaymentCode, { contactToken, expiresAt = null }, storage) {
  const addr = normalizeSenderKey(recipientPaymentCode);
  const cleanToken = typeof contactToken === 'string' ? contactToken.trim() : '';
  if (!addr || !cleanToken || FORBIDDEN_KEYS.has(addr) || !contactTokensStorageKey(checkpoint)) {
    return false;
  }
  const map = readContactTokensMap(checkpoint, storage);
  map[addr] = {
    contactToken: cleanToken,
    expiresAt: expiresAt instanceof Date ? expiresAt.toISOString() : (typeof expiresAt === 'string' ? expiresAt : null),
  };
  return writeContactTokensMap(checkpoint, map, storage);
}

export function getContactAllowlistToken(checkpoint, recipientPaymentCode, storage, nowMs = Date.now()) {
  const addr = normalizeSenderKey(recipientPaymentCode);
  if (!addr || FORBIDDEN_KEYS.has(addr)) return '';
  const map = readContactTokensMap(checkpoint, storage);
  const entry = map[addr];
  if (!entry) return '';
  if (entry.expiresAt) {
    const expMs = Date.parse(entry.expiresAt);
    if (Number.isFinite(expMs) && expMs <= nowMs) {
      delete map[addr];
      writeContactTokensMap(checkpoint, map, storage);
      return '';
    }
  }
  return entry.contactToken;
}

export function removeContactAllowlistToken(checkpoint, recipientPaymentCode, storage) {
  const addr = normalizeSenderKey(recipientPaymentCode);
  if (!addr || FORBIDDEN_KEYS.has(addr)) return false;
  const map = readContactTokensMap(checkpoint, storage);
  if (!Object.prototype.hasOwnProperty.call(map, addr)) return false;
  delete map[addr];
  return writeContactTokensMap(checkpoint, map, storage);
}

// ---------------------------------------------------------------------------
// Inbox Ingestion: Needs Action (payment_request), Updates (payment_receipt),
// automatic local note attachment, and silent blocklist drop + auto-delete
// ---------------------------------------------------------------------------

/**
 * Ingests decrypted blind inbox items (`[{ id, envelope }]`), applying:
 * - Silent drop + `onRemoteDelete(item)` for locally blocked senders
 * - `payment_request` -> section `'needsAction'`
 * - `payment_receipt` -> section `'updates'` + automatic local note save for `txid`
 * Unknown future envelope kinds are ignored cleanly.
 */
// The address prefix an inbox item names, from its reply address or its
// sender's payment code, or '' when it names none.
function itemAddressPrefix(envelope) {
  for (const value of [envelope.body?.replyDestination, envelope.sender?.paymentCode]) {
    const match = typeof value === 'string' && /^\s*(xpi|txpi|rxpi)1/i.exec(value);
    if (match) return match[1].toLowerCase();
  }
  return '';
}

// The inbox is addressed by keys that are the same on every network, so one
// inbox holds items for all of them. With `addressPrefix`, an item that names
// another network is skipped whole: not shown, not saved and not deleted, so
// the wallet on that network still finds it.
export async function ingestDecryptedInboxItems({
  items,
  checkpoint = '',
  addressPrefix = '',
  storage,
  onRemoteDelete,
  onSaveNote = (txid, note) => (checkpoint ? savePaymentNote(checkpoint, txid, note, storage) : false),
}) {
  const ingested = [];
  const blockedIds = [];

  for (const entry of items ?? []) {
    const envelope = entry?.envelope;
    if (!envelope || typeof envelope !== 'object') continue;
    const named = itemAddressPrefix(envelope);
    if (addressPrefix && named && named !== addressPrefix) continue;
    const itemId = (typeof entry.id === 'string' && entry.id.trim()) ? entry.id.trim() : envelope.id;
    const kindCode = envelope.kindCode;
    const isRequest = kindCode === PAYREQ_KIND_CODE_PAYMENT_REQUEST || envelope.kind === PAYREQ_KIND_PAYMENT_REQUEST;
    const isReceipt = kindCode === PAYREQ_KIND_CODE_PAYMENT_RECEIPT || envelope.kind === PAYREQ_KIND_PAYMENT_RECEIPT;
    const isGiftClaimed = kindCode === PAYREQ_KIND_CODE_GIFT_CLAIMED || envelope.kind === PAYREQ_KIND_GIFT_CLAIMED;

    if (isRequest) {
      const amountSats = envelope.body?.amountSats;
      const replyDestination = typeof envelope.body?.replyDestination === 'string'
        ? envelope.body.replyDestination.trim()
        : '';
      if (!isValidPayreqAmount(amountSats) || !replyDestination) continue;

      const senderPaymentCode = envelope.sender?.paymentCode || replyDestination;
      if (isSenderBlocked(checkpoint, senderPaymentCode, storage)) {
        blockedIds.push(itemId);
        if (typeof onRemoteDelete === 'function') {
          try { await onRemoteDelete({ id: itemId, kind: PAYREQ_KIND_PAYMENT_REQUEST, senderPaymentCode }); } catch { /* ignore */ }
        }
        continue;
      }

      const senderName = typeof envelope.sender?.name === 'string' && envelope.sender.name.trim()
        ? envelope.sender.name.trim()
        : '';
      ingested.push({
        id: itemId,
        kind: PAYREQ_KIND_PAYMENT_REQUEST,
        section: 'needsAction',
        title: senderName ? `Payment request from ${senderName}` : 'Payment request',
        memo: typeof envelope.body?.memo === 'string' ? envelope.body.memo : '',
        tag: typeof envelope.body?.tag === 'string' ? envelope.body.tag : '',
        amountSats: BigInt(amountSats),
        destination: replyDestination,
        senderName,
        senderPaymentCode,
        senderVerified: Boolean(envelope.senderVerified),
        createdAt: envelope.createdAt instanceof Date ? envelope.createdAt : new Date(envelope.createdAt),
        read: false,
      });
      continue;
    }

    if (isReceipt) {
      const amountSats = envelope.body?.amountSats;
      const txid = typeof envelope.body?.txid === 'string' ? envelope.body.txid.trim().toLowerCase() : '';
      if (!isValidPayreqAmount(amountSats) || !txid) continue;

      const replyDestination = typeof envelope.body?.replyDestination === 'string'
        ? envelope.body.replyDestination.trim()
        : '';
      const senderPaymentCode = envelope.sender?.paymentCode || replyDestination;
      if (isSenderBlocked(checkpoint, senderPaymentCode, storage)) {
        blockedIds.push(itemId);
        if (typeof onRemoteDelete === 'function') {
          try { await onRemoteDelete({ id: itemId, kind: PAYREQ_KIND_PAYMENT_RECEIPT, senderPaymentCode }); } catch { /* ignore */ }
        }
        continue;
      }

      const note = typeof envelope.body?.memo === 'string'
        ? envelope.body.memo
        : (typeof envelope.body?.note === 'string' ? envelope.body.note : '');
      if (note.trim() && typeof onSaveNote === 'function') {
        try { onSaveNote(txid, note.trim()); } catch { /* ignore */ }
      }

      const senderName = typeof envelope.sender?.name === 'string' && envelope.sender.name.trim()
        ? envelope.sender.name.trim()
        : '';
      ingested.push({
        id: itemId,
        kind: PAYREQ_KIND_PAYMENT_RECEIPT,
        section: 'updates',
        title: senderName ? `Payment from ${senderName}` : 'Payment received',
        memo: note,
        tag: typeof envelope.body?.tag === 'string' ? envelope.body.tag : '',
        amountSats: BigInt(amountSats),
        txid,
        destination: replyDestination || senderPaymentCode || '',
        senderName,
        senderPaymentCode: senderPaymentCode || '',
        senderVerified: Boolean(envelope.senderVerified),
        createdAt: envelope.createdAt instanceof Date ? envelope.createdAt : new Date(envelope.createdAt),
        read: false,
      });
      continue;
    }

    if (isGiftClaimed) {
      const claimTxid = typeof envelope.body?.txid === 'string' ? envelope.body.txid.trim().toLowerCase() : '';
      const fundingTxid = typeof envelope.body?.fundingTxid === 'string'
        ? envelope.body.fundingTxid.trim().toLowerCase()
        : '';
      const recipientPaymentCode = typeof envelope.body?.replyDestination === 'string'
        ? envelope.body.replyDestination.trim()
        : (envelope.sender?.paymentCode || '');
      if (!claimTxid || !recipientPaymentCode) continue;
      if (isSenderBlocked(checkpoint, recipientPaymentCode, storage)) {
        blockedIds.push(itemId);
        if (typeof onRemoteDelete === 'function') {
          try { await onRemoteDelete({ id: itemId, kind: PAYREQ_KIND_GIFT_CLAIMED, senderPaymentCode: recipientPaymentCode }); } catch { /* ignore */ }
        }
        continue;
      }
      const recipientName = typeof envelope.body?.recipientName === 'string' && envelope.body.recipientName.trim()
        ? envelope.body.recipientName.trim()
        : (typeof envelope.sender?.name === 'string' ? envelope.sender.name.trim() : '');
      ingested.push({
        id: itemId,
        kind: PAYREQ_KIND_GIFT_CLAIMED,
        section: 'updates',
        title: recipientName ? `${recipientName} claimed your link` : 'Claim link claimed',
        memo: '',
        tag: '',
        amountSats: 0n,
        txid: claimTxid,
        claimTxid,
        fundingTxid,
        destination: recipientPaymentCode,
        recipientPaymentCode,
        recipientName,
        senderName: recipientName,
        senderPaymentCode: recipientPaymentCode,
        senderVerified: Boolean(envelope.senderVerified),
        createdAt: envelope.createdAt instanceof Date ? envelope.createdAt : new Date(envelope.createdAt),
        read: false,
      });
    }
  }

  return { items: ingested, blockedIds };
}
