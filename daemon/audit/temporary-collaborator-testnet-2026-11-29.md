# Temporary Lotus V2 collaborator testnet

**Temporary testnet with public WebSocket peering.** The exact Linux artifact passed local qualification, including ordinary startup after a forced stop. Live deployment and public ingress need explicit approval and external verification. The earlier owner-only commissioning proposal below is historical. Formal testnet and mainnet remain separate release decisions. [Public peering runbook](../../../lotus-infra-testnet/PUBLIC-TESTNET-PEERING.md)

## Seeded GitHub prerelease

The temporary-testnet prerelease includes the default bootstrap peer `wss://testnet.lotus.net:11605/p2p/ws`. It is a persistent WebSocket peer for a fresh default `-testnet` node and uses ordinary hostname resolution. Explicit peer options, `-dns=0`, and `-fixedseeds=0` suppress the built-in peer. Genesis, signing ChainID, and profile ID are unchanged. Report the public endpoint and live block-one checkpoint after commissioning. The prior VM packet below remains tied to its own exact binary.

| Pin | Value |
| --- | --- |
| Source commit | `5808431583dd375f16b28db12c07e5cc0393ff9d` |
| Source tree | `8ffeceedb8044d85db1a35dc9e6757e302fb998d` |
| `lotusd` SHA-256 | `de41160b4976dd98d768262649fa57f940bde9451a79fdcf5ae2459b77413964` |
| Linux AMD64 archive SHA-256 | `97301244ff44e14d9d21f74f8da661951f3e735306cba5585276adfb5809ebbb` |
| Profile registry SHA-256 | `5ec819036e812729c67d3616d41669e169c3427bfc17319ff74efdc2e164da85` |

