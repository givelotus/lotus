export interface SupportedLocale {
  code: "en" | "es" | "vi" | "zh" | "ja" | "fr"
  label: string
}

export const LOCALE_STORAGE_KEY = "lotus-locale"

export const SUPPORTED_LOCALES: readonly SupportedLocale[] = [
  { code: "en", label: "English" },
  { code: "es", label: "Español" },
  { code: "vi", label: "Tiếng Việt" },
  { code: "zh", label: "简体中文" },
  { code: "ja", label: "日本語" },
  { code: "fr", label: "Français" },
] as const

export type LocaleCode = SupportedLocale["code"]

export function isSupportedLocale(value: unknown): value is LocaleCode {
  return typeof value === "string" && SUPPORTED_LOCALES.some((item) => item.code === value)
}

export function resolveBrowserLocale(raw: string | null | undefined): LocaleCode {
  if (!raw) return "en"
  const prefix = raw.trim().toLowerCase().split(/[-_]/)[0]
  return isSupportedLocale(prefix) ? prefix : "en"
}
