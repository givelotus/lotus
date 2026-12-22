# `@givelotus/open-handle`

Pure TypeScript `open-handle/1` decentralized handle discovery SDK:

- §2 Handle normalization & IDNA2008 Punycode validation
- Level 1 discovery: RFC 8484 DoH (`TXT _handle.<domain>`, `SRV _handle._tcp.<domain>`), `/.well-known/handle.json`, and read-only `/.well-known/cashweb.json` transition fallback
- Level 2 fetch: `GET <directory>/api/v1/handles/<local>` and zero-server static `/.well-known/handles/<local>.json`
- RFC 8785 JCS canonicalization, `open-handle/record/v1` tagged SHA-256, and BIP-340 / ECDSA low-S / Ed25519 verification
- TOFU identity-key pin store with monotonic `seq` anti-rollback, planned `next_identity` rotation, and signed tombstones
- Deterministic NIP-05 projection

Depends only on `@noble/curves@1.9.1` and `@noble/hashes@1.8.0`. Ships dual ESM (`dist/`) + CJS (`dist/cjs/`).
