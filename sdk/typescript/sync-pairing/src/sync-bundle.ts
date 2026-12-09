export const SYNC_BUNDLE_VERSION = 1
export const MAX_MUTED_CONTACTS = 100

export type ColorScheme = 'system' | 'light' | 'dark'

const COLOR_SCHEMES = new Set<ColorScheme>(['system', 'light', 'dark'])
const SAFE_SLUG_REGEX = /^[a-zA-Z0-9_.-]{1,64}$/
const SAFE_CONTACT_REGEX = /^[a-zA-Z0-9:_-]{1,128}$/
const SAFE_LOCALE_REGEX = /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/

export interface PortableAppearanceSettings {
  colorScheme?: ColorScheme
  theme?: string
  locale?: string
  uiScale?: number
}

export interface PortablePrivacySettings {
  notificationFeeThreshold?: number
  allowContactNotificationBypass?: boolean
  /** Bounded list of contact addresses with notifications muted. */
  mutedContacts?: string[]
}

/**
 * Portable, non-custodial user preferences safe to transfer during cross-device
 * pairing. Wallet spend inventories, UTXO/nonce caches, and operation journals
 * are NEVER included (wallets derive deterministically and reconcile fresh).
 */
export interface PortableSyncSettings {
  customRelayBaseUrl?: string
  chainIdentifier?: string
  profileHandle?: string
  appearance?: PortableAppearanceSettings
  privacy?: PortablePrivacySettings
}

export interface AccountSyncBundle extends Record<string, unknown> {
  version: number
  exportedAtMs: number
  accountAddress: string
  displayName: string
  backupShares: string[]
  customRelayBaseUrl?: string
  settings?: PortableSyncSettings
}

export interface SanitizePortableSyncSettingsOptions {
  /** Optional fallback relay URL from the top-level bundle field. */
  topLevelRelayUrl?: unknown
  /** Optional strict validator for chain identifiers (e.g. against an app's chain registry). */
  validateChainIdentifier?: (chainId: string) => string | undefined
  /** Optional allowlist of supported theme identifiers. */
  allowedThemes?: ReadonlySet<string> | readonly string[]
  /** Optional allowlist of supported locale codes. */
  allowedLocales?: ReadonlySet<string> | readonly string[]
  /** Optional allowlist of supported numeric UI scale values. */
  allowedUiScales?: ReadonlySet<number> | readonly number[]
}

export interface BuildAccountSyncBundleInput {
  accountAddress: string
  displayName: string
  backupShares: string[]
  settings?: PortableSyncSettings
  exportedAtMs?: number
  version?: number
  sanitizeOptions?: SanitizePortableSyncSettingsOptions
}

function isColorScheme(value: unknown): value is ColorScheme {
  return typeof value === 'string' && COLOR_SCHEMES.has(value as ColorScheme)
}

function inAllowlist<T>(
  value: T,
  allowlist: ReadonlySet<T> | readonly T[] | undefined,
): boolean {
  if (!allowlist) return true
  return allowlist instanceof Set
    ? allowlist.has(value)
    : (allowlist as readonly T[]).includes(value)
}

/**
 * Validates an HTTP(S) relay base URL. Rejects credentials, non-HTTP(S) schemes,
 * oversized strings, and malformed URLs. Strips trailing slashes.
 */
export function sanitizeRelayBaseUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 512) return undefined
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return undefined
    }
    if (parsed.username || parsed.password) {
      return undefined
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, '')
  } catch {
    return undefined
  }
}

/**
 * Strictly validates and sanitizes portable settings from an incoming sync
 * bundle. Unknown keys, wallet-inventory fields, and malformed values are
 * silently stripped so receiving devices never apply corrupt preferences.
 */
