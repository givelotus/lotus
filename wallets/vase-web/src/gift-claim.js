import { instantiateContractArtifact } from '@givelotus/compiler/template';
import giftClaimTemplate from '@givelotus/compiler/gift-claim-template.json';
import {
  contractSpendIntent,
  estimateTransactionCuAndFee,
  finalizeTransactionCall,
  prepareTransactionCall,
} from '@givelotus/compiler/transaction-runtime';
import {
  deriveHdPath,
  hdPrivateFromSeed,
  privateKeyFromSecretBytes,
  signingKey,
} from '@givelotus/nakamoto';
import {
  encodeLotusOutput,
  lotusBranchLeaf,
  lotusBranchNode,
  signLotusTransaction,
} from '@givelotus/nakamoto/lotus';
import { dustMargin, keyhashPaymentFee, keyhashPaymentShape } from '@givelotus/lotus-wallet';
import {
  bindLotusPaymentCodec,
  fromHex,
  lotusXOnlyKey,
  toHex,
} from '#frank-lotus-wallet/network.ts';
import {
  LotusFeeRateUnavailableError,
  LotusInsufficientFundsError,
} from '#frank-lotus-wallet/wallet.ts';
import { gcm } from '@noble/ciphers/aes';
import { schnorr } from '@noble/curves/secp256k1';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import { randomBytes } from '@noble/hashes/utils';
import { formatAtomsInput } from './live-amount.js';
import { savePaymentNote } from './notes.js';
import { DEFAULT_VASE_SERVER_ORIGIN } from './server-config.js';

export const GIFT_CLAIM_ORIGIN = 'https://xpi.cash';
export const GIFT_CLAIM_PATH = '/c';
export const GIFT_CLAIM_VERSION = '1';
export const GIFT_CLAIM_DEFAULT_EXPIRY_BLOCKS = 7 * 24 * 30; // ~7 days at 2-minute blocks
export const GIFT_CLAIM_EXPIRY_PRESETS = Object.freeze([
  24 * 30,
  GIFT_CLAIM_DEFAULT_EXPIRY_BLOCKS,
  30 * 24 * 30,
]);
export const GIFT_CLAIM_NOTE_MAX_LENGTH = 600;
export const GIFT_CLAIM_VALID_NETWORKS = Object.freeze(['mainnet', 'testnet', 'regtest']);
export const GIFT_CLAIM_THEMES = Object.freeze(['lotus', 'red-envelope', 'gold-seal', 'celebration']);
export const GIFT_CLAIM_DEFAULT_THEME = 'lotus';
export const GIFT_HOLDS_NO_XPI = 'This payment link holds no XPI.';
export const GIFT_CLAIM_SHORT_TTL_SECONDS = 14 * 24 * 60 * 60;
export const GIFT_CLAIM_UNAVAILABLE = 'Payment links are unavailable on this network.';
const GIFT_QUOTE_DESTINATION_ROOT = '11'.repeat(32);
const giftTemplateMethod = giftClaimTemplate.methods[0];
const giftTemplateScript = fromHex(giftTemplateMethod.scriptHex);
const GIFT_PIN_AAD = new TextEncoder().encode('lotus/gift-claim/ek/v1');
const CLAIM_OUTER_INFO = new TextEncoder().encode('lotus/claim-outer/v1');
const CLAIM_INNER_INFO = new TextEncoder().encode('lotus/claim-inner/v1');

export const GIFT_CLAIM_LOTUS_SOURCE = `contract GiftClaim<claim_key: PublicKey, refund_key: PublicKey, refund_height: Int> {
    function claim(signature: Signature) {
        require(checksig(signature, claim_key));
    }

    function refund(signature: Signature) {
        require(check_lock(1, refund_height));
        require(checksig(signature, refund_key));
    }
}
`;

function bytesToBase64Url(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(text, expectedLength) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]+$/.test(text)) {
    throw new Error('Malformed base64url field in gift link.');
  }
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  if (expectedLength !== undefined && out.length !== expectedLength) {
    throw new Error(`Expected ${expectedLength} bytes in gift link field.`);
  }
  return out;
}

export function encodeP01HeightLock(height) {
  const h = BigInt(height);
  if (h <= 0n) throw new RangeError('Lock height must be positive.');
  return (h << 8n) | 1n;
}

/**
 * Redacts `#k` and `#ek` secret material from any string before logging or displaying errors.
 */
export function redactGiftSecret(text) {
  if (typeof text !== 'string') return '';
  return text
    .replace(/([#&?](?:e?k)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/(\/(?:c|claim)\/[A-Za-z0-9_-]{6,32}#)[^\s]+/gi, '$1[REDACTED]');
}

function hasControlOrWhitespace(text) {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return false;
}

function parseSafeHttpsHref(rawHref) {
  if (typeof rawHref !== 'string' || !rawHref || hasControlOrWhitespace(rawHref)) {
    return null;
  }
  let parsed;
  try {
    parsed = new URL(rawHref);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  return parsed.href;
}

/**
 * Splits a gift note into plain text and validated `https://` markdown link segments:
 * `{ type: 'text', text } | { type: 'link', label, href }`.
 * Any non-`https:`, malformed, or control-character URL is kept as plain text.
 */
export function parseSafeGiftNote(text) {
  if (typeof text !== 'string' || !text) return [];
  const segments = [];
  const pushText = (chunk) => {
    if (!chunk) return;
    const prev = segments[segments.length - 1];
    if (prev && prev.type === 'text') {
      prev.text += chunk;
    } else {
      segments.push({ type: 'text', text: chunk });
    }
  };

  const linkPattern = /\[([^[\]]+)\]\(([^)]+)\)/g;
  let lastIndex = 0;
  let match = linkPattern.exec(text);
  while (match !== null) {
    if (match.index > lastIndex) {
      pushText(text.slice(lastIndex, match.index));
    }
    const [fullMatch, rawLabel, rawHref] = match;
    const label = rawLabel.trim();
    const safeHref = label ? parseSafeHttpsHref(rawHref) : null;
    if (safeHref) {
      segments.push({ type: 'link', label: rawLabel, href: safeHref });
    } else {
      pushText(fullMatch);
    }
    lastIndex = match.index + fullMatch.length;
    match = linkPattern.exec(text);
  }
  if (lastIndex < text.length) {
    pushText(text.slice(lastIndex));
  }
  return segments;
}

export function normalizeGiftTheme(theme) {
  const clean = typeof theme === 'string' ? theme.trim().toLowerCase() : '';
  return GIFT_CLAIM_THEMES.includes(clean) ? clean : GIFT_CLAIM_DEFAULT_THEME;
}

export function generateRandomGiftPin() {
  const buf = new Uint32Array(1);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(buf);
    return String(buf[0] % 10_000).padStart(4, '0');
  }
  return String(Math.floor(Math.random() * 10_000)).padStart(4, '0');
}

export function normalizeGiftPin(pin) {
  const clean = typeof pin === 'string' ? pin.trim() : String(pin ?? '').trim();
  if (!/^\d{4}$/.test(clean)) {
    throw new Error('PIN must be exactly 4 digits.');
  }
  return clean;
}

async function derivePinAesKey(pin, salt, usage) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('Web Crypto subtle API is unavailable.');
  const pinBytes = new TextEncoder().encode(pin);
  const baseKey = await subtle.importKey('raw', pinBytes, 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 100_000, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    [usage],
  );
}

/**
 * Encrypts the 32-byte `claim` privkey with a 4-digit PIN using PBKDF2-SHA256 + AES-256-GCM,
 * returning base64url(`salt16 || iv12 || ct+tag`).
 */
export async function encryptClaimSecretWithPin(
  claimSecretBytes,
  pin,
  randomBytesFn = randomBytes,
) {
  if (!(claimSecretBytes instanceof Uint8Array) || claimSecretBytes.length !== 32) {
    throw new Error('claimSecretBytes must be 32 bytes.');
  }
  const cleanPin = normalizeGiftPin(pin);
  const salt = randomBytesFn(16);
  const iv = randomBytesFn(12);
  const aesKey = await derivePinAesKey(cleanPin, salt, 'encrypt');
  const ctBuf = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: GIFT_PIN_AAD },
    aesKey,
    claimSecretBytes,
  );
  const ct = new Uint8Array(ctBuf);
  const combined = new Uint8Array(16 + 12 + ct.length);
  combined.set(salt, 0);
  combined.set(iv, 16);
  combined.set(ct, 28);
  return bytesToBase64Url(combined);
}

/**
 * Decrypts `&ek=` (`salt16 || iv12 || ct+tag`) using the 4-digit PIN.
 */
export async function decryptClaimSecretWithPin(encryptedB64Url, pin) {
  const cleanPin = normalizeGiftPin(pin);
  const blob = base64UrlToBytes(encryptedB64Url);
  if (blob.length < 16 + 12 + 32 + 16) {
    throw new Error('Malformed PIN-encrypted gift payload.');
  }
  const salt = blob.slice(0, 16);
  const iv = blob.slice(16, 28);
  const ct = blob.slice(28);
  const aesKey = await derivePinAesKey(cleanPin, salt, 'decrypt');
  let plainBuf;
  try {
    plainBuf = await globalThis.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: GIFT_PIN_AAD },
      aesKey,
      ct,
    );
  } catch {
    throw new Error('Incorrect 4-digit PIN.');
  }
  const secret = new Uint8Array(plainBuf);
  if (secret.length !== 32) {
    throw new Error('Decrypted claim key has invalid length.');
  }
  return secret;
}

