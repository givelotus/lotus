import { createI18n } from "vue-i18n"
import en from "../locales/en.json"

export default defineNuxtPlugin(({ vueApp }) => {
  vueApp.use(createI18n({
    legacy: false,
    locale: "en",
    fallbackLocale: "en",
    messages: { en },
  }))
})
