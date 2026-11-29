# Temporary collaborator testnet profile

The [recovery candidate registry](profiles-recovery-v1.json) pins Linux AMD64 source `34a6aa64a3f6b067d695530f7edb76818d3c2ab7` and daemon SHA-256 `676fda2dd4feb7c93f8e19f863292309a4934388946d6b7e7d142f7e63890dee`. Its file SHA-256 is `09d01a6be8c8ea4b22769e4ff7e58d8697ec96ebe469ae10e15113b4ac39d048`. It uses the identity below. See the [private handoff and exact-artifact checks](../../../../daemon/audit/temporary-collaborator-testnet-2026-11-29.md#qualified-crash-recovery-candidate).

Use `lotus-v2-testnet-placeholder-a6d79759-stake-trial` for the private disposable candidate. [Versioned profile](profiles-v1.json) is the unchanged registry used by the retained nine-peer native-stake trial. Its SHA-256 is `06738ebba22d7a4d0e4d9dbabec10310cff47306a1f9ee021a86a5edf5f5f715`. Browser Connect signing is disabled. Use fresh isolated datadirs and explicit trusted WebSocket peers. This profile has no built-in DNS or fixed seeds. Formal testnet has its own proposal and approval. [Formal identity proposal](../release-testnet-review/README.md)

| Field | Value |
| --- | --- |
| Mode and subdirectory | `-testnet`, RPC chain `test`, `testnet3` |
| RPC genesis, display order | `00000000847b57404820e16c3f539f35b56a75b8312d7d0f0bafa3f971563873` |
| Chronik genesis, native order | `73385671f9a3af0b0f7d2d31b8756ab5359f533f6ce1204840577b8400000000` |
| Signing ChainID | `5f5e904cc5dfab62a8b62ee22551bca02e47a6d92d0de1f73c150e906bc3851b` |
| CAIP-2 | `bip122:00000000847b57404820e16c3f539f35` |
| Chronik index profile | `7cd89c95aec29cd3bbcf9beda31c959a5442e1f7a52c5457fd608a8ec0e592f4` |
| Native recipient HRP and transaction version | `txpi`, 7 |
| Default P2P, RPC and Chronik ports | 11605, 11604 and 18331 |
| WebSocket P2P path | `/p2p/ws` |
| Wire and disk magic | `c2b6f0cf`, `f39ff496` |

The earlier Linux AMD64 topology and native-stake reference used source `a6d79759b0edd0a40149d0a685f22927796e7143`, tree `b0455c06144889fc1fdf625aad2e7eb87b7533e3`. The preserved build cache sets `BUILD_CHRONIK=ON`, `CHRONIK_IMPLEMENTATION=native` and `CHRONIK_NATIVE_MDBX=ON`. The review bundle tip is `67bfafc24e0bef2f894fb55fa20ff68549d00bc0`, tree `13791ba0ee211ce61caab4b799da597488e9190a`. Its 13 changed paths are confined to the functional suite and Avalanche unit tests. Binary provenance stays with the runtime source.

| Executable | SHA-256 |
| --- | --- |
| `lotusd` | `a4b0b96d380441cfbde02ff4b54a309452551104d8fafa9c1c7a1b084adb9b5b` |
| `lotus-cli` | `963689f1fc6bf8df1a7a316fffcc2aed740cd00dfc8c18ffb2274583ab1cc64f` |
| `lotus-seeder` | `e8b08277d08b7de0817ed8aaeb87a4bc7de30c089951f6896c0fde6b9059edca` |

The trial source uses inherited height-based issuance with an initial subsidy of 5,000,000,000 atoms (5,000 XPI at six decimals), halving every 210,000 blocks before fees. The default testnet miner fund, staking rewards and default treasury are disabled. The network's temporary coins are disposable. Confirm the coinbase and actual startup flags in the current smoke receipt.

The separate [single-GPU inputs](../single-gpu-provisional/README.md) passed a fresh Python P04/P06 run and a rerun of the native C++ harness from the frozen source. This evidence covers arithmetic on synthetic block-accounting inputs, including the 490,893.728731 XPI first gross subsidy and one-atom overclaim rejection. A mined genesis and wiring into the daemon's regular mining and validation paths remain open.

To reset a private instance, stop every node using its dedicated data root. Retain that root for rollback and allocate a fresh private root for the same profile. Recheck genesis and both identity endpoints before funding or connecting a wallet. A changed network identity or consensus setting requires a new profile and fresh volumes.
