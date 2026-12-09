import { normalizeAuthOrigin, validateAuthNonce } from './challenge.js';
import {
  BrowserConnectError,
  type CustomerInfoField,
} from './types.js';

export const DEFAULT_UNIVERSAL_LINK_ORIGIN = 'https://xpi.cash' as const;
export const DEFAULT_AUTH_UNIVERSAL_BASE = 'https://xpi.cash/a' as const;
export const DEFAULT_PAYMENT_UNIVERSAL_BASE = 'https://xpi.cash/s' as const;
export const MAX_UNIVERSAL_LINK_BYTES = 2048;
export const MAX_UNIVERSAL_TTL_MS = 10 * 60_000;

export type UniversalAuthAction = 'login' | 'signup' | 'link' | 'payout' | 'login+payout';
export type UniversalResponseMode = 'fragment' | 'post';
export type UniversalDestinationKind = 'address' | 'payment-code';

const ALLOWED_UNIVERSAL_ACTIONS: readonly UniversalAuthAction[] = [
  'login',
  'signup',
  'link',
  'payout',
  'login+payout',
];

export interface BuildAuthUniversalLinkOptions {
  /** Base Universal Link URL (defaults to `https://xpi.cash/a`). */
  baseUrl?: string;
  /** Requested action (defaults to `'login'`). */
  action?: UniversalAuthAction;
  /** Canonical requesting RP HTTPS origin (e.g. `https://lotus.net`). */
  origin: string;
  /** Exact HTTPS callback URL on the same origin as `origin`. */
  callback: string;
  /** Same-device fragment bounce-back or cross-device HTTPS POST (default `'fragment'`). */
  responseMode?: UniversalResponseMode;
  /** Opaque CSRF correlation state token (`<= 128` chars). */
  state: string;
  /** Single-use server challenge (required for `login`, `signup`, `link`, `login+payout`). */
  nonce?: string;
  /** RFC 3339 UTC timestamp (defaults to `new Date().toISOString()` when signature required). */
  issuedAt?: string;
  /** RFC 3339 UTC expiry timestamp (defaults to `issuedAt + 5 min`, max TTL 10 min). */
  expiresAt?: string;
  /** Optional single-line human-readable prompt (`<= 280` chars). */
  statement?: string;
  /** Single target CAIP-2 chain ID for payout return. */
  chainId?: string;
  /** Multiple target CAIP-2 chain IDs (`1..8` entries). */
  requestedChains?: string[];
  /** Requested payout destination kind (`'address'` or `'payment-code'`). */
  destinationKind?: UniversalDestinationKind;
  /** Optional off-chain customer profile fields. */
  requestedFields?: CustomerInfoField[];
  /** Optional subset of `requestedFields` required by the RP. */
  requiredFields?: CustomerInfoField[];
  /** Permit `http://localhost` / `http://127.0.0.1` in local development builds only. */
  allowLoopback?: boolean;
}

export type ParsedAuthFragmentResponse =
  | {
      status: 'ok';
      state: string | null;
      result: Record<string, unknown>;
    }
  | {
      status: 'error';
      state: string | null;
      code: string;
      message: string;
    };

export interface BuildPaymentUniversalLinkOptions {
  /** Base Universal Link URL (defaults to `https://xpi.cash/s`). */
  baseUrl?: string;
  /** Recipient Lotus address (`xpi1...`) or reusable Payment Code. */
  to: string;
  /** Optional exact payment amount in decimal XPI (up to 6 fractional digits). */
  amount?: string | number;
  /** Optional CAIP-2 chain identifier. */
  chainId?: string;
  /** Optional short untrusted display memo (`<= 140` chars). */
  memo?: string;
  /** Requesting merchant HTTPS origin (required when `callback` is provided). */
  origin?: string;
  /** Optional same-origin HTTPS receipt callback URL. */
  callback?: string;
  /** Receipt delivery mode (`'fragment'` or `'post'`). */
  responseMode?: UniversalResponseMode;
  /** Opaque CSRF token (required when `callback` is provided). */
  state?: string;
  /** Whether the wallet broadcasts the transaction (default `true`). */
  broadcast?: boolean;
  /** Optional RP invoice / intent ID (`<= 128` chars). */
  intentId?: string;
  /** Optional RFC 3339 UTC quote expiry timestamp. */
  expiresAt?: string;
  /** Optional off-chain customer profile fields requested at checkout. */
  requestedCustomerInfo?: CustomerInfoField[];
  /** Permit `http://localhost` / `http://127.0.0.1` in local development builds only. */
  allowLoopback?: boolean;
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1';
}