The exact seeded build passed a fresh two-peer hostname bootstrap with a local hostname mapping and no public network access. Both daemons confirmed a signed V7 payment. The restarted observer preserved the payment, caught up to height 104, and replayed from its rollback snapshot. The saved crash, fresh forced stop, and simulated interrupted recovery also passed on this build. Public DNS and cross-network peering remain commissioning evidence. [GitHub prerelease](https://github.com/givelotus/lotusd/releases/tag/lotus-v2-0.34.1-testnet.1) · [Release checksums](../../../lotus-private-release-evidence/testnet-host-bootstrap.v9sHgg/github-prerelease/SHA256SUMS) · [Bootstrap and payment receipts](../../../lotus-private-release-evidence/testnet-host-bootstrap.v9sHgg/run.UrZcog/receipt/events.jsonl) · [Recovery rerun](../../../lotus-private-release-evidence/testnet-host-bootstrap.v9sHgg/crash-qualified.log)

## Qualified crash recovery candidate

Source `34a6aa64a3f6b067d695530f7edb76818d3c2ab7`, tree `a329703b0b9e2d054588a91685cf09ba7e990a7c`, based on `a6d79759b0edd0a40149d0a685f22927796e7143`. Commit `cafccb4879bda6e57975bf5b55443a0745836e94` adds startup recovery, publication ordering and regressions. Commit `a241cf485c55dfd049d7a49c3bbd4618f8a7b35f` hardens index-open and resync failures. The tip rejects truncated MDBX files before the database library can initialize over them. The incremental source bundle requires that base and has SHA-256 `0a92124bf6f29d46c23b1e6383dfb415184b0a0500fb1dc599dcbff518463856`. The daemon, CLI and seeder were built for Linux AMD64 with native C++ Chronik and MDBX in image `sha256:f0c1b64769da60cb1c8f50593673cd10ca2c4a72312b25195aa2049df9c5b462`. [Source bundle](../../../lotus-private-release-evidence/chronik-recovery-fix.lQKuOb/final-source.bundle) · [Build log](../../../lotus-private-release-evidence/chronik-recovery-fix.lQKuOb/compile-release-final.log) · [Evidence manifest](../../../lotus-private-release-evidence/chronik-recovery-fix.lQKuOb/QUALIFICATION.SHA256)

| Artifact | SHA-256 |
| --- | --- |
| `lotusd` | `676fda2dd4feb7c93f8e19f863292309a4934388946d6b7e7d142f7e63890dee` |
| `lotus-cli` | `a8e1f2e9f18fa235f9bf899dc5b63a19632304a2761edd6c9a8dbd4fcfee3610` |
| `lotus-seeder` | `19e5ad927f39bb1425f5e96ea3dc2c3e4abc5d7eedada565a6e2c8576b12caf5` |
| [Linux collaborator archive](../../../lotus-private-release-evidence/chronik-recovery-fix.lQKuOb/release-final/lotus-v2-temporary-collaborator-34a6aa64-linux-amd64-v2.tar.gz) | `3f295f40acec37f2f2bbe34971a4740063e83f6144486ede47af2bfa2fdec0a0` |
| [Versioned recovery registry](../../docs/lotus-v2/network-profiles/collaborator-testnet/profiles-recovery-v1.json) | `09d01a6be8c8ea4b22769e4ff7e58d8697ec96ebe469ae10e15113b4ac39d048` |

The profile ID stays `lotus-v2-testnet-placeholder-a6d79759-stake-trial`. Genesis, signing ChainID, CAIP-2, transaction and address encoding, and explicit WebSocket peering are unchanged. The extracted package followed the revised operator runbook and passed the exact startup, first-block and restart identity checks. Chronik briefly returned HTTP 500 while it initialized, then the retry matched the original identity and checkpoint. Use disposable keys and private data roots. Keep Browser Connect signing disabled. [Operator runbook](../../../lotus-private-release-evidence/chronik-recovery-fix.lQKuOb/release-final/packet/README.md) · [Install log](../../../lotus-private-release-evidence/chronik-recovery-fix.lQKuOb/release-final/install.log)

The daemon persists the block, undo data and synchronous block-index entries before publishing a connected block to Chronik. The normal UTXO cache flush policy applies. During startup, if Chronik is ahead on the same validated chain and its highest block is missing from the daemon block index, the daemon saves the old index as `indexes/chronik.before-recovery-<tip hash>` under the active network data root and rebuilds through the locally validated tip. Leave the saved directory in place for inspection or rollback.

| Gate on the exact final daemon | Result |
| --- | --- |
| Captured 104/105 mismatch | Passed. Ordinary startup while disconnected agreed at 104 in RPC and Chronik and preserved the earlier signed 2 XPI V7 payment and original index. The surviving WebSocket peer supplied the original 105 on rejoin. A second ordinary restart and payment read passed. |
| Fresh forced stop after relay | Passed. The daemon opened from height 104, rewound known block 105 in Chronik and replayed it from local data. RPC and Chronik agreed on the exact relayed 105 before reconnection. Earlier payment and a second ordinary restart passed. |
| Settled-tip control and reorg | Passed. Settled forced stop retained 104. Peers reorged off 106 onto 107. The winning tip and payment agreed in RPC and Chronik through an offline restart and rejoin. |
| Retry and error handling | Passed. A disposable copy representing interruption just after the preservation rename restarted offline and caught up on rejoin. An incompatible MDBX binding and known-corrupt sidecar each failed visibly on two ordinary startups without the recovery path replacing the index. |
| Native Chronik | Passed, 550 tests and 85,561 assertions. |

[Captured/reorg and fresh verification log](../../../lotus-private-release-evidence/chronik-recovery-fix.lQKuOb/qualification-final.log) · [Incompatible binding and corrupt DB controls](../../../lotus-private-release-evidence/chronik-recovery-fix.lQKuOb/errors-certified.log) · [Native test log](../../../lotus-private-release-evidence/chronik-recovery-fix.lQKuOb/chronik-unit-final.log)

Rerun on the exact final build using the existing host lock and memory guard. The crash harness adds the retained fixture’s block-one checkpoint to the same network identity. Its canonical fixture fingerprint differs from the SHA-256 of the packaged registry. The package installation check uses the shipped registry directly and verifies a newly mined checkpoint. Choose a new path for each crash or benchmark invocation.

```bash
evidence="$HOME/repos/lotus-private-release-evidence/chronik-recovery-fix.lQKuOb"
run="$evidence/requalify-$(date +%s)"
"$evidence/qualify.sh" "$run"
LOTUS_SETTLED_NODE="$run/captured/node-0" \
  "$evidence/negative.sh" "$run-errors"
"$evidence/measure.sh" "$evidence/recheck-paired-$(date +%s)"
"$evidence/release-final/run-install.sh"
```

### Paired signed-transfer smoke

Sequential Linux AMD64 runs used copies of the same warm height-236 data and eight blocks with four signed V7 transfers per block. Elapsed mining RPC includes proof of work. The block-connect timer ends before the separate persistence step. Chronik catch-up is measured from the mining RPC return to the first matching Chronik tip.

| Variant | Coin-cache DB writes | Durability work | Median block connect before durability | Median mining RPC | Median Chronik catch-up |
| --- | ---: | --- | ---: | ---: | ---: |
| Original a6d79759 | 0 | 0 explicit disk flushes | 5.605 ms | 375.749 ms | 10.265 ms |
| Recovery 34a6aa64 | 0 | 8 block/undo/index barriers, median 4.115 ms | 2.760 ms | 363.291 ms | 5.070 ms |
| Full-flush trial | 8 | 8 block/undo flushes and 8 block-index writes | 4.240 ms | 449.637 ms | 4.967 ms |

This is a small process-kill and disk-cost check with proof-of-work and host variance. Sustained throughput, high-load tails, and power-loss behavior remain unmeasured. [Raw timings and counts](../../../lotus-private-release-evidence/chronik-recovery-fix.lQKuOb/paired-final/comparison.json) · [Binary hashes](../../../lotus-private-release-evidence/chronik-recovery-fix.lQKuOb/paired-final/binaries.sha256) · [Workload](../../../lotus-private-release-evidence/chronik-recovery-fix.lQKuOb/paired-final/workload.json)

## Historical a6d79759 startup failure and full-flush trial

After the original candidate relayed block 105 and was killed, the daemon reopened at 104 while Chronik retained 105. Chronik could not find the block-index entry needed to rewind and startup exited. Both tested repair flags preserved the earlier signed payment. A chain reindex recovered 105 from local files. A Chronik reindex recovered 104, then the surviving peer supplied 105. [Original failure and workaround evidence](../../../lotus-private-release-evidence/native-chronik-crash.dgOAaD/SHA256SUMS)

The per-block durability trial `779e20cb7b69b64ca48255c47c05025f7579360dd84b4b46ff34731a62da4b8d` passed a fresh forced-stop replay. It reopened RPC and Chronik at the newly relayed block 105 while disconnected and reverified the earlier signed payment after reconnect. Running the very same trial against an untouched recovery copy of the old 104/105 mismatch still exited with code 1 on ordinary startup. Qualification needs both fresh-crash prevention and ordinary startup recovery of the captured state. [Fresh forced-stop replay](../../../lotus-private-release-evidence/chronik-prevention-confirm.2XoGIh/run.log) · [Captured-volume retry](../../../lotus-private-release-evidence/chronik-captured-reopen.ngUv4s/reopen-trial.log)

A paired no-egress smoke mined 32 empty blocks per binary on fresh copies of the same height-104 volume, sequentially in one Linux AMD64 container. The trial performed 32 block/undo flushes and 32 block-index writes during the measured interval. The baseline performed zero of each. Elapsed mining RPC time was 3,375 ms for the baseline and 3,489 ms for the trial. The single pair includes proof-of-work variance. It demonstrates the per-block disk work and leaves loaded throughput and cache costs open. Chronik rewind calls the host for the block-index entry, block data and undo. Those are the dependencies the replacement candidate persists before index publication. [Paired smoke and raw logs](../../../lotus-private-release-evidence/chronik-durable-cost.X7bjfK/SHA256SUMS)

## Private collaborator rehearsal

Two fresh AMD64 `-testnet` nodes joined over an explicit WebSocket URI and negotiated P2P v2. The run used the candidate package's temporary wallet with fresh local keys. After maturing the first native coinbase, the observer signed and broadcast a 252-byte version-7 send of 2 XPI with a 1,000-atom fee. Its RPC transaction ID is `c73fe2866c8e3c6cad63d0bc94a34e7164a0b47b9678181290631cec91b22040`. Both nodes reported the same height-102 confirmation in RPC and native Explorer, the same transaction ID through compatibility Chronik, and the exact signed bytes through RPC. The transaction reached the miner RPC mempool within 1.69 seconds, and the sequential harness observed full confirmation parity in 5.82 seconds on the miner and 8.99 seconds on the observer. Mining was triggered immediately. These are single-host, unloaded smoke timings.

The observer reopened the same volume at height 102 after an outage, rejoined and indexed through height 104. The harness then stopped it, restored its height-101 snapshot, verified that Chronik did not yet cover the transaction, rejoined and checked that the transaction and height-104 tip matched after replay. Both daemons exited cleanly. The no-egress isolated run recorded elapsed time and all startup flags. [Passing receipt and checksums](../../../lotus-release-artifacts/v2/collaborator-topology.Q6WvrE/attempt-3/RECEIPT.SHA256)

The two failed test-harness attempts were preserved. One passed a bare hash to a CLI parameter expecting JSON. The other detected a Python fixture transaction ID derived with the regtest signing domain. The passing run uses the fixed testnet wallet ID derivation and checks the output against the daemon decoder, broadcast and both Chronik endpoints.

Run a new private rehearsal in a fresh output directory with `~/repos/lotus-release-artifacts/v2/collaborator-topology.Q6WvrE/run.sh qualify /absolute/new/output`. The runner uses the existing heavy lock and a no-egress Linux container.

## Historical package and tool compatibility

The earlier [Linux collaborator pack](../../../lotus-release-artifacts/v2/collaborator-pack.NfR9Ag/lotus-v2-temporary-collaborator-a6d79759-linux-amd64-v1.tar.gz) has SHA-256 `9730b0b05ddae3b713529b2c94b70282f262bd21a99d485276490eecdd6581fa`. Its installation was tested with the [runbook](../../../lotus-release-artifacts/v2/collaborator-pack.NfR9Ag/packet/README.md). It covers dependency checks, exact loopback launch flags, manual peer bootstrap with `addnode <approved WebSocket URI> onetry`, wallet creation and signing, disposable funds, Explorer setup, support, stop and rollback. Use the wallet only with newly generated disposable keys. Preserve the stopped volume for rollback. Open a fresh private directory to reset. An approved live instance needs its own trusted block-one checkpoint.

The staged archive was extracted and verified in a separate no-egress Ubuntu 24.04 AMD64 run. The guide flags launched the daemon on a fresh volume, generated a block, stopped cleanly and reproduced the exact identity and tip after same-volume restart. The temporary cookie absence on the first restart readiness poll resolved on retry. [Archive and installation qualification](../../../lotus-release-artifacts/v2/collaborator-pack.NfR9Ag/qualification.json)

Pinned Frank/Nakamoto independently decoded and re-encoded the actual signed transaction, verified the signature and TxID under the provisional ChainID and rejected the regtest signing domain. This scope is the SDK wire path with exact temporary profile inputs. The bundled offline wallet is the tested send path. The pinned Explorer proxy accepted the exact running-daemon captures for status, block one and the confirmed transaction in a local replay. It rejected a reversed checkpoint and stale epoch, and the write route refused broadcast. The current Explorer unit suite passed 31 checks. Use the pack's read path or the native Chronik endpoint on a private node. This does not enable the production Frank, Vase or Browser Connect profile. [SDK receipt](../../../lotus-release-artifacts/v2/temporary-testnet-interface-support/attempt-3-sdk-wire-receipt.json) · [Explorer receipt](../../../lotus-release-artifacts/v2/temporary-testnet-interface-support/attempt-3-explorer-receipt.json)

## Earlier topology and trial pins

The earlier topology used Linux AMD64 source `a6d79759b0edd0a40149d0a685f22927796e7143`, tree `b0455c06144889fc1fdf625aad2e7eb87b7533e3` with native C++ Chronik and MDBX. The private test-only review tip is `67bfafc24e0bef2f894fb55fa20ff68549d00bc0`, tree `13791ba0ee211ce61caab4b799da597488e9190a`. The test-only diff touches 13 paths and the runtime binary remains pinned to a6d. [Exact source and binary provenance](../../docs/lotus-v2/network-profiles/collaborator-testnet/README.md)

| Binary | SHA-256 |
| --- | --- |
| lotusd | `a4b0b96d380441cfbde02ff4b54a309452551104d8fafa9c1c7a1b084adb9b5b` |
| lotus-cli | `963689f1fc6bf8df1a7a316fffcc2aed740cd00dfc8c18ffb2274583ab1cc64f` |
| lotus-seeder | `e8b08277d08b7de0817ed8aaeb87a4bc7de30c089951f6896c0fde6b9059edca` |

The selected profile is `lotus-v2-testnet-placeholder-a6d79759-stake-trial`. RPC genesis is `00000000847b57404820e16c3f539f35b56a75b8312d7d0f0bafa3f971563873`, Chronik genesis is `73385671f9a3af0b0f7d2d31b8756ab5359f533f6ce1204840577b8400000000`, signing ChainID is `5f5e904cc5dfab62a8b62ee22551bca02e47a6d92d0de1f73c150e906bc3851b`, and CAIP-2 is `bip122:00000000847b57404820e16c3f539f35`. The native address HRP is `txpi`. Browser Connect signing stays disabled. The profile uses `-testnet`, `testnet3`, explicit WebSocket peers on `/p2p/ws`, and no automatic discovery. The first empty block RPC reported a 5,000 XPI subsidy and no fees. Source uses a halving interval of 210,000. [Versioned registry](../../docs/lotus-v2/network-profiles/collaborator-testnet/profiles-v1.json)

## Open gates

The 8 GiB DB-crash replay reached iteration 11 of 40 and recorded one cgroup OOM kill. The retained full functional baseline is 212 passed, 99 failed and 121 skipped. The scoped fixture and two-node evidence have separate coverage. The retained nine-peer exact-a6d finality proof used default Avalanche thresholds and a provisioned stake quorum. The temporary network intentionally runs with Avalanche off and uses proof-of-work confirmations. Mining stops when its sole miner is offline. The temporary topology smoke covers latency for a single send, with no sustained-load or 100k TPS claim. [OOM and functional ledger](launch-v2-functional-qualification-2026-11-29.md) · [Nine-peer finality evidence](../../../lotus-release-artifacts/v2/native-stake-viability-20261128.65icGA2p/default-stake/quorum-2/summary.json)

Formal testnet is no-go pending exact identity, quorum and release-suite decisions. Mainnet is no-go pending live monetary parity and separate policy and release qualification. The independent single-GPU arithmetic replay passed. The running temporary binary uses inherited disposable issuance. [Single-GPU profile](../../docs/lotus-v2/network-profiles/single-gpu-provisional/README.md)

## Earlier invite-only approval proposal

Request approval for this exact versioned profile and package, an isolated operator-owned test host and its data root, and the named collaborator account allowlist. Proposed endpoint owner and stop/reset authority are Shammah or his explicitly named delegate. Proposed initial access window is seven days from first invitation. Provide the known-good peer URI and block-one checkpoint only to approved collaborators. Prefer an authenticated private TCP tunnel to the operator's WebSocket listener. Keep RPC and Chronik on loopback. Approval must identify the concrete target host, people who get access, expiry date and operator. Any external messaging, host changes, access grants, service start, upload, DNS or ingress needs approval before action.

## Earlier owner-only commissioning evidence

Offline qualification passed again using the exact recovery archive and
two actual Linux AMD64 testnet daemons with no outbound network. Both
confirmed a signed V7 payment at height 102. RPC and native Chronik
matched the payment, recipient, fee and serialized bytes. The restarted
peer retained the payment and caught up to height 104. The proof is
local. The block-one hash for the commissioned instance remains pending.

The private infrastructure approval packet passed independent review at
`e7887698aa7cc50984f6018344fc0310b9382930` on
`review/hosted-v2-testnet`. See
[`TEMPORARY-COLLABORATOR.md`](../../../lotus-infra-testnet/TEMPORARY-COLLABORATOR.md)
for the proposed host, operator, data root, IAP forwarding restriction,
commissioning deadline, exact startup flags, verifier, and rollback.
Commissioning is proposed for Shammah alone. The collaborator allowlist
is empty. Require a tested automatic stop at expiry before named invitations.

Evidence and rerun scripts are in
[`collaborator-approval.Gi2nYh`](../../../lotus-private-release-evidence/collaborator-approval.Gi2nYh/),
including `evidence.SHA256SUMS` and the live local verifier receipts in
`run.VUDQ5I/receipt/events.jsonl`. Review covered startup safety, forwarding
scope, expiry and the live verifier evidence. Cloud host and IAP behavior
remain to be checked after approval. Browser Connect signing stays disabled.