export function sanitizePortableSyncSettings(
  raw: unknown,
  options: SanitizePortableSyncSettingsOptions = {},
): PortableSyncSettings {
  const result: PortableSyncSettings = {}
  const obj =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {}

  const relayUrl =
    sanitizeRelayBaseUrl(obj.customRelayBaseUrl) ??
    sanitizeRelayBaseUrl(options.topLevelRelayUrl)
  if (relayUrl) {
    result.customRelayBaseUrl = relayUrl
  }

  if (typeof obj.chainIdentifier === 'string') {
    const trimmed = obj.chainIdentifier.trim()
    if (trimmed) {
      const validated = options.validateChainIdentifier
        ? options.validateChainIdentifier(trimmed)
        : SAFE_SLUG_REGEX.test(trimmed)
          ? trimmed
          : undefined
      if (validated) {
        result.chainIdentifier = validated
      }
    }
  }

  if (
    typeof obj.profileHandle === 'string' &&
    SAFE_SLUG_REGEX.test(obj.profileHandle.trim())
  ) {
    result.profileHandle = obj.profileHandle.trim()
  }

  if (
    obj.appearance &&
    typeof obj.appearance === 'object' &&
    !Array.isArray(obj.appearance)
  ) {
    const rawApp = obj.appearance as Record<string, unknown>
    const appearance: PortableAppearanceSettings = {}
    if (isColorScheme(rawApp.colorScheme)) {
      appearance.colorScheme = rawApp.colorScheme
    }
    if (
      typeof rawApp.theme === 'string' &&
      SAFE_SLUG_REGEX.test(rawApp.theme) &&
      inAllowlist(rawApp.theme, options.allowedThemes)
    ) {
      appearance.theme = rawApp.theme
    }
    if (
      typeof rawApp.locale === 'string' &&
      SAFE_LOCALE_REGEX.test(rawApp.locale) &&
      inAllowlist(rawApp.locale, options.allowedLocales)
    ) {
      appearance.locale = rawApp.locale
    }
    if (
      typeof rawApp.uiScale === 'number' &&
      Number.isFinite(rawApp.uiScale) &&
      rawApp.uiScale >= 50 &&
      rawApp.uiScale <= 300 &&
      inAllowlist(rawApp.uiScale, options.allowedUiScales)
    ) {
      appearance.uiScale = rawApp.uiScale
    }
    if (Object.keys(appearance).length > 0) {
      result.appearance = appearance
    }
  }

  if (
    obj.privacy &&
    typeof obj.privacy === 'object' &&
    !Array.isArray(obj.privacy)
  ) {
    const rawPrivacy = obj.privacy as Record<string, unknown>
    const privacy: PortablePrivacySettings = {}
    if (
      typeof rawPrivacy.notificationFeeThreshold === 'number' &&
      Number.isFinite(rawPrivacy.notificationFeeThreshold) &&
      rawPrivacy.notificationFeeThreshold >= 0
    ) {
      privacy.notificationFeeThreshold = rawPrivacy.notificationFeeThreshold
    }
    if (typeof rawPrivacy.allowContactNotificationBypass === 'boolean') {
      privacy.allowContactNotificationBypass =
        rawPrivacy.allowContactNotificationBypass
    }
    if (Array.isArray(rawPrivacy.mutedContacts)) {
      const seen = new Set<string>()
      const muted: string[] = []
      for (const entry of rawPrivacy.mutedContacts) {
        if (muted.length >= MAX_MUTED_CONTACTS) break
        if (typeof entry !== 'string') continue
        const trimmed = entry.trim()
        if (SAFE_CONTACT_REGEX.test(trimmed) && !seen.has(trimmed)) {
          seen.add(trimmed)
          muted.push(trimmed)
        }
      }
      if (muted.length > 0) {
        privacy.mutedContacts = muted
      }
    }
    if (Object.keys(privacy).length > 0) {
      result.privacy = privacy
    }
  }

  return result
}

/**
 * Builds an encryption-ready account sync bundle containing the account
 * address, display name, recovery shares, and sanitized portable settings.
 */
export function buildAccountSyncBundle(
  input: BuildAccountSyncBundleInput,
): AccountSyncBundle {
  const settings = input.settings
    ? sanitizePortableSyncSettings(input.settings, input.sanitizeOptions)
    : {}
  const bundle: AccountSyncBundle = {
    version: input.version ?? SYNC_BUNDLE_VERSION,
    exportedAtMs: input.exportedAtMs ?? Date.now(),
    accountAddress: input.accountAddress,
    displayName: input.displayName,
    backupShares: [...input.backupShares],
  }
  if (settings.customRelayBaseUrl) {
    bundle.customRelayBaseUrl = settings.customRelayBaseUrl
  }
  if (Object.keys(settings).length > 0) {
    bundle.settings = settings
  }
  return bundle
}

/**
 * Validates an incoming decrypted sync bundle object, stripping unknown
 * settings fields and rejecting malformed payloads.
 */
export function validateAccountSyncBundle(
  raw: unknown,
  options: SanitizePortableSyncSettingsOptions = {},
): AccountSyncBundle | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>

  if (
    typeof obj.version !== 'number' ||
    !Number.isInteger(obj.version) ||
    obj.version < 1
  ) {
    return null
  }
  if (
    typeof obj.exportedAtMs !== 'number' ||
    !Number.isFinite(obj.exportedAtMs) ||
    obj.exportedAtMs < 0
  ) {
    return null
  }
  if (
    typeof obj.accountAddress !== 'string' ||
    obj.accountAddress.trim().length === 0
  ) {
    return null
  }
  if (typeof obj.displayName !== 'string') {
    return null
  }
  if (
    !Array.isArray(obj.backupShares) ||
    obj.backupShares.length === 0 ||
    !obj.backupShares.every(s => typeof s === 'string' && s.length > 0)
  ) {
    return null
  }

  const sanitizedSettings = sanitizePortableSyncSettings(obj.settings, {
    ...options,
    topLevelRelayUrl: obj.customRelayBaseUrl,
  })

  const bundle: AccountSyncBundle = {
    version: obj.version,
    exportedAtMs: obj.exportedAtMs,
    accountAddress: obj.accountAddress.trim(),
    displayName: obj.displayName,
    backupShares: [...obj.backupShares],
  }
  if (sanitizedSettings.customRelayBaseUrl) {
    bundle.customRelayBaseUrl = sanitizedSettings.customRelayBaseUrl
  }
  if (Object.keys(sanitizedSettings).length > 0) {
    bundle.settings = sanitizedSettings
  }
  return bundle
}