function validateOriginAndCallback(
  rawOrigin: string,
  rawCallback: string,
  allowLoopback: boolean,
): { origin: string; callback: string } {
  let origin: string;
  try {
    origin = normalizeAuthOrigin(rawOrigin);
  } catch (err) {
    throw new BrowserConnectError(
      'INVALID_REQUEST',
      err instanceof Error ? err.message : 'Invalid requesting origin.',
    );
  }
  const originUrl = new URL(origin);
  if (
    originUrl.protocol !== 'https:' &&
    !(allowLoopback && originUrl.protocol === 'http:' && isLoopbackHost(originUrl.hostname))
  ) {
    throw new BrowserConnectError('INVALID_REQUEST', 'Requesting origin must use HTTPS.');
  }

  let callbackUrl: URL;
  try {
    callbackUrl = new URL(rawCallback.trim());
  } catch {
    throw new BrowserConnectError('INVALID_REQUEST', 'Callback must be a valid URL.');
  }
  if (
    callbackUrl.username ||
    callbackUrl.password ||
    callbackUrl.hash ||
    (callbackUrl.protocol !== 'https:' &&
      !(allowLoopback && callbackUrl.protocol === 'http:' && isLoopbackHost(callbackUrl.hostname)))
  ) {
    throw new BrowserConnectError(
      'INVALID_REQUEST',
      'Callback must be a clean HTTPS URL without credentials or fragments.',
    );
  }
  if (callbackUrl.origin !== originUrl.origin) {
    throw new BrowserConnectError(
      'INVALID_REQUEST',
      'Callback URL origin must match the requesting origin.',
    );
  }
  if (callbackUrl.toString().length > 512) {
    throw new BrowserConnectError('INVALID_REQUEST', 'Callback URL exceeds 512 characters.');
  }
  return { origin, callback: callbackUrl.toString() };
}

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

function decodeBase64UrlToUtf8(encoded: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(encoded) || encoded.length % 4 === 1) {
    throw new BrowserConnectError('INVALID_RESPONSE', 'Malformed base64url result payload.');
  }
  const base64 = encoded.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (encoded.length % 4)) % 4);
  if (typeof globalThis.atob === 'function') {
    const binary = globalThis.atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  }
  throw new BrowserConnectError('UNSUPPORTED_ENVIRONMENT', 'No base64 decoder available.');
}

/**
 * Build a normative `browser-connect/1` `/auth` Universal Link (defaulting to
 * `https://xpi.cash/a`) for Sign in with Vase, Payout-Address Return, or
 * combined `login+payout`.
 */
