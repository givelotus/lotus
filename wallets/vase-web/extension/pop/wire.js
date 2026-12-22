// x402 and prepaid-token (POP) wire handling for the Vase extension, as the x402-lotus gateway
// implements it.
//
// Every assumption about message shapes lives in this module so it can follow x402-lotus:
//   - Prepaid tokens: x402-lotus docs/pop2/SPEC.md sections 4-8, 12, 13, and
//     docs/pop2/IMPL-DECISIONS.md (ID-1, ID-5, ID-7, ID-8, ID-9, ID-11, ID-13). Checked against the
//     reference implementation's test vectors (docs/pop2/vectors, copied to tests/fixtures/pop2-vectors).
//   - The Lotus payment scheme: `exact` on `lotus:*` networks (`lotus-xpi` is x402-lotus's alias for
//     it, P-41), a quote-committed payment: x402-lotus SPEC.md claims C-07 to C-20, C-53, C-61, C-66.
// It is pure: no extension API calls and no network I/O.
import { sha256 } from '@noble/hashes/sha256';
import { inferNetworkFromAddress } from '../../src/network-routing.js';

export const HEADER_REQUIRED = 'payment-required';
export const HEADER_RESPONSE = 'payment-response';
export const HEADER_SIGNATURE = 'PAYMENT-SIGNATURE';
export const HEADER_POP = 'PAYMENT-POP';
export const HEADER_REMAINING = 'payment-pop-remaining';

/** The x402 scheme on Lotus networks (P-41); `lotus-xpi` is accepted as its alias. */
export const SCHEME = 'exact';
export const SCHEME_ALIAS = 'lotus-xpi';
export const ASSET = 'XPI';
// The gateway names a network `lotus:mainnet`, `lotus:testnet` or `lotus:regtest` (C-02, P-41).
const NETWORK_RE = /^lotus:(mainnet|testnet|regtest)$/;
export const POP_EXTENSION = 'pop';
export const POP_VERSION = 2;
export const TOKEN_PREFIX = 'pop.';
export const MAX_TOKEN_BYTES = 1024;
export const MAX_CHALLENGE_HEADER_BYTES = 4096;
export const MAX_PAYMENT_HEADER_BYTES = 4096;
export const MIN_CLAIM_WINDOW_SECONDS = 86_400n;
export const MAX_SERVER_SECONDS = 7 * 24 * 3600;
export const QUOTE_TIMEOUT_SLACK_SECONDS = 30;
export const BROADCAST_MARGIN_SECONDS = 60;
/** POP v2 section 12: `purchase_pending` is re-presented at least 30 s apart, backing off to 1 h. */
export const PURCHASE_MIN_RETRY_SECONDS = 30;
export const PURCHASE_MAX_RETRY_SECONDS = 3600;
const COMMIT_TAG = 'x402-lotus/v1/commit';
const MAX_PRODUCTS = 16;
const QUOTE_KINDS = new Set(['request', 'pop_purchase']);
// The client-appended and server-dynamic PopPurchase fields: never echoed from a challenge (ID-7).
const PURCHASE_DYNAMIC = new Set(['error', 'claimHash', 'claimSecret']);

export class WireError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'WireError';
    this.code = code;
  }
}

const fail = (code, message) => { throw new WireError(code, message); };
const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value);
const encoder = new TextEncoder();
const utf8 = new TextDecoder('utf-8', { fatal: true });

/** `exact` or its alias `lotus-xpi`. */
export function isLotusScheme(scheme) {
  return scheme === SCHEME || scheme === SCHEME_ALIAS;
}

/** `mainnet`, `testnet` or `regtest` for a gateway network name, else ''. */
export function lotusNetwork(network) {
  return NETWORK_RE.exec(typeof network === 'string' ? network : '')?.[1] ?? '';
}

/**
 * An origin Vase may pay: https (P-12, P-63), or plain http on this computer, which only a
 * development build of the extension can reach at all (its manifest decides, extension/manifests.mjs).
 */
