# Mobile Deep Links, Universal Links, and Browser Extensions

Status: **application & wallet integration guide** for Lotus (`XPI`) and [`browser-connect/1`](../browser-connect.md).

This guide specifies how Lotus web applications and mobile wallets connect across iOS and Android without vendor lock-in, broken custom-scheme dead ends, or ambient `window.*` tracking.

---

## 1. Two-Layer Link Strategy: Neutral Schemes + HTTPS Universal Links

Lotus separates **wallet-neutral protocol schemes** (for QR codes and explicit native handoffs) from **HTTPS Universal Links / Android App Links** (for clickable web buttons that must never show a dead-end "Safari cannot open the page because the address is invalid" dialog).

| Surface | Recommended URI | Behavior when a native wallet is installed | Behavior when no native wallet is installed |
| :--- | :--- | :--- | :--- |
| **QR code (payment)** | `lotus:<address>?amount=<xpi>` | Opens any registered Lotus wallet (Vase or third-party) | Scanned inside a wallet camera directly |
| **QR code (sign-in / payout)** | `lotus-auth://auth/v1?...` | Opens any registered `browser-connect/1` Lotus wallet | Scanned inside a wallet camera directly |
| **Web button (payment)** | `https://wallet.lotus.net/send?...` | OS intercepts via Universal Link / App Link and opens native Vase | Opens Web Vase PWA directly with zero error |
| **Web button (sign-in / payout)** | `https://wallet.lotus.net/auth?...` | OS intercepts via Universal Link / App Link and opens native Vase | Opens Web Vase PWA directly with zero error |
| **Web button (device pairing)** | `https://wallet.lotus.net/pair?...` | OS intercepts and opens native Vase pairing screen | Opens Web Vase PWA pairing screen |

### 1.1 Neutral Protocol Schemes (`lotus:` and `lotus-auth:`)

Any third-party Lotus wallet can register the neutral protocol schemes so users are never locked into a single wallet implementation:

- **`lotus:`** — Payment and address URI (`lotus:xpi1...?amount=25`). Amount values are always human-readable decimal XPI (up to 6 fractional digits, `1 XPI = 1,000,000 atoms`). Wallets MUST ignore untrusted display parameters (such as unverified `label` or `memo` phishing strings) when presenting confirmation summaries.
- **`lotus-auth://auth/v1`** — Wallet-neutral sign-in and payout-address capability request carrying the same query parameters as the HTTPS Universal Link `/auth` route (see Section 3).

### 1.2 HTTPS Universal Links & Android App Links

Clickable web links use `https://wallet.lotus.net` (and may also be mirrored on `https://lotus.net` for shared passkey/webcredential domains) with three canonical paths:

- `/send` (and `/send/*`) — Payment intent handoff.
- `/auth` (and `/auth/*`) — Sign in with Vase (`browser-connect/1`) and payout-address / payment-code sharing.
- `/pair` (and `/pair/*`) — Cross-device encrypted pairing (`vase-pair:v1`).

When Dart Vase is installed and verified by iOS or Android, tapping the HTTPS link launches the native app directly. When Dart Vase is not installed, the browser loads the Web Vase PWA at the exact same URL and completes the flow seamlessly.

---

## 2. Well-Known Domain Verification Manifests

Both iOS Universal Links and Android App Links require HTTPS JSON manifests served at `/.well-known/` without redirects:

- **iOS (`apple-app-site-association`):** [`web/lotus-net/public/.well-known/apple-app-site-association`](../../../web/lotus-net/public/.well-known/apple-app-site-association)
- **Android (`assetlinks.json`):** [`web/lotus-net/public/.well-known/assetlinks.json`](../../../web/lotus-net/public/.well-known/assetlinks.json)

### 2.1 Operator Parameterization Before Store Release

The repository ships parameterized manifests with explicit placeholders so CI and release engineers substitute production signing credentials cleanly:

1. **Apple Team ID (`apple-app-site-association`):**
   - Replace `APPLE_TEAM_ID_PLACEHOLDER` with the 10-character Apple Developer Team ID (for example `ABCDE12345.org.cryptonumismatics.cashew`).
   - Serve with `Content-Type: application/json; charset=utf-8` (configured in `web/lotus-net/public/_headers` because the filename intentionally omits `.json`).
   - In Xcode (`wallets/vase/vase-client/ios/Runner/Runner.entitlements`), add Associated Domains:
     - `applinks:wallet.lotus.net`
     - `webcredentials:lotus.net`
     - `webcredentials:wallet.lotus.net`
2. **Android Signing Certificate SHA-256 (`assetlinks.json`):**
   - Replace `ANDROID_RELEASE_SHA256_CERT_FINGERPRINT_PLACEHOLDER` with the uppercase colon-separated SHA-256 fingerprint of the Google Play App Signing / release keystore certificate (from `keytool -list -v` or Play Console → App integrity).
   - Ensure `package_name` matches `applicationId` (`org.cashweb.cashew`).
   - In `AndroidManifest.xml`, declare an `<intent-filter android:autoVerify="true">` for `https://wallet.lotus.net` covering `/send`, `/auth`, and `/pair`.

