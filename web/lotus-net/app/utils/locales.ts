export interface SupportedLocale {
  code:
    | "en"
    | "es"
    | "vi"
    | "th"
    | "tl"
    | "zh"
    | "ja"
    | "ko"
    | "id"
    | "pt"
    | "ru"
    | "fr"
    | "de"
    | "hi"
  label: string
}

export const LOCALE_STORAGE_KEY = "lotus-locale"

export const DEFAULT_LOCALE = "en" as const

export const SUPPORTED_LOCALES: readonly SupportedLocale[] = [
  { code: "en", label: "English" },
  { code: "es", label: "Español" },
  { code: "vi", label: "Tiếng Việt" },
  { code: "th", label: "ไทย" },
  { code: "tl", label: "Tagalog" },
  { code: "zh", label: "简体中文" },
  { code: "ja", label: "日本語" },
  { code: "ko", label: "한국어" },
  { code: "id", label: "Bahasa Indonesia" },
  { code: "pt", label: "Português" },
  { code: "ru", label: "Русский" },
  { code: "fr", label: "Français" },
  { code: "de", label: "Deutsch" },
  { code: "hi", label: "हिन्दी" },
] as const

export type LocaleCode = SupportedLocale["code"]

export const NON_DEFAULT_LOCALES: readonly LocaleCode[] = SUPPORTED_LOCALES
  .map((item) => item.code)
  .filter((code): code is Exclude<LocaleCode, typeof DEFAULT_LOCALE> => code !== DEFAULT_LOCALE)

export const LOCALIZED_PATHS: readonly string[] = [
  "/",
  "/tour/",
  "/why-lotus/",
  "/vision/",
  "/economic-rapture/",
  "/credit-money/",
  "/bitcoin-economics/",
  "/currency-competition/",
  "/rapture/",
  "/ecosystem/",
  "/get-started/",
  "/software/",
  "/software/vase/",
  "/wallets/",
  "/faq/",
  "/help/",
  "/support/",
  "/donate/",
  "/privacy/",
  "/domain-notice/",
  "/downloads/",
  "/research/",
  "/community/",
  "/community/flyers/",
  "/community/stickers/",
  "/brand/",
  "/learn/",
  "/what-is-cryptocurrency/",
  "/gameplan/",
  "/history/",
  "/shop/",
  "/updates/",
  "/updates/unsubscribe/",
  "/writing/",
  "/guides/",
  "/developers/",
  "/developers/playground/",
  "/developers/exchanges/",
  "/developers/explorer/",
  "/legacy/",
  "/legacy/sdk/",
] as const

const LOCALIZED_PATH_SET = new Set<string>(LOCALIZED_PATHS)

const LOCALE_ALIASES: Record<string, LocaleCode> = {
  fil: "tl",
}

export function isSupportedLocale(value: unknown): value is LocaleCode {
  return typeof value === "string" && SUPPORTED_LOCALES.some((item) => item.code === value)
}

export function resolveBrowserLocale(raw: string | null | undefined): LocaleCode {
  if (!raw) return DEFAULT_LOCALE
  const prefix = raw.trim().toLowerCase().split(/[-_]/)[0]
  if (prefix in LOCALE_ALIASES) return LOCALE_ALIASES[prefix]
  return isSupportedLocale(prefix) ? prefix : DEFAULT_LOCALE
}

export function normalizePathname(path: string): string {
  if (!path || path === "/") return "/"
  const withLeading = path.startsWith("/") ? path : `/${path}`
  return withLeading.endsWith("/") ? withLeading : `${withLeading}/`
}

export function extractLocaleFromPath(path: string): { locale: LocaleCode | null; basePath: string } {
  const normalized = normalizePathname(path)
  const segments = normalized.split("/").filter(Boolean)
  const first = segments[0]
  if (first && first !== DEFAULT_LOCALE && isSupportedLocale(first)) {
    const rest = segments.slice(1)
    const basePath = rest.length ? `/${rest.join("/")}/` : "/"
    return { locale: first, basePath }
  }
  return { locale: null, basePath: normalized }
}

export function isLocalizedPath(path: string): boolean {
  const { basePath } = extractLocaleFromPath(path)
  return LOCALIZED_PATH_SET.has(basePath)
}

export function localizePath(path: string, locale: LocaleCode): string {
  const { basePath } = extractLocaleFromPath(path)
  if (locale === DEFAULT_LOCALE || !LOCALIZED_PATH_SET.has(basePath)) {
    return basePath
  }
  return basePath === "/" ? `/${locale}/` : `/${locale}${basePath}`
}

export function localizeHref(href: string, locale: LocaleCode): string {
  if (!href || !href.startsWith("/") || href.startsWith("//")) return href
  const hashIdx = href.indexOf("#")
  const hash = hashIdx >= 0 ? href.slice(hashIdx) : ""
  const beforeHash = hashIdx >= 0 ? href.slice(0, hashIdx) : href
  const queryIdx = beforeHash.indexOf("?")
  const query = queryIdx >= 0 ? beforeHash.slice(queryIdx) : ""
  const pathname = queryIdx >= 0 ? beforeHash.slice(0, queryIdx) : beforeHash
  const { basePath } = extractLocaleFromPath(pathname)
  if (!LOCALIZED_PATH_SET.has(basePath)) return href
  return `${localizePath(basePath, locale)}${query}${hash}`
}
