import { formatAtomsInput, parseLiveAmount } from './live-amount.js';

// A 32-byte, unpadded base64url token uses four data bits in its final character.
const receiptPath = /^\/r\/[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const addressText = /^[A-Za-z0-9]{1,128}$/;
const amountText = /^\d{1,13}(?:\.\d{1,6})?$/;
const lotusRawAddressRe = /^(xpi|txpi|rxpi)1[023456789acdefghjklmnpqrstuvwxyz]{38,118}$/;
const bip47PaymentCodeRe = /^PM8T[1-9A-HJ-NP-Za-km-z]{108,116}$/;
const pairSessionRe = /^[0-9a-f]{32}$/i;
const urlSafeTokenRe = /^[A-Za-z0-9._~-]+$/;

export const MAX_UNIVERSAL_LINK_BYTES = 2048;
export const MAX_UNIVERSAL_TTL_MS = 10 * 60_000;
export const UNIVERSAL_LINK_HOSTS = Object.freeze({
  'xpi.cash': Object.freeze({ '/s': 'send', '/a': 'auth', '/p': 'pair', '/w': 'connect' }),
  'wallet.lotus.net': Object.freeze({ '/send': 'send', '/auth': 'auth', '/pair': 'pair', '/connect': 'connect' }),
});
const ALLOWED_AUTH_ACTIONS = new Set(['login', 'signup', 'link', 'payout', 'login+payout']);
const ALLOWED_RESPONSE_MODES = new Set(['fragment', 'post']);
const ALLOWED_SEND_RESPONSE_MODES = new Set(['fragment', 'query', 'post']);
const ALLOWED_DESTINATION_KINDS = new Set(['address', 'payment-code']);
const UNIVERSAL_SEND_PARAM_KEYS = new Set([
  'address',
  'chainId',
  'memo',
  'label',
  'callback',
  'origin',
  'state',
  'responseMode',
  'intentId',
  'expiresAt',
  'broadcast',
  'requestedCustomerInfo',
  'tokenId',
  'asset',
]);
const FORBIDDEN_PAIR_PARAMS = new Set(['pin', 'seed', 'mnemonic', 'privkey', 'privatekey', 'secret', 'key']);

function createIntentError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function isLoopbackHost(hostname) {
  const lower = String(hostname ?? '').toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1';
}

function isPermittedHttpsUrl(url, allowLoopback = false) {
  return url.protocol === 'https:'
    || (allowLoopback && url.protocol === 'http:' && isLoopbackHost(url.hostname));
}

function classifyRecipient(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 128) return null;
  if (bip47PaymentCodeRe.test(trimmed)) return 'payment-code';
  const lower = trimmed.toLowerCase();
  if (!lotusRawAddressRe.test(lower)) return null;
  const split = lower.lastIndexOf('1');
  const body = lower.slice(split + 1);
  return body.length === 112 && body[0] === 'z' ? 'payment-code' : 'address';
}

function parseStrictOrigin(rawOrigin, allowLoopback = false) {
  if (typeof rawOrigin !== 'string' || !rawOrigin.trim() || rawOrigin.trim().length > 256) {
    throw createIntentError('ORIGIN_MISMATCH', 'A valid HTTPS origin is required.');
  }
  const trimmed = rawOrigin.trim();
  const url = absoluteURL(trimmed);
  if (!url || url.username || url.password || !isPermittedHttpsUrl(url, allowLoopback) || trimmed !== url.origin) {
    throw createIntentError('ORIGIN_MISMATCH', 'Origin must be a canonical HTTPS origin.');
  }
  return url;
}

function parseStrictCallback(rawCallback, originUrl, allowLoopback = false) {
  if (typeof rawCallback !== 'string' || !rawCallback.trim() || rawCallback.trim().length > 512) {
    throw createIntentError('CALLBACK_REJECTED', 'A valid HTTPS callback URL is required.');
  }
  const trimmed = rawCallback.trim();
  const url = absoluteURL(trimmed);
  if (
    !url
    || url.username
    || url.password
    || url.hash
    || !isPermittedHttpsUrl(url, allowLoopback)
    || url.origin !== originUrl.origin
  ) {
    throw createIntentError('CALLBACK_REJECTED', 'Callback URL must be an HTTPS URL matching the requesting origin.');
  }
  return url.toString();
}

