import { instantiateContractArtifact } from '@givelotus/compiler/template';
import giftClaimTemplate from '@givelotus/compiler/gift-claim-template.json';
import {
  SPEC_FEE_PARAMETERS,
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
} from '#lotus-sdk/index.ts';
import {
  encodeLotusV2Output,
  signLotusV2Transaction,
} from '#lotus-sdk/lotus-v2.ts';
import {
  bindLotusV2PaymentCodec,
  fromHex,
  keyhashPaymentSize,
  lotusV2XOnlyKey,
  toHex,
} from '#frank-lotus-wallet/network.ts';
import {
  LOTUS_V2_DUST_ATOMS,
  LOTUS_V2_FEE_PER_BYTE,
  planLotusV2Outputs,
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
export const GIFT_CLAIM_DUST_LIMIT_ATOMS = LOTUS_V2_DUST_ATOMS;
export const GIFT_CLAIM_DEFAULT_EXPIRY_BLOCKS = 7 * 24 * 30; // ~7 days at 2-minute blocks
export const GIFT_CLAIM_NOTE_MAX_LENGTH = 160;
export const GIFT_CLAIM_VALID_NETWORKS = Object.freeze(['mainnet', 'testnet', 'regtest']);
export const GIFT_CLAIM_THEMES = Object.freeze(['lotus', 'red-envelope', 'gold-seal', 'celebration']);
export const GIFT_CLAIM_DEFAULT_THEME = 'lotus';
export const GIFT_CLAIM_SHORT_TTL_SECONDS = 14 * 24 * 60 * 60;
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
    messagePreview: typeof outer.messagePreview === 'string' ? outer.messagePreview : '',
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
  const pubkey = lotusV2XOnlyKey(secret);
  return {
    index,
    secret,
    pubkey,
    pubkeyHex: toHex(pubkey),
  };
}

/**
 * Estimates the exact fee required to sweep a GiftClaim UTXO via the `claim` branch
 * using `@givelotus/compiler/transaction-runtime`'s `estimateTransactionCuAndFee`.
 */
export function estimateGiftClaimFeeAtoms({
  chain,
  artifact,
  giftAtoms,
  destinationRootHex,
  feeParameters = SPEC_FEE_PARAMETERS,
}) {
  const value = BigInt(giftAtoms);
  const dummyOut = value > 0n ? value : 1_000n;
  const destRoot = typeof destinationRootHex === 'string' && /^[0-9a-f]{64}$/.test(destinationRootHex)
    ? destinationRootHex
    : '11'.repeat(32);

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
      fee: {
        parameters: feeParameters,
        rule: 'cu-share',
      },
    },
    { signature: 'FULL' },
  );
  const estimate = estimateTransactionCuAndFee(intent);
  return estimate.requiredFeeAtoms;
}

/**
 * Enforces `giftAtoms >= dustLimitAtoms + claimRequiredFeeAtoms`.
 */
export function assertGiftFundingAmount(
  giftAtoms,
  claimRequiredFeeAtoms,
  dustLimitAtoms = GIFT_CLAIM_DUST_LIMIT_ATOMS,
) {
  const amount = BigInt(giftAtoms);
  const minRequired = BigInt(dustLimitAtoms) + BigInt(claimRequiredFeeAtoms);
  if (amount < minRequired) {
    throw new Error(
      `Gift amount must be at least ${minRequired} atoms (${dustLimitAtoms} dust + ${claimRequiredFeeAtoms} claim fee) so the recipient can sweep it.`,
    );
  }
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

/**
 * Immediately reads and strips `window.location.hash` via `history.replaceState`
 * so `#k` never remains in browser history, referrers, or Sentry breadcrumbs.
 */
export function consumeClaimHashFromLocation(
  loc = globalThis.window?.location,
  hist = globalThis.window?.history,
) {
  if (!loc || typeof loc.hash !== 'string' || !loc.hash || loc.hash === '#') {
    return null;
  }
  const rawHash = loc.hash;
  const pathname = loc.pathname || '/claim';
  try {
    hist?.replaceState?.(null, '', `${pathname}${loc.search || ''}`);
  } catch {
    // Ignore history errors in restricted contexts, still parse in memory.
  }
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

// ---------------------------------------------------------------------------
// Pending Gifts Persistence (persisted BEFORE opening Share/Copy; never stores #k)
// ---------------------------------------------------------------------------

function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function pendingGiftsStorageKey(checkpoint) {
  return typeof checkpoint === 'string' && checkpoint ? `vase-pending-gifts:1:${checkpoint}` : '';
}

export function listPendingGifts(checkpoint, storage) {
  const key = pendingGiftsStorageKey(checkpoint);
  const store = resolveStorage(storage);
  if (!key || !store) return [];
  try {
    const raw = store.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item) => item && typeof item === 'object' && typeof item.txid === 'string');
  } catch {
    return [];
  }
}