> **Tip:** Both manifests also include `webcredentials` (iOS) and `delegate_permission/common.get_login_creds` (Android) so passkeys and Lotus account credentials work cleanly between native Vase and `lotus.net` / `wallet.lotus.net`.

---

## 3. Deep-Link Auth & Payout Address Return Flow (No Plugin Required)

Web applications that want to authenticate a user or request a payout destination (such as a mining pool, faucet, or merchant refund page) can invoke `/auth` or `lotus-auth://auth/v1` without requiring any browser extension.

### 3.1 Request Parameters

| Parameter | Required | Description |
| :--- | :--- | :--- |
| `protocol` | Yes | Must be `browser-connect/1` |
| `action` | Yes | `sign-in`, `payout`, or `sign-in+payout` |
| `origin` | Yes | Exact requesting HTTPS origin (e.g. `https://lotus.net`) |
| `callback` | Yes | Exact HTTPS return URL on the **same origin** as `origin` |
| `challenge` | For `sign-in` | Server-issued single-use nonce / challenge bound to `origin` |
| `state` | Yes | Opaque CSRF correlation token echoed back unchanged |
| `requestedChains` | For `payout` | Comma-separated CAIP-2 chain IDs (e.g. `bip122:000000000abc0cde58ee7e919d3d4de1`) |
| `destinationKind` | Optional | `address` (default) or `payment-code` (reusable BIP-47 payment code) |

### 3.2 Wallet Verification & Return Rules

Before showing the approval prompt, the wallet MUST enforce all of the following:

1. **Strict HTTPS & same-origin `callback` check:** Parse `origin` and `callback` as URLs. Both MUST use `https:` (except explicit loopback development builds), have no embedded credentials, and satisfy `callbackUrl.origin === originUrl.origin`. Reject `javascript:`, `data:`, custom-scheme, or cross-origin redirects fail-closed.
2. **Explicit user consent:** Display the exact requesting `origin`, the requested `action`, and the derived per-origin persona address or payment code. Never auto-approve on launch.
3. **Origin-bound persona isolation:** Derive the sign-in key and payout address from the `browser-connect/1` per-origin persona path (`account = 1'`) so unrelated sites cannot correlate a user's wallet identity.
4. **Fragment return (no server log leakage):** Return approved payloads via URL fragment (`#...`) on `callback` (e.g. `https://lotus.net/citizens/#state=...&address=...&signature=...`) or via a verified HTTPS POST back to a server-specified challenge endpoint when signing in. Returning sensitive proofs in the fragment avoids leaking them in HTTP `Referer` headers or proxy access logs.

---

## 4. Mobile Browser Extension & Fallback Architecture

Mobile browsers diverge sharply in Web Extension support. Lotus supports both platforms cleanly with a single protocol (`browser-connect/1`):

### 4.1 iOS: Safari Web Extension Bundled Inside Dart Vase

iOS Safari supports full Manifest V3 Safari Web Extensions when distributed as an app extension inside a host iOS app:

1. **Bundled target:** The Dart Vase iOS app ships a Safari Web Extension target (`VaseSafariExtension`) reusing the exact same zero-mining MV3 `browser-connect/1` content script and popup bridge as desktop Vase.
2. **Native Messaging + Keychain / Secure Enclave:**
   - The extension's background service worker communicates with the native Swift extension handler via `browser.runtime.sendNativeMessage`.
   - The host Dart Vase app and the Safari extension share an encrypted vault inside an Apple **App Group** container, with keys protected by the iOS Keychain / Secure Enclave (biometric Face ID / Touch ID).
   - Private keys never leave the Keychain-backed vault; the extension receives only signed `browser-connect/1` responses or derived per-origin public addresses.
3. **Zero-extension fallback:** If a user has not enabled the Safari Web Extension (or opens a link in an in-app browser like SFSafariViewController), the page falls back seamlessly to the `https://wallet.lotus.net/send` and `/auth` Universal Links.

### 4.2 Android: Chrome Universal Link / App Link Fallback

Android Chrome does not support third-party browser extensions. Therefore:

1. Web apps first attempt the `browser-connect/1` `MessageChannel` handshake with a short timeout (succeeds immediately on desktop Chromium/Firefox/Safari and iOS Safari with the Vase extension enabled).
2. When no extension responds, the web app navigates directly to the HTTPS Universal Link / Android App Link (`https://wallet.lotus.net/auth?...` or `https://wallet.lotus.net/send?...`).
3. Android verifies `/.well-known/assetlinks.json` and launches Dart Vase natively; if Dart Vase is not installed, Android Chrome opens Web Vase PWA at the exact same URL so the user can complete the action without installing anything.
4. For browsers that support Android extensions (such as Firefox for Android), the standard `browser-connect/1` WebExtension package works identically to desktop Firefox.

---

## 5. Related Specifications

- **[Browser Connect Protocol (`browser-connect/1`)](../browser-connect.md)** — W3C `MessageChannel` transport, stealth discovery, and per-origin persona isolation.
- **[Native Addresses (`addresses.md`)](../addresses.md)** — `xpi1...` address encoding and checksums.
- **[Message Signing (`message-signing.md`)](../message-signing.md)** — Off-chain application message signatures used by Sign in with Vase.
