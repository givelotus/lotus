import { watch } from "vue"
import { createI18n } from "vue-i18n"
import en from "../locales/en.json"
import es from "../locales/es.json"
import vi from "../locales/vi.json"
import th from "../locales/th.json"
import tl from "../locales/tl.json"
import zh from "../locales/zh.json"
import ja from "../locales/ja.json"
import ko from "../locales/ko.json"
import id from "../locales/id.json"
import pt from "../locales/pt.json"
import ru from "../locales/ru.json"
import fr from "../locales/fr.json"
import de from "../locales/de.json"
import hi from "../locales/hi.json"
import {
  DEFAULT_LOCALE,
  LOCALE_STORAGE_KEY,
  extractLocaleFromPath,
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
  const router = useRouter()
  const initialPathLocale = extractLocaleFromPath(router.currentRoute.value.path).locale

  const i18n = createI18n({
    legacy: false,
    locale: initialPathLocale ?? DEFAULT_LOCALE,
    fallbackLocale: DEFAULT_LOCALE,
    messages: { en, es, vi, th, tl, zh, ja, ko, id, pt, ru, fr, de, hi },
  })

  nuxtApp.vueApp.use(i18n)

  // Keep i18n synced when navigating to a locale-prefixed route (both SSR & client).
  watch(
    () => router.currentRoute.value.path,
    (path) => {
      const { locale: pathLocale } = extractLocaleFromPath(path)
      if (pathLocale && i18n.global.locale.value !== pathLocale) {
        i18n.global.locale.value = pathLocale
      }
    },
  )

  if (import.meta.client) {
    nuxtApp.hook("app:mounted", () => {
      const { locale: pathLocale } = extractLocaleFromPath(router.currentRoute.value.path)
      if (pathLocale) {
        if (i18n.global.locale.value !== pathLocale) {
          i18n.global.locale.value = pathLocale
        }
        document.documentElement.lang = pathLocale
      } else {
        const initial = readStoredLocale() ?? resolveBrowserLocale(navigator.language)
        if (i18n.global.locale.value !== initial) {
          i18n.global.locale.value = initial
        }
        document.documentElement.lang = initial
      }

      watch(
        () => i18n.global.locale.value,
        (next) => {
          const resolved: LocaleCode = isSupportedLocale(next) ? next : DEFAULT_LOCALE
          document.documentElement.lang = resolved
          writeStoredLocale(resolved)
        },
      )
    })
  }
})
