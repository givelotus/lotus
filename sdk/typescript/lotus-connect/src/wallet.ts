// Wallet-side `browser-connect/1` `wallet_authenticate` engine.
//
// Enforces:
// - browser-attested origin only
// - SLIP-0013 per-origin BIP-340 signing (zero address/balance disclosure)
// - opt-in remembered-origin guardrails: permitted ONLY for identity-only
//   `action: "login"`, NEVER for `signup`, `link`, or expanded scope
// - lock state enforced before and during approval

import { deriveSlip13Identity, signAuthChallenge } from './identity.ts'
import {
  type AuthAction,
  type BrowserConnectResponse,
  errorResponse,
  GRANT_LIFETIME_MS,
  LotusConnectError,
  normalizeOrigin,
  originDomain,
  parseTimestamp,
  type RequestedCustomerInfo,
  successResponse,
  validateAuthRequest,
  type WalletAuthenticateResult,
} from './protocol.ts'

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

interface KeyValueStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

function isGrant(value: unknown): value is AuthGrant {
  const g = value as AuthGrant
  return (
    typeof g === 'object' && g !== null &&
    typeof g.origin === 'string' && typeof g.pubkey === 'string' &&
    typeof g.createdAt === 'string' && typeof g.expiresAt === 'string'
  )
}

export function storageGrantStore(storage: KeyValueStorage, namespace: string): GrantStore {
  const key = `browser-connect:auth-grants:1:${namespace}`
  const read = (): AuthGrant[] => {
    try {
      const parsed: unknown = JSON.parse(storage.getItem(key) ?? '[]')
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
    { getItem: k => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v), removeItem: k => void map.delete(k) },
    'memory',
  )
}

export interface AuthApproval {
  readonly origin: string
  readonly domain: string
  readonly action: AuthAction
  readonly pubkey: string
  readonly statement?: string
  readonly expiresAt: string
  readonly requestedChains?: readonly string[]
  readonly requestedCustomerInfo?: RequestedCustomerInfo
}

export interface ApprovalDecision {
  readonly approved: boolean
  /** Only honoured for identity-only `login` requests. */
  readonly rememberOrigin?: boolean
}

export interface WalletKeyAccess {
  isUnlocked(): boolean
  withSeed<T>(use: (seed: Uint8Array) => T): T
}

export interface AuthWalletOptions {
  readonly grants: GrantStore
  readonly keys: WalletKeyAccess
  /** Show the approval UI; resolve boolean or ApprovalDecision. Must honour `signal`. */
  readonly approve: (approval: AuthApproval, signal: AbortSignal) => Promise<boolean | ApprovalDecision>
  readonly now?: () => number
  readonly aux?: () => Uint8Array
}

export interface AuthRequestContext {
  /** Browser- or extension-runtime-attested origin, never page-supplied. */
  readonly verifiedOrigin: string
  readonly signal?: AbortSignal
}

async function activeGrant(options: AuthWalletOptions, origin: string, pubkey: string, now: number) {
  const grant = await options.grants.get(origin)
  if (!grant) return undefined
  let expires: number
  try {
    expires = parseTimestamp(grant.expiresAt)
  } catch {
    expires = 0
  }
  if (expires <= now || grant.pubkey !== pubkey) {
    await options.grants.delete(origin)
    return undefined
  }
  return grant
}

async function approveBefore(
  options: AuthWalletOptions,
  approval: AuthApproval,
  outer: AbortSignal | undefined,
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
    if (outer?.aborted) throw new LotusConnectError('disconnected')
    const cancelled = new Promise<never>((_, reject) =>
      controller.signal.addEventListener('abort', () =>
        reject(new LotusConnectError(expired ? 'expired' : 'disconnected')), { once: true }))
    const rawDecision = await Promise.race([options.approve(approval, controller.signal), cancelled])
    const decision: ApprovalDecision =
      typeof rawDecision === 'boolean' ? { approved: rawDecision } : rawDecision
    if (!decision.approved) throw new LotusConnectError('user_rejected')
    return decision
  } finally {
    clearTimeout(timer)
    outer?.removeEventListener('abort', onAbort)
    controller.abort()
  }
}

/**
 * Handle one `browser-connect/1` `wallet_authenticate` or `wallet_disconnect` request.
 * Always resolves to a response envelope.
 */
export async function handleAuthRequest(
  raw: unknown,
  context: AuthRequestContext,
  options: AuthWalletOptions,
): Promise<BrowserConnectResponse> {
  const id =
    typeof (raw as { id?: unknown })?.id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test((raw as { id: string }).id)
      ? (raw as { id: string }).id
      : ''
  try {
    const origin = normalizeOrigin(context.verifiedOrigin)
    const now = options.now?.() ?? Date.now()
    const request = validateAuthRequest(raw, now)

    if (request.method === 'wallet_disconnect') {
      await options.grants.delete(origin)
      return successResponse(id, { disconnected: true })
    }

    if (!options.keys.isUnlocked()) throw new LotusConnectError('wallet_locked')
    const identity = options.keys.withSeed(seed => deriveSlip13Identity(seed, origin, 0))
    const pubkey = identity.pubkey
    identity.dispose()

    const hasScopeExpansion = Boolean(
      (request.requestedChains && request.requestedChains.length > 0) ||
      (request.requestedCustomerInfo && request.requestedCustomerInfo.fields.length > 0),
    )
    // Spec §Reconnection and session resumption: remembered-origin auto-approval
    // is permitted ONLY for identity-only `action: "login"` requests.
    const canAutoApprove = request.action === 'login' && !hasScopeExpansion
    const existing = canAutoApprove ? await activeGrant(options, origin, pubkey, now) : undefined

    let rememberOrigin = false
    if (!existing) {
      const decision = await approveBefore(
        options,
        Object.freeze({
          origin,
          domain: originDomain(origin),
          action: request.action,
          pubkey,
          ...(request.statement === undefined ? {} : { statement: request.statement }),
          expiresAt: request.expiresAt,
          ...(request.requestedChains ? { requestedChains: request.requestedChains } : {}),
          ...(request.requestedCustomerInfo ? { requestedCustomerInfo: request.requestedCustomerInfo } : {}),
        }),
        context.signal,
      )
      rememberOrigin = Boolean(decision.rememberOrigin && canAutoApprove)
    } else if (context.signal?.aborted) {
      throw new LotusConnectError('disconnected')
    }

    const signNow = options.now?.() ?? Date.now()
    if (parseTimestamp(request.expiresAt) <= signNow) throw new LotusConnectError('expired')
    if (!options.keys.isUnlocked()) throw new LotusConnectError('wallet_locked')

    const result: WalletAuthenticateResult = options.keys.withSeed(seed =>
      signAuthChallenge({
        seed,
        origin,
        nonce: request.nonce,
        issuedAt: request.issuedAt,
        expiresAt: request.expiresAt,
        action: request.action,
        ...(options.aux ? { aux: options.aux() } : {}),
      }),
    )

    if (rememberOrigin && !existing) {
      await options.grants.put({
        origin,
        pubkey,
        createdAt: new Date(signNow).toISOString(),
        expiresAt: new Date(signNow + GRANT_LIFETIME_MS).toISOString(),
      })
    }

    return successResponse(id, result)
  } catch (error) {
    return errorResponse(id, error)
  }
}