function splitCsvParam(value) {
  if (typeof value !== 'string' || !value.trim()) return [];
  return value.split(',').map((item) => item.trim()).filter(Boolean);
}

function readFields(query, allowed) {
  if (!query || query.length > 2048) throw new Error('Open the payment link again from checkout.');
  const fields = new Map();
  for (const field of query.split('&')) {
    const equals = field.indexOf('=');
    const key = field.slice(0, equals);
    if (equals < 1 || !allowed.includes(key) || fields.has(key)) throw new Error('Invalid payment link fields.');
    try {
      fields.set(key, decodeURIComponent(field.slice(equals + 1)));
    } catch {
      throw new Error('Invalid payment link encoding.');
    }
  }
  return fields;
}

function readPayment(recipient, amount) {
  if (!recipient || recipient !== recipient.trim() || !addressText.test(recipient)) {
    throw new Error('Enter a valid Lotus address.');
  }
  if (!amount || amount !== amount.trim() || !amountText.test(amount)) {
    throw new Error('Enter an amount in XPI with up to six decimal places.');
  }
  return { recipient, amount: formatAtomsInput(parseLiveAmount(amount)) };
}

function absoluteURL(raw) {
  try { return new URL(raw); } catch { return null; }
}

function permittedScheme(url) {
  return url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === 'localhost');
}

export function paymentReturnOrigins(setting = '') {
  if (!setting) return new Set();
  return new Set(setting.split(',').map((entry) => {
    const origin = entry.trim();
    const url = absoluteURL(origin);
    if (!url || origin !== url.origin || !permittedScheme(url)) {
      throw new Error('Configure exact HTTPS payment return origins or literal localhost HTTP origins.');
    }
    return origin;
  }));
}

export function parseSendPaymentIntent(search, hasFragment, origins) {
  if (hasFragment || !search.startsWith('?')) throw new Error('Open the payment link again from checkout.');
  const fields = readFields(search.slice(1), ['to', 'amount', 'return']);
  const payment = readPayment(fields.get('to'), fields.get('amount'));
  let returnTo;
  if (fields.has('return')) {
    const raw = fields.get('return');
    const url = absoluteURL(raw);
    if (!url || !permittedScheme(url) || !origins.has(url.origin) || !receiptPath.test(url.pathname)
        || raw !== url.origin + url.pathname) {
      throw new Error('The receipt site in this payment link isn’t trusted. Open checkout again.');
    }
    returnTo = Object.freeze({ href: raw, origin: url.origin });
  }
  return Object.freeze({ ...payment, returnTo, source: 'intent' });
}

