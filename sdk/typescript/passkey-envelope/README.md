# `@givelotus/passkey-envelope`

Transport-free 2-layer DEK+KEK WebAuthn PRF & OPAQUE wallet envelope primitive:

- Random 32-byte DEK encrypts the 32-byte master seed (+ optional bounded state blob) with AES-256-GCM
- Independent per-credential HKDF-SHA256 + AES-256-GCM DEK wraps (`webauthn-prf` 32B or `opaque-export` 64B)
- Versioned PRF domain tag (`walletPrfInput(domainTag)`)
- Optional `WalletScope` (100% wire-compatible with Vase's Go backup service) or generic `aad` binding
- Configurable `requireOpaqueWrap` (supports both OPAQUE+PRF cloud envelopes and PRF-only local vaults)

## Browser WebAuthn PRF Subpath (`@givelotus/passkey-envelope/browser`)

Import `@givelotus/passkey-envelope/browser` for the shared browser WebAuthn PRF helpers while keeping the root export (`.`) 100% transport-free:

- `supportsPasskeyPrf()`
- `extractPrfBytes(raw)` (handles `ArrayBuffer`, cross-realm `[object ArrayBuffer]`, typed array views, and plain 32-byte numeric arrays)
- `extractCredentialIdBytes(credential)` (handles `rawId` buffers, views, plain numeric arrays, and base64url `id` fallback)
- `createPasskeyPrfCredential(...)` & `getPasskeyPrfAssertion(...)` (with `allowCredentialIds`, `omitAllowCredentials`, `prfSalt` / `domainTag`, `prfEvalByCredential`, `toArrayBuffer`, and typed `PasskeyPrfError` codes)

Zero runtime dependencies (Web Crypto API); ships dual ESM (`dist/`) + CJS (`dist/cjs/`).
