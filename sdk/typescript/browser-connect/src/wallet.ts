// Wallet-side `browser-connect/1` `wallet_authenticate` engine.
//
// Enforces (C1, C3, C6, C7):
// - browser-attested origin only
// - strict JSON parsing on raw string/Uint8Array inputs
// - async narrow `WalletKeyAccess` (`await keys.isUnlocked()`, deferred key access)
// - `grants.get(origin)` checked BEFORE touching `keys` (only for identity-only `login`)
// - optional `AuthApproval.pubkey?` so async WebCrypto/IDB vaults never decrypt pre-consent
// - `assertLive` invoked before approval, before & after signing, and before `grants.put`
// - optional unauthenticated `chainAddresses` & `customerInfo` validated on approval
// - structured `'account_unsupported'` propagation for rootless/unsupported custody

import { deriveSlip13Identity, signAuthChallenge } from './identity.js'
import {
  browserAttestedOrigin,
  canConsultOriginGrants,
  type OriginAttestation,
} from './origin-attestation.js'
import {
  type AuthAction,
  type BrowserConnectResponse,
  createWalletConnectMessages,
  declinedError,
  type CustomerInfoPayload,
  errorResponse,
  formatUtcTimestamp,
  GRANT_LIFETIME_MS,
  normalizeOrigin,
  originDomain,
  parseTimestamp,
  type RequestedCustomerInfo,
  successResponse,
  validateAuthRequest,
  validateChainAddresses,
  validateCustomerInfo,
  type WalletAuthenticateResult,
  WalletConnectError,
} from './protocol.js'
import { DEFAULT_MAX_JSON_BYTES, parseStrictJson } from './strict-json.js'

export {
  browserAttestedOrigin,
  canConsultOriginGrants,
  domainAttestedOrigin,
  isOriginAttestation,
  type OriginAttestation,
  unverifiedRelayedOrigin,
} from './origin-attestation.js'
export {
  checkSessionAllowanceScope,
  matchesSessionAllowanceScope,
  type SessionAllowanceGrantLike,
  type SessionAllowanceMatchContext,
  type SessionAllowanceMatchResult,
} from './protocol.js'

export interface AuthGrant {
  readonly origin: string
  readonly pubkey: string
  readonly createdAt: string
  readonly expiresAt: string
}

export interface GrantStore {
  get(origin: string): AuthGrant | undefined | Promise<AuthGrant | undefined>
  put(grant: AuthGrant): void | Promise<void>
  delete(origin: string): void | Promise<void>
  list(): readonly AuthGrant[] | Promise<readonly AuthGrant[]>
}

export interface KeyValueStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

function isGrant(value: unknown): value is AuthGrant {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const g = value as AuthGrant
  return (
    typeof g.origin === 'string' &&
    typeof g.pubkey === 'string' &&
    /^[0-9a-f]{64}$/.test(g.pubkey) &&
    typeof g.createdAt === 'string' &&
    typeof g.expiresAt === 'string'
  )
}

export function storageGrantStore(storage: KeyValueStorage, namespace: string): GrantStore {
  const key = `browser-connect:auth-grants:1:${namespace}`
  const read = (): AuthGrant[] => {
    try {
      const raw = storage.getItem(key)
      if (!raw) return []
      const parsed = parseStrictJson(raw, 65536)
      return Array.isArray(parsed) ? parsed.filter(isGrant) : []
    } catch {
      return []
    }
  }
  const write = (grants: AuthGrant[]) => {
    if (grants.length === 0) storage.removeItem(key)
    else storage.setItem(key, JSON.stringify(grants))
  }
  return {
    get: origin => read().find(g => g.origin === origin),
    put: grant => write([...read().filter(g => g.origin !== grant.origin), grant]),
    delete: origin => write(read().filter(g => g.origin !== origin)),
    list: () => read(),
  }
}