export function savePendingGift(checkpoint, giftRecord, storage) {
  const key = pendingGiftsStorageKey(checkpoint);
  const store = resolveStorage(storage);
  if (!key || !store || !giftRecord?.txid) return false;

  // Never persist claimSecret or raw #k to localStorage.
  const sanitized = {
    id: giftRecord.id || `${giftRecord.txid}:${giftRecord.vout ?? 0}`,
    txid: giftRecord.txid,
    vout: giftRecord.vout ?? 0,
    network: giftRecord.network,
    giftAtoms: String(giftRecord.giftAtoms),
    claimPubkeyHex: giftRecord.claimPubkeyHex,
    refundPubkeyHex: giftRecord.refundPubkeyHex,
    refundHeight: String(giftRecord.refundHeight),
    refundIndex: giftRecord.refundIndex ?? 0,
    note: giftRecord.note || '',
    recipientLabel: giftRecord.recipientLabel || '',
    createdAt: giftRecord.createdAt || Date.now(),
    status: giftRecord.status || 'pending',
  };

  const existing = listPendingGifts(checkpoint, store);
  const filtered = existing.filter((entry) => entry.id !== sanitized.id);
  filtered.unshift(sanitized);
  try {
    store.setItem(key, JSON.stringify(filtered));
    return true;
  } catch {
    return false;
  }
}

export function updatePendingGiftStatus(checkpoint, id, status, storage) {
  const key = pendingGiftsStorageKey(checkpoint);
  const store = resolveStorage(storage);
  if (!key || !store || !id) return false;
  const existing = listPendingGifts(checkpoint, store);
  let updated = false;
  const next = existing.map((entry) => {
    if (entry.id !== id) return entry;
    updated = true;
    return { ...entry, status };
  });
  if (!updated) return false;
  try {
    store.setItem(key, JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}

export function nextGiftRefundIndex(checkpoint, storage) {
  const existing = listPendingGifts(checkpoint, storage);
  let maxIdx = -1;
  for (const item of existing) {
    if (Number.isInteger(item.refundIndex) && item.refundIndex > maxIdx) {
      maxIdx = item.refundIndex;
    }
  }
  return maxIdx + 1;
}

// ---------------------------------------------------------------------------
// Funding, Claiming, and Refunding
// ---------------------------------------------------------------------------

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
  feeParameters = SPEC_FEE_PARAMETERS,
  storage,
  origin = GIFT_CLAIM_ORIGIN,
  randomBytesFn = randomBytes,
}) {
  const amount = BigInt(giftAtoms);
  const network = chainNetworkName(chain);
  const claimSecret = randomBytesFn(32);

  try {
    const claimPubkey = schnorr.getPublicKey(claimSecret);
    const claimPubkeyHex = toHex(claimPubkey);

    const refundIndex = nextGiftRefundIndex(checkpoint, storage);
    const refundKey = deriveGiftRefundKey(seed, refundIndex);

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
    const claimRequiredFeeAtoms = estimateGiftClaimFeeAtoms({
      chain,
      artifact,
      giftAtoms: amount,
      destinationRootHex,
      feeParameters,
    });
    assertGiftFundingAmount(amount, claimRequiredFeeAtoms, feeParameters.dustLimitAtoms);

    const contractOutput = {
      value: amount,
      branches: artifact.policy.branches.map((b) => fromHex(b, 32)),
      paths: artifact.policy.paths.map((p) => [...p]),
    };

    // Plan inputs & change fee accounting for the actual multi-branch contractOutput byte size.
    const contractOutputBytes = encodeLotusV2Output(contractOutput).length;
    const singleBranchBytes = encodeLotusV2Output({
      value: amount,
      branches: [new Uint8Array(32)],
      paths: [[0]],
    }).length;
    const extraOutputBytes = BigInt(Math.max(0, contractOutputBytes - singleBranchBytes));
    const extraFeeAtoms = extraOutputBytes * LOTUS_V2_FEE_PER_BYTE;

    const dummySizeSpec = { kind: 'spendable', value: amount, root: artifact.policy.branches[0] };
    const signed = await wallet.exclusive(async () => {
      let plan = planLotusV2Outputs(wallet.coinList, [dummySizeSpec]);
      let adjustedChange = plan.change;
      let adjustedFee = plan.fee;

      if (extraFeeAtoms > 0n) {
        if (adjustedChange !== undefined) {
          if (adjustedChange - extraFeeAtoms >= feeParameters.dustLimitAtoms) {
            adjustedChange -= extraFeeAtoms;
            adjustedFee += extraFeeAtoms;
          } else {
            adjustedFee += adjustedChange;
            adjustedChange = undefined;
          }
        } else {
          const minRequiredForTx = BigInt(keyhashPaymentSize(plan.inputs.length, 1)) * LOTUS_V2_FEE_PER_BYTE + extraFeeAtoms;
          if (adjustedFee < minRequiredForTx) {
            plan = planLotusV2Outputs(wallet.coinList, [
              { kind: 'spendable', value: amount + extraFeeAtoms, root: artifact.policy.branches[0] },
            ]);
            if (plan.change !== undefined) {
              adjustedChange = plan.change;
              adjustedFee = plan.fee + extraFeeAtoms;
            } else {
              adjustedChange = undefined;
              adjustedFee = plan.fee + extraFeeAtoms;
            }
          }
        }
      }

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
          return signLotusV2Transaction({
            chain,
            inputs: txInputs,
            outputs: encodedOutputs,
          });
        });
      } finally {
        aux.fill(0);
      }

      const minRelayFee = BigInt(rawSigned.raw.length) * LOTUS_V2_FEE_PER_BYTE;
      if (adjustedFee < minRelayFee) {
        throw new Error(`Funding transaction fee (${adjustedFee}) is below minimum relay fee (${minRelayFee}).`);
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

    await wallet.broadcastSigned({ txid: signed.txid, raw: signed.raw });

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

    refundKey.secret.fill(0);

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
    claimSecret.fill(0);
  }
}