export function buildAuthUniversalLink(options: BuildAuthUniversalLinkOptions): string {
  const allowLoopback = Boolean(options.allowLoopback);
  const action: UniversalAuthAction = options.action ?? 'login';
  if (!ALLOWED_UNIVERSAL_ACTIONS.includes(action)) {
    throw new BrowserConnectError('INVALID_REQUEST', `Unsupported auth action: ${String(action)}`);
  }

  const { origin, callback } = validateOriginAndCallback(
    options.origin,
    options.callback,
    allowLoopback,
  );

  const state = (options.state ?? '').trim();
  if (!state || state.length > 128) {
    throw new BrowserConnectError('INVALID_REQUEST', 'state is required and must be <= 128 characters.');
  }

  const responseMode: UniversalResponseMode = options.responseMode ?? 'fragment';
  if (responseMode !== 'fragment' && responseMode !== 'post') {
    throw new BrowserConnectError('INVALID_REQUEST', `Unsupported responseMode: ${String(responseMode)}`);
  }

  const requiresSignature = action !== 'payout';
  let nonce: string | undefined;
  if (options.nonce !== undefined && options.nonce.trim().length > 0) {
    try {
      nonce = validateAuthNonce(options.nonce);
    } catch (err) {
      throw new BrowserConnectError(
        'INVALID_REQUEST',
        err instanceof Error ? err.message : 'Invalid nonce.',
      );
    }
  } else if (requiresSignature) {
    throw new BrowserConnectError('INVALID_REQUEST', `action=${action} requires a nonce.`);
  }

  const nowMs = Date.now();
  const issuedAt = options.issuedAt ?? (requiresSignature ? new Date(nowMs).toISOString() : undefined);
  const issuedAtMs = issuedAt ? Date.parse(issuedAt) : nowMs;
  if (issuedAt && Number.isNaN(issuedAtMs)) {
    throw new BrowserConnectError('INVALID_REQUEST', 'issuedAt must be a valid RFC 3339 timestamp.');
  }

  const expiresAt = options.expiresAt ?? new Date(issuedAtMs + 5 * 60_000).toISOString();
  const expiresAtMs = Date.parse(expiresAt);
  if (Number.isNaN(expiresAtMs) || expiresAtMs <= issuedAtMs) {
    throw new BrowserConnectError('INVALID_REQUEST', 'expiresAt must be after issuedAt.');
  }
  if (expiresAtMs - issuedAtMs > MAX_UNIVERSAL_TTL_MS) {
    throw new BrowserConnectError('INVALID_REQUEST', 'expiresAt TTL must not exceed 10 minutes.');
  }

  if (options.statement !== undefined) {
    if (options.statement.length > 280 || /[\r\n\x00-\x1f]/.test(options.statement)) {
      throw new BrowserConnectError(
        'INVALID_REQUEST',
        'statement must be single-line UTF-8 and at most 280 characters.',
      );
    }
  }

  const base = new URL(options.baseUrl ?? DEFAULT_AUTH_UNIVERSAL_BASE);
  base.searchParams.set('v', '1');
  base.searchParams.set('action', action);
  base.searchParams.set('origin', origin);
  if (nonce) base.searchParams.set('nonce', nonce);
  if (issuedAt) base.searchParams.set('issuedAt', issuedAt);
  base.searchParams.set('expiresAt', expiresAt);
  base.searchParams.set('callback', callback);
  base.searchParams.set('responseMode', responseMode);
  base.searchParams.set('state', state);
  if (options.statement) base.searchParams.set('statement', options.statement);
  if (options.chainId) base.searchParams.set('chainId', options.chainId.trim());
  if (options.requestedChains && options.requestedChains.length > 0) {
    if (options.requestedChains.length > 8) {
      throw new BrowserConnectError('INVALID_REQUEST', 'requestedChains may contain at most 8 chains.');
    }
    base.searchParams.set('requestedChains', options.requestedChains.join(','));
  }
  if (options.destinationKind) {
    base.searchParams.set('destinationKind', options.destinationKind);
  }
  if (options.requestedFields && options.requestedFields.length > 0) {
    base.searchParams.set('requestedFields', options.requestedFields.join(','));
  }
  if (options.requiredFields && options.requiredFields.length > 0) {
    base.searchParams.set('requiredFields', options.requiredFields.join(','));
  }

  const built = base.toString();
  if (utf8ByteLength(built) > MAX_UNIVERSAL_LINK_BYTES) {
    throw new BrowserConnectError('INVALID_REQUEST', 'Universal Link exceeds 2048 bytes.');
  }
  return built;
}

/**
 * Parse a `responseMode=fragment` callback hash returned to the relying party:
 * - Success: `#state=<urlenc>&status=ok&result=<base64url-json>`
 * - Error:   `#state=<urlenc>&status=error&code=<ERROR_CODE>&message=<urlenc>`
 */
