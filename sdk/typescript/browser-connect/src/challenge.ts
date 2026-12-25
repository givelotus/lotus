import {
  AUTH_ACTIONS,
  AUTH_MAX_LIFETIME_MS,
  AUTH_NONCE_RE,
  BROWSER_CONNECT_AUTH_TAG,
  formatChainAddressLines,
  parseTimestamp,
} from './protocol.js'
import { type AuthChallengeParams, type WalletAuthenticateAction } from './types.js'

export function normalizeAuthOrigin(origin: string): string {
  if (typeof origin !== 'string' || origin.trim().length === 0) {
    throw new Error('Authentication origin is required.')
  }
  let url: URL
  try {
    url = new URL(origin.trim())
  } catch {
    throw new Error('Invalid authentication origin.')
  }
  const isLocalhost =
    url.protocol === 'http:' &&
    (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]')
  if (url.protocol !== 'https:' && !isLocalhost) {
    throw new Error('Authentication origin must use HTTPS (or localhost HTTP).')
  }
  return url.origin
}

export function validateAuthNonce(nonce: string): string {
  if (typeof nonce !== 'string' || !AUTH_NONCE_RE.test(nonce)) {
    throw new Error('Authentication nonce must match ^[A-Za-z0-9_-]{32,128}$.')
  }
  const distinctChars = new Set(nonce).size
  if (distinctChars < 4) {
    throw new Error('Authentication nonce has insufficient entropy.')
  }
  return nonce
}

export function buildAuthChallenge(params: AuthChallengeParams): string {
  const canonicalOrigin = normalizeAuthOrigin(params.origin)
  const canonicalNonce = validateAuthNonce(params.nonce)

  const issuedAtMs = parseTimestamp(params.issuedAt)
  const expiresAtMs = parseTimestamp(params.expiresAt)
  if (expiresAtMs <= issuedAtMs) {
    throw new Error('Authentication expiresAt must be after issuedAt.')
  }
  if (expiresAtMs - issuedAtMs > AUTH_MAX_LIFETIME_MS) {
    throw new Error('Authentication lifetime must not exceed 10 minutes.')
  }

  const action: WalletAuthenticateAction = params.action ?? 'login'
  if (!AUTH_ACTIONS.includes(action)) {
    throw new Error(`Unsupported authentication action: ${String(action)}`)
  }

  return [
    BROWSER_CONNECT_AUTH_TAG,
    `origin:${canonicalOrigin}`,
    `nonce:${canonicalNonce}`,
    `issuedAt:${params.issuedAt}`,
    `expiresAt:${params.expiresAt}`,
    `action:${action}`,
    ...formatChainAddressLines(params.chainAddresses),
  ].join('\n')
}