export function memoryGrantStore(): GrantStore {
  const map = new Map<string, string>()
  return storageGrantStore(
    {
      getItem: k => map.get(k) ?? null,
      setItem: (k, v) => void map.set(k, v),
      removeItem: k => void map.delete(k),
    },
    'memory',
  )
}

export interface AuthApproval {
  readonly origin: string
  readonly domain: string
  /** Origin trust level (`browser-attested`, `domain-attested`, or `unverified-relayed`). */
  readonly originAttestation: OriginAttestation
  readonly action: AuthAction
  /**
   * Optional 64-hex BIP-340 x-only pubkey. Omitted when no unexpired grant
   * candidate exists so async WebCrypto/IDB vaults do not decrypt pre-consent.
   */
  readonly pubkey?: string
  readonly statement?: string
  readonly expiresAt: string
  readonly requestedChains?: readonly string[]
  readonly requestedCustomerInfo?: RequestedCustomerInfo
}

export interface ApprovalDecision {
  readonly approved: boolean
  /** Only honoured for identity-only `login` requests. */
  readonly rememberOrigin?: boolean
  /**
   * Optional wallet-supplied chain addresses (`caip2 -> address`),
   * covered canonically by the BIP-340 challenge signature.
   */
  readonly chainAddresses?: Readonly<Record<string, string>>
  /**
   * Optional UNAUTHENTICATED, wallet-supplied customer profile metadata
   * (`CUSTOMER_INFO_FIELDS` allowlist), outside the 5-field BIP-340 challenge signature.
   */
  readonly customerInfo?: Readonly<CustomerInfoPayload>
}

export interface SignChallengeCapabilityInput {
  readonly origin: string
  readonly nonce: string
  readonly issuedAt: string
  readonly expiresAt: string
  readonly action: AuthAction
  readonly index?: number
  readonly aux?: Uint8Array
  readonly chainAddresses?: Readonly<Record<string, string>>
}

/**
 * Async narrow custody capability (C6).
 * Implement either `derivePublicKey` + `signChallenge` (preferred narrow capability)
 * or `withSeed` (deferred until after explicit user approval unless an unexpired
 * remembered-origin grant candidate exists).
 */
export interface WalletKeyAccess {
  isUnlocked(): boolean | Promise<boolean>
  derivePublicKey?(origin: string, index?: number): string | Promise<string>
  signChallenge?(
    input: SignChallengeCapabilityInput,
  ): WalletAuthenticateResult | Promise<WalletAuthenticateResult>
  withSeed?<T>(use: (seed: Uint8Array) => T | Promise<T>): T | Promise<T>
}

export interface AuthWalletOptions {
  readonly grants: GrantStore
  readonly keys: WalletKeyAccess
  /** Show the approval UI; resolve boolean or ApprovalDecision. Must honour `signal`. */
  readonly approve: (
    approval: AuthApproval,
    signal: AbortSignal,
  ) => Promise<boolean | ApprovalDecision>
  /**
   * Optional live-account / session guard invoked before approval, before & after
   * signing, and immediately before `grants.put` to block account-switch or lock races.
   */
  readonly assertLive?: () => void | Promise<void>
  /** Optional wallet brand name used in error messages (defaults to brand-neutral copy). */
  readonly walletName?: string
  readonly now?: () => number
  readonly aux?: () => Uint8Array
  /** Max UTF-8 bytes when `raw` is a JSON string or Uint8Array. Default 4096. */
  readonly maxBytes?: number
}

export type AuthRequestContext =
  | {
      /** Browser- or extension-runtime-attested origin, never page-supplied. */
      readonly verifiedOrigin: string
      readonly originAttestation?: OriginAttestation
      readonly signal?: AbortSignal
    }
  | {
      readonly originAttestation: OriginAttestation
      readonly verifiedOrigin?: string
      readonly signal?: AbortSignal
    }

