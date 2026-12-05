import { watch } from "vue"
import { createI18n } from "vue-i18n"
import en from "../locales/en.json"
import es from "../locales/es.json"
import vi from "../locales/vi.json"
import zh from "../locales/zh.json"
import ja from "../locales/ja.json"
import fr from "../locales/fr.json"
import {
  LOCALE_STORAGE_KEY,
  isSupportedLocale,
  resolveBrowserLocale,
  type LocaleCode,
} from "../utils/locales"

function readStoredLocale(): LocaleCode | null {
  try {
    const saved = window.localStorage.getItem(LOCALE_STORAGE_KEY)
    return isSupportedLocale(saved) ? saved : null
  } catch {
    return null
  }
}

function writeStoredLocale(code: LocaleCode) {
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, code)
  } catch {
    // Ignore storage failures in private browsing or restricted contexts.
  }
}

export default defineNuxtPlugin((nuxtApp) => {
  const i18n = createI18n({
    legacy: false,
    locale: "en",
    fallbackLocale: "en",
    messages: { en, es, vi, zh, ja, fr },
  })

  nuxtApp.vueApp.use(i18n)

  if (import.meta.client) {
    nuxtApp.hook("app:mounted", () => {
      const initial = readStoredLocale() ?? resolveBrowserLocale(navigator.language)
      if (i18n.global.locale.value !== initial) {
        i18n.global.locale.value = initial
      }
      document.documentElement.lang = initial

      watch(
        () => i18n.global.locale.value,
        (next) => {
          const resolved: LocaleCode = isSupportedLocale(next) ? next : "en"
          document.documentElement.lang = resolved
          writeStoredLocale(resolved)
        },
      )
    })
  }
})
