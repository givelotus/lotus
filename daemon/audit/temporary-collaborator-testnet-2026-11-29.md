# Temporary Lotus V2 collaborator testnet

**Private readiness: GO for a limited temporary collaborator testnet. Deployment and access: pending owner approval.** This network is for disposable test coins. The formal testnet, mainnet, V1, and production are distinct release decisions. No rehearsal process or container remains running.

## Private collaborator rehearsal

Two fresh AMD64 `-testnet` nodes joined over an explicit WebSocket URI and negotiated P2P v2. The run used the candidate package's temporary wallet with fresh local keys. After maturing the first native coinbase, the observer signed and broadcast a 252-byte version-7 send of 2 XPI with a 1,000-atom fee. Its RPC transaction ID is `c73fe2866c8e3c6cad63d0bc94a34e7164a0b47b9678181290631cec91b22040`. Both nodes reported the same height-102 confirmation in RPC and native Explorer, the same transaction ID through compatibility Chronik, and the exact signed bytes through RPC. The transaction reached the miner RPC mempool within 1.69 seconds, and the sequential harness observed full confirmation parity in 5.82 seconds on the miner and 8.99 seconds on the observer. Mining was triggered immediately. These are single-host, unloaded smoke timings.

The observer reopened the same volume at height 102 after an outage, rejoined and indexed through height 104. The harness then stopped it, restored its height-101 snapshot, verified that Chronik did not yet cover the transaction, rejoined and checked that the transaction and height-104 tip matched after replay. Both daemons exited cleanly. The no-egress isolated run recorded elapsed time and all startup flags. [Passing receipt and checksums](../../../lotus-release-artifacts/v2/collaborator-topology.Q6WvrE/attempt-3/RECEIPT.SHA256)

The two failed test-harness attempts were preserved. One passed a bare hash to a CLI parameter expecting JSON. The other detected a Python fixture transaction ID derived with the regtest signing domain. The passing run uses the fixed testnet wallet ID derivation and checks the output against the daemon decoder, broadcast and both Chronik endpoints.

Run a new private rehearsal in a fresh output directory with `~/repos/lotus-release-artifacts/v2/collaborator-topology.Q6WvrE/run.sh qualify /absolute/new/output`. The runner uses the existing heavy lock and a no-egress Linux container.

## Install and tool compatibility

Extract the private [Linux collaborator pack](../../../lotus-release-artifacts/v2/collaborator-pack.NfR9Ag/lotus-v2-temporary-collaborator-a6d79759-linux-amd64-v1.tar.gz), verify SHA-256 `9730b0b05ddae3b713529b2c94b70282f262bd21a99d485276490eecdd6581fa` and follow the [runbook](../../../lotus-release-artifacts/v2/collaborator-pack.NfR9Ag/packet/README.md). It covers dependency checks, exact loopback launch flags, manual peer bootstrap with `addnode <approved WebSocket URI> onetry`, wallet creation and signing, disposable funds, Explorer setup, support, stop and rollback. Use the wallet only with newly generated disposable keys. Preserve the stopped volume for rollback. Open a fresh private directory to reset. An approved live instance needs its own trusted block-one checkpoint.

The staged archive was extracted and verified in a separate no-egress Ubuntu 24.04 AMD64 run. The guide flags launched the daemon on a fresh volume, generated a block, stopped cleanly and reproduced the exact identity and tip after same-volume restart. The temporary cookie absence on the first restart readiness poll resolved on retry. [Archive and installation qualification](../../../lotus-release-artifacts/v2/collaborator-pack.NfR9Ag/qualification.json)

Pinned Frank/Nakamoto independently decoded and re-encoded the actual signed transaction, verified the signature and TxID under the provisional ChainID and rejected the regtest signing domain. This scope is the SDK wire path with exact temporary profile inputs. The bundled offline wallet is the tested send path. The pinned Explorer proxy accepted the exact running-daemon captures for status, block one and the confirmed transaction in a local replay. It rejected a reversed checkpoint and stale epoch, and the write route refused broadcast. The current Explorer unit suite passed 31 checks. Use the pack's read path or the native Chronik endpoint on a private node. This does not enable the production Frank, Vase or Browser Connect profile. [SDK receipt](../../../lotus-release-artifacts/v2/temporary-testnet-interface-support/attempt-3-sdk-wire-receipt.json) · [Explorer receipt](../../../lotus-release-artifacts/v2/temporary-testnet-interface-support/attempt-3-explorer-receipt.json)