function resolveRequestOrigin(
  context: AuthRequestContext,
  messages: Readonly<Record<string, string>>,
): { readonly origin: string; readonly attestation: OriginAttestation } {
  if (context.originAttestation) {
    const att = context.originAttestation
    if (att.kind === 'browser-attested') {
      const origin = normalizeOrigin(att.origin)
      return { origin, attestation: Object.freeze({ kind: 'browser-attested', origin }) }
    }
    if (att.kind === 'domain-attested') {
      const origin = normalizeOrigin(att.origin)
      return {
        origin,
        attestation: Object.freeze({ kind: 'domain-attested', origin, keyId: att.keyId }),
      }
    }
    // `unverified-relayed`: normalize `claimedOrigin` if supplied, else reject auth.
    if (!att.claimedOrigin) {
      throw new WalletConnectError('origin_mismatch', messages.origin_mismatch)
    }
    const origin = normalizeOrigin(att.claimedOrigin)
    return {
      origin,
      attestation: Object.freeze({
        kind: 'unverified-relayed',
        claimedOrigin: origin,
        sessionId: att.sessionId,
      }),
    }
  }
  if (typeof context.verifiedOrigin === 'string') {
    const attestation = browserAttestedOrigin(context.verifiedOrigin)
    return { origin: attestation.origin, attestation }
  }
  throw new WalletConnectError('origin_mismatch', messages.origin_mismatch)
}

async function runAssertLive(
  options: AuthWalletOptions,
  messages: Readonly<Record<string, string>>,
): Promise<void> {
  if (!options.assertLive) return
  try {
    await options.assertLive()
  } catch (error) {
    if (error instanceof WalletConnectError) throw error
    throw new WalletConnectError(
      'disconnected',
      error instanceof Error && error.message ? error.message : messages.disconnected,
    )
  }
}

async function derivePubkeyForOrigin(
  keys: WalletKeyAccess,
  origin: string,
  messages: Readonly<Record<string, string>>,
): Promise<string> {
  if (typeof keys.derivePublicKey === 'function') {
    const pubkey = await keys.derivePublicKey(origin, 0)
    if (typeof pubkey !== 'string' || !/^[0-9a-f]{64}$/.test(pubkey)) {
      throw new WalletConnectError('account_unsupported', messages.account_unsupported)
    }
    return pubkey
  }
  if (typeof keys.withSeed === 'function') {
    return await keys.withSeed(seed => {
      const identity = deriveSlip13Identity(seed, origin, 0)
      try {
        return identity.pubkey
      } finally {
        identity.dispose()
      }
    })
  }
  throw new WalletConnectError('account_unsupported', messages.account_unsupported)
}

async function signWithKeys(
  keys: WalletKeyAccess,
  input: SignChallengeCapabilityInput,
  messages: Readonly<Record<string, string>>,
): Promise<WalletAuthenticateResult> {
  if (typeof keys.signChallenge === 'function') {
    return await keys.signChallenge(input)
  }
  if (typeof keys.withSeed === 'function') {
    return await keys.withSeed(seed =>
      signAuthChallenge({
        seed,
        origin: input.origin,
        nonce: input.nonce,
        issuedAt: input.issuedAt,
        expiresAt: input.expiresAt,
        action: input.action,
        index: input.index ?? 0,
        ...(input.aux ? { aux: input.aux } : {}),
        ...(input.chainAddresses === undefined ? {} : { chainAddresses: input.chainAddresses }),
      }),
    )
  }
  throw new WalletConnectError('account_unsupported', messages.account_unsupported)
}

async function findUnexpiredGrantCandidate(
  options: AuthWalletOptions,
  origin: string,
  now: number,
): Promise<AuthGrant | undefined> {
  const grant = await options.grants.get(origin)
  if (!grant) return undefined
  let expires: number
  try {
    expires = parseTimestamp(grant.expiresAt)
  } catch {
    expires = 0
  }
  if (expires <= now) {
    await options.grants.delete(origin)
    return undefined
  }
  return grant
}