export function parseAuthFragmentResponse(hash: string): ParsedAuthFragmentResponse {
  const raw = String(hash ?? '').trim();
  const stripped = raw.startsWith('#') ? raw.slice(1) : raw;
  if (!stripped) {
    throw new BrowserConnectError('INVALID_RESPONSE', 'Callback URL fragment is empty.');
  }
  const params = new URLSearchParams(stripped);
  const status = params.get('status');
  const state = params.get('state');

  if (status === 'ok') {
    const encoded = params.get('result');
    if (!encoded) {
      throw new BrowserConnectError('INVALID_RESPONSE', 'Missing result parameter in callback fragment.');
    }
    const jsonText = decodeBase64UrlToUtf8(encoded);
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonText);
    } catch {
      throw new BrowserConnectError('INVALID_RESPONSE', 'Callback fragment result is not valid JSON.');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new BrowserConnectError('INVALID_RESPONSE', 'Callback fragment result must be a JSON object.');
    }
    return {
      status: 'ok',
      state,
      result: parsed as Record<string, unknown>,
    };
  }

  if (status === 'error') {
    const code = (params.get('code') ?? '').trim();
    if (!code) {
      throw new BrowserConnectError('INVALID_RESPONSE', 'Missing error code in callback fragment.');
    }
    const message = (params.get('message') ?? code).trim();
    return {
      status: 'error',
      state,
      code,
      message,
    };
  }

  throw new BrowserConnectError(
    'INVALID_RESPONSE',
    `Unsupported callback fragment status: ${String(status ?? '')}`,
  );
}

/**
 * Build a normative `browser-connect/1` `/send` Universal Link (defaulting to
 * `https://xpi.cash/s`) for Lotus XPI payments.
 */
export function buildPaymentUniversalLink(options: BuildPaymentUniversalLinkOptions): string {
  const allowLoopback = Boolean(options.allowLoopback);
  const to = (options.to ?? '').trim();
  if (!to || to.length > 128) {
    throw new BrowserConnectError('INVALID_REQUEST', 'Recipient address or payment code (to) is required.');
  }

  let amountStr: string | undefined;
  if (options.amount !== undefined && options.amount !== '') {
    amountStr = typeof options.amount === 'number' ? String(options.amount) : options.amount.trim();
    if (!/^\d+(?:\.\d{1,6})?$/.test(amountStr) || Number(amountStr) <= 0) {
      throw new BrowserConnectError(
        'INVALID_REQUEST',
        'Payment amount must be a positive decimal XPI string with up to 6 decimal places.',
      );
    }
  }

  if (options.memo !== undefined && options.memo.length > 140) {
    throw new BrowserConnectError('INVALID_REQUEST', 'Payment memo must be at most 140 characters.');
  }

  const base = new URL(options.baseUrl ?? DEFAULT_PAYMENT_UNIVERSAL_BASE);
  base.searchParams.set('to', to);
  if (amountStr) base.searchParams.set('amount', amountStr);
  if (options.chainId) base.searchParams.set('chainId', options.chainId.trim());
  if (options.memo) base.searchParams.set('memo', options.memo);

  if (options.callback) {
    if (!options.origin) {
      throw new BrowserConnectError('INVALID_REQUEST', 'origin is required when callback is set.');
    }
    const { origin, callback } = validateOriginAndCallback(
      options.origin,
      options.callback,
      allowLoopback,
    );
    const state = (options.state ?? '').trim();
    if (!state || state.length > 128) {
      throw new BrowserConnectError('INVALID_REQUEST', 'state is required when callback is set.');
    }
    base.searchParams.set('origin', origin);
    base.searchParams.set('callback', callback);
    base.searchParams.set('responseMode', options.responseMode ?? 'fragment');
    base.searchParams.set('state', state);
  } else if (options.origin) {
    base.searchParams.set('origin', normalizeAuthOrigin(options.origin));
  }

  if (options.broadcast !== undefined) {
    base.searchParams.set('broadcast', options.broadcast ? 'true' : 'false');
  }
  if (options.intentId) base.searchParams.set('intentId', options.intentId.trim());
  if (options.expiresAt) {
    if (Number.isNaN(Date.parse(options.expiresAt))) {
      throw new BrowserConnectError('INVALID_REQUEST', 'expiresAt must be a valid RFC 3339 timestamp.');
    }
    base.searchParams.set('expiresAt', options.expiresAt);
  }
  if (options.requestedCustomerInfo && options.requestedCustomerInfo.length > 0) {
    base.searchParams.set('requestedCustomerInfo', options.requestedCustomerInfo.join(','));
  }

  const built = base.toString();
  if (utf8ByteLength(built) > MAX_UNIVERSAL_LINK_BYTES) {
    throw new BrowserConnectError('INVALID_REQUEST', 'Payment Universal Link exceeds 2048 bytes.');
  }
  return built;
}