// ---------------------------------------------------------------------------
// Two-Layer Blind Envelope (/api/v1/claims + https://xpi.cash/c/<id>#<secret>)
// ---------------------------------------------------------------------------

async function deriveTwoLayerInnerKey(urlSecretBytes, innerSalt, pin = '') {
  if (!pin) {
    return hkdf(sha256, urlSecretBytes, innerSalt, CLAIM_INNER_INFO, 32);
  }
  const cleanPin = normalizeGiftPin(pin);
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('Web Crypto subtle API is unavailable.');
  const pinBytes = new TextEncoder().encode(cleanPin);
  const ikm = new Uint8Array(urlSecretBytes.length + pinBytes.length);
  ikm.set(urlSecretBytes, 0);
  ikm.set(pinBytes, urlSecretBytes.length);
  const baseKey = await subtle.importKey('raw', ikm, 'PBKDF2', false, ['deriveBits']);
  const bits = await subtle.deriveBits(
    { name: 'PBKDF2', salt: innerSalt, iterations: 100_000, hash: 'SHA-256' },
    baseKey,
    256,
  );
  ikm.fill(0);
  return new Uint8Array(bits);
}

/**
 * Encrypts a two-layer blind envelope for `/api/v1/claims`:
 * - Outer layer: HKDF(`urlSecret`, `'lotus/claim-outer/v1'`) + AES-256-GCM
 *   -> `{ v: 2, theme, senderName, amountAtoms, messagePreview, pinRequired }`
 * - Inner layer: PBKDF2/HKDF(`urlSecret || pin`, `'lotus/claim-inner/v1'`) + AES-256-GCM
 *   -> `{ network, claimKey, refundPubKey, refundHeight, outpoint, senderPaymentCode, senderName, note }`
 */
export async function encryptTwoLayerClaimBlob({
  urlSecretBytes,
  outerPayload,
  innerPayload,
  pin = '',
  randomBytesFn = randomBytes,
}) {
  if (!(urlSecretBytes instanceof Uint8Array) || urlSecretBytes.length !== 16) {
    throw new Error('urlSecretBytes must be 16 bytes.');
  }
  const outerSalt = randomBytesFn(16);
  const outerIv = randomBytesFn(12);
  const outerKey = hkdf(sha256, urlSecretBytes, outerSalt, CLAIM_OUTER_INFO, 32);
  const outerPlain = new TextEncoder().encode(JSON.stringify({
    v: 2,
    theme: normalizeGiftTheme(outerPayload.theme),
    senderName: typeof outerPayload.senderName === 'string' ? outerPayload.senderName.trim().slice(0, 40) : '',
    amountAtoms: String(outerPayload.amountAtoms),
    messagePreview: typeof outerPayload.messagePreview === 'string'
      ? outerPayload.messagePreview.trim().slice(0, GIFT_CLAIM_NOTE_MAX_LENGTH)
      : '',
    pinRequired: Boolean(pin),
  }));
  const outerCt = gcm(outerKey, outerIv, CLAIM_OUTER_INFO).encrypt(outerPlain);
  outerKey.fill(0);

  const innerSalt = randomBytesFn(16);
  const innerIv = randomBytesFn(12);
  const innerKey = await deriveTwoLayerInnerKey(urlSecretBytes, innerSalt, pin);
  const innerPlain = new TextEncoder().encode(JSON.stringify({
    network: innerPayload.network,
    claimKey: bytesToBase64Url(innerPayload.claimSecretBytes),
    refundPubKey: bytesToBase64Url(innerPayload.refundPubkeyBytes),
    refundHeight: String(innerPayload.refundHeight),
    outpoint: `${innerPayload.txid}:${innerPayload.vout ?? 0}`,
    senderPaymentCode: innerPayload.senderPaymentCode || '',
    senderName: innerPayload.senderName || '',
    note: innerPayload.note || '',
  }));
  const innerCt = gcm(innerKey, innerIv, CLAIM_INNER_INFO).encrypt(innerPlain);
  innerKey.fill(0);

  const container = JSON.stringify({
    v: 2,
    os: bytesToBase64Url(outerSalt),
    oi: bytesToBase64Url(outerIv),
    oc: bytesToBase64Url(outerCt),
    is: bytesToBase64Url(innerSalt),
    ii: bytesToBase64Url(innerIv),
    ic: bytesToBase64Url(innerCt),
  });
  return bytesToBase64Url(new TextEncoder().encode(container));
}

function parseBlindContainer(blob) {
  const rawBytes = base64UrlToBytes(blob);
  const parsed = JSON.parse(new TextDecoder().decode(rawBytes));
  if (!parsed || parsed.v !== 2 || !parsed.os || !parsed.oi || !parsed.oc || !parsed.is || !parsed.ii || !parsed.ic) {
    throw new Error('Malformed two-layer claim envelope.');
  }
  return parsed;
}

/**
 * Decrypts only the outer layer using `#<url-secret>` to display the themed envelope
 * and amount before PIN entry.
 */
export function decryptTwoLayerClaimOuter({ blob, urlSecretBytes }) {
  if (!(urlSecretBytes instanceof Uint8Array) || urlSecretBytes.length !== 16) {
    throw new Error('Invalid claim URL secret.');
  }
  const c = parseBlindContainer(blob);
  const outerSalt = base64UrlToBytes(c.os, 16);
  const outerIv = base64UrlToBytes(c.oi, 12);
  const outerCt = base64UrlToBytes(c.oc);
  const outerKey = hkdf(sha256, urlSecretBytes, outerSalt, CLAIM_OUTER_INFO, 32);
  let plainBytes;
  try {
    plainBytes = gcm(outerKey, outerIv, CLAIM_OUTER_INFO).decrypt(outerCt);
  } catch {
    throw new Error('Invalid or corrupted claim link secret.');
  } finally {
    outerKey.fill(0);
  }
  const outer = JSON.parse(new TextDecoder().decode(plainBytes));
  return {
    v: 2,
    theme: normalizeGiftTheme(outer.theme),
    senderName: typeof outer.senderName === 'string' ? outer.senderName : '',
    amountAtoms: BigInt(outer.amountAtoms),
    messagePreview: typeof outer.messagePreview === 'string'
      ? outer.messagePreview.trim().slice(0, GIFT_CLAIM_NOTE_MAX_LENGTH)
      : '',
    pinRequired: Boolean(outer.pinRequired),
  };
}

/**
 * Decrypts the inner layer using `#<url-secret>` + optional 4-digit PIN.
 */
export async function decryptTwoLayerClaimInner({ blob, urlSecretBytes, pin = '' }) {
  if (!(urlSecretBytes instanceof Uint8Array) || urlSecretBytes.length !== 16) {
    throw new Error('Invalid claim URL secret.');
  }
  const c = parseBlindContainer(blob);
  const innerSalt = base64UrlToBytes(c.is, 16);
  const innerIv = base64UrlToBytes(c.ii, 12);
  const innerCt = base64UrlToBytes(c.ic);
  const innerKey = await deriveTwoLayerInnerKey(urlSecretBytes, innerSalt, pin);
  let plainBytes;
  try {
    plainBytes = gcm(innerKey, innerIv, CLAIM_INNER_INFO).decrypt(innerCt);
  } catch {
    throw new Error(pin ? 'Incorrect 4-digit PIN.' : 'Failed to decrypt claim payload.');
  } finally {
    innerKey.fill(0);
  }
  const inner = JSON.parse(new TextDecoder().decode(plainBytes));
  const claimSecretBytes = base64UrlToBytes(inner.claimKey, 32);
  const refundPubkeyBytes = base64UrlToBytes(inner.refundPubKey, 32);
  const outpointMatch = /^([0-9a-f]{64}):(\d+)$/i.exec(inner.outpoint || '');
  if (!outpointMatch) {
    claimSecretBytes.fill(0);
    throw new Error('Invalid outpoint in claim envelope.');
  }
  return {
    version: '2',
    network: inner.network,
    claimSecretBytes,
    claimPubkeyHex: toHex(schnorr.getPublicKey(claimSecretBytes)),
    refundPubkeyBytes,
    refundPubkeyHex: toHex(refundPubkeyBytes),
    refundHeight: BigInt(inner.refundHeight),
    txid: outpointMatch[1].toLowerCase(),
    vout: Number.parseInt(outpointMatch[2], 10),
    senderPaymentCode: typeof inner.senderPaymentCode === 'string' ? inner.senderPaymentCode : '',
    senderName: typeof inner.senderName === 'string' ? inner.senderName : '',
    note: typeof inner.note === 'string' ? inner.note : '',
  };
}

