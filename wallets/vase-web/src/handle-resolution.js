import { secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { parseLiveRecipient } from './live-payment.js';

const HANDLE_PATTERN = /^[a-z0-9][a-z0-9_-]{1,22}[a-z0-9]$/;

function bytesFromHex(value, field) {
  if (typeof value !== 'string' || !/^(?:[0-9a-f]{2})+$/i.test(value)) {
    throw new Error(`Handle record has an invalid ${field}.`);
  }
  return Uint8Array.from(value.match(/.{2}/g), (byte) => Number.parseInt(byte, 16));
}

export function canonicalHandleMessage(record) {
  if (record.version === 2) {
    return `vase-handle/2\n${record.handle}\n${record.payment_code}\n${record.payment_address}\n${record.seq}\n${record.timestamp}`;
  }
  return `vase-handle/1\n${record.handle}\n${record.payment_code}\n${record.seq}\n${record.timestamp}`;
}

export function normalizeVaseHandle(raw) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  const handle = (value.startsWith('@') ? value.slice(1) : value).toLowerCase();
  if (!HANDLE_PATTERN.test(handle)) throw new Error('Enter a valid @handle.');
  return handle;
}

function parseAddress(raw, chain, parseRecipient) {
  if (parseRecipient) {
    const parsed = parseRecipient(raw);
    const address = typeof parsed === 'string' ? parsed : parsed?.raw;
    if (typeof address === 'string' && address) return address;
  }
  return parseLiveRecipient(raw, chain);
}

export function verifyHandleRecord(record, requestedHandle, chain, parseRecipient) {
  const handle = normalizeVaseHandle(requestedHandle);
  if (!record || typeof record !== 'object' || Array.isArray(record) || record.handle !== handle) {
    throw new Error('The directory returned a different handle.');
  }
  const version = record.version ?? 1;
  if (version !== 1 && version !== 2) throw new Error('The handle directory returned an unsupported record version.');
  if (typeof record.payment_code !== 'string' || !record.payment_code || record.payment_code.length > 512
      || /[\s\u0000-\u001f\u007f]/u.test(record.payment_code)) {
    throw new Error('Handle record has an invalid payment code.');
  }
  if (version === 1 && record.payment_address !== undefined) {
    throw new Error('The handle directory returned inconsistent record fields.');
  }
  if (version === 2 && (typeof record.payment_address !== 'string' || !record.payment_address
      || record.payment_address.length > 512 || /[\s\u0000-\u001f\u007f]/u.test(record.payment_address))) {
    throw new Error('Handle record has an invalid payment address.');
  }
  if (!Number.isSafeInteger(record.seq) || record.seq < 1
      || !Number.isSafeInteger(record.timestamp) || record.timestamp < 1) {
    throw new Error('Handle record has invalid sequence or timestamp fields.');
  }
  const publicKey = bytesFromHex(record.pubkey_hex, 'public key');
  if (publicKey.length !== 33 || (publicKey[0] !== 2 && publicKey[0] !== 3)) {
    throw new Error('Handle record has an invalid compressed public key.');
  }
  const signature = bytesFromHex(record.signature_hex, 'signature');
  let compactSignature;
  try {
    compactSignature = signature.length === 64
      ? signature
      : secp256k1.Signature.fromDER(signature).toCompactRawBytes();
  } catch {
    throw new Error('Handle record has an invalid signature.');
  }
  const digest = sha256(new TextEncoder().encode(canonicalHandleMessage(record)));
  if (!secp256k1.verify(compactSignature, digest, publicKey, { lowS: false })) {
    throw new Error('Handle signature verification failed.');
  }

  let address;
  const candidates = version === 2 ? [record.payment_code, record.payment_address] : [record.payment_code];
  for (const candidate of candidates) {
    try {
      address = parseAddress(candidate, chain, parseRecipient);
      break;
    } catch {
      // A verified version-2 record may contain an older payment code plus a
      // separately signed address. Current wallet parsers also accept type 2.
    }
  }
  if (!address) throw new Error(version === 1 && /^PM8T/i.test(record.payment_code)
    ? 'This handle uses a reusable payment code that Vase Web cannot pay yet. Its owner needs to add a Lotus payment address.'
    : 'This handle does not contain a valid Lotus payment address for this network.');
  return { handle, address, version, seq: record.seq, timestamp: record.timestamp };
}

function apiEndpoint(apiUrl, handle) {
  let base;
  try { base = new URL(apiUrl); } catch { throw new Error('Handle lookup is not configured with a valid API URL.'); }
  const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
  if ((base.protocol !== 'https:' && !(base.protocol === 'http:' && isLoopback))
      || base.username || base.password || base.search || base.hash) {
    throw new Error('Handle lookup requires an HTTPS API URL.');
  }
  return new URL(`/v1/handles/${encodeURIComponent(handle)}`, base.origin);
}

export async function resolveVaseHandle(rawHandle, {
  apiUrl,
  fetchImpl = globalThis.fetch,
  chain,
  parseRecipient,
  signal,
} = {}) {
  const handle = normalizeVaseHandle(rawHandle);
  if (!apiUrl) throw new Error('Handle lookup is not configured.');
  if (typeof fetchImpl !== 'function') throw new Error('Handle lookup is unavailable in this browser.');
  let response;
  try {
    response = await fetchImpl(apiEndpoint(apiUrl, handle), {
      method: 'GET',
      headers: { accept: 'application/json' },
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new Error('Could not reach the Vase handle directory.');
  }
  if (!response.ok) {
    if (response.status === 404) throw new Error(`@${handle} was not found.`);
    throw new Error(`Handle lookup failed (HTTP ${response.status}).`);
  }
  let body;
  try {
    const text = await response.text();
    if (text.length > 8192) throw new Error('response too large');
    body = JSON.parse(text);
  } catch {
    throw new Error('The handle directory returned an invalid response.');
  }
  return verifyHandleRecord(body, handle, chain, parseRecipient);
}
