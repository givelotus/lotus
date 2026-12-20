# Lotus Architecture

This repository contains the Lotus mainnet implementation and its supporting libraries and applications. See the [daemon guide](../daemon/README.md) for node setup and build instructions.

| Component                  | Location                                                      | Role                                                                          |
| -------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Node daemon                | `daemon/lotusd`, `daemon/lotusv1`                             | Current Lotus and Lotus Legacy sources, built as `lotusd` and `lotus-cli`     |
| Chronik                    | Pinned daemon submodules                                      | In-process Rust/C++ transaction indexer with HTTP protobuf and WebSocket APIs |
| NNG                        | Pinned daemon submodules                                      | Block and transaction pub/sub notifications                                   |
| Go SDK                     | `sdk/go/`                                                     | Go libraries for Lotus                                                        |
| Go browser connect         | `sdk/go/browserconnect/`                                      | Standalone Go module nested under the SDK                                     |
| TypeScript core            | `sdk/typescript/nakamoto/`                                    | Browser-safe multichain package `@givelotus/nakamoto`                         |
| TypeScript browser connect | `sdk/typescript/browser-connect/`                             | Browser and wallet connection library                                         |
| TypeScript Chronik         | `sdk/typescript/chronik-client/`                              | Chronik HTTP (Protobuf + Explorer JSON gateway) and WebSocket client          |
| TypeScript wallet          | `sdk/typescript/lotus-wallet/`, `sdk/typescript/wallet-core/` | Lotus wallet engine and shared wallet adapter types                           |
| Dart SDK                   | `sdk/dart/`                                                   | Libraries used by the Flutter wallet                                          |
| Rust SDK                   | `sdk/rust/`                                                   | Standalone bitcoinsuite and Chronik client crates                             |
| Vase wallet                | `wallets/vase/`                                               | Flutter client and Go server                                                  |
| Vase Web                   | `wallets/vase-web/`                                           | Lotus web wallet                                                              |
| GPU miner                  | `miner/`                                                      | OpenCL mining software                                                        |

Node setup initializes the Git submodules at the exact commits recorded in [`daemon/sources.json`](../daemon/sources.json). Run `make -C daemon setup SERIES=all` to initialize them. Builds use `daemon/.build/<series>`. Historical patch exports remain available for reference.

## Lotus Legacy mainnet

Lotus Legacy mainnet uses a difficulty-based log2 issuance curve, burns half of transaction fees, and distinguishes merkleized transaction IDs from hashes of raw serialization. Its headers are 160 bytes and blocks include serialized metadata. Chronik adapts its header, disk-offset, transaction-ID, and Taproot indexing behavior to these rules.

Avalanche and parking-policy code remains available, but eCash miner-fund and staking parking policies do not govern Lotus blocks. The Lotus miner fund is enforced by its own consensus checks.

## SDK ownership

Lotus maintains the SDKs listed above and [Vase Web](../wallets/vase-web/README.md). [Rapture](https://github.com/givelotus/rapture) maintains CashWeb and the Rapture wallet, which consume the Lotus SDK.

The [historical Lotus Legacy validation report](archive/lotus-legacy/v1-8c67fe1e85-validation.md) records builds, tests, replay, and sampled Chronik comparisons for that daemon candidate. Wallet, SDK, and miner validation are documented separately.