/**
 * Checks whether a GiftClaim outpoint `(txid, vout)` is still unspent on-chain.
 */
export async function checkGiftUtxoStatus({ indexer, artifact, txid, vout = 0 }) {
  const contractRoot = artifact.policy.root;
  const unspent = await indexer.listUnspent(contractRoot);
  const match = unspent.find(
    (coin) => coin.txid.toLowerCase() === txid.toLowerCase() && coin.outIdx === vout,
  );
  if (match) {
    return {
      status: 'unspent',
      spent: false,
      valueAtoms: BigInt(match.value),
      height: match.height,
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
  feeParameters = SPEC_FEE_PARAMETERS,
}) {
  assertGiftClaimNetwork(parsedLink.network, chainNetworkName(chain));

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

  const destRootHex = bindLotusV2PaymentCodec(chain).addressRoot(destinationAddress);

  const requiredFee = estimateGiftClaimFeeAtoms({
    chain,
    artifact,
    giftAtoms: utxo.valueAtoms,
    destinationRootHex: destRootHex,
    feeParameters,
  });
  assertGiftFundingAmount(utxo.valueAtoms, requiredFee, feeParameters.dustLimitAtoms);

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
      fee: {
        parameters: feeParameters,
        rule: 'cu-share',
      },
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
  feeParameters = SPEC_FEE_PARAMETERS,
  storage,
}) {
  assertGiftClaimNetwork(giftRecord.network, chainNetworkName(chain));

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

    const destRootHex = bindLotusV2PaymentCodec(chain).addressRoot(destinationAddress);

    const intentForFee = contractSpendIntent(
      artifact,
      'refund',
      {
        chainId: chain.chainId,
        prevTxid: giftRecord.txid,
        prevIndex: giftRecord.vout ?? 0,
        sequence: 0xffffffff,
        lock: encodeP01HeightLock(refundHeight),
        coin: giftClaimOutputPolicy(artifact, utxo.valueAtoms),
        outputs: [
          {
            flags: 0,
            value: utxo.valueAtoms,
            branches: [destRootHex],
            paths: [[0]],
          },
        ],
        fee: {
          parameters: feeParameters,
          rule: 'cu-share',
        },
      },
      { signature: 'FULL' },
    );
    const requiredFee = estimateTransactionCuAndFee(intentForFee).requiredFeeAtoms;
    assertGiftFundingAmount(utxo.valueAtoms, requiredFee, feeParameters.dustLimitAtoms);

    const sweepAtoms = utxo.valueAtoms - requiredFee;
    const intent = contractSpendIntent(
      artifact,
      'refund',
      {
        chainId: chain.chainId,
        prevTxid: giftRecord.txid,
        prevIndex: giftRecord.vout ?? 0,
        sequence: 0xffffffff,
        lock: encodeP01HeightLock(refundHeight),
        coin: giftClaimOutputPolicy(artifact, utxo.valueAtoms),
        outputs: [
          {
            flags: 0,
            value: sweepAtoms,
            branches: [destRootHex],
            paths: [[0]],
          },
        ],
        fee: {
          parameters: feeParameters,
          rule: 'cu-share',
        },
      },
      { signature: 'FULL' },
    );

    const plan = prepareTransactionCall(intent);
    const signatures = {};
    for (const req of plan.requests) {
      signatures[req.key] = schnorr.sign(fromHex(req.digest, 32), refundKey.secret);
    }
    const finalized = finalizeTransactionCall(plan, signatures);
    await indexer.broadcast(toHex(finalized.wire));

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