export async function uploadClaimBlob({
  serverOrigin = DEFAULT_VASE_SERVER_ORIGIN,
  blob,
  ttlSeconds = GIFT_CLAIM_SHORT_TTL_SECONDS,
  fetchImpl = globalThis.fetch,
}) {
  const base = String(serverOrigin || DEFAULT_VASE_SERVER_ORIGIN).replace(/\/+$/, '');
  const response = await fetchImpl(`${base}/api/v1/claims`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'omit',
    body: JSON.stringify({ blob, ttlSeconds }),
  });
  if (!response.ok) {
    throw new Error(`Claim upload failed (${response.status}).`);
  }
  const data = await response.json();
  if (!data?.id) throw new Error('Invalid claim upload response.');
  return data;
}

export async function fetchClaimBlob({
  serverOrigin = DEFAULT_VASE_SERVER_ORIGIN,
  id,
  fetchImpl = globalThis.fetch,
}) {
  const base = String(serverOrigin || DEFAULT_VASE_SERVER_ORIGIN).replace(/\/+$/, '');
  const response = await fetchImpl(`${base}/api/v1/claims/${encodeURIComponent(id)}`, {
    method: 'GET',
    cache: 'no-store',
    credentials: 'omit',
    headers: { accept: 'application/json' },
  });
  if (response.status === 404) {
    throw new Error('This payment link was not found or has expired.');
  }
  if (!response.ok) {
    throw new Error(`Could not fetch payment link (${response.status}).`);
  }
  const data = await response.json();
  if (!data?.blob) throw new Error('Claim payload missing.');
  return data;
}

export function buildShortGiftClaimUrl({ id, urlSecretBytes, origin = GIFT_CLAIM_ORIGIN }) {
  if (typeof id !== 'string' || !id.trim()) throw new Error('Short claim id is required.');
  if (!(urlSecretBytes instanceof Uint8Array) || urlSecretBytes.length !== 16) {
    throw new Error('urlSecretBytes must be 16 bytes.');
  }
  const baseOrigin = String(origin || GIFT_CLAIM_ORIGIN).replace(/\/+$/, '');
  return `${baseOrigin}${GIFT_CLAIM_PATH}/${encodeURIComponent(id.trim())}#${bytesToBase64Url(urlSecretBytes)}`;
}

/**
 * Formats the native share message with the 4-digit PIN outside the URL (when enabled).
 */
export function formatGiftShareMessage({
  amountAtoms,
  shareUrl,
  pin = '',
  includePinInShare = true,
}) {
  const amountText = formatAtomsInput(BigInt(amountAtoms));
  const base = `I sent you ${amountText} XPI on Lotus — tap to open: ${shareUrl}`;
  if (pin && includePinInShare) {
    return `${base}\nPIN: ${pin}`;
  }
  return base;
}

/**
 * Maps a nakamoto chain descriptor to the canonical gift link network name.
 */
export function chainNetworkName(chain) {
  const net = typeof chain?.network === 'string' ? chain.network.trim().toLowerCase() : '';
  if (net === 'mainnet' || net === 'testnet' || net === 'regtest') return net;
  const proto = typeof chain?.protocolId === 'string' ? chain.protocolId.trim().toLowerCase() : '';
  if (proto.includes('regtest')) return 'regtest';
  if (proto.includes('testnet')) return 'testnet';
  if (proto === 'lotus-v2' || proto === 'lotus') return 'mainnet';
  throw new Error(`Unsupported chain for GiftClaim: ${proto || net || 'unknown'}`);
}

/**
 * Fails closed when a gift link's `n=<network>` does not match the active wallet network.
 */
export function assertGiftClaimNetwork(linkNetwork, activeNetwork) {
  if (!GIFT_CLAIM_VALID_NETWORKS.includes(linkNetwork)) {
    throw new Error(`Unsupported gift network: ${linkNetwork}`);
  }
  if (linkNetwork !== activeNetwork) {
    throw new Error(`This gift is for ${linkNetwork}, but your wallet is on ${activeNetwork}.`);
  }
}

/** The bundled template and sweep runtime use the commissioned transaction profile. */
export function supportsGiftClaim(chain) {
  return chain?.hash?.kind === 'blake3-tagged'
    && chain.transactionProfile === undefined
    && toHex(lotusBranchLeaf(chain, giftTemplateScript)) === giftTemplateMethod.leaf;
}

function assertGiftClaimSupported(chain) {
  if (!supportsGiftClaim(chain)) throw new Error(GIFT_CLAIM_UNAVAILABLE);
}

/**
 * Instantiates `GiftClaim<claim_key, refund_key, refund_height>` into a `lotus/contract-artifact/2`
 * artifact using zero-compiler `@givelotus/compiler/template` + `gift-claim-template.json`.
 */
export function buildGiftClaimArtifact({ claimKeyHex, refundKeyHex, refundHeight }) {
  const cleanClaim = typeof claimKeyHex === 'string' ? claimKeyHex.trim().toLowerCase() : '';
  const cleanRefund = typeof refundKeyHex === 'string' ? refundKeyHex.trim().toLowerCase() : '';
  if (!/^[0-9a-f]{64}$/.test(cleanClaim)) {
    throw new Error('claim_key must be a 32-byte lowercase hex x-only public key.');
  }
  if (!/^[0-9a-f]{64}$/.test(cleanRefund)) {
    throw new Error('refund_key must be a 32-byte lowercase hex x-only public key.');
  }
  const height = BigInt(refundHeight);
  if (height <= 0n) {
    throw new RangeError('refund_height must be a positive block height.');
  }
  return instantiateContractArtifact(giftClaimTemplate, {
    claim_key: cleanClaim,
    refund_key: cleanRefund,
    refund_height: height,
  });
}

/**
 * Builds the `AssetOutput` policy for a GiftClaim contract coin.
 */
export function giftClaimOutputPolicy(artifact, value) {
  return {
    flags: 0,
    value,
    branches: [...artifact.policy.branches],
    paths: artifact.policy.paths.map((p) => [...p]),
  };
}

/**
 * Derives a deterministic refund keypair from the wallet seed at `m/44'/10605'/0'/2'/<index>`.
 * Never persists private key material; only `index` is stored in Pending Gifts metadata.
 */
export function deriveGiftRefundKey(seed, index = 0) {
  if (!(seed instanceof Uint8Array) || seed.length < 16) {
    throw new Error('Valid wallet seed is required to derive gift refund key.');
  }
  if (!Number.isInteger(index) || index < 0) {
    throw new RangeError('Refund key index must be a non-negative integer.');
  }
  const root = hdPrivateFromSeed(seed);
  if (!root.ok) throw new Error('Invalid wallet seed.');
  const path = `m/44'/10605'/0'/2'/${index}`;
  const node = deriveHdPath(root.value, path);
  if (!node.ok) throw new Error('Could not derive gift refund key.');
  const secret = new Uint8Array(node.value.privateKey.bytes);
  const pubkey = lotusXOnlyKey(secret);
  return {
    index,
    secret,
    pubkey,
    pubkeyHex: toHex(pubkey),
  };
}

/**
 * Derives a deterministic gift claim keypair from the wallet seed at hardened
 * `m/44'/10605'/0'/3'/<index>'`. Hardened derivation ensures sharing the claim
 * secret (`#k`) with a recipient reveals nothing about the wallet seed, refund
 * keys, payment keys, or any other gift.
 */
export function deriveGiftClaimKey(seed, index = 0) {
  if (!(seed instanceof Uint8Array) || seed.length < 16) {
    throw new Error('Valid wallet seed is required to derive gift claim key.');
  }
  if (!Number.isInteger(index) || index < 0) {
    throw new RangeError('Claim key index must be a non-negative integer.');
  }
  const root = hdPrivateFromSeed(seed);
  if (!root.ok) throw new Error('Invalid wallet seed.');
  const path = `m/44'/10605'/0'/3'/${index}'`;
  const node = deriveHdPath(root.value, path);
  if (!node.ok) throw new Error('Could not derive gift claim key.');
  const secret = new Uint8Array(node.value.privateKey.bytes);
  const pubkey = schnorr.getPublicKey(secret);
  return {
    index,
    secret,
    pubkey,
    pubkeyHex: toHex(pubkey),
  };
}

/**
 * The fee policy of a gift sweep: the node's published rate (atoms per 1,000 cost units)
 * applied to the transaction's cost. There is no fallback rate.
 */
function giftFeePolicy(feeRate) {
  if (!feeRate || [feeRate.relayAtomsPerKcu, feeRate.floorAtomsPerKcu, feeRate.dustLimitAtoms]
    .some(value => typeof value !== 'bigint' || value <= 0n)) {
    throw new LotusFeeRateUnavailableError();
  }
  return { parameters: feeRate };
}

/** The rate a gift sweep is priced at: the caller's, or the one the node publishes now. */
async function giftFeeRate(indexer, feeRate) {
  if (feeRate !== undefined) return feeRate;
  const published = await indexer.feeRate?.();
  return giftFeePolicy(published).parameters;
}

