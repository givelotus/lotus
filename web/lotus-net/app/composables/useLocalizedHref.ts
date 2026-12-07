import { useI18n } from "vue-i18n"
import { localizeHref, type LocaleCode } from "../utils/locales"

export function useLocalizedHref() {
  const { locale } = useI18n({ useScope: "global" })
  return (href: string) => localizeHref(href, locale.value as LocaleCode)
}