export function isPayableOrigin(origin) {
  return typeof origin === 'string'
    && /^(?:https:\/\/[^/]+|http:\/\/(?:127\.0\.0\.1|localhost)(?::[1-9][0-9]{0,4})?)$/.test(origin)
    && originOf(origin) === origin;
}

export function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

export function bytesToHex(bytes) {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

export function hexToBytes(hex) {
  if (typeof hex !== 'string' || hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) fail('invalid_hex', 'Not hex.');
  return Uint8Array.from(hex.match(/../g) ?? [], pair => Number.parseInt(pair, 16));
}

export function bytesToBase64(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Padded standard base64 only: the x402 header encoding. */
export function base64ToBytes(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length % 4 !== 0) {
    fail('invalid_base64', 'Not padded standard base64.');
  }
  const binary = atob(text);
  return Uint8Array.from(binary, c => c.charCodeAt(0));
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const B64_STD = new Map([...`${B64}+/`].map((c, i) => [c, i]));
const B64_URL = new Map([...`${B64}-_`].map((c, i) => [c, i]));

function decodeBase64With(alphabet, body, strictBits) {
  if (body.length % 4 === 1) fail('invalid_base64', 'Bad base64 length.');
  const out = [];
  let acc = 0;
  let bits = 0;
  for (const ch of body) {
    const value = alphabet.get(ch);
    if (value === undefined) fail('invalid_base64', 'Bad base64 character.');
    acc = ((acc << 6) | value) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 0xff);
    }
  }
  if (strictBits && bits > 0 && (acc & ((1 << bits) - 1)) !== 0) fail('invalid_base64', 'Non-zero trailing bits.');
  return Uint8Array.from(out);
}

/** Unpadded base64url with zero trailing bits: the framing of signed POP objects (P-20). */
export function base64urlStrictToBytes(text) {
  if (typeof text !== 'string' || text.includes('=')) fail('invalid_base64', 'Padded or not text.');
  return decodeBase64With(B64_URL, text, true);
}

/**
 * Protobuf-JSON `bytes` (P-57, ID-5): standard or URL-safe base64, padded or not. One alphabet
 * per value; padding only at the end and only to a multiple of four.
 */
export function base64AnyToBytes(text) {
  if (typeof text !== 'string') fail('invalid_base64', 'Not text.');
  const padded = /=+$/.exec(text)?.[0] ?? '';
  const body = text.slice(0, text.length - padded.length);
  if (padded && (text.length % 4 !== 0 || padded.length > 2)) fail('invalid_base64', 'Bad padding.');
  const alphabet = /[-_]/.test(body) ? B64_URL : B64_STD;
  return decodeBase64With(alphabet, body, false);
}

export function encodeJsonHeader(value) {
  return bytesToBase64(encoder.encode(JSON.stringify(value)));
}

function decodeJsonHeader(text) {
  return JSON.parse(utf8.decode(base64ToBytes(text.trim())));
}

// proto3 canonical JSON maps uint64 to a decimal string; parsers also accept numbers (ID-5).
export function parseUint64(value, field) {
  if (typeof value === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(value)) {
    const parsed = BigInt(value);
    if (parsed < 1n << 64n) return parsed;
  }
  if (Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  return fail('invalid_field', `${field} is not a uint64.`);
}

function isCanonicalDecimal(value) {
  return typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value) && value.length <= 20;
}

function nonEmptyString(value, field, max = 256) {
  if (typeof value !== 'string' || value.length === 0 || value.length > max) {
    fail('invalid_field', `${field} must be a non-empty string.`);
  }
  return value;
}

