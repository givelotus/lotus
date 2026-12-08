import {
  ALLOWED_AUTH_ACTIONS,
  BROWSER_CONNECT_AUTH_TAG,
  type AuthChallengeParams,
  type WalletAuthenticateAction,
} from './types.js';

const HEX_ONLY_RE = /^[0-9a-f]+$/i;
const BASE64_ONLY_RE = /^[A-Za-z0-9+/_=-]+$/;
const PRINTABLE_ASCII_NO_SPACE_RE = /^[\x21-\x7e]+$/;

export function normalizeAuthOrigin(origin: string): string {
  if (typeof origin !== 'string' || origin.trim().length === 0) {
    throw new Error('Authentication origin is required.');
  }
  let url: URL;
  try {
    url = new URL(origin.trim());
  } catch {
    throw new Error('Invalid authentication origin.');
  }
  const isLocalhost =
    url.protocol === 'http:' &&
    (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]');
  if (url.protocol !== 'https:' && !isLocalhost) {
    throw new Error('Authentication origin must use HTTPS (or localhost HTTP).');
  }
  return url.origin;
}

export function validateAuthNonce(nonce: string): string {
  if (typeof nonce !== 'string') {
    throw new Error('Authentication nonce must be a string.');
  }
  const trimmed = nonce.trim();
  if (!PRINTABLE_ASCII_NO_SPACE_RE.test(trimmed)) {
    throw new Error('Authentication nonce must contain only printable ASCII characters without whitespace.');
  }
  if (HEX_ONLY_RE.test(trimmed)) {
    if (trimmed.length < 32) {
      throw new Error('Hex authentication nonce must be at least 32 characters (128 bits of entropy).');
    }
  } else if (BASE64_ONLY_RE.test(trimmed)) {
    if (trimmed.length < 22) {
      throw new Error('Base64 authentication nonce must be at least 22 characters (128 bits of entropy).');
    }
  } else if (trimmed.length < 16) {
    throw new Error('Authentication nonce must be at least 16 characters.');
  }

  const distinctChars = new Set(trimmed).size;
  if (distinctChars < 4) {
    throw new Error('Authentication nonce has insufficient entropy.');
  }
  return trimmed;
}

export function buildAuthChallenge(params: AuthChallengeParams): string {
  const canonicalOrigin = normalizeAuthOrigin(params.origin);
  const canonicalNonce = validateAuthNonce(params.nonce);

  if (typeof params.issuedAt !== 'string' || Number.isNaN(Date.parse(params.issuedAt))) {
    throw new Error('Authentication issuedAt must be a valid RFC 3339 timestamp.');
  }
  if (typeof params.expiresAt !== 'string' || Number.isNaN(Date.parse(params.expiresAt))) {
    throw new Error('Authentication expiresAt must be a valid RFC 3339 timestamp.');
  }
  if (Date.parse(params.expiresAt) <= Date.parse(params.issuedAt)) {
    throw new Error('Authentication expiresAt must be after issuedAt.');
  }

  const action: WalletAuthenticateAction = params.action ?? 'login';
  if (!ALLOWED_AUTH_ACTIONS.includes(action)) {
    throw new Error(`Unsupported authentication action: ${String(action)}`);
  }

  return [
    BROWSER_CONNECT_AUTH_TAG,
    `origin:${canonicalOrigin}`,
    `nonce:${canonicalNonce}`,
    `issuedAt:${params.issuedAt}`,
    `expiresAt:${params.expiresAt}`,
    `action:${action}`,
  ].join('\n');
}
