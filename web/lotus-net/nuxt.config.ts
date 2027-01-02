import { existsSync, readFileSync } from "node:fs"

const publicBuild = process.env.LOTUS_PUBLIC_BUILD === "1"
const publicCitizens = publicBuild && process.env.LOTUS_PUBLIC_CITIZENS === "1"
const publicMining = publicCitizens && process.env.LOTUS_PUBLIC_MINING === "1"
const integratedReview = !publicBuild && process.env.LOTUS_HOSTED_REVIEW !== "1" && process.env.LOTUS_INTEGRATED_REVIEW === "1"
const hostedReview = process.env.LOTUS_HOSTED_REVIEW === "1"
if (publicBuild && hostedReview) {
  throw new Error('Choose either the public marketing build or the hosted reviewer build.')
}
const opaqueServerKeys = JSON.parse(process.env.LOTUS_OPAQUE_SERVER_KEYS ?? '{}')
if (!opaqueServerKeys || Array.isArray(opaqueServerKeys) || typeof opaqueServerKeys !== 'object') throw new Error('Invalid OPAQUE server key configuration.')
for (const [origin, pin] of Object.entries(opaqueServerKeys)) {
  const parsed = new URL(origin)
  if (parsed.origin !== origin || (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && parsed.hostname === '127.0.0.1')) || typeof pin !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(pin)) throw new Error('Invalid OPAQUE server key configuration.')
}
const hostedWallet = 'https://wallet.lotus.net/'
const hostedExplorer = 'https://explorer.lotus.net/'
const peerTestnetReview = integratedReview && process.env.LOTUS_PEER_TESTNET_REVIEW === "1"
const memberPilot = publicCitizens || hostedReview || (integratedReview && process.env.LOTUS_MEMBER_PILOT === "1")
const localMemberPilot = memberPilot && !publicCitizens && !hostedReview
const tradeWalletPort = Number(process.env.LOTUS_TRADE_VASE_PORT ?? '')
if (localMemberPilot && process.env.LOTUS_TRADE_VASE_PORT !== undefined
    && (!Number.isInteger(tradeWalletPort) || tradeWalletPort < 1024 || tradeWalletPort > 65535)) {
  throw new Error('Set LOTUS_TRADE_VASE_PORT to a local port between 1024 and 65535.')
}
function reviewPort(variable: string, fallback: number) {
  const configured = Number(process.env[variable] ?? fallback)
  if (!Number.isInteger(configured) || configured < 1024 || configured > 65535) {
    throw new Error(`Set ${variable} to a local port between 1024 and 65535.`)
  }
  return configured
}
const port = localMemberPilot ? reviewPort('LOTUS_MEMBER_WEB_PORT', 4183)
  : integratedReview ? reviewPort('LOTUS_REVIEW_SITE_PORT', 4179) : 4178