## Exact candidate

Use Linux AMD64 source `a6d79759b0edd0a40149d0a685f22927796e7143`, tree `b0455c06144889fc1fdf625aad2e7eb87b7533e3` with native C++ Chronik and MDBX. The private test-only review tip is `67bfafc24e0bef2f894fb55fa20ff68549d00bc0`, tree `13791ba0ee211ce61caab4b799da597488e9190a`. The test-only diff touches 13 paths and the runtime binary remains pinned to a6d. [Exact source and binary provenance](../../docs/lotus-v2/network-profiles/collaborator-testnet/README.md)

| Binary | SHA-256 |
| --- | --- |
| lotusd | `a4b0b96d380441cfbde02ff4b54a309452551104d8fafa9c1c7a1b084adb9b5b` |
| lotus-cli | `963689f1fc6bf8df1a7a316fffcc2aed740cd00dfc8c18ffb2274583ab1cc64f` |
| lotus-seeder | `e8b08277d08b7de0817ed8aaeb87a4bc7de30c089951f6896c0fde6b9059edca` |

The selected profile is `lotus-v2-testnet-placeholder-a6d79759-stake-trial`. RPC genesis is `00000000847b57404820e16c3f539f35b56a75b8312d7d0f0bafa3f971563873`, Chronik genesis is `73385671f9a3af0b0f7d2d31b8756ab5359f533f6ce1204840577b8400000000`, signing ChainID is `5f5e904cc5dfab62a8b62ee22551bca02e47a6d92d0de1f73c150e906bc3851b`, and CAIP-2 is `bip122:00000000847b57404820e16c3f539f35`. The native address HRP is `txpi`. Browser Connect signing stays disabled. The profile uses `-testnet`, `testnet3`, explicit WebSocket peers on `/p2p/ws`, and no automatic discovery. The first empty block RPC reported a 5,000 XPI subsidy and no fees. Source uses a halving interval of 210,000. [Versioned registry](../../docs/lotus-v2/network-profiles/collaborator-testnet/profiles-v1.json)

## Open gates

The 8 GiB DB-crash replay reached iteration 11 of 40 and recorded one cgroup OOM kill. The retained full functional baseline is 212 passed, 99 failed and 121 skipped. The scoped fixture and two-node evidence have separate coverage. The retained nine-peer exact-a6d finality proof used default Avalanche thresholds and a provisioned stake quorum. The temporary network intentionally runs with Avalanche off and uses proof-of-work confirmations. Mining stops when its sole miner is offline. The temporary topology smoke covers latency for a single send, with no sustained-load or 100k TPS claim. [OOM and functional ledger](launch-v2-functional-qualification-2026-11-29.md) · [Nine-peer finality evidence](../../../lotus-release-artifacts/v2/native-stake-viability-20261128.65icGA2p/default-stake/quorum-2/summary.json)

Formal testnet is no-go pending exact identity, quorum and release-suite decisions. Mainnet is no-go pending live monetary parity and separate policy and release qualification. The independent single-GPU arithmetic replay passed. The running temporary binary uses inherited disposable issuance. [Single-GPU profile](../../docs/lotus-v2/network-profiles/single-gpu-provisional/README.md)

## Approval to make the network available

Request approval for this exact versioned profile and package, an isolated operator-owned test host and its data root, and the named collaborator account allowlist. Proposed endpoint owner and stop/reset authority are Shammah or his explicitly named delegate. Proposed initial access window is seven days from first invitation. Provide the known-good peer URI and block-one checkpoint only to approved collaborators. Prefer an authenticated private TCP tunnel to the operator's WebSocket listener. Keep RPC and Chronik on loopback. Approval must identify the concrete target host, people who get access, expiry date and operator. Any external messaging, host changes, access grants, service start, upload, DNS or ingress needs approval before action.
