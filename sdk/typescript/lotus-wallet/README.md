# `@givelotus/lotus-wallet`

Unified Lotus v2 wallet engine (`family: 'bitcoin'`, `kind: 'lotus-v2'`),
Chronik client adapter (compatible with both `@givelotus/chronik` and protobuf
`@givelotus/chronik-client`), failure diagnostics (`./wallet-failure`), and
`ChainWalletAdapter` conformance (`@givelotus/wallet-core`).

Depends only on `@noble/curves@1.9.1` and `@noble/hashes@1.8.0`. Ships dual ESM (`dist/`) + CJS (`dist/cjs/`).
