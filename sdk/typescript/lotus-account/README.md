# Lotus account browser client

The two web surfaces use the same browser transport and WebAuthn/OPAQUE
ceremonies with independently scoped HttpOnly sessions on each origin. Both
must proxy the authority API to the same service. Consumers supply a loader
for the pinned OPAQUE package in their own dependency tree. The client does not
store session tokens, assertion tokens, export keys or PRF results. Callers
must dispose local key material when no longer needed and never send it across
an authority endpoint or log it.

A passkey result contains the authority's immutable credential UUID and the
WebAuthn raw credential ID. An optional PRF output is for client-only wallet
wrapping; absence does not imply that account authentication failed.
For planned password changes call `prepareOpaqueRegistration` and persist/verify
the new wallet wrapper before explicitly activating the credential. If
preparation fails, call `cancel()` to release the authority fence; `dispose()`
is local memory cleanup only. Do not retry or cancel blindly when activation
may have succeeded: resolve the authoritative account epoch first.

Offline PRF evaluation is only local wallet unlock; it is not an account
authentication proof. Persist the raw ID only alongside the authorized
local wallet wrapper; supply the configured trusted RP ID for that environment.

Test: `node --test sdk/typescript/lotus-account/index.test.mjs`.
