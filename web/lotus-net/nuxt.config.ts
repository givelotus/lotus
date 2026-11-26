export default defineNuxtConfig({
  compatibilityDate: "2026-11-26",
  devtools: { enabled: false },
  telemetry: false,
  css: ["~/assets/style.css"],
  app: {
    head: {
      htmlAttrs: { lang: "en" },
      titleTemplate: "%s · Lotus",
      meta: [{ name: "robots", content: "noindex,nofollow" }],
      link: [{ rel: "icon", href: "/assets/lotus-icon.png" }],
    },
  },
});