/**
 * The fee the node asks, at the published rates, to sweep a GiftClaim UTXO
 * via the `claim` branch, from `@givelotus/compiler/transaction-runtime`'s
 * `estimateTransactionCuAndFee`.
 */
export function estimateGiftClaimFeeAtoms({
  chain,
  artifact,
  giftAtoms,
  destinationRootHex,
  feeRate,
}) {
  const value = BigInt(giftAtoms);
  const { dustLimitAtoms } = giftFeePolicy(feeRate).parameters;
  const dummyOut = value > dustLimitAtoms ? value : dustLimitAtoms;
  const destRoot = typeof destinationRootHex === 'string' && /^[0-9a-f]{64}$/.test(destinationRootHex)
    ? destinationRootHex
    : GIFT_QUOTE_DESTINATION_ROOT;

  const intent = contractSpendIntent(
    artifact,
    'claim',
    {
      chainId: chain.chainId,
      prevTxid: '00'.repeat(32),
      prevIndex: 0,
      sequence: 0xffffffff,
      coin: giftClaimOutputPolicy(artifact, dummyOut),
      outputs: [
        {
          flags: 0,
          value: dummyOut,
          branches: [destRoot],
          paths: [[0]],
        },
      ],
      fee: giftFeePolicy(feeRate),
    },
    { signature: 'FULL' },
  );
  const estimate = estimateTransactionCuAndFee(intent);
  return estimate.requiredFeeAtoms;
}

/** Require a sweep to leave the current dust limit plus the wallet's margin after fees. */
export function assertGiftFundingAmount(
  giftAtoms,
  requiredFeeAtoms,
  dustLimitAtoms,
  action = 'claim',
) {
  const amount = BigInt(giftAtoms);
  const minimumOutput = BigInt(dustLimitAtoms) + dustMargin(BigInt(dustLimitAtoms));
  const minRequired = minimumOutput + BigInt(requiredFeeAtoms);
  if (amount < minRequired) {
    throw new Error(
      `Gift amount must be at least ${formatAtomsInput(minRequired)} XPI so there is enough to ${action} it after the network fee.`,
    );
  }
}

function giftRefundIntent({
  chain, artifact, refundHeight, txid, vout, valueAtoms, payoutAtoms, destinationRootHex, feeRate,
}) {
  return contractSpendIntent(
    artifact,
    'refund',
    {
      chainId: chain.chainId,
      prevTxid: txid,
      prevIndex: vout,
      sequence: 0xffffffff,
      lock: encodeP01HeightLock(refundHeight),
      coin: giftClaimOutputPolicy(artifact, valueAtoms),
      outputs: [{ flags: 0, value: payoutAtoms, branches: [destinationRootHex], paths: [[0]] }],
      fee: giftFeePolicy(feeRate),
    },
    { signature: 'FULL' },
  );
}

/** Check that a new gift can be claimed or reclaimed at the current quote. */
export function quoteGiftFunding({
  chain, artifact, refundHeight, giftAtoms, destinationRootHex = GIFT_QUOTE_DESTINATION_ROOT, feeRate,
}) {
  assertGiftClaimSupported(chain);
  const claimFeeAtoms = estimateGiftClaimFeeAtoms({ chain, artifact, giftAtoms, destinationRootHex, feeRate });
  const amount = BigInt(giftAtoms);
  const valueAtoms = amount > feeRate.dustLimitAtoms ? amount : feeRate.dustLimitAtoms;
  const refund = giftRefundIntent({
    chain,
    artifact,
    refundHeight,
    txid: '00'.repeat(32),
    vout: 0,
    valueAtoms,
    payoutAtoms: valueAtoms,
    destinationRootHex,
    feeRate,
  });
  const refundFeeAtoms = estimateTransactionCuAndFee(refund).requiredFeeAtoms;
  const requiredFeeAtoms = claimFeeAtoms > refundFeeAtoms ? claimFeeAtoms : refundFeeAtoms;
  assertGiftFundingAmount(amount, requiredFeeAtoms, feeRate.dustLimitAtoms, 'claim or reclaim');
  return { claimFeeAtoms, refundFeeAtoms };
}

/**
 * Builds the canonical server-blind Universal Link:
 * `https://xpi.cash/c#v=1&n=<network>&k=<32B-b64url>&r=<32B-b64url>&h=<height>&o=<txid:vout>[&p=<sender-payment-code>][&fn=<sender-name>][&m=<note>]`
 */
export function buildGiftClaimUrl({
  network,
  claimSecretBytes = null,
  encryptedClaimSecret = '',
  claimPubkeyBytes = null,
  refundPubkeyBytes,
  refundHeight,
  txid,
  vout = 0,
  note = '',
  theme = GIFT_CLAIM_DEFAULT_THEME,
  senderPaymentCode = '',
  senderName = '',
  origin = GIFT_CLAIM_ORIGIN,
}) {
  if (!GIFT_CLAIM_VALID_NETWORKS.includes(network)) {
    throw new Error(`Invalid gift network: ${network}`);
  }
  if (!encryptedClaimSecret) {
    if (!(claimSecretBytes instanceof Uint8Array) || claimSecretBytes.length !== 32) {
      throw new Error('claimSecretBytes must be 32 bytes.');
    }
  } else if (claimPubkeyBytes && (!(claimPubkeyBytes instanceof Uint8Array) || claimPubkeyBytes.length !== 32)) {
    throw new Error('claimPubkeyBytes must be 32 bytes.');
  }
  if (!(refundPubkeyBytes instanceof Uint8Array) || refundPubkeyBytes.length !== 32) {
    throw new Error('refundPubkeyBytes must be 32 bytes.');
  }
  const cleanTxid = typeof txid === 'string' ? txid.trim().toLowerCase() : '';
  if (!/^[0-9a-f]{64}$/.test(cleanTxid)) {
    throw new Error('txid must be a 64-character lowercase hex string.');
  }
  if (!Number.isInteger(vout) || vout < 0) {
    throw new RangeError('vout must be a non-negative integer.');
  }
  const height = BigInt(refundHeight);
  if (height <= 0n) {
    throw new RangeError('refundHeight must be a positive integer.');
  }

  const params = new URLSearchParams();
  params.set('v', GIFT_CLAIM_VERSION);
  params.set('n', network);
  if (encryptedClaimSecret) {
    params.set('ek', encryptedClaimSecret);
    if (claimPubkeyBytes) {
      params.set('c', bytesToBase64Url(claimPubkeyBytes));
    }
  } else {
    params.set('k', bytesToBase64Url(claimSecretBytes));
  }
  params.set('r', bytesToBase64Url(refundPubkeyBytes));
  params.set('h', height.toString());
  params.set('o', `${cleanTxid}:${vout}`);
  const cleanTheme = normalizeGiftTheme(theme);
  if (cleanTheme !== GIFT_CLAIM_DEFAULT_THEME) {
    params.set('t', cleanTheme);
  }
  const cleanNote = typeof note === 'string' ? note.trim().slice(0, GIFT_CLAIM_NOTE_MAX_LENGTH) : '';
  if (cleanNote) {
    params.set('m', cleanNote);
  }
  const cleanSenderCode = typeof senderPaymentCode === 'string' ? senderPaymentCode.trim() : '';
  if (cleanSenderCode) {
    params.set('p', cleanSenderCode);
  }
  const cleanSenderName = typeof senderName === 'string' ? senderName.trim().slice(0, 40) : '';
  if (cleanSenderName) {
    params.set('fn', cleanSenderName);
  }
  const baseOrigin = String(origin || GIFT_CLAIM_ORIGIN).replace(/\/+$/, '');
  return `${baseOrigin}${GIFT_CLAIM_PATH}#${params.toString()}`;
}

/**
 * Reconstructs a shareable payment link deterministically from the unlocked
 * wallet seed and a persisted Pending Gift record (zero plaintext secrets stored
 * in localStorage). Returns an empty string if the gift's `claimPubkeyHex` does
 * not match the deterministic hardened key at `refundIndex` (e.g. a legacy
 * random-key gift).
 */
export function reconstructGiftShareUrl({
  seed,
  giftRecord,
  senderPaymentCode = '',
  senderName = '',
  origin = GIFT_CLAIM_ORIGIN,
}) {
  if (!(seed instanceof Uint8Array) || seed.length < 16 || !giftRecord) return '';
  const refundIndex = giftRecord.refundIndex;
  if (!Number.isInteger(refundIndex) || refundIndex < 0) return '';
  if (!giftRecord.claimPubkeyHex || !giftRecord.refundPubkeyHex || !giftRecord.refundHeight || !giftRecord.txid) {
    return '';
  }
  let claimKey;
  try {
    claimKey = deriveGiftClaimKey(seed, refundIndex);
    if (claimKey.pubkeyHex.toLowerCase() !== String(giftRecord.claimPubkeyHex).toLowerCase()) {
      return '';
    }
    return buildGiftClaimUrl({
      network: giftRecord.network || 'mainnet',
      claimSecretBytes: claimKey.secret,
      refundPubkeyBytes: fromHex(giftRecord.refundPubkeyHex, 32),
      refundHeight: giftRecord.refundHeight,
      txid: giftRecord.txid,
      vout: giftRecord.vout ?? 0,
      senderPaymentCode,
      senderName,
      note: giftRecord.note || '',
      origin,
    });
  } catch {
    return '';
  } finally {
    claimKey?.secret?.fill?.(0);
  }
}

