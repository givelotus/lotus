export default defineNuxtConfig({
  compatibilityDate: "2026-11-26",
  // scripts/specs.mjs writes the versioned reference directly into public/.
  nitro: { prerender: { ignore: [/^\/developers\/specs\//] } },
  devtools: { enabled: false },
  telemetry: false,
  css: ["~/assets/style.css"],
  app: {
    head: {
      htmlAttrs: { lang: "en" },
      titleTemplate: "%s · Lotus",
      meta:
        process.env.LOTUS_PUBLIC_BUILD === "1"
          ? []
          : [{ name: "robots", content: "noindex,nofollow" }],
      link: [{ rel: "icon", href: "/assets/lotus-icon.png" }],
    },
  },
});
