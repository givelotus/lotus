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

const LOCALE_ALIASES: Record<string, LocaleCode> = {
  fil: "tl",
}

export function isSupportedLocale(value: unknown): value is LocaleCode {
  return typeof value === "string" && SUPPORTED_LOCALES.some((item) => item.code === value)
}

export function resolveBrowserLocale(raw: string | null | undefined): LocaleCode {
  if (!raw) return "en"
  const prefix = raw.trim().toLowerCase().split(/[-_]/)[0]
  if (prefix in LOCALE_ALIASES) return LOCALE_ALIASES[prefix]
  return isSupportedLocale(prefix) ? prefix : "en"
}