/** Decode a `PAYMENT-REQUIRED` header value into an x402 v2 PaymentRequired object. */
export function decodePaymentRequired(headerValue) {
  if (typeof headerValue !== 'string' || headerValue.length === 0) fail('invalid_challenge', 'No PAYMENT-REQUIRED header.');
  if (headerValue.length > MAX_CHALLENGE_HEADER_BYTES) fail('invalid_challenge', 'PAYMENT-REQUIRED exceeds 4096 bytes.');
  let parsed;
  try {
    parsed = decodeJsonHeader(headerValue);
  } catch {
    fail('invalid_challenge', 'PAYMENT-REQUIRED is not base64 JSON.');
  }
  if (!isObject(parsed) || parsed.x402Version !== 2 || !Array.isArray(parsed.accepts)) {
    fail('invalid_challenge', 'PAYMENT-REQUIRED is not an x402 v2 PaymentRequired object.');
  }
  return parsed;
}

/** Decode a `PAYMENT-RESPONSE` header (x402 SettlementResponse), or null when absent or unreadable. */
export function decodePaymentResponse(headerValue) {
  if (typeof headerValue !== 'string' || headerValue.length === 0) return null;
  try {
    const parsed = decodeJsonHeader(headerValue);
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** `extensions.pop.info`, or undefined. */
function popInfo(paymentRequired) {
  const info = paymentRequired?.extensions?.[POP_EXTENSION]?.info;
  return isObject(info) ? info : undefined;
}

/**
 * The machine code of a refusal (P-34, ID-8): POP's `extensions.pop.info.error` when set (absent
 * and `""` mean none, ID-5), else x402's top-level `error`, with `payment_required` meaning none.
 */
export function refusalCode(paymentRequired) {
  const popError = popInfo(paymentRequired)?.error;
  if (typeof popError === 'string' && popError) return popError;
  const error = paymentRequired?.error;
  return typeof error === 'string' && error !== 'payment_required' ? error : '';
}

function absoluteUrl(value, field) {
  const text = nonEmptyString(value, field, 2048);
  const url = new URL(text);
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) {
    fail('invalid_field', `${field} is not an http(s) URL.`);
  }
  return url.href;
}

/**
 * The POP offer of a 402 (PopOffer, P-11, P-12), or null if the 402 has none.
 * Products with malformed fields are dropped; an offer with no usable product is null
 * (`pop_not_accepted` carries `products: []`, ID-4).
 */
export function parsePopOffer(paymentRequired) {
  const extension = paymentRequired?.extensions?.[POP_EXTENSION];
  if (extension === undefined) return null;
  const info = extension?.info;
  if (!isObject(info)) fail('invalid_offer', 'extensions.pop.info is not an object.');
  if (Number(info.v) !== POP_VERSION) fail('unsupported_offer', 'Unsupported PopOffer version.');
  const audience = nonEmptyString(info.audience, 'audience');
  if (originOf(audience) !== audience) fail('invalid_offer', 'audience is not an origin.');
  const cost = parseUint64(info.cost ?? '0', 'cost');
  if (!Array.isArray(info.products)) fail('invalid_offer', 'products is not a list.');
  // `pop_not_accepted` carries `cost: "0"` and `products: []` (ID-4): there is nothing to buy.
  if (info.products.length === 0) return null;
  if (cost === 0n) fail('invalid_offer', 'cost must be positive.');
  const products = [];
  for (const product of info.products.slice(0, MAX_PRODUCTS)) {
    try {
      if (!isObject(product)) continue;
      const purchaseUrl = absoluteUrl(product.purchaseUrl, 'purchaseUrl');
      const units = parseUint64(product.units, 'units');
      const ttlSeconds = parseUint64(product.ttlSeconds ?? '0', 'ttlSeconds');
      if (units === 0n || ttlSeconds === 0n) continue;
      products.push({
        id: nonEmptyString(product.id, 'id', 128),
        units,
        ttlSeconds,
        scope: nonEmptyString(product.scope, 'scope', 128),
        purchaseUrl,
      });
    } catch {
      // A malformed product is skipped; the rest of the offer stays usable.
    }
  }
  if (products.length === 0) return null;
  return {
    v: POP_VERSION,
    audience,
    cost,
    products,
    error: typeof info.error === 'string' ? info.error : '',
    schema: extension.schema,
  };
}

/**
 * The product to buy: the first, in server order, that covers this request's cost and whose
 * purchaseUrl this client may contact. Ordering by price would need every purchase challenge.
 */
export function selectProduct(offer, allowedOrigin = isPayableOrigin) {
  return offer.products.find(product => product.units >= offer.cost
    && allowedOrigin(originOf(product.purchaseUrl))) ?? null;
}

/** Decode, without verifying the server MAC, the claims of a `q1.` quote (C-12). */
export function decodeQuoteClaims(quote) {
  const parts = typeof quote === 'string' ? quote.split('.') : [];
  if (parts.length !== 3 || parts[0] !== 'q1' || !parts[1] || !parts[2]) fail('quote_mismatch', 'Quote is not q1.<claims>.<mac>.');
  let claims;
  try {
    claims = JSON.parse(utf8.decode(base64AnyToBytes(parts[1])));
  } catch {
    fail('quote_mismatch', 'Quote claims are not base64url JSON.');
  }
  if (!isObject(claims) || claims.v !== 1 || !QUOTE_KINDS.has(claims.kind)
      || typeof claims.res !== 'string' || typeof claims.net !== 'string'
      || typeof claims.pay !== 'string' || !/^[0-9a-f]{64}$/.test(claims.pay)
      || !isCanonicalDecimal(claims.amt) || !Number.isSafeInteger(claims.iat) || !Number.isSafeInteger(claims.exp)
      || (claims.calls !== undefined && !isCanonicalDecimal(claims.calls))
      || (claims.ttl !== undefined && !Number.isSafeInteger(claims.ttl))) {
    fail('quote_mismatch', 'Quote claims are missing or malformed.');
  }
  return claims;
}

/** `SHA-256("x402-lotus/v1/commit" || 0x00 || quote)` as lowercase hex (C-15). */
export function quoteCommitment(quote) {
  const tag = encoder.encode(COMMIT_TAG);
  const body = encoder.encode(quote);
  const preimage = new Uint8Array(tag.length + 1 + body.length);
  preimage.set(tag, 0);
  preimage.set(body, tag.length + 1);
  return bytesToHex(sha256(preimage));
}

/**
 * Pick the Lotus (`exact`, alias `lotus-xpi`) entry of `accepts[]` this wallet can pay and
 * cross-check it against its quote before anything is broadcast (C-53). `res` is `METHOD path`
 * of the request being paid; `kinds` the quote kinds acceptable here (`request` per request,
 * `pop_purchase` on a purchase route, ID-9). For a purchase, `purchase` (from parsePopPurchase)
 * must agree with the quote's unit count and token lifetime.
 */
export function selectLotusAccept(paymentRequired, { res, kinds = ['request'], purchase } = {}) {
  const ours = paymentRequired.accepts.filter(entry => isObject(entry) && isLotusScheme(entry.scheme));
  if (ours.length === 0) fail('no_acceptable_requirement', 'No Lotus (exact) offer.');
  const onNetwork = ours.filter(entry => lotusNetwork(entry.network) && entry.asset === ASSET);
  if (onNetwork.length === 0) fail('network_mismatch', 'The offer is not for XPI on a Lotus network.');
  let lastError;
  for (const entry of onNetwork) {
    try {
      return checkAccept(entry, { res, kinds, purchase });
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

/**
 * The asset transfer method of a Lotus `exact` entry (P-41). x402-lotus names it
 * `extra.assetTransferMethod: "commitment"`; earlier builds sent `extra.paymentFlow` instead
 * ("upfront" for a purchase, the commitment flow under its older name), which is read as an alias
 * when `assetTransferMethod` is absent. A `paymentFlow` sent alongside must still be one of those
 * values. The only method this wallet pays is "commitment"; anything else is a quote_mismatch.
 */
export function assetTransferMethod(extra) {
  const mismatch = message => fail('quote_mismatch', message);
  const { assetTransferMethod: method, paymentFlow } = isObject(extra) ? extra : {};
  if (method !== undefined && method !== 'commitment') mismatch('assetTransferMethod is not commitment.');
  if (paymentFlow !== undefined && paymentFlow !== 'commitment' && paymentFlow !== 'upfront') {
    mismatch('paymentFlow is neither commitment nor upfront.');
  }
  return 'commitment';
}

function checkAccept(entry, { res, kinds, purchase }) {
  const mismatch = message => fail('quote_mismatch', message);
  if (!isCanonicalDecimal(entry.maxAmountRequired) || entry.amount !== entry.maxAmountRequired) {
    mismatch('amount and maxAmountRequired must be the same canonical decimal.');
  }
  const timeout = entry.maxTimeoutSeconds;
  if (!Number.isSafeInteger(timeout) || timeout <= 0 || timeout > MAX_SERVER_SECONDS) mismatch('Bad maxTimeoutSeconds.');
  if (!isObject(entry.extra) || typeof entry.extra.quote !== 'string') mismatch('The offer has no quote.');
  const { quote } = entry.extra;
  const claims = decodeQuoteClaims(quote);
  if (!kinds.includes(claims.kind)) mismatch(`Quote kind ${claims.kind} is not ${kinds.join(' or ')}.`);
  if (entry.extra.kind !== undefined && entry.extra.kind !== claims.kind) mismatch('extra.kind differs from the quote kind.');
  const transferMethod = assetTransferMethod(entry.extra);
  if (timeout > Math.max(claims.exp - claims.iat, 0) + QUOTE_TIMEOUT_SLACK_SECONDS) mismatch('maxTimeoutSeconds exceeds the quote lifetime.');
  if (claims.res !== res) mismatch(`Quote is for ${claims.res}, not ${res}.`);
  if (claims.amt !== entry.maxAmountRequired) mismatch('Quote amount differs from the offer.');
  if (claims.net !== entry.network) mismatch('Quote network differs from the offer.');
  // The wallet pays the address; the gateway matches the output against the quote's own payee
  // (C-03, C-16). Here the address only has to belong to the offer's network.
  if (inferNetworkFromAddress(entry.payTo) !== lotusNetwork(entry.network)) mismatch('payTo is not an address of the offer network.');
  const commitment = quoteCommitment(quote);
  if (entry.extra.commitment !== commitment) mismatch('extra.commitment is not the commitment of the quote.');
  if (claims.kind === 'pop_purchase') {
    if (claims.calls === undefined) mismatch('The purchase quote has no unit count.');
    if (purchase && BigInt(claims.calls) !== purchase.units) mismatch('The purchase quote sells another unit count.');
    if (purchase && claims.ttl !== undefined && BigInt(claims.ttl) !== purchase.ttlSeconds) {
      mismatch('The purchase quote sells another token lifetime.');
    }
  }
  const amountAtoms = BigInt(entry.maxAmountRequired);
  if (amountAtoms === 0n) mismatch('Zero amount.');
  const quoteLife = claims.exp - claims.iat;
  return {
    accepted: entry,
    quote,
    claims,
    commitment,
    payTo: entry.payTo,
    network: lotusNetwork(entry.network),
    amountAtoms,
    transferMethod,
    requiredConfirmations: Number.isSafeInteger(entry.extra.requiredConfirmations) ? entry.extra.requiredConfirmations : 0,
    lifetimeSeconds: quoteLife > 0 ? Math.min(timeout, quoteLife) : timeout,
  };
}

/** C-66: never broadcast with less than the margin of the quote's lifetime left (relative time, C-06). */
export function quoteStillPayable(choice, receivedAtMs, nowMs) {
  return nowMs + BROADCAST_MARGIN_SECONDS * 1000 <= receivedAtMs + choice.lifetimeSeconds * 1000;
}

/** PopPurchase of a purchaseUrl 402, checked against the product that pointed at it (P-65, P-15). */
export function parsePopPurchase(paymentRequired, offer, product) {
  const info = popInfo(paymentRequired);
  if (!info) fail('invalid_purchase', 'The purchase challenge has no PopPurchase.');
  if (Number(info.v) !== POP_VERSION) fail('invalid_purchase', 'Unsupported PopPurchase version.');
  const units = parseUint64(info.units, 'units');
  const ttlSeconds = parseUint64(info.ttlSeconds ?? '0', 'ttlSeconds');
  const claimWindowSeconds = parseUint64(info.claimWindowSeconds ?? '0', 'claimWindowSeconds');
  if (info.productId !== product.id || info.aud !== offer.audience || info.scope !== product.scope
      || units !== product.units || ttlSeconds !== product.ttlSeconds) {
    fail('invalid_purchase', 'The purchase terms differ from the offer.');
  }
  if (claimWindowSeconds < MIN_CLAIM_WINDOW_SECONDS) fail('invalid_purchase', 'claimWindowSeconds is below one day.');
  // Static terms only: dynamic fields (error, claimHash, claimSecret and any the server lists) are
  // never echoed back from a challenge (ID-7).
  const extension = paymentRequired.extensions[POP_EXTENSION];
  const dynamic = new Set([...PURCHASE_DYNAMIC,
    ...(Array.isArray(extension.dynamicInfoFields) ? extension.dynamicInfoFields : [])]);
  const staticInfo = Object.fromEntries(Object.entries(info).filter(([key]) => !dynamic.has(key)));
  return { info: staticInfo, schema: extension.schema, units, ttlSeconds, claimWindowSeconds, scope: product.scope };
}

/** A fresh 32-byte claimSecret and its SHA-256 claimHash, both padded standard base64 (P-60). */
export function makeClaim(random = bytes => crypto.getRandomValues(bytes)) {
  const secret = random(new Uint8Array(32));
  if (!(secret instanceof Uint8Array) || secret.length !== 32) throw new TypeError('A claim secret is 32 bytes.');
  return { claimSecret: bytesToBase64(secret), claimHash: bytesToBase64(sha256(secret)) };
}

/** Compared as decoded 32-byte values, never as text (P-60): either base64 alphabet, padded or not. */
export function claimMatches(claimSecret, claimHash) {
  let secret;
  let hash;
  try {
    secret = base64AnyToBytes(claimSecret);
    hash = base64AnyToBytes(claimHash);
  } catch {
    return false;
  }
  return secret.length === 32 && hash.length === 32 && bytesToHex(sha256(secret)) === bytesToHex(hash);
}

/**
 * The x402 v2 PaymentPayload for a Lotus payment (C-18). For a POP purchase the echoed
 * `extensions.pop.info` adds `claimHash`, and `claimSecret` on re-presentation (P-60).
 */
export function buildPaymentPayload({ accepted, txid, vout, purchase, claimHash, claimSecret }) {
  if (!/^[0-9a-f]{64}$/.test(txid ?? '') || !Number.isSafeInteger(vout) || vout < 0) {
    fail('invalid_payment', 'The payment outpoint is malformed.');
  }
  const payload = { x402Version: 2, accepted, payload: { quote: accepted.extra.quote, txid, vout } };
  if (purchase) {
    if (typeof claimHash !== 'string') fail('invalid_payment', 'A purchase needs claimHash.');
    const info = { ...purchase.info, claimHash };
    if (claimSecret) info.claimSecret = claimSecret;
    payload.extensions = { [POP_EXTENSION]: { info, ...(purchase.schema === undefined ? {} : { schema: purchase.schema }) } };
  }
  return payload;
}

export function encodePaymentHeader(payload) {
  const header = encodeJsonHeader(payload);
  if (header.length > MAX_PAYMENT_HEADER_BYTES) fail('payload_too_large', 'PAYMENT-SIGNATURE exceeds 4096 bytes.');
  return header;
}

// ---- tokens (P-20, P-58; read only to cross-check a grant, never trusted) ----

function readVarint(bytes, state) {
  let value = 0n;
  for (let i = 0; i < 10; i += 1) {
    if (state.pos >= bytes.length) return null;
    const byte = bytes[state.pos];
    state.pos += 1;
    if (i === 9 && byte > 1) return null;
    value |= BigInt(byte & 0x7f) << BigInt(7 * i);
    if ((byte & 0x80) === 0) return i > 0 && byte === 0 ? null : value;
  }
  return null;
}

const CLAIM_VARINTS = new Set([1, 7, 8, 9]);

/**
 * PopClaims bytes decoded as the reference Verifier's strict decoder does (P-58, SPEC 6.1):
 * known field numbers, each once, declared wire types, minimal varints, lengths within the buffer,
 * every field present, then v = 2, non-empty strings, a 16-byte jti, budget > 0 and exp > iat.
 */
export function decodeClaimsStrict(bytes) {
  const malformed = () => fail('pop_invalid', 'The token claims are malformed.');
  const seen = new Set();
  const claims = {};
  const state = { pos: 0 };
  while (state.pos < bytes.length) {
    const key = readVarint(bytes, state);
    if (key === null) malformed();
    const field = Number(key >> 3n);
    const wireType = Number(key & 7n);
    if (field < 1 || field > 9 || seen.has(field)) malformed();
    seen.add(field);
    if (CLAIM_VARINTS.has(field)) {
      if (wireType !== 0) malformed();
      const value = readVarint(bytes, state);
      if (value === null) malformed();
      if (field === 1) {
        if (value > 0xffffffffn) malformed();
        claims.v = Number(value);
      } else {
        claims[{ 7: 'budget', 8: 'iat', 9: 'exp' }[field]] = value;
      }
    } else {
      if (wireType !== 2) malformed();
      const length = readVarint(bytes, state);
      if (length === null || BigInt(state.pos) + length > BigInt(bytes.length)) malformed();
      const raw = bytes.subarray(state.pos, state.pos + Number(length));
      state.pos += Number(length);
      if (field === 3) {
        claims.jti = bytesToHex(raw);
      } else {
        let text;
        try { text = utf8.decode(raw); } catch { malformed(); }
        claims[{ 2: 'kid', 4: 'iss', 5: 'aud', 6: 'scope' }[field]] = text;
      }
    }
  }
  if (seen.size !== 9 || claims.v !== POP_VERSION || !claims.kid || !claims.iss || !claims.aud || !claims.scope
      || claims.jti.length !== 32 || claims.budget === 0n || claims.exp <= claims.iat) {
    malformed();
  }
  return claims;
}

/**
 * Split and decode a `pop.` token: `pop.` + base64url(claims || sig64), unpadded, strict (P-20).
 * The signature is not checked: the client holds no Issuer key and only cross-checks its grant.
 */
export function decodeToken(token) {
  if (typeof token !== 'string' || !token.startsWith(TOKEN_PREFIX)) fail('pop_invalid', 'Not a pop. token.');
  if (encoder.encode(token).length > MAX_TOKEN_BYTES) fail('payload_too_large', 'The token exceeds 1024 bytes.');
  let raw;
  try {
    raw = base64urlStrictToBytes(token.slice(TOKEN_PREFIX.length));
  } catch {
    fail('pop_invalid', 'The token is not strict unpadded base64url.');
  }
  if (raw.length <= 64) fail('pop_invalid', 'The token is too short.');
  return { claims: decodeClaimsStrict(raw.subarray(0, raw.length - 64)), signature: bytesToHex(raw.subarray(raw.length - 64)) };
}

/**
 * PopGrant (P-15, SPEC 5.3) from a purchase response: the JSON body, else
 * `PAYMENT-RESPONSE.extensions.pop`. Checked against what was bought and against the token's own
 * claims (aud, scope, budget, exp).
 */
export function parseGrant(body, { aud, scope, units, paymentResponse } = {}) {
  const candidates = [body, decodePaymentResponse(paymentResponse)?.extensions?.[POP_EXTENSION]];
  const grant = candidates.find(candidate => isObject(candidate) && typeof candidate.token === 'string');
  if (!grant) fail('invalid_grant', 'The purchase response carries no grant.');
  let claims;
  try {
    ({ claims } = decodeToken(grant.token));
  } catch (error) {
    fail('invalid_grant', `The grant token is not a POP v2 token (${error.code}).`);
  }
  if (grant.aud !== aud || grant.scope !== scope) fail('invalid_grant', 'The grant is for another audience or scope.');
  const grantUnits = parseUint64(grant.units, 'units');
  const exp = parseUint64(grant.exp, 'exp');
  if (grantUnits === 0n || exp > BigInt(Number.MAX_SAFE_INTEGER)) fail('invalid_grant', 'The grant units or expiry are invalid.');
  if (units !== undefined && grantUnits !== BigInt(units)) fail('invalid_grant', 'The grant sells another unit count.');
  if (claims.aud !== aud || claims.scope !== scope || claims.budget !== grantUnits || claims.exp !== exp) {
    fail('invalid_grant', 'The token claims differ from the grant.');
  }
  return { token: grant.token, units: grantUnits, exp: Number(exp), scope, aud, jti: claims.jti };
}

// ---- outcomes ----

// `purchase_pending`: recorded, not final (P-59). `tx_not_found`, `insufficient_confirmations`:
// cannot verify yet, nothing recorded (ID-11). All re-present the same payment, never pay again.
const PENDING_CODES = new Set(['purchase_pending', 'tx_not_found', 'insufficient_confirmations']);

/**
 * What to do with a purchase response (SPEC 8.2, 12; C-61, C-75): granted, retry the same payload
 * later, reclaim with claimSecret, or stop.
 */
export function purchaseOutcome(status, paymentRequired) {
  if (status === 200) return 'granted';
  if (status === 503) return 'retry';
  if (status !== 402) return 'failed';
  const code = refusalCode(paymentRequired);
  if (PENDING_CODES.has(code)) return 'retry';
  if (code === 'payment_already_used') return 'reclaim';
  return 'failed';
}

/**
 * Seconds before re-presenting. `purchase_pending`: at least 30 s, doubling to at most 1 h, and
 * never sooner than Retry-After (SPEC 12). Other transient answers (`tx_not_found`, a 503, a
 * network error): Retry-After when given, else 5 s doubling to 5 min.
 */
export function retryDelaySeconds(attempt, retryAfter, code = 'purchase_pending') {
  const asked = Number.parseInt(retryAfter ?? '', 10);
  const given = Number.isFinite(asked) && asked > 0 ? asked : 0;
  const n = Math.max(0, attempt);
  if (code === 'purchase_pending') {
    const backoff = Math.min(PURCHASE_MIN_RETRY_SECONDS * 2 ** n, PURCHASE_MAX_RETRY_SECONDS);
    return Math.min(PURCHASE_MAX_RETRY_SECONDS, Math.max(backoff, given));
  }
  return Math.min(PURCHASE_MAX_RETRY_SECONDS, given || Math.min(5 * 2 ** n, 300));
}

const DISCARD_CODES = new Set(['pop_invalid', 'pop_expired', 'pop_revoked', 'pop_wrong_audience', 'pop_exhausted']);
const KEEP_CODES = new Set(['pop_scope_mismatch', 'pop_not_accepted', 'conflicting_credentials', 'payload_too_large']);

/** How a token refusal changes local state: discard the token, keep it and do nothing, or none. */
export function tokenAction(code) {
  if (DISCARD_CODES.has(code)) return 'discard';
  if (KEEP_CODES.has(code)) return 'keep';
  return 'none';
}

/** Codes after which buying is the right response (section 12: buy or pay per request). */
export function mayBuyAfter(code) {
  return code === '' || code === 'pop_expired' || code === 'pop_exhausted' || code === 'pop_invalid' || code === 'pop_revoked';
}

/** True if the 402 offers a Lotus entry. */
export function hasLotusOffer(paymentRequired) {
  return paymentRequired.accepts.some(entry => isObject(entry) && isLotusScheme(entry.scheme) && lotusNetwork(entry.network));
}
