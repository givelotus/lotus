# Vase Browser Extension — Store Submission Guide

Packaging entrypoint: `wallets/vase-web/scripts/package-extensions.mjs`

## 1. Building Store-Clean Release Packages

From the repository root (Node 24+):

```bash
# 1. Build local TypeScript SDK dependencies in order
(cd sdk/typescript/chronik-client && npm ci --ignore-scripts && npm run build)
(cd sdk/typescript/nakamoto && npm ci --ignore-scripts && npm run build --if-present)
(cd sdk/typescript/chronik && npm ci --ignore-scripts && npm run build)
(cd sdk/typescript/browser-connect && npm ci --ignore-scripts && npm run build)

# 2. Build Vase Web live bundle + store-clean extension ZIPs (zero localhost entries)
cd wallets/vase-web
npm ci --ignore-scripts
VASE_EXTENSION_STORE=1 \
VASE_EXTENSION_VERSION=0.2.0 \
VITE_VASE_HOSTED_TESTNET=1 \
VITE_VASE_HOSTED_PAYMENTS=1 \
VITE_VASE_TESTNET_REVIEW_PROFILE=lotus-testnet \
VITE_VASE_SHARED_ACCOUNT=1 \
VITE_LOTUS_ACCOUNT_REALMS="$(cat path/to/vase-account-public-realms.json)" \
  npm run build:live
node scripts/package-extensions.mjs --store --version 0.2.0 --firefox-source
```

Outputs in `wallets/vase-web/dist-live/downloads/`:
- `vase-chromium.zip` — Chrome Web Store (MV3)
- `vase-firefox.zip` — Firefox Add-ons / AMO (MV3, `gecko.id: vase-web@lotus.net`)
- `vase-firefox-source-<version>.tar.gz` — Reproducible source archive for Mozilla AMO reviewers
- `vase-safari.zip` — Safari Web Extension bundle (embedded via `wallets/vase/tool/bundle-safari-extension.sh`)

> Note: All extension packages are verified by `assertNoMiningCode()` to contain **zero** browser-mining code (`BrowserPoolMiner`, `/pool/`, `blake3.wgsl`).

---

## 2. Permission Justifications (Chrome Web Store & Mozilla AMO)

| Permission | Targets | Justification |
|---|---|---|
| `storage` | Chrome, Firefox, Safari | Persists per-origin `browser-connect/1` site authorization grants and encrypted local wallet vault state. |
| `activeTab` | Chrome, Firefox, Safari | Identifies the active tab origin when the user opens Vase to connect or approve a payment request. |
| `alarms` | Chrome, Firefox, Safari | Periodically expires stale pending approval requests and cleans up idle MV3 service worker state. |
| `sidePanel` | Chrome | Provides an optional persistent side-panel wallet view (`index.html?extMode=sidepanel`) alongside the toolbar popup. |
| `offscreen` | Chrome | Runs WebAssembly / cryptographic signing operations in an offscreen document when the MV3 service worker cannot host DOM/WASM APIs directly. |
| `https://*/*` (`host_permissions` & `content_scripts`) | Chrome, Firefox, Safari | Injects an isolated-world `MessageChannel` bridge (`content.js`) so any HTTPS web app implementing the open `browser-connect/1` protocol can request Lotus (XPI) sign-in or payment approval without injecting ambient `window.*` globals. |

---

## 3. Privacy Practices Declaration

- **Single purpose:** Self-custodial Lotus (XPI) wallet and `browser-connect/1` payment/sign-in approval companion.
- **Data collection:** None (`data_collection_permissions.required: ["none"]` in Firefox). Private keys are generated and encrypted locally in the browser; no analytics, telemetry, or browsing history are collected or sold.
- **Network endpoints (`connect-src`):** Strictly limited to `https://wallet.lotus.net` and `wss://wallet.lotus.net` in store releases (no `localhost` or arbitrary third-party hosts).

---

## 4. Store-Specific Checklists

### Chrome Web Store
1. Register developer account (\$5 one-time fee, 2FA enabled).
2. Upload `vase-chromium.zip`.
3. Fill Privacy Practices tab using Section 2 & 3 above + hosted Privacy Policy URL (`https://lotus.net/privacy`).
4. Upload 128×128 icon + 3–5 screenshots (`1280×800`).

### Firefox Add-ons (AMO)
1. Sign in to `addons.mozilla.org/developers` (free).
2. Upload `vase-firefox.zip` as the add-on package.
3. When prompted *"Does your add-on require a build step?"*, select **Yes** and upload `vase-firefox-source-<version>.tar.gz` along with the build commands in Section 1.

### Safari (Apple App Store — iOS & macOS)
1. Enroll in Apple Developer Program (\$99/year) and configure provisioning profiles for the Vase container app + `VaseSafariExtension` bundle ID.
2. Run `wallets/vase/tool/bundle-safari-extension.sh` to copy the store-clean `vase-safari.zip` assets into `wallets/vase/vase-client/ios/VaseSafariExtension/Resources/`.
3. Archive and upload to App Store Connect via Xcode / TestFlight (and add a macOS container target if distributing on the Mac App Store).