/**
 * Parses a Gift / Claim Universal Link or `#fragment` into validated fields.
 */
export function parseGiftClaimFragment(rawInput) {
  if (typeof rawInput !== 'string' || !rawInput.trim()) {
    throw new Error('Missing gift claim link.');
  }
  const trimmed = rawInput.trim();
  if (trimmed.startsWith('?')) {
    throw new Error('Gift claim payload must be in #fragment, not query parameters.');
  }
  const hashIdx = trimmed.indexOf('#');
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) && hashIdx < 0) {
    throw new Error('Gift claim link must carry its payload in the #fragment.');
  }
  const fragment = hashIdx >= 0 ? trimmed.slice(hashIdx + 1) : trimmed;
  if (!fragment) {
    throw new Error('Gift claim link is missing its #fragment payload.');
  }
  const params = new URLSearchParams(fragment);
  const version = params.get('v');
  if (version !== GIFT_CLAIM_VERSION) {
    throw new Error(`Unsupported gift claim version: ${version || 'missing'}`);
  }
  const network = params.get('n') || '';
  if (!GIFT_CLAIM_VALID_NETWORKS.includes(network)) {
    throw new Error(`Invalid gift network: ${network || 'missing'}`);
  }
  const kParam = params.get('k') || '';
  const ekParam = params.get('ek') || '';
  const cParam = params.get('c') || '';
  const rParam = params.get('r') || '';
  if (!kParam && !ekParam) {
    throw new Error('Gift claim link is missing claim key material.');
  }
  let claimSecretBytes = null;
  let claimPubkeyHex = '';
  if (kParam) {
    claimSecretBytes = base64UrlToBytes(kParam, 32);
    claimPubkeyHex = toHex(schnorr.getPublicKey(claimSecretBytes));
  } else if (cParam) {
    claimPubkeyHex = toHex(base64UrlToBytes(cParam, 32));
  }
  const refundPubkeyBytes = base64UrlToBytes(rParam, 32);

  const hParam = params.get('h') || '';
  if (!/^\d+$/.test(hParam)) {
    throw new Error('Invalid refund_height in gift link.');
  }
  const refundHeight = BigInt(hParam);
  if (refundHeight <= 0n) {
    throw new Error('refund_height must be positive.');
  }

  const oParam = params.get('o') || '';
  const outpointMatch = /^([0-9a-f]{64}):(\d+)$/i.exec(oParam);
  if (!outpointMatch) {
    throw new Error('Invalid outpoint in gift link.');
  }
  const txid = outpointMatch[1].toLowerCase();
  const vout = Number.parseInt(outpointMatch[2], 10);
  if (!Number.isSafeInteger(vout) || vout < 0) {
    throw new Error('Invalid vout in gift link.');
  }

  const note = (params.get('m') || '').trim().slice(0, GIFT_CLAIM_NOTE_MAX_LENGTH);
  const theme = normalizeGiftTheme(params.get('t') || GIFT_CLAIM_DEFAULT_THEME);
  const senderPaymentCode = (params.get('p') || '').trim();
  const senderName = (params.get('fn') || '').trim().slice(0, 40);

  return {
    version,
    network,
    pinProtected: Boolean(ekParam && !kParam),
    encryptedClaimSecret: ekParam,
    claimSecretBytes,
    claimPubkeyHex,
    refundPubkeyBytes,
    refundPubkeyHex: toHex(refundPubkeyBytes),
    refundHeight,
    txid,
    vout,
    note,
    theme,
    senderPaymentCode,
    senderName,
  };
}

import { PENDING_CLAIM_FRAGMENT_KEY, clearPendingClaimFragment } from './claim-entry.js';

export { clearPendingClaimFragment };

function parseClaimFragmentForPath(pathname, rawHash) {
  const shortMatch = /^\/(?:c|claim)\/([A-Za-z0-9_-]{6,32})\/?$/.exec(pathname);
  if (shortMatch) {
    const secretB64 = rawHash.startsWith('#') ? rawHash.slice(1) : rawHash;
    const urlSecretBytes = base64UrlToBytes(secretB64, 16);
    return {
      isShortBlob: true,
      claimId: shortMatch[1],
      urlSecretBytes,
    };
  }
  return parseGiftClaimFragment(rawHash);
}

/**
 * Immediately reads and strips `window.location.hash` via `history.replaceState`
 * so `#k` never remains in browser history, referrers, or Sentry breadcrumbs.
 *
 * A tab-scoped `sessionStorage` copy is retained until the claim is completed or
 * dismissed (`clearPendingClaimFragment`) so a service-worker refresh, network
 * switch reload, or browser refresh on `/claim` does not lose the stripped hash.
 */
