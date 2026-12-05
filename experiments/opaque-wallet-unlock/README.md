# OPAQUE wallet-unlock spike

This is a nonproduction proof that an OPAQUE export key can unlock a local
encrypted random wallet seed while the account service stores only an OPAQUE
registration record. It does not change Lotus.net or either Vase client.

The client derives an AES-256-GCM wrapping key with HKDF-SHA-256 from
`exportKey`; the `info` and AEAD associated data bind the envelope to
`lotus/vase/wallet-seed-wrap/v1`, the canonical account name, chain ID, and
genesis hash. The random 32-byte seed remains the wallet entropy and remains
recoverable independently through Codex32 shares. A password reset cannot
decrypt or rewrap an existing local envelope. The test simulates recovery of
the seed from Codex32 shares and then rewrapping it under the new OPAQUE key.

## Run

```sh
npm ci
npm test
```

The registration and login tests run both client and server library functions
in one process. They verify correct and incorrect passwords, export-key
stability, server-visible record contents, account/network binding, and reset
recovery behavior. They do not yet exercise a network protocol or persistent
database.

## Library and limits

The spike pins `@serenity-kit/opaque` 1.1.0, which uses `opaque-ke` and states
RFC 9807 support. Its maintainers report a 7ASecurity penetration test/whitebox
review; the library README also says the implementation has no warranty. The
RFC notes that server compromise plus credential-file exposure can enable
offline password guessing. OPAQUE hides the password from the server; it does
not remove online guessing, password-entropy, deployment, or availability
risks.

Before production use, the implementation needs independent security review,
TLS and a pinned OPAQUE server identity, hardened handling of the OPRF seed and
server setup, rate limiting, fake records for unknown users, durable migration
and account-name rules shared by Lotus.net and Vase, and explicit outage and
reset UX. A fresh device needs the OPAQUE service to derive its wrapping key;
Codex32 shares remain the independent service-free recovery path. The current
tests are a local cryptographic proof, not a claim that Lotus accounts or Vase
currently use OPAQUE.

References: [RFC 9807](https://www.rfc-editor.org/rfc/rfc9807.html),
[`@serenity-kit/opaque`](https://github.com/serenity-kit/opaque),
[7ASecurity review](https://7asecurity.com/reports/pentest-report-opaque.pdf).
