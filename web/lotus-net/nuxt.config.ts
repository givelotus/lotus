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
  // Offer only the Chromium package tested with the private practice walkthrough.
  vaseExtensionAvailable = createHash("sha256").update(bytes).digest("hex") ===
    "bc98727c74cf1e3677131c76771dc0d4f23548a69fe482e16de44066a5fec391"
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
