# `@givelotus/passkey-envelope`

Transport-free 2-layer DEK+KEK WebAuthn PRF & OPAQUE wallet envelope primitive:

- Random 32-byte DEK encrypts the 32-byte master seed (+ optional bounded state blob) with AES-256-GCM
- Independent per-credential HKDF-SHA256 + AES-256-GCM DEK wraps (`webauthn-prf` 32B or `opaque-export` 64B)
- Versioned PRF domain tag (`walletPrfInput(domainTag)`)
- Optional `WalletScope` (100% wire-compatible with Vase's Go backup service) or generic `aad` binding
- Configurable `requireOpaqueWrap` (supports both OPAQUE+PRF cloud envelopes and PRF-only local vaults)

Zero runtime dependencies (Web Crypto API); ships dual ESM (`dist/`) + CJS (`dist/cjs/`).
