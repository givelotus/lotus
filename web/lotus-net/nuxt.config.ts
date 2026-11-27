import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

const publicBuild = process.env.LOTUS_PUBLIC_BUILD === "1"
const integratedReview = !publicBuild && process.env.LOTUS_INTEGRATED_REVIEW === "1"
const port = integratedReview ? 4179 : 4178

const extensionZip = new URL("../../wallets/vase-web/artifacts/vase-chromium.zip", import.meta.url)
const downloadDir = new URL("./.review-downloads/", import.meta.url)
let vaseExtensionAvailable = false
if (integratedReview && existsSync(extensionZip)) {
  const bytes = readFileSync(extensionZip)
  // Offer only the Chromium package qualified with the private wallet on port 4191.
  vaseExtensionAvailable = createHash("sha256").update(bytes).digest("hex") ===
    "e79a67aea4d8bb717046e3dc84d7f3774f1e680925e94bb3ed34f3d234c59f9b"
  if (vaseExtensionAvailable) {
    mkdirSync(downloadDir, { recursive: true })
    writeFileSync(new URL("vase-chromium.zip", downloadDir), bytes)
  }
}

export default defineNuxtConfig({
  compatibilityDate: "2026-11-26",
  // scripts/specs.mjs writes the versioned reference directly into public/.
  nitro: {
    prerender: { ignore: [/^\/(developers|legacy)\/specs\//, /^\/developers\/docs\//, /^\/vase\//] },
    publicAssets: [{
      dir: publicBuild ? "./hosting/vase-migration" : "../../wallets/vase-web/dist-practice",
      baseURL: "/vase",
    }, ...(integratedReview ? [{
      dir: "../../docs/lotus-v2/network-profiles",
      baseURL: "/review/network-profiles",
    }, ...(vaseExtensionAvailable ? [{
      dir: fileURLToPath(downloadDir), baseURL: "/review/downloads",
    }] : [])] : [])],
  },
  runtimeConfig: {
    public: {
      practiceWallet: publicBuild ? "https://wallet.lotus.net/" : "/vase/",
      reviewOrigin: publicBuild ? "" : `http://127.0.0.1:${port}`,
      reviewExplorer: publicBuild ? "" : `http://127.0.0.1:${integratedReview ? 4192 : 4182}/`,
      reviewWallet: publicBuild ? "" : `http://127.0.0.1:${integratedReview ? 4191 : 4181}/live.html`,
      integratedReview,
      vaseExtensionAvailable,
    },
  },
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