async function approveBefore(
  options: AuthWalletOptions,
  approval: AuthApproval,
  outer: AbortSignal | undefined,
  messages: Readonly<Record<string, string>>,
): Promise<ApprovalDecision> {
  const now = options.now?.() ?? Date.now()
  const controller = new AbortController()
  const remaining = parseTimestamp(approval.expiresAt) - now
  let expired = false
  const timer = setTimeout(() => {
    expired = true
    controller.abort()
  }, Math.max(0, remaining))
  const onAbort = () => controller.abort()
  outer?.addEventListener('abort', onAbort, { once: true })
  try {
    if (outer?.aborted) throw new WalletConnectError('disconnected', messages.disconnected)
    const cancelled = new Promise<never>((_, reject) =>
      controller.signal.addEventListener(
        'abort',
        () =>
          reject(
            new WalletConnectError(
              expired ? 'expired' : 'disconnected',
              expired ? messages.expired : messages.disconnected,
            ),
          ),
        { once: true },
      ),
    )
    const rawDecision = await Promise.race([options.approve(approval, controller.signal), cancelled])
    const decision: ApprovalDecision =
      typeof rawDecision === 'boolean' ? { approved: rawDecision } : rawDecision
    if (!decision.approved) throw declinedError({ method: 'wallet_authenticate' }, options.walletName)
    return decision
  } finally {
    clearTimeout(timer)
    outer?.removeEventListener('abort', onAbort)
    controller.abort()
  }
}

function extractRequestId(raw: unknown): string {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return ''
  const id = (raw as { id?: unknown }).id
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(id) ? id : ''
}

/**
 * Handle one `browser-connect/1` `wallet_authenticate` or `wallet_disconnect`
 * request (object or raw UTF-8 JSON `string | Uint8Array`).
 * Always resolves to a response envelope.
 */
