const publicBuild = process.env.LOTUS_PUBLIC_BUILD === "1"
const integratedReview = !publicBuild && process.env.LOTUS_INTEGRATED_REVIEW === "1"
const memberPilot = integratedReview && process.env.LOTUS_MEMBER_PILOT === "1"
const port = memberPilot ? 4183 : integratedReview ? 4179 : 4178

export default defineNuxtConfig({
  compatibilityDate: "2026-11-26",
  hooks: {
    "pages:extend"(pages) {
      if (memberPilot) {
        pages.push({
          name: "review-account",
          path: "/review/account/",
          file: new URL("./app/review/account.vue", import.meta.url).pathname,
        })
      }
      if (integratedReview) {
        pages.push({
          name: "review-merch",
          path: "/review/merch/",
          file: new URL("./app/review/merch.vue", import.meta.url).pathname,
        }, {
          name: "review-membership",
          path: "/review/membership/",
          file: new URL("./app/review/membership.vue", import.meta.url).pathname,
        })
      }
    },
  },
  // scripts/specs.mjs writes the versioned reference directly into public/.
  nitro: {
    devProxy: memberPilot ? {
      "/api/auth": { target: "http://127.0.0.1:4184/api/auth" },
      "/api/member": { target: "http://127.0.0.1:4184/api/member" },
    } : {},
    prerender: { ignore: [/^\/(developers|legacy)\/specs\//, /^\/developers\/docs\//, /^\/vase\//] },
    publicAssets: [{
      dir: "./hosting/vase-migration",
      baseURL: "/vase",
    }, ...(integratedReview ? [{
      dir: "../../docs/lotus-v2/network-profiles",
      baseURL: "/review/network-profiles",
    }] : [])],
  },
  runtimeConfig: {
    public: {
      reviewOrigin: publicBuild ? "" : `http://127.0.0.1:${port}`,
      reviewGcpWallet: integratedReview ? process.env.LOTUS_GCP_REVIEW_WALLET ?? "" : "",
      reviewGcpExplorer: integratedReview ? process.env.LOTUS_GCP_REVIEW_EXPLORER ?? "" : "",
      reviewExplorer: publicBuild ? "" : `http://127.0.0.1:${integratedReview ? 4192 : 4182}/`,
      reviewWallet: publicBuild ? "" : `http://127.0.0.1:${integratedReview ? 4191 : 4181}/live.html`,
      integratedReview,
      memberPilot,
    },
  },
  // The static pages have no async data to extract into separate route payloads.
  experimental: { payloadExtraction: false },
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
      link: [
        { rel: "icon", href: "/assets/lotus-icon.png" },
        { rel: "alternate", type: "application/rss+xml", title: "Lotus Updates", href: "/updates/feed.xml" },
      ],
    },
  },
});