export function consumeClaimHashFromLocation(
  loc = globalThis.window?.location,
  hist = globalThis.window?.history,
  storage = globalThis.window?.sessionStorage,
) {
  if (!loc) return null;
  const pathname = loc.pathname || '/claim';
  const hasHash = typeof loc.hash === 'string' && Boolean(loc.hash) && loc.hash !== '#';

  if (hasHash) {
    const rawHash = loc.hash;
    try {
      hist?.replaceState?.(null, '', `${pathname}${loc.search || ''}`);
    } catch {
      // Ignore history errors in restricted contexts, still parse in memory.
    }
    try {
      const parsed = parseClaimFragmentForPath(pathname, rawHash);
      try {
        storage?.setItem?.(PENDING_CLAIM_FRAGMENT_KEY, JSON.stringify({ pathname, rawHash }));
      } catch {
        // Ignore storage restrictions.
      }
      return parsed;
    } catch (err) {
      clearPendingClaimFragment(storage);
      throw err;
    }
  }

  let stashedRaw;
  try {
    stashedRaw = storage?.getItem?.(PENDING_CLAIM_FRAGMENT_KEY) ?? null;
  } catch {
    stashedRaw = null;
  }
  if (!stashedRaw) return null;

  try {
    const stashed = JSON.parse(stashedRaw);
    if (
      !stashed
      || stashed.pathname !== pathname
      || typeof stashed.rawHash !== 'string'
      || !stashed.rawHash
      || stashed.rawHash === '#'
    ) {
      return null;
    }
    return parseClaimFragmentForPath(pathname, stashed.rawHash);
  } catch {
    clearPendingClaimFragment(storage);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Pending Gifts Persistence (persisted BEFORE opening Share/Copy; never stores #k)
// ---------------------------------------------------------------------------

import {
  listPendingGifts,
  nextGiftRefundIndex,
  pendingGiftsStorageKey,
  savePendingGift,
  updatePendingGiftStatus,
} from './pending-gifts-store.js';

export {
  listPendingGifts,
  nextGiftRefundIndex,
  pendingGiftsStorageKey,
  savePendingGift,
  updatePendingGiftStatus,
};

// ---------------------------------------------------------------------------
// Funding, Claiming, and Refunding
// ---------------------------------------------------------------------------

/**
 * Largest native coins first until the gift and the fee of funding it are covered. Each
 * candidate is priced at the fee the node asks for that exact transaction at `feeRate`.
 */
function planGiftFunding(coins, amount, giftOutput, changeOutput, feeRate) {
  const candidates = coins
    .filter((coin) => coin.state === 'unspent' && !coin.tokenId)
    .sort((a, b) => (a.value === b.value ? 0 : a.value > b.value ? -1 : 1));
  const inputs = [];
  let total = 0n;
  let feeWithout = keyhashPaymentFee(1, [giftOutput], feeRate);
  for (const coin of candidates) {
    inputs.push(coin);
    total += coin.value;
    const feeWithChange = keyhashPaymentFee(inputs.length, [giftOutput, changeOutput], feeRate);
    if (total >= amount + feeWithChange + feeRate.dustLimitAtoms + dustMargin(feeRate.dustLimitAtoms)) {
      return { inputs, fee: feeWithChange, change: total - amount - feeWithChange };
    }
    feeWithout = keyhashPaymentFee(inputs.length, [giftOutput], feeRate);
    if (total >= amount + feeWithout) return { inputs, fee: total - amount };
  }
  throw new LotusInsufficientFundsError(amount, feeWithout, total);
}

/**
 * Creates and broadcasts a GiftClaim funding transaction using `@givelotus/compiler`,
 * persists metadata to Pending Gifts BEFORE returning the shareable URL,
 * and zeroes the ephemeral claim secret buffer only after building the URL.
 */
export async function createAndFundGift({
  wallet,
  chain,
  seed,
  checkpoint,
  giftAtoms,
  expiryBlocks = GIFT_CLAIM_DEFAULT_EXPIRY_BLOCKS,
  note = '',
  theme = GIFT_CLAIM_DEFAULT_THEME,
  pin = '',
  recipientLabel = '',
  senderPaymentCode = '',
  senderName = '',
  useShortLink = true,
  serverOrigin = DEFAULT_VASE_SERVER_ORIGIN,
  fetchImpl = globalThis.fetch,
  storage,
  origin = GIFT_CLAIM_ORIGIN,
  randomBytesFn = randomBytes,
}) {
  assertGiftClaimSupported(chain);
  const amount = BigInt(giftAtoms);
  const network = chainNetworkName(chain);
  let claimKey;
  let refundKey;

  try {
    const refundIndex = nextGiftRefundIndex(checkpoint, storage);
    claimKey = deriveGiftClaimKey(seed, refundIndex);
    refundKey = deriveGiftRefundKey(seed, refundIndex);
    const claimSecret = claimKey.secret;
    const claimPubkey = claimKey.pubkey;
    const claimPubkeyHex = claimKey.pubkeyHex;

    // Price the funding payment and both possible sweeps at the current rate.
    const feeRate = await wallet.currentFeeRate();
    await wallet.finishPending();
    await wallet.sync();
    const tipHeight = await wallet.indexer.tipHeight();
    const refundHeight = BigInt(tipHeight) + BigInt(expiryBlocks);

    const artifact = buildGiftClaimArtifact({
      claimKeyHex: claimPubkeyHex,
      refundKeyHex: refundKey.pubkeyHex,
      refundHeight,
    });

    const destinationRootHex = wallet.rootAt(0, wallet.state.receiveIndex);
    const { claimFeeAtoms: claimRequiredFeeAtoms } = quoteGiftFunding({
      chain,
      artifact,
      refundHeight,
      giftAtoms: amount,
      destinationRootHex,
      feeRate,
    });

    const contractOutput = {
      value: amount,
      branches: artifact.policy.branches.map((b) => fromHex(b, 32)),
      paths: artifact.policy.paths.map((p) => [...p]),
    };

    // The gift output has several branches, so it is larger than a payment output and is
    // priced by its own serialized length.
    const giftOutput = { bytes: encodeLotusOutput(contractOutput).length };
    const changeOutput = {
      bytes: encodeLotusOutput({ value: 0n, branches: [new Uint8Array(32)], paths: [[0]] }).length,
    };

    const signed = await wallet.exclusive(async () => {
      const plan = planGiftFunding(wallet.coinList, amount, giftOutput, changeOutput, feeRate);
      const adjustedChange = plan.change;
      const adjustedFee = plan.fee;

      const changeIndex = wallet.state.changeIndex;
      const changeRoot = adjustedChange !== undefined ? wallet.rootAt(1, changeIndex) : null;
      const encodedOutputs = [contractOutput];
      if (adjustedChange !== undefined && changeRoot) {
        encodedOutputs.push({
          value: adjustedChange,
          branches: [fromHex(changeRoot, 32)],
          paths: [[0]],
        });
      }

      const aux = randomBytesFn(32);
      let rawSigned;
      try {
        rawSigned = wallet.withResolvedInputSecrets(plan.inputs, (inputs) => {
          const txInputs = inputs.map((spend) => {
            const key = privateKeyFromSecretBytes(spend.secret, true);
            if (!key.ok) throw new Error(`Invalid Lotus key: ${key.error.code}`);
            const signer = signingKey('schnorr', { key: key.value, aux });
            key.value.bytes.fill(0);
            if (!signer.ok) throw new Error(`Invalid Lotus key: ${signer.error.code}`);
            const dest = wallet.paymentCodec.keyhashDestination(signer.value.publicKey);
            return {
              prevTxid: fromHex(spend.txid, 32),
              prevIndex: spend.outIdx,
              coin: {
                value: spend.value,
                branches: [fromHex(dest.root, 32)],
                paths: [[0]],
              },
              template: dest.template,
              signer: signer.value,
            };
          });
          return signLotusTransaction({
            chain,
            inputs: txInputs,
            outputs: encodedOutputs,
          });
        });
      } finally {
        aux.fill(0);
      }

      const plannedBytes = keyhashPaymentShape(
        plan.inputs.length,
        adjustedChange === undefined ? [giftOutput] : [giftOutput, changeOutput],
      ).wireBytes;
      if (rawSigned.raw.length !== plannedBytes) {
        throw new Error(`Unexpected gift funding transaction size (${rawSigned.raw.length} !== ${plannedBytes})`);
      }

      const txid = toHex(rawSigned.txid);
      const raw = toHex(rawSigned.raw);

      wallet.persist({
        ...wallet.state,
        changeIndex: adjustedChange === undefined ? changeIndex : changeIndex + 1,
        pending: [
          ...wallet.state.pending,
          {
            txid,
            raw,
            inputs: plan.inputs.map(({ txid: inTxid, outIdx }) => ({ txid: inTxid, outIdx })),
          },
        ],
        sends: [
          ...wallet.state.sends,
          {
            txid,
            recipient: recipientLabel ? `Gift for ${recipientLabel}` : 'Lotus Gift Link',
            value: amount.toString(),
            fee: adjustedFee.toString(),
            recordedAt: Date.now(),
          },
        ],
      });
      wallet.inFlight.add(txid);
      wallet.markClaims();
      return { txid, raw, fee: adjustedFee };
    });

    await wallet.broadcastSigned({ txid: signed.txid, raw: signed.raw }, undefined, (refusedRate) =>
      planGiftFunding(wallet.coinList, amount, giftOutput, changeOutput, refusedRate).fee,
    );

    const cleanNote = typeof note === 'string' ? note.trim().slice(0, GIFT_CLAIM_NOTE_MAX_LENGTH) : '';
    const giftRecord = {
      id: `${signed.txid}:0`,
      txid: signed.txid,
      vout: 0,
      network,
      giftAtoms: amount.toString(),
      claimPubkeyHex,
      refundPubkeyHex: refundKey.pubkeyHex,
      refundHeight: refundHeight.toString(),
      refundIndex,
      note: cleanNote,
      recipientLabel,
      createdAt: Date.now(),
      status: 'pending',
    };

    // Persist to Pending Gifts BEFORE returning the share URL.
    savePendingGift(checkpoint, giftRecord, storage);
    if (cleanNote && checkpoint) {
      savePaymentNote(checkpoint, signed.txid, cleanNote, storage);
    }

    let shareUrl = '';
    let shortClaimId = '';
    if (useShortLink && typeof fetchImpl === 'function') {
      const urlSecret = randomBytesFn(16);
      try {
        const blob = await encryptTwoLayerClaimBlob({
          urlSecretBytes: urlSecret,
          outerPayload: {
            theme,
            senderName,
            amountAtoms: amount,
            messagePreview: cleanNote,
          },
          innerPayload: {
            network,
            claimSecretBytes: claimSecret,
            refundPubkeyBytes: refundKey.pubkey,
            refundHeight,
            txid: signed.txid,
            vout: 0,
            senderPaymentCode,
            senderName,
            note: cleanNote,
          },
          pin,
          randomBytesFn,
        });
        const uploaded = await uploadClaimBlob({ serverOrigin, blob, fetchImpl });
        shortClaimId = uploaded.id;
        shareUrl = buildShortGiftClaimUrl({ id: uploaded.id, urlSecretBytes: urlSecret, origin });
      } catch {
        // Fall back gracefully to serverless #v=1&... link when /api/v1/claims is unreachable.
      } finally {
        urlSecret.fill(0);
      }
    }

    if (!shareUrl) {
      const encryptedClaimSecret = pin
        ? await encryptClaimSecretWithPin(claimSecret, pin, randomBytesFn)
        : '';
      shareUrl = buildGiftClaimUrl({
        network,
        claimSecretBytes: encryptedClaimSecret ? null : claimSecret,
        encryptedClaimSecret,
        claimPubkeyBytes: encryptedClaimSecret ? claimPubkey : null,
        refundPubkeyBytes: refundKey.pubkey,
        refundHeight,
        txid: signed.txid,
        vout: 0,
        note: cleanNote,
        theme,
        senderPaymentCode,
        senderName,
        origin,
      });
    }

    return {
      gift: giftRecord,
      shareUrl,
      shortClaimId,
      pin: pin ? normalizeGiftPin(pin) : '',
      theme: normalizeGiftTheme(theme),
      feeAtoms: signed.fee,
      claimRequiredFeeAtoms,
    };
  } finally {
    claimKey?.secret.fill(0);
    refundKey?.secret.fill(0);
  }
}

function bytesEqual32(a, b) {
  if (a.length !== 32 || b.length !== 32) return false;
  for (let i = 0; i < 32; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function writeRefundHeightIntoScript(script, height) {
  let h = BigInt(height);
  for (let i = 0; i < 16; i += 1) {
    script[2 + i] = Number(h & 0xffn);
    h >>= 8n;
  }
}

// Prefer listAvailable (confirmed + unconfirmed spendable UTXOs) over listUnspent
// (confirmed-only) so freshly-funded 0-conf payment links can be claimed immediately
// instead of being misclassified as already_claimed.
const unspentCoinsAt = (indexer, root) => (
  typeof indexer.listAvailable === 'function' ? indexer.listAvailable(root) : indexer.listUnspent(root)
);

/**
 * Anyone can send coins to the address of a payment link once it is in a block: tokens, and copies with
 * the value 0. Only plain XPI is what a payment link holds.
 */
function holdsPlainXpi(coin) {
  return !coin.tokenId && !coin.stateRoot && !coin.burn && BigInt(coin.value) > 0n;
}

/**
 * Matches a candidate single-branch GiftClaim output root against a derived
 * `(claimKeyHex, refundKeyHex)` pair by testing preset expiry heights first,
 * then scanning `[minHeight, fundHeight + maxExpiryScan]`.
 */
function findMatchingGiftRefundHeight({
  chain,
  claimKeyHex,
  refundKeyHex,
  targetRootHex,
  fundHeight,
  expiryPresets = GIFT_CLAIM_EXPIRY_PRESETS,
  maxExpiryScan = 25_000,
}) {
  const baseArtifact = buildGiftClaimArtifact({
    claimKeyHex,
    refundKeyHex,
    refundHeight: 1n,
  });
  const claimLeaf = fromHex(baseArtifact.methods[0].leaf, 32);
  const refundScript = new Uint8Array(fromHex(baseArtifact.methods[1].scriptHex));
  const targetRoot = fromHex(targetRootHex, 32);

  const testHeight = (candidate) => {
    if (candidate <= 0n) return false;
    writeRefundHeightIntoScript(refundScript, candidate);
    const refundLeaf = lotusBranchLeaf(chain, refundScript);
    const root = lotusBranchNode(chain, claimLeaf, refundLeaf);
    if (!bytesEqual32(root, targetRoot)) return false;
    // Full template verification before accepting the match.
    const verified = buildGiftClaimArtifact({
      claimKeyHex,
      refundKeyHex,
      refundHeight: candidate,
    });
    return verified.policy.root === targetRootHex;
  };

  const baseH = BigInt(Math.max(0, Number(fundHeight ?? 0)));
  const tested = new Set();

  // Fast pass: standard expiry presets around the funding block height.
  const deltas = [0n, 1n, -1n, 2n, 3n, 4n, 5n, 6n, 7n, 8n, 9n, 10n, -2n];
  for (const preset of expiryPresets) {
    const p = BigInt(preset);
    for (const d of deltas) {
      const candidate = baseH - d + p;
      if (candidate <= 0n) continue;
      const key = candidate.toString();
      if (tested.has(key)) continue;
      tested.add(key);
      if (testHeight(candidate)) return candidate;
    }
  }

  // Fallback pass: custom expiry heights within [max(1, baseH - 2), baseH + maxExpiryScan].
  if (maxExpiryScan > 0) {
    const start = baseH > 2n ? baseH - 2n : 1n;
    const end = baseH + BigInt(maxExpiryScan);
    for (let h = start; h <= end; h += 1n) {
      const key = h.toString();
      if (tested.has(key)) continue;
      if (testHeight(h)) return h;
    }
  }

  return null;
}

/**
 * Recovers every gift funded by this wallet from the recovery seed alone,
 * without relying on browser localStorage. Scans wallet spending transactions
 * and matches contract outputs against deterministically derived gift keys.
 * `complete` is false when a transaction could not be read, or waits for its block. Then a link can be
 * missing, and the search has to be done again.
 */
export async function discoverPendingGifts({
  wallet,
  chain,
  seed,
  checkpoint = '',
  indexer = wallet?.indexer,
  storage,
  maxGap = 20,
  expiryPresets = GIFT_CLAIM_EXPIRY_PRESETS,
  maxExpiryScan = 25_000,
}) {
  assertGiftClaimSupported(chain);
  if (!(seed instanceof Uint8Array) || seed.length < 16) {
    throw new Error('Valid wallet seed is required to discover pending gifts.');
  }
  if (!indexer || typeof indexer.listTransactionOutputs !== 'function') {
    const existing = checkpoint ? listPendingGifts(checkpoint, storage) : [];
    return {
      complete: true,
      discovered: existing,
      unclaimed: existing.filter((g) => g.status === 'pending'),
      maxRefundIndex: existing.reduce((m, g) => Math.max(m, g.refundIndex ?? -1), -1),
    };
  }

  await wallet.sync();
  const network = chainNetworkName(chain);
  const tipHeight = Number(await indexer.tipHeight());

  const walletRoots = new Set();
  const candidateTxHeights = new Map();
  const listOutputs = (root) => (
    typeof indexer.listObservedOutputs === 'function'
      ? indexer.listObservedOutputs(root)
      : indexer.listOutputs(root)
  );

  for (const [chainIdx, count] of [
    [0, (wallet.state?.receiveIndex ?? 0) + 1],
    [1, (wallet.state?.changeIndex ?? 0) + 1],
  ]) {
    for (let i = 0; i < count; i += 1) {
      const root = wallet.rootAt(chainIdx, i);
      walletRoots.add(root);
      const outputs = await listOutputs(root);
      for (const out of outputs) {
        if (chainIdx === 1 && out?.txid && !candidateTxHeights.has(out.txid)) {
          candidateTxHeights.set(out.txid, out.height ?? tipHeight);
        }
        if (out?.spentBy?.txid) {
          candidateTxHeights.set(out.spentBy.txid, out.spentBy.height ?? tipHeight);
        }
        if (out?.unconfirmedSpend?.txid && !candidateTxHeights.has(out.unconfirmedSpend.txid)) {
          candidateTxHeights.set(out.unconfirmedSpend.txid, tipHeight);
        }
      }
    }
  }

  const existing = checkpoint ? listPendingGifts(checkpoint, storage) : [];
  const knownIds = new Set(existing.map((g) => g?.id).filter(Boolean));
  const seenCandidateIds = new Set();

  // Collect candidate contract outputs (single-branch native XPI outputs not owned by standard receive/change).
  const candidateOutputs = [];
  let complete = true;
  for (const [txid, txHeight] of candidateTxHeights.entries()) {
    let txOutputs;
    try {
      txOutputs = await indexer.listTransactionOutputs(txid);
    } catch {
      complete = false;
      continue;
    }
    if (!txOutputs?.length) complete = false;
    for (const out of txOutputs ?? []) {
      if (!out || !Array.isArray(out.branches) || out.branches.length !== 1 || !holdsPlainXpi(out)) continue;
      const rootHex = String(out.branches[0] || '').toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(rootHex) || walletRoots.has(rootHex)) continue;
      const normTxid = txid.toLowerCase();
      const vout = out.outIdx ?? 0;
      const candidateId = `${normTxid}:${vout}`;
      if (knownIds.has(candidateId) || seenCandidateIds.has(candidateId)) continue;
      seenCandidateIds.add(candidateId);
      candidateOutputs.push({
        txid: normTxid,
        vout,
        valueAtoms: BigInt(out.value),
        rootHex,
        fundHeight: out.height ?? txHeight ?? tipHeight,
      });
    }
  }

  let remainingCandidates = candidateOutputs;
  const discovered = [];
  let maxRefundIndex = existing.reduce((m, g) => Math.max(m, g.refundIndex ?? -1), -1);
  let consecutiveMisses = 0;

  for (let index = 0; remainingCandidates.length > 0 && consecutiveMisses < maxGap; index += 1) {
    // Yield between index scans so large wallet histories never block the browser UI thread.
    if (index > 0) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    const claimKey = deriveGiftClaimKey(seed, index);
    const refundKey = deriveGiftRefundKey(seed, index);
    const claimPubkeyHex = claimKey.pubkeyHex;
    const refundPubkeyHex = refundKey.pubkeyHex;
    claimKey.secret.fill(0);
    refundKey.secret.fill(0);

    // One address can hold several coins of XPI. All of them count, or a stranger's coin hides the user's.
    const matches = [];
    remainingCandidates = remainingCandidates.filter((candidate) => {
      const refundHeight = findMatchingGiftRefundHeight({
        chain,
        claimKeyHex: claimPubkeyHex,
        refundKeyHex: refundPubkeyHex,
        targetRootHex: candidate.rootHex,
        fundHeight: candidate.fundHeight,
        expiryPresets,
        maxExpiryScan,
      });
      if (refundHeight !== null) matches.push({ candidate, refundHeight });
      return refundHeight === null;
    });

    const coinsByRoot = new Map();
    for (const { candidate, refundHeight } of matches) {
      maxRefundIndex = Math.max(maxRefundIndex, index);

      const artifact = buildGiftClaimArtifact({
        claimKeyHex: claimPubkeyHex,
        refundKeyHex: refundPubkeyHex,
        refundHeight,
      });
      if (!coinsByRoot.has(candidate.rootHex)) {
        coinsByRoot.set(candidate.rootHex, await unspentCoinsAt(indexer, candidate.rootHex));
      }
      const utxo = await checkGiftUtxoStatus({
        indexer,
        artifact,
        txid: candidate.txid,
        vout: candidate.vout,
        coins: coinsByRoot.get(candidate.rootHex),
      });
      const status = utxo.status === 'unspent' ? 'pending' : 'claimed';
      const giftRecord = {
        id: `${candidate.txid}:${candidate.vout}`,
        txid: candidate.txid,
        vout: candidate.vout,
        network,
        giftAtoms: candidate.valueAtoms.toString(),
        claimPubkeyHex,
        refundPubkeyHex,
        refundHeight: refundHeight.toString(),
        refundIndex: index,
        note: '',
        recipientLabel: '',
        createdAt: Date.now(),
        status,
      };
      if (checkpoint) {
        savePendingGift(checkpoint, giftRecord, storage);
      }
      discovered.push(giftRecord);
    }

    if (matches.length > 0) {
      consecutiveMisses = 0;
    } else {
      consecutiveMisses += 1;
    }
  }

  const all = checkpoint ? listPendingGifts(checkpoint, storage) : discovered;
  return {
    complete,
    discovered: all,
    unclaimed: all.filter((g) => g.status === 'pending'),
    maxRefundIndex,
  };
}

/**
 * Checks whether a GiftClaim outpoint `(txid, vout)` is still unspent on-chain.
 */
export async function checkGiftUtxoStatus({ indexer, artifact, txid, vout = 0, coins }) {
  const unspent = coins ?? await unspentCoinsAt(indexer, artifact.policy.root);
  const match = unspent.find(
    (coin) => coin.txid.toLowerCase() === txid.toLowerCase() && coin.outIdx === vout,
  );
  if (match && !holdsPlainXpi(match)) {
    return { status: 'no_xpi', spent: false, message: GIFT_HOLDS_NO_XPI };
  }
  if (match) {
    return {
      status: 'unspent',
      spent: false,
      valueAtoms: BigInt(match.value),
      height: match.height ?? null,
    };
  }
  const txState = await indexer.transactionState(txid).catch(() => 'unknown');
  if (txState === 'confirmed' || txState === 'pending') {
    return {
      status: 'already_claimed',
      spent: true,
      message: 'This gift has already been claimed',
    };
  }
  return {
    status: 'not_found',
    spent: false,
    message: 'Gift transaction was not found on this network yet.',
  };
}

/**
 * Sweeps a GiftClaim UTXO to `destinationAddress` via the `claim` branch using
 * `@givelotus/compiler/transaction-runtime` (`prepareTransactionCall` / `finalizeTransactionCall`).
 */
export async function claimGift({
  chain,
  indexer,
  parsedLink,
  destinationAddress,
  pin = '',
  checkpoint = '',
  storage,
  feeRate: givenFeeRate,
}) {
  assertGiftClaimNetwork(parsedLink.network, chainNetworkName(chain));
  assertGiftClaimSupported(chain);

  let claimSecret = parsedLink.claimSecretBytes;
  if (!claimSecret && parsedLink.encryptedClaimSecret) {
    claimSecret = await decryptClaimSecretWithPin(parsedLink.encryptedClaimSecret, pin);
  }
  if (!(claimSecret instanceof Uint8Array) || claimSecret.length !== 32) {
    throw new Error('Missing claim secret key.');
  }
  const derivedPubkeyHex = toHex(schnorr.getPublicKey(claimSecret));
  if (parsedLink.claimPubkeyHex && derivedPubkeyHex !== parsedLink.claimPubkeyHex) {
    claimSecret.fill(0);
    throw new Error('Claim key does not match gift contract.');
  }

  const artifact = buildGiftClaimArtifact({
    claimKeyHex: derivedPubkeyHex,
    refundKeyHex: parsedLink.refundPubkeyHex,
    refundHeight: parsedLink.refundHeight,
  });

  const utxo = await checkGiftUtxoStatus({
    indexer,
    artifact,
    txid: parsedLink.txid,
    vout: parsedLink.vout,
  });
  if (utxo.status === 'already_claimed') {
    claimSecret.fill(0);
    throw new Error('This gift has already been claimed');
  }
  if (utxo.status !== 'unspent') {
    claimSecret.fill(0);
    throw new Error(utxo.message || 'Gift UTXO is not available to claim.');
  }

  const destRootHex = bindLotusPaymentCodec(chain).addressRoot(destinationAddress);

  let feeRate;
  try {
    feeRate = await giftFeeRate(indexer, givenFeeRate);
  } catch (failure) {
    claimSecret.fill(0);
    throw failure;
  }
  const requiredFee = estimateGiftClaimFeeAtoms({
    chain,
    artifact,
    giftAtoms: utxo.valueAtoms,
    destinationRootHex: destRootHex,
    feeRate,
  });
  assertGiftFundingAmount(utxo.valueAtoms, requiredFee, feeRate.dustLimitAtoms);

  const sweepAtoms = utxo.valueAtoms - requiredFee;
  const intent = contractSpendIntent(
    artifact,
    'claim',
    {
      chainId: chain.chainId,
      prevTxid: parsedLink.txid,
      prevIndex: parsedLink.vout,
      sequence: 0xffffffff,
      coin: giftClaimOutputPolicy(artifact, utxo.valueAtoms),
      outputs: [
        {
          flags: 0,
          value: sweepAtoms,
          branches: [destRootHex],
          paths: [[0]],
        },
      ],
      fee: giftFeePolicy(feeRate),
    },
    { signature: 'FULL' },
  );

  const plan = prepareTransactionCall(intent);
  const signatures = {};
  try {
    for (const req of plan.requests) {
      signatures[req.key] = schnorr.sign(fromHex(req.digest, 32), claimSecret);
    }
  } finally {
    claimSecret.fill(0);
    if (parsedLink.claimSecretBytes) parsedLink.claimSecretBytes.fill(0);
  }

  const finalized = finalizeTransactionCall(plan, signatures);
  const rawHex = toHex(finalized.wire);
  await indexer.broadcast(rawHex);

  if (parsedLink.note && checkpoint) {
    savePaymentNote(checkpoint, finalized.txid, parsedLink.note, storage);
  }

  return {
    txid: finalized.txid,
    sweptAtoms: sweepAtoms,
    feeAtoms: plan.feeAtoms,
    destinationAddress,
  };
}

/**
 * Reclaims an expired GiftClaim UTXO via the `refund` branch (`check_lock(1, refund_height)`).
 */
export async function refundGift({
  chain,
  indexer,
  seed,
  giftRecord,
  destinationAddress,
  checkpoint = '',
  feeRate: givenFeeRate,
  storage,
}) {
  assertGiftClaimNetwork(giftRecord.network, chainNetworkName(chain));
  assertGiftClaimSupported(chain);

  const refundHeight = BigInt(giftRecord.refundHeight);
  const tipHeight = BigInt(await indexer.tipHeight());
  if (tipHeight < refundHeight) {
    throw new Error(`Reclaimable at block ${refundHeight} (current height: ${tipHeight}).`);
  }

  const refundKey = deriveGiftRefundKey(seed, giftRecord.refundIndex ?? 0);
  try {
    const artifact = buildGiftClaimArtifact({
      claimKeyHex: giftRecord.claimPubkeyHex,
      refundKeyHex: refundKey.pubkeyHex,
      refundHeight,
    });

    const utxo = await checkGiftUtxoStatus({
      indexer,
      artifact,
      txid: giftRecord.txid,
      vout: giftRecord.vout ?? 0,
    });
    if (utxo.status === 'already_claimed') {
      if (checkpoint) updatePendingGiftStatus(checkpoint, giftRecord.id, 'claimed', storage);
      throw new Error('This gift has already been claimed');
    }
    if (utxo.status !== 'unspent') {
      throw new Error(utxo.message || 'Gift UTXO is not available to reclaim.');
    }

    const destRootHex = bindLotusPaymentCodec(chain).addressRoot(destinationAddress);
    const feeRate = await giftFeeRate(indexer, givenFeeRate);

    const spend = {
      chain,
      artifact,
      refundHeight,
      txid: giftRecord.txid,
      vout: giftRecord.vout ?? 0,
      valueAtoms: utxo.valueAtoms,
      destinationRootHex: destRootHex,
      feeRate,
    };
    const intentForFee = giftRefundIntent({ ...spend, payoutAtoms: utxo.valueAtoms });
    const requiredFee = estimateTransactionCuAndFee(intentForFee).requiredFeeAtoms;
    assertGiftFundingAmount(utxo.valueAtoms, requiredFee, feeRate.dustLimitAtoms, 'reclaim');

    const sweepAtoms = utxo.valueAtoms - requiredFee;
    const intent = giftRefundIntent({ ...spend, payoutAtoms: sweepAtoms });

    const plan = prepareTransactionCall(intent);
    const signatures = {};
    for (const req of plan.requests) {
      signatures[req.key] = schnorr.sign(fromHex(req.digest, 32), refundKey.secret);
    }
    const finalized = finalizeTransactionCall(plan, signatures);
    await indexer.broadcast(toHex(finalized.wire), finalized.txid);

    if (checkpoint) {
      updatePendingGiftStatus(checkpoint, giftRecord.id, 'refunded', storage);
    }

    return {
      txid: finalized.txid,
      refundedAtoms: sweepAtoms,
      feeAtoms: plan.feeAtoms,
      destinationAddress,
    };
  } finally {
    refundKey.secret.fill(0);
  }
}