export function parseLotusPaymentUri(raw) {
  const uri = raw.trim();
  if (!/^lotus:/i.test(uri)) return null;
  const match = /^lotus:([A-Za-z0-9]{1,128})(?:\?([^#]+))?$/i.exec(uri);
  if (!match) throw new Error('Paste a valid Lotus address or payment link.');
  if (!match[2]) return { recipient: match[1], amount: '' };
  // A request may carry a label and a message. Vase does not use them, but the payment is still valid.
  const fields = readFields(match[2], ['amount', 'label', 'message']);
  if (!fields.has('amount')) return { recipient: match[1], amount: '' };
  return readPayment(match[1], fields.get('amount'));
}

export function parseSendUniversalLink(url, options = {}) {
  const { allowLoopback = false, now = Date.now() } = options;
  const params = url.searchParams;
  const toParam = params.get('to')?.trim() ?? '';
  const addrParam = params.get('address')?.trim() ?? '';
  if (toParam && addrParam && toParam !== addrParam) {
    throw createIntentError('INVALID_REQUEST', 'Payment link has conflicting recipient fields.');
  }
  const recipient = toParam || addrParam;
  const recipientKind = classifyRecipient(recipient);
  if (!recipient || !recipientKind) {
    throw createIntentError('INVALID_REQUEST', 'Enter a valid Lotus address or payment code.');
  }

  let amount = '';
  const rawAmount = params.get('amount');
  if (rawAmount !== null && rawAmount.trim() !== '') {
    const cleanAmount = rawAmount.trim();
    if (!amountText.test(cleanAmount)) {
      throw createIntentError('INVALID_REQUEST', 'Enter an amount in XPI with up to six decimal places.');
    }
    amount = formatAtomsInput(parseLiveAmount(cleanAmount));
  }

  const chainId = params.get('chainId')?.trim() || undefined;
  const memo = params.get('memo')?.trim() || params.get('label')?.trim() || undefined;
  if (memo && memo.length > 140) {
    throw createIntentError('INVALID_REQUEST', 'Payment memo must be at most 140 characters.');
  }

  const rawBroadcast = params.get('broadcast')?.trim();
  if (rawBroadcast !== undefined && rawBroadcast !== '' && rawBroadcast !== 'true' && rawBroadcast !== 'false') {
    throw createIntentError('INVALID_REQUEST', 'broadcast must be true or false.');
  }
  const broadcast = rawBroadcast !== 'false';

  const intentId = params.get('intentId')?.trim() || undefined;
  if (intentId && (intentId.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(intentId))) {
    throw createIntentError('INVALID_REQUEST', 'Invalid intentId.');
  }

  const expiresAt = params.get('expiresAt')?.trim() || undefined;
  if (expiresAt) {
    const expiresMs = Date.parse(expiresAt);
    if (Number.isNaN(expiresMs)) {
      throw createIntentError('INVALID_REQUEST', 'expiresAt must be a valid RFC 3339 timestamp.');
    }
    if (now > expiresMs) {
      throw createIntentError('EXPIRED_REQUEST', 'This payment request has expired.');
    }
  }

  const rawCallback = params.get('callback')?.trim() || '';
  const rawOrigin = params.get('origin')?.trim() || '';
  let origin;
  let callback;
  let state;
  let responseMode;
  if (rawCallback) {
    const originUrl = parseStrictOrigin(rawOrigin, allowLoopback);
    origin = originUrl.origin;
    callback = parseStrictCallback(rawCallback, originUrl, allowLoopback);
    state = params.get('state')?.trim() || '';
    if (!state || state.length > 128 || !urlSafeTokenRe.test(state)) {
      throw createIntentError('INVALID_REQUEST', 'A valid state token is required when callback is set.');
    }
    responseMode = params.get('responseMode')?.trim() || 'fragment';
    if (!ALLOWED_SEND_RESPONSE_MODES.has(responseMode)) {
      throw createIntentError('INVALID_REQUEST', `Unsupported responseMode: ${responseMode}`);
    }
  } else if (rawOrigin) {
    origin = parseStrictOrigin(rawOrigin, allowLoopback).origin;
  }

  const tokenId = params.get('tokenId')?.trim() || params.get('asset')?.trim() || undefined;
  const requestedCustomerInfo = splitCsvParam(params.get('requestedCustomerInfo'));

  return Object.freeze({
    kind: 'send',
    recipient,
    recipientKind,
    amount,
    chainId,
    memo,
    origin,
    callback,
    responseMode,
    state,
    broadcast,
    intentId,
    expiresAt,
    tokenId,
    requestedCustomerInfo: requestedCustomerInfo.length ? Object.freeze(requestedCustomerInfo) : undefined,
    source: 'universal-link',
  });
}

/**
 * Parse a `/send` page navigation (`location.href` / `location.search`).
 *
 * - Legacy `?to=...&amount=...&return=...` links route through `parseSendPaymentIntent`
 *   (preserving strict return-origin allowlist checks).
 * - `@givelotus/browser-connect` Universal Links (`chainId`, `memo`, `callback`,
 *   `origin`, `state`, `responseMode`, `intentId`, `expiresAt`, `address`, `tokenId`, etc.)
 *   route through `parseSendUniversalLink` so rich checkout links never fail with
 *   "Invalid payment link fields.".
 */
export function parseSendEntryLocation(locationLike, options = {}) {
  const {
    returnOrigins = new Set(),
    allowLoopback = false,
    now = Date.now(),
  } = options;
  const href = typeof locationLike === 'string' ? locationLike : String(locationLike?.href ?? '');
  const url = absoluteURL(href);
  const search = typeof locationLike === 'string'
    ? (url?.search ?? '')
    : String(locationLike?.search ?? url?.search ?? '');
  const hasFragment = href.includes('#');

  if (!search || !search.startsWith('?')) {
    return parseSendPaymentIntent(search, hasFragment, returnOrigins);
  }

  const params = new URLSearchParams(search);
  const hasLegacyReturn = params.has('return');
  let hasUniversalParam = false;
  for (const key of params.keys()) {
    if (UNIVERSAL_SEND_PARAM_KEYS.has(key)) {
      hasUniversalParam = true;
      break;
    }
  }

  if (hasLegacyReturn && !hasUniversalParam) {
    return parseSendPaymentIntent(search, hasFragment, returnOrigins);
  }

  if (hasUniversalParam || (!hasLegacyReturn && (params.has('to') || params.has('address')))) {
    if (!url) {
      throw createIntentError('INVALID_REQUEST', 'Open the payment link again from checkout.');
    }
    const loopback = allowLoopback || isLoopbackHost(url.hostname);
    return parseSendUniversalLink(url, { allowLoopback: loopback, now });
  }

  return parseSendPaymentIntent(search, hasFragment, returnOrigins);
}

/**
 * Build a browser-connect callback redirect URL for a universal-link payment outcome
 * (`status: 'ok'` with `txid`, or `status: 'error'` with `error` on cancel/failure).
 * Respects `responseMode`: `'fragment'` (default) vs `'query'`.
 */
export function buildPaymentCallbackRedirectUrl(request, outcome = {}, options = {}) {
  if (!request?.callback || !request?.state || !request?.origin) return null;
  const allowLoopback = Boolean(options.allowLoopback);
  let originUrl;
  let validatedCallback;
  try {
    originUrl = parseStrictOrigin(request.origin, allowLoopback);
    validatedCallback = parseStrictCallback(request.callback, originUrl, allowLoopback);
  } catch {
    return null;
  }

  const target = new URL(validatedCallback);
  const mode = request.responseMode === 'query' ? 'query' : 'fragment';
  const payload = new URLSearchParams();
  const status = outcome.status === 'ok' ? 'ok' : 'error';
  payload.set('status', status);
  if (status === 'ok') {
    if (outcome.txid) payload.set('txid', String(outcome.txid));
  } else {
    payload.set('error', String(outcome.error || 'user_rejected'));
    if (outcome.errorDescription) {
      payload.set('error_description', String(outcome.errorDescription));
    }
  }
  payload.set('state', String(request.state));
  if (request.intentId) payload.set('intentId', String(request.intentId));

  if (mode === 'query') {
    for (const [k, v] of payload.entries()) {
      target.searchParams.set(k, v);
    }
  } else {
    target.hash = payload.toString();
  }
  return target.toString();
}

export function parseAuthUniversalLink(url, options = {}) {
  const { allowLoopback = false, now = Date.now(), defaultResponseMode = 'fragment' } = options;
  const params = url.searchParams;

  const v = params.get('v')?.trim();
  if (v !== '1') {
    throw createIntentError('INVALID_REQUEST', 'Unsupported authentication link version.');
  }

  const action = params.get('action')?.trim();
  if (!action || !ALLOWED_AUTH_ACTIONS.has(action)) {
    throw createIntentError('INVALID_REQUEST', `Unsupported authentication action: ${action ?? ''}`);
  }

  const originUrl = parseStrictOrigin(params.get('origin'), allowLoopback);
  const origin = originUrl.origin;
  const callback = parseStrictCallback(params.get('callback'), originUrl, allowLoopback);

  const responseMode = params.get('responseMode')?.trim() || defaultResponseMode;
  if (!ALLOWED_RESPONSE_MODES.has(responseMode)) {
    throw createIntentError('INVALID_REQUEST', `Unsupported responseMode: ${responseMode}`);
  }

  const state = params.get('state')?.trim() || '';
  if (!state || state.length > 128 || !urlSafeTokenRe.test(state)) {
    throw createIntentError('INVALID_REQUEST', 'A valid state parameter is required.');
  }

  const requiresSignature = action !== 'payout';
  const nonce = params.get('nonce')?.trim() || undefined;
  if (requiresSignature && !nonce) {
    throw createIntentError('INVALID_REQUEST', `action=${action} requires a nonce.`);
  }
  if (nonce && (nonce.length < 16 || nonce.length > 128 || !urlSafeTokenRe.test(nonce))) {
    throw createIntentError('INVALID_REQUEST', 'Authentication nonce must be 16–128 URL-safe characters.');
  }

  const issuedAt = params.get('issuedAt')?.trim() || undefined;
  if (requiresSignature && !issuedAt) {
    throw createIntentError('INVALID_REQUEST', `action=${action} requires issuedAt.`);
  }
  const issuedMs = issuedAt ? Date.parse(issuedAt) : undefined;
  if (issuedAt && Number.isNaN(issuedMs)) {
    throw createIntentError('INVALID_REQUEST', 'issuedAt must be a valid RFC 3339 timestamp.');
  }

  const expiresAt = params.get('expiresAt')?.trim() || '';
  const expiresMs = Date.parse(expiresAt);
  if (!expiresAt || Number.isNaN(expiresMs)) {
    throw createIntentError('INVALID_REQUEST', 'expiresAt must be a valid RFC 3339 timestamp.');
  }
  if (issuedMs !== undefined) {
    if (expiresMs <= issuedMs || expiresMs - issuedMs > MAX_UNIVERSAL_TTL_MS) {
      throw createIntentError('EXPIRED_REQUEST', 'Authentication request expiry window is invalid.');
    }
  }
  if (now > expiresMs) {
    throw createIntentError('EXPIRED_REQUEST', 'This sign-in request has expired.');
  }

  const statement = params.get('statement') ?? undefined;
  if (statement !== undefined && (statement.length > 280 || Array.from(statement).some((ch) => (ch.codePointAt(0) ?? 0) <= 0x1f))) {
    throw createIntentError('INVALID_REQUEST', 'statement must be single-line UTF-8 up to 280 characters.');
  }

  const chainId = params.get('chainId')?.trim() || undefined;
  const requestedChains = splitCsvParam(params.get('requestedChains'));
  if (requestedChains.length > 8) {
    throw createIntentError('INVALID_REQUEST', 'requestedChains may contain at most 8 chains.');
  }
  if ((action === 'payout' || action === 'login+payout') && !chainId && requestedChains.length === 0) {
    throw createIntentError('INVALID_REQUEST', `action=${action} requires chainId or requestedChains.`);
  }

  const destinationKind = params.get('destinationKind')?.trim() || 'address';
  if (!ALLOWED_DESTINATION_KINDS.has(destinationKind)) {
    throw createIntentError('INVALID_REQUEST', `Unsupported destinationKind: ${destinationKind}`);
  }

  const requestedFields = splitCsvParam(params.get('requestedFields'));
  const requiredFields = splitCsvParam(params.get('requiredFields'));
  for (const field of requiredFields) {
    if (!requestedFields.includes(field)) {
      throw createIntentError('INVALID_REQUEST', 'requiredFields must be a subset of requestedFields.');
    }
  }

  return Object.freeze({
    kind: 'auth',
    v: '1',
    action,
    origin,
    callback,
    responseMode,
    state,
    nonce,
    issuedAt,
    expiresAt,
    statement,
    chainId,
    requestedChains: requestedChains.length ? Object.freeze(requestedChains) : undefined,
    destinationKind,
    requestedFields: requestedFields.length ? Object.freeze(requestedFields) : undefined,
    requiredFields: requiredFields.length ? Object.freeze(requiredFields) : undefined,
    source: url.protocol === 'lotus-auth:' ? 'lotus-auth-uri' : 'universal-link',
  });
}

export function parsePairUniversalLink(url, options = {}) {
  const { allowLoopback = false } = options;
  const params = url.searchParams;
  for (const key of params.keys()) {
    if (FORBIDDEN_PAIR_PARAMS.has(key.toLowerCase())) {
      throw createIntentError('INVALID_REQUEST', 'Pairing links must never contain secrets or PINs.');
    }
  }

  const isScheme = url.protocol === 'vase-pair:';
  let session;
  let bouncer;
  if (isScheme) {
    session = params.get('s')?.trim() || '';
    bouncer = params.get('b')?.trim() || undefined;
  } else {
    const v = params.get('v')?.trim();
    const scheme = params.get('scheme')?.trim();
    if (v !== '1' || scheme !== 'vase-pair:v1') {
      throw createIntentError('INVALID_REQUEST', 'Unsupported device pairing link.');
    }
    session = params.get('session')?.trim() || '';
    bouncer = params.get('bouncer')?.trim() || undefined;
  }

  if (!pairSessionRe.test(session)) {
    throw createIntentError('INVALID_REQUEST', 'Pairing link is missing a valid 32-hex session ID.');
  }

  let canonicalBouncer;
  if (bouncer) {
    canonicalBouncer = parseStrictOrigin(bouncer, allowLoopback).origin;
  }

  return Object.freeze({
    kind: 'pair',
    scheme: 'vase-pair:v1',
    session: session.toLowerCase(),
    bouncer: canonicalBouncer,
    source: isScheme ? 'vase-pair-uri' : 'universal-link',
  });
}

const relayKeyRe = /^[A-Za-z0-9_-]{43}$/;

export function parseConnectUniversalLink(url, options = {}) {
  const { allowLoopback = false } = options;
  const rawHash = url.hash ? url.hash.slice(1) : '';
  if (!rawHash) {
    throw createIntentError('INVALID_REQUEST', 'Vase Connect link is missing its pairing fragment.');
  }
  const params = new URLSearchParams(rawHash);
  const v = params.get('v')?.trim();
  if (v !== '1') {
    throw createIntentError('INVALID_REQUEST', 'Unsupported Vase Connect link version.');
  }
  const key = params.get('k')?.trim() || '';
  if (!relayKeyRe.test(key)) {
    throw createIntentError('INVALID_REQUEST', 'Vase Connect link is missing a valid pairing key.');
  }
  const relay = params.get('r')?.trim() || 'relay.lotus.net';
  if (!relay || relay.length > 256 || /\s/.test(relay)) {
    throw createIntentError('INVALID_REQUEST', 'Invalid relay host in Vase Connect link.');
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(relay) && !/^[A-Za-z0-9.-]+:\d+$/.test(relay)) {
    const relayUrl = absoluteURL(relay);
    if (
      !relayUrl
      || relayUrl.username
      || relayUrl.password
      || !isPermittedHttpsUrl(relayUrl, allowLoopback)
    ) {
      throw createIntentError('INVALID_REQUEST', 'Relay host must use HTTPS.');
    }
  } else {
    const hostUrl = absoluteURL(`https://${relay}`);
    if (!hostUrl || hostUrl.username || hostUrl.password || hostUrl.pathname !== '/' || hostUrl.search || hostUrl.hash) {
      throw createIntentError('INVALID_REQUEST', 'Invalid relay host in Vase Connect link.');
    }
  }

  return Object.freeze({
    kind: 'connect',
    v: '1',
    key,
    relay,
    fragment: `#${rawHash}`,
    uri: url.toString(),
    source: 'universal-link',
  });
}

export function parseUniversalLink(raw, options = {}) {
  if (typeof raw !== 'string') {
    throw createIntentError('INVALID_REQUEST', 'Scan or paste a valid Lotus link, address, or payment code.');
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    throw createIntentError('INVALID_REQUEST', 'Scan or paste a valid Lotus link, address, or payment code.');
  }
  if (new TextEncoder().encode(trimmed).length > MAX_UNIVERSAL_LINK_BYTES) {
    throw createIntentError('INVALID_REQUEST', 'Link exceeds the 2048-byte limit.');
  }

  // 1. lotus-auth://auth/v1?...
  if (/^lotus-auth:/i.test(trimmed)) {
    const url = absoluteURL(trimmed);
    if (!url || url.hostname.toLowerCase() !== 'auth' || url.pathname !== '/v1') {
      throw createIntentError('INVALID_REQUEST', 'Invalid lotus-auth:// link.');
    }
    return parseAuthUniversalLink(url, { ...options, defaultResponseMode: 'post' });
  }

  // 2. vase-pair:v1?s=...
  if (/^vase-pair:/i.test(trimmed)) {
    const url = absoluteURL(trimmed);
    if (!url || url.pathname !== 'v1') {
      throw createIntentError('INVALID_REQUEST', 'Invalid vase-pair:v1 link.');
    }
    return parsePairUniversalLink(url, options);
  }

  // 3. lotus:<address-or-payment-code>[?amount=...]
  if (/^lotus:/i.test(trimmed)) {
    const parsed = parseLotusPaymentUri(trimmed);
    const recipientKind = classifyRecipient(parsed.recipient);
    if (!recipientKind) {
      throw createIntentError('INVALID_REQUEST', 'Enter a valid Lotus address or payment code.');
    }
    return Object.freeze({
      kind: 'send',
      recipient: parsed.recipient,
      recipientKind,
      amount: parsed.amount,
      source: 'lotus-uri',
    });
  }

  // 4. HTTPS Universal Links: https://xpi.cash/{s,a,p,w} and https://wallet.lotus.net/{send,auth,pair,connect}
  if (/^https?:\/\//i.test(trimmed)) {
    const url = absoluteURL(trimmed);
    if (!url || !isPermittedHttpsUrl(url, Boolean(options.allowLoopback))) {
      throw createIntentError('INVALID_REQUEST', 'Unsupported link URL.');
    }
    const host = url.hostname.toLowerCase();
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const routeTable = UNIVERSAL_LINK_HOSTS[host]
      ?? (Array.isArray(options.extraHosts) && options.extraHosts.includes(host)
        ? { '/send': 'send', '/auth': 'auth', '/pair': 'pair', '/connect': 'connect', '/s': 'send', '/a': 'auth', '/p': 'pair', '/w': 'connect' }
        : null);
    const route = routeTable?.[path];
    if (route === 'send') return parseSendUniversalLink(url, options);
    if (route === 'auth') return parseAuthUniversalLink(url, { ...options, defaultResponseMode: 'fragment' });
    if (route === 'pair') return parsePairUniversalLink(url, options);
    if (route === 'connect') return parseConnectUniversalLink(url, options);
    throw createIntentError('INVALID_REQUEST', 'Unrecognized Lotus Universal Link route.');
  }

  // 5. Raw Payment Code or Lotus address
  const recipientKind = classifyRecipient(trimmed);
  if (recipientKind) {
    return Object.freeze({
      kind: 'send',
      recipient: trimmed,
      recipientKind,
      amount: '',
      source: 'raw',
    });
  }

  throw createIntentError('INVALID_REQUEST', 'Unrecognized QR code or Lotus link.');
}


const submittedReceiptKey = 'vase:last-submitted-checkout';
const transactionId = /^[0-9a-f]{64}$/;

export function rememberSubmittedReceipt(txid, storage) {
  if (!transactionId.test(txid)) return false;
  try {
    (storage ?? sessionStorage).setItem(submittedReceiptKey, txid);
    return true;
  } catch {
    return false;
  }
}

export function submittedReceipt(hash, storage) {
  const prefix = '#payments=';
  if (!hash.startsWith(prefix)) return null;
  const txid = hash.slice(prefix.length);
  if (!transactionId.test(txid)) return null;
  try {
    return (storage ?? sessionStorage).getItem(submittedReceiptKey) === txid ? txid : null;
  } catch {
    return null;
  }
}