export async function handleAuthRequest(
  raw: unknown,
  context: AuthRequestContext,
  options: AuthWalletOptions,
): Promise<BrowserConnectResponse> {
  const messages = createWalletConnectMessages(options.walletName)
  let parsedRaw: unknown = raw
  if (typeof raw === 'string' || raw instanceof Uint8Array) {
    try {
      parsedRaw = parseStrictJson(raw, options.maxBytes ?? DEFAULT_MAX_JSON_BYTES)
    } catch (error) {
      return errorResponse(
        '',
        new WalletConnectError(
          'invalid_request',
          error instanceof Error ? error.message : messages.invalid_request,
        ),
        options.walletName,
      )
    }
  }
  const id = extractRequestId(parsedRaw)
  try {
    const { origin, attestation } = resolveRequestOrigin(context, messages)
    const allowOriginGrants = canConsultOriginGrants(attestation)
    const now = options.now?.() ?? Date.now()
    const request = validateAuthRequest(parsedRaw, now, options.maxBytes)

    if (request.method === 'wallet_disconnect') {
      // Unverified relayed peers MUST NOT delete browser-attested origin grants.
      if (allowOriginGrants) {
        await options.grants.delete(origin)
      }
      return successResponse(id, { disconnected: true })
    }

    if (!(await options.keys.isUnlocked())) {
      throw new WalletConnectError('wallet_locked', messages.wallet_locked)
    }
    // Checkpoint 1: guard account-switch / lock races before approval/grant lookup.
    await runAssertLive(options, messages)

    const hasScopeExpansion = Boolean(
      (request.requestedChains && request.requestedChains.length > 0) ||
        (request.requestedCustomerInfo && request.requestedCustomerInfo.fields.length > 0),
    )
    // Spec §Reconnection and session resumption + lotus-relay/v1 §6.2:
    // remembered-origin auto-approval is permitted ONLY for identity-only
    // `action: "login"` requests on attested origins (NEVER `unverified-relayed`).
    const canAutoApprove = allowOriginGrants && request.action === 'login' && !hasScopeExpansion

    // Check `grants.get(origin)` BEFORE touching `options.keys` (C6).
    // Only derive `pubkey` pre-consent if an unexpired grant candidate exists.
    let existing: AuthGrant | undefined
    let preConsentPubkey: string | undefined
    if (canAutoApprove) {
      const candidate = await findUnexpiredGrantCandidate(options, origin, now)
      if (candidate) {
        preConsentPubkey = await derivePubkeyForOrigin(options.keys, origin, messages)
        if (candidate.pubkey === preConsentPubkey) {
          existing = candidate
        } else {
          await options.grants.delete(origin)
        }
      }
    }

    let rememberOrigin = false
    let decisionChainAddresses: Readonly<Record<string, string>> | undefined
    let decisionCustomerInfo: Readonly<CustomerInfoPayload> | undefined

    if (!existing) {
      const decision = await approveBefore(
        options,
        Object.freeze({
          origin,
          domain: originDomain(origin),
          originAttestation: attestation,
          action: request.action,
          ...(preConsentPubkey === undefined ? {} : { pubkey: preConsentPubkey }),
          ...(request.statement === undefined ? {} : { statement: request.statement }),
          expiresAt: request.expiresAt,
          ...(request.requestedChains ? { requestedChains: request.requestedChains } : {}),
          ...(request.requestedCustomerInfo
            ? { requestedCustomerInfo: request.requestedCustomerInfo }
            : {}),
        }),
        context.signal,
        messages,
      )
      rememberOrigin = Boolean(decision.rememberOrigin && canAutoApprove)
      decisionChainAddresses = validateChainAddresses(decision.chainAddresses)
      decisionCustomerInfo = validateCustomerInfo(decision.customerInfo)
    } else if (context.signal?.aborted) {
      throw new WalletConnectError('disconnected', messages.disconnected)
    }

    const signNow = options.now?.() ?? Date.now()
    if (parseTimestamp(request.expiresAt) <= signNow) {
      throw new WalletConnectError('expired', messages.expired)
    }
    if (!(await options.keys.isUnlocked())) {
      throw new WalletConnectError('wallet_locked', messages.wallet_locked)
    }
    // Checkpoint 2: guard account-switch / lock races immediately before signing.
    await runAssertLive(options, messages)

    const signed = await signWithKeys(
      options.keys,
      {
        origin,
        nonce: request.nonce,
        issuedAt: request.issuedAt,
        expiresAt: request.expiresAt,
        action: request.action,
        ...(options.aux ? { aux: options.aux() } : {}),
        ...(decisionChainAddresses === undefined ? {} : { chainAddresses: decisionChainAddresses }),
      },
      messages,
    )

    // Checkpoint 3: guard account-switch / lock races immediately after signing.
    await runAssertLive(options, messages)

    const mergedChainAddresses = decisionChainAddresses ?? validateChainAddresses(signed.chainAddresses)
    const mergedCustomerInfo = decisionCustomerInfo ?? validateCustomerInfo(signed.customerInfo)
    const result: WalletAuthenticateResult = Object.freeze({
      scheme: signed.scheme,
      pubkey: signed.pubkey,
      signature: signed.signature,
      origin: signed.origin,
      nonce: signed.nonce,
      issuedAt: signed.issuedAt,
      expiresAt: signed.expiresAt,
      action: signed.action,
      ...(mergedChainAddresses === undefined ? {} : { chainAddresses: mergedChainAddresses }),
      ...(mergedCustomerInfo === undefined ? {} : { customerInfo: mergedCustomerInfo }),
    })

    if (rememberOrigin && !existing) {
      // Checkpoint 4: guard account-switch / lock races immediately before `grants.put`.
      await runAssertLive(options, messages)
      await options.grants.put({
        origin,
        pubkey: result.pubkey,
        createdAt: formatUtcTimestamp(signNow),
        expiresAt: formatUtcTimestamp(signNow + GRANT_LIFETIME_MS),
      })
    }

    return successResponse(id, result)
  } catch (error) {
    return errorResponse(id, error, options.walletName)
  }
}