const peerWalletPort = peerTestnetReview ? reviewPort('LOTUS_PEER_WALLET_PORT', 5091) : null
const peerExplorerPort = peerTestnetReview ? reviewPort('LOTUS_PEER_EXPLORER_PORT', 5092) : null
const reviewWalletPort = publicBuild || hostedReview ? null : reviewPort('LOTUS_REVIEW_WALLET_PORT', integratedReview ? 4191 : 4181)
const reviewExplorerPort = publicBuild || hostedReview ? null : reviewPort('LOTUS_REVIEW_EXPLORER_PORT', integratedReview ? 4192 : 4182)
const memberBackend = `http://127.0.0.1:${Number(process.env.LOTUS_MEMBER_API_PORT ?? 4184)}`
const nonDefaultLocales = ["es", "vi", "th", "tl", "zh", "ja", "ko", "id", "pt", "ru", "fr", "de", "hi"] as const
const localizedPublicPaths = [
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
const localizedPageNames = new Set([
  "index",
  "tour",
  "why-lotus",
  "vision",
  "economic-rapture",
  "credit-money",
  "bitcoin-economics",
  "currency-competition",
  "rapture",
  "ecosystem",
  "get-started",
  "software",
  "software-vase",
  "wallets",
  "faq",
  "help",
  "support",
  "donate",
  "privacy",
  "domain-notice",
  "downloads",
  "research",
  "community",
  "community-flyers",
  "community-stickers",
  "brand",
  "learn",
  "learn-payment",
  "what-is-cryptocurrency",
  "gameplan",
  "history",
  "shop",
  "updates",
  "updates-unsubscribe",
  "writing",
  "guides",
  "developers",
  "developers-playground",
  "developers-exchanges",
  "developers-explorer",
  "legacy",
  "legacy-sdk",
])
// scripts/specs.mjs (prepare:site) writes the specification's page list; each page is prerendered.
const specNav = new URL("./app/data/specs/nav.json", import.meta.url)
const specRoutes: string[] = existsSync(specNav)
  ? JSON.parse(readFileSync(specNav, "utf8")).groups.flatMap((group: { pages: { route: string }[] }) => group.pages.map((page) => page.route))
  : []
const localizedPrerenderRoutes = publicBuild
  ? nonDefaultLocales.flatMap((loc) =>
      localizedPublicPaths.map((p) => (p === "/" ? `/${loc}/` : `/${loc}${p}`)),
    )
  : []

export default defineNuxtConfig({
  extends: ["../lotus-ui"],
  compatibilityDate: "2026-11-26",
  hooks: {
    "pages:extend"(pages) {
      const baseLocalizedPages = pages.filter((p) => p.name && localizedPageNames.has(p.name))
      for (const page of baseLocalizedPages) {
        const cleanBase = page.path === "/" ? "" : page.path
        for (const loc of nonDefaultLocales) {
          pages.push({
            name: `${page.name}__${loc}`,
            path: cleanBase ? `/${loc}${cleanBase}` : `/${loc}`,
            file: page.file,
          })
        }
      }
      if (memberPilot) {
        pages.push({
          name: "review-account",
          path: "/review/account/",
          alias: ["/citizens/", ...(hostedReview ? ["/review/"] : [])],
          file: new URL("./app/review/account.vue", import.meta.url).pathname,
        }, {
          name: "review-reset-password",
          path: "/review/reset-password/",
          ...(publicCitizens ? { alias: ["/citizens/reset-password/"] } : {}),
          file: new URL("./app/review/reset-password.vue", import.meta.url).pathname,
        })
      }
      if (memberPilot && !publicCitizens) {
        pages.push({
          name: "review-meetups",
          path: "/review/meetups/",
          file: new URL("./app/review/meetups.vue", import.meta.url).pathname,
        })
      }
      if (localMemberPilot) {
        pages.push({
          name: "review-trade",
          path: "/review/trade/",
          file: new URL("./app/review/trade.vue", import.meta.url).pathname,
        }, {
          name: "review-circulation",
          path: "/review/circulation/",
          file: new URL("./app/review/circulation.vue", import.meta.url).pathname,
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
  // scripts/specs.mjs writes the specification's vectors, examples and reference pages into public/.
  nitro: {
    devProxy: localMemberPilot ? {
      "/api/auth": { target: memberBackend + "/api/auth" },
      "/api/member": { target: memberBackend + "/api/member" },
      "/api/citizens": { target: memberBackend + "/api/citizens" },
      "/api/v1/citizens": { target: memberBackend + "/api/v1/citizens" },
    } : {},
    prerender: {
      routes: [
        ...(publicCitizens
          ? ["/citizens/", "/citizens/profile/", "/citizens/start-lotus/", "/citizens/reset-password/", "/review/account/", "/review/reset-password/"]
          : hostedReview ? ["/citizens/", "/citizens/profile/", "/citizens/start-lotus/", "/review/", "/review/reset-password/"] : []),
        ...localizedPrerenderRoutes,
        ...specRoutes,
      ],
      ignore: [
        /^\/legacy\/specs\//,
        /^\/developers\/specs\/(?:vectors|examples|00505898|177e6e4a)\//,
        /^\/developers\/docs\//,
        /^\/vase\//,
        ...(!memberPilot ? [/^\/citizens\/?$/] : []),
      ],
    },
    publicAssets: [{
      dir: "./hosting/vase-migration",
      baseURL: "/vase",
    }, ...(integratedReview ? [{
      dir: "../../docs/lotus/network-profiles",
      baseURL: "/review/network-profiles",
    }, {
      dir: "./review/merch-art/downloads",
      baseURL: "/review/merch-art",
    }] : [])],
  },
  runtimeConfig: {
    public: {
      reviewOrigin: hostedReview ? "https://lotus.net" : publicBuild ? "" : `http://127.0.0.1:${port}`,
      reviewPeerWallet: hostedReview ? hostedWallet : peerWalletPort ? `http://127.0.0.1:${peerWalletPort}/live.html` : "",
      publicWallet: publicBuild && process.env.LOTUS_PUBLIC_WALLET === "1" ? hostedWallet : "",
      publicExplorer: publicBuild && process.env.LOTUS_PUBLIC_EXPLORER === "1" ? hostedExplorer : "",
      reviewPeerExplorer: hostedReview ? hostedExplorer : peerExplorerPort ? `http://127.0.0.1:${peerExplorerPort}/` : "",
      reviewGcpWallet: integratedReview && !hostedReview ? process.env.LOTUS_GCP_REVIEW_WALLET ?? "" : "",
      reviewGcpExplorer: integratedReview && !hostedReview ? process.env.LOTUS_GCP_REVIEW_EXPLORER ?? "" : "",
      reviewExplorer: reviewExplorerPort ? `http://127.0.0.1:${reviewExplorerPort}/` : "",
      // The recorded receipt belongs to the original lab, which a custom explorer may not index.
      reviewRecordedExplorer: reviewExplorerPort && process.env.LOTUS_REVIEW_EXPLORER_PORT === undefined
        ? `http://127.0.0.1:${reviewExplorerPort}/` : "",
      reviewWallet: reviewWalletPort ? `http://127.0.0.1:${reviewWalletPort}/live.html` : "",
      reviewTradeWallet: localMemberPilot && tradeWalletPort ? `http://127.0.0.1:${tradeWalletPort}/live.html` : "",
      memberPoolWallet: (hostedReview || publicMining) ? hostedWallet : localMemberPilot && process.env.LOTUS_MEMBER_VASE_PORT
        ? `http://127.0.0.1:${Number(process.env.LOTUS_MEMBER_VASE_PORT)}/live.html` : "",
      memberPoolExplorer: (hostedReview || publicMining) ? hostedExplorer.slice(0, -1) : localMemberPilot && process.env.LOTUS_MEMBER_POOL_EXPLORER_PORT
        ? `http://127.0.0.1:${Number(process.env.LOTUS_MEMBER_POOL_EXPLORER_PORT)}` : "",
      integratedReview,
      memberPilot,
      localMemberPilot,
      firstFundsPilot: memberPilot && process.env.LOTUS_MEMBER_FIRST_FUNDS === "1",
      publicCitizens,
      publicMining,
      citizensApiOrigin: publicCitizens ? (process.env.LOTUS_CITIZENS_API_ORIGIN ?? "https://citizens.lotus.net") : "",
      opaqueServerKeys,
      sharedAccountAuth: publicCitizens && process.env.LOTUS_SHARED_ACCOUNT_AUTH === "1",
      mailboxEnrollment: publicCitizens || (memberPilot && process.env.LOTUS_CITIZENS_MAILBOX_ENROLLMENT === "1"),
      hostedReview,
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
        (publicBuild || hostedReview)
          ? []
          : [{ name: "robots", content: "noindex,nofollow" }],
      link: [
        { rel: "icon", href: "/assets/lotus-icon.png" },
        { rel: "alternate", type: "application/rss+xml", title: "Lotus Updates", href: "/updates/feed.xml" },
      ],
    },
  },
});
