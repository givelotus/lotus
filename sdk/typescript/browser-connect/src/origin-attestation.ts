// Discriminated union for origin trust levels across browser-attested,
// domain-attested (/.well-known/lotus-connect.json), and unverified-relayed
// connections (docs/lotus/wallet-relay-connect.md §6).

import { normalizeOrigin } from './protocol.js'

export type OriginAttestation =
  | { readonly kind: 'browser-attested'; readonly origin: string }
  | { readonly kind: 'domain-attested'; readonly origin: string; readonly keyId: string }
  | { readonly kind: 'unverified-relayed'; readonly claimedOrigin?: string; readonly sessionId: string }

export function browserAttestedOrigin(origin: string): Extract<OriginAttestation, { kind: 'browser-attested' }> {
  return Object.freeze({
    kind: 'browser-attested' as const,
    origin: normalizeOrigin(origin),
  })
}

export function domainAttestedOrigin(
  origin: string,
  keyId: string,
): Extract<OriginAttestation, { kind: 'domain-attested' }> {
  const trimmedKeyId = keyId.trim()
  if (!trimmedKeyId) {
    throw new Error('Domain attestation keyId must be a non-empty string.')
  }
  return Object.freeze({
    kind: 'domain-attested' as const,
    origin: normalizeOrigin(origin),
    keyId: trimmedKeyId,
  })
}

export function unverifiedRelayedOrigin(
  sessionId: string,
  claimedOrigin?: string,
): Extract<OriginAttestation, { kind: 'unverified-relayed' }> {
  const trimmedSessionId = sessionId.trim()
  if (!trimmedSessionId) {
    throw new Error('Unverified relayed origin requires a non-empty sessionId.')
  }
  let normalizedClaimed: string | undefined
  if (claimedOrigin !== undefined && claimedOrigin.trim().length > 0) {
    normalizedClaimed = normalizeOrigin(claimedOrigin)
  }
  return Object.freeze({
    kind: 'unverified-relayed' as const,
    ...(normalizedClaimed !== undefined ? { claimedOrigin: normalizedClaimed } : {}),
    sessionId: trimmedSessionId,
  })
}

export function isOriginAttestation(value: unknown): value is OriginAttestation {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const candidate = value as Record<string, unknown>
  if (candidate.kind === 'browser-attested') {
    return typeof candidate.origin === 'string' && candidate.origin.length > 0
  }
  if (candidate.kind === 'domain-attested') {
    return (
      typeof candidate.origin === 'string' &&
      candidate.origin.length > 0 &&
      typeof candidate.keyId === 'string' &&
      candidate.keyId.length > 0
    )
  }
  if (candidate.kind === 'unverified-relayed') {
    return (
      typeof candidate.sessionId === 'string' &&
      candidate.sessionId.length > 0 &&
      (candidate.claimedOrigin === undefined || typeof candidate.claimedOrigin === 'string')
    )
  }
  return false
}

/**
 * Returns `true` only when the attestation permits consulting or persisting
 * per-origin remembered grants (`grants.get(origin)` / `grants.put(...)`).
 *
 * Hard invariant (spec §6.2): `unverified-relayed` MUST NEVER auto-approve
 * from `grants.get(origin)` or share browser-attested per-origin allowances.
 */
export function canConsultOriginGrants(attestation: OriginAttestation): boolean {
  return attestation.kind !== 'unverified-relayed'
}
