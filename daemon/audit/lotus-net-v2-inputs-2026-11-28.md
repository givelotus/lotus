# Lotus V2 inputs for lotus.net

## Temporary collaborator candidate

The published temporary testnet build is `lotus-v2-0.34.1-testnet.1`, Linux AMD64. It includes the default `wss://testnet.lotus.net:11605/p2p/ws` bootstrap peer and the same provisional chain identity. The DNS seed is live. A fresh daemon discovered the compiled WebSocket peer and synced block one without an explicit peer override. The commissioned node reported the same block-one tip through RPC and native Chronik after a persistent-volume restart. Block one in RPC display order is `000006ca2b782e0062ce50dc8c17e75fdf523b1ab885e7f6d7529169d8974ea8`. [Fresh peer](../../../lotus-private-release-evidence/testnet-public-dns.ntPh6F/fresh-hostname-peer.json) · [Restart receipt](../../../lotus-private-release-evidence/testnet-live-peer.YiG2Gz/host-checkpoint-after-restart.json) Browser Connect signing stays disabled. [GitHub prerelease](https://github.com/givelotus/lotusd/releases/tag/lotus-v2-0.34.1-testnet.1) · [Seeded build pins and private qualification](temporary-collaborator-testnet-2026-11-29.md#seeded-github-prerelease)

The earlier explicit-peer rehearsal used Linux AMD64 `34a6aa64a3f6b067d695530f7edb76818d3c2ab7`, daemon SHA-256 `676fda2dd4feb7c93f8e19f863292309a4934388946d6b7e7d142f7e63890dee`, for private collaborator integration. The network profile remains `lotus-v2-testnet-placeholder-a6d79759-stake-trial`. Two isolated `-testnet` peers relayed a block, and RPC and Chronik agreed after crash recovery and rejoin. The same signed V7 payment remains readable. The prior Nakamoto wire and read-only Explorer receipts use the same identity and fixture. Use the bundled temporary wallet for signing with disposable keys. Browser Connect signing stays disabled. [Recovery registry](../../docs/lotus-v2/network-profiles/collaborator-testnet/profiles-recovery-v1.json) · [Exact checksums and rerun](temporary-collaborator-testnet-2026-11-29.md#qualified-crash-recovery-candidate)

## Application readiness

1. Stage the existing read-only Explorer against the temporary peer. The hosting handoff calls for the staging namespace, deploy permissions, private read path and HTTPS Gateway. Verify `/readyz` and the commissioned block one through the staged app before enabling the public lotus.net link. The temporary profile needs explicit admission because its RPC hash order differs from the canonical testnet profile. [Hosting handoff](../../../lotus-infra-testnet/TEAMCITY-TESTNET-APPS.md#explorer-deployment-handoff)
2. Reuse Vase Web for the consumer PWA. Rehearse receive, one disposable signed V7 send, and a confirmed Chronik history read after a reload against an explicitly admitted profile before enabling hosted payments. The node PWA serves daemon operators and its wallet actions require a wallet-enabled build.
3. Add read-only V2 profile selection and history to the Dart wallet first. The Dart SDK already recognizes V2 address namespaces and gates signing to regtest. Keep V1 accounts available and separate V2 preview keys, wallet storage and history. A wallet migration and the formal testnet and mainnet profiles require their own decisions. [Dart profile code](../../sdk/dart/lib/src/v2/network.dart)

## Use now in private previews

- The generated profile `lotus-v2-regtest-0464de78` is the admitted development baseline. It pins daemon `0464de78596d78db30c769b09f7241ad15a99eb5`, tree `a304ef76fb0082c41de5e3339a88879aa14f823e`, RPC genesis `1974af31d01f0a6fdc73ce1d3cd26074a3581bf5fdb137bcff96739339917afe`, native Chronik genesis `fe7a9139937396ffbc37b1fdf51b58a37460d23c1dce73dc6f0a1fd031af7419`, `bip122:1974af31d01f0a6fdc73ce1d3cd26074`, a 32-byte zero signing ChainID, address HRP `rxpi`, and native transaction version 7. Chronik index profile ID `79cfff930f7bf113d3f301ea962e090aa4da1c2ed04c54ecb91096a33fae3d96` identifies index settings and is distinct from the signing ChainID and the generated profile name. Browser Connect stays diagnostic-only. [Registry](../../docs/lotus-v2/network-profiles/v1.json) · [Vectors](../../docs/lotus-v2/network-profiles/v1-vectors.json)
- Host-local read check on November 27/28 Pacific returned HTTP 200 from `http://127.0.0.1:4191/live.html` and `http://127.0.0.1:4192/readyz`. The latter's explorer status reported the admitted regtest identity, ready at height 310 with matching indexed and authoritative anchors. Its reported capabilities include block, transaction and output reads. Finality was false. Use `/v2/explorer/v1/status` to check readiness before local preview reads. `http://127.0.0.1:4283/review/network-profiles/v1.json` served registry SHA-256 `a483f9bddd31af1ed5225133aa30e8ddfd4a7b6024f82dfdbddaef4ca20f66d8`. These addresses are loopback services with existing owners and can change. The current site can continue using demo, local review and legacy content while testnet is qualified. [Preview configuration](../../web/lotus-net/nuxt.config.ts) · [Qualified app receipt](../../../lotus-release-artifacts/private-apps/qualification.json)
- The last verified hosted Vase preview used isolated regtest on the ARM64 Linux candidate `cfd7fad8d4173ea80b5260e8711e61bd30459e20`, tree `2b0869bcf39438b201209d242c2e2091ba0833dd`. Daemon SHA-256 `4327adbfa9943a95ab15ad44ac14c99fa97a7c34b7b386b2b7f18f12f6c6e054`. CLI SHA-256 `959c080196538c6cfc2d114f2bc753f765f2af99a2becaeb763800bb68d5ded3`. Use the existing deployment record for any hosted regtest text. [VM evidence](launch-execution-2026-11-26.md) · [Same-volume Linux restart](launch-v2-release-progress-2026-11-26.md)

## Fixtures, SDKs and explorer

- Registry and SDK fixture contents are unchanged from integration snapshot `e3dcaa310b543f1d8ab0d262c7596c545fc32aae` through the inspected `f74c04a12af3bcac9333ab1dc284b67484f7895e`. Versioned vector SHA-256 is `4c63cb27e061d128428fc0d4587ea45c93b26a038b043c7049969faaf9574739`. Keep the retained regtest fixtures while adding any new candidate identity to its own versioned profile. [Wallet/address/transaction fixture pins](../../sdk/fixtures/vase-v2-regtest/1.json)
- The baseline SDK/Explorer run recorded 29 Explorer tests, 27 Vase Web/Nakamoto compatibility tests, 134 Dart V2 tests and 88 Rust tests. The later disposable Vase Web run confirmed two browser-signed, 287-byte payments for 287 atoms each in RPC, Chronik and Explorer at heights 103 and 104. History survived browser reload. The native Vase SDK exercised a separate 287,000-atom wallet fee policy. Use the 287-atom browser receipt and the SDK's 1,000 atoms/kB ordinary node boundary as development-only observations. [SDK and Explorer evidence](launch-ecosystem-progress-2026-11-26.md) · [Browser payment evidence](../../web/lotus-net/review/abc-rebase.md)
- Frank Nakamoto `37bf17cee133da14d270803d094e1cbcfba2f1f2` has 318 passing package tests and three live admission checks at the ordinary regtest fee boundary. This is SDK compatibility evidence. Keep site Rapture references to the existing Frank destination until a separately reviewed app artifact is available. The targeted overnight downstream scope is one funded Nakamoto transaction and native Chronik readback on a matching private node. [Frank fee evidence](launch-frank-progress-2026-11-26.md)

## Candidate switch and launch copy

The ABC rebase source qualifier previously pinned V2 `4d3103083789dba8a313f793faeb4af2b120f303`, tree `32a01299d1192fd6f7a31ec3e6cbe0bc344bb450`. Its ordinary regtest genesis differs from the current app baseline. This source input and the locally prepared compatibility repairs are provisional until the exact candidate binaries and runtime receipts are recorded. The retained Darwin `-testnet` startup failed on unset consensus constants. No approved public testnet identity or qualified public-testnet endpoint is in the current site evidence. Copy can refer to private regtest and an upcoming testnet. Hold testnet address examples, connection and faucet details, finality and throughput claims, and testnet downloads until the exact profile and artifacts qualify. [Rebase and fixes](launch-execution-2026-11-26.md) · [Testnet startup result](../../web/lotus-net/review/abc-rebase.md)

## November 28 downstream checkpoint

The source export at `f74c04a12af3bcac9333ab1dc284b67484f7895e` passed 134 Dart V2 tests, 27 Vase Web/Nakamoto tests, the read-only Rust/Dart/Frank profile generator check, and 31 Explorer tests on retry. In the first concurrent run, the Explorer deadline test made two attempts where it expected three within 45 ms. The serial retry passed the full Explorer suite. The first Vase export omitted the fixture directory. Adding the tracked fixtures resolved the missing module and the complete suite passed. Evidence, retained preview status, and checksum manifest are in `~/repos/lotus-private-release-evidence/v2-website-sdk.jP83P7`. Current fixture coverage is for the admitted regtest profile. [Explorer deadline case](../../explorer/v2/tests/retry.test.mjs)

The existing testnet fields below are **provisional source evidence** from `4d3103083789dba8a313f793faeb4af2b120f303`. The source selects RPC network `test` and HRP `txpi`, P2P/RPC/Chronik ports 11605/11604/18331, RPC genesis `00000000847b57404820e16c3f539f35b56a75b8312d7d0f0bafa3f971563873`, native Chronik genesis `73385671f9a3af0b0f7d2d31b8756ab5359f533f6ce1204840577b8400000000`, signing ChainID `5f5e904cc5dfab62a8b62ee22551bca02e47a6d92d0de1f73c150e906bc3851b`, and CAIP-2 `bip122:00000000847b57404820e16c3f539f35`. The release profile proposal and live binary verification are separate gates.

### Rapture-facing wallet and Chronik smoke

The existing Frank wallet history case passed with Frank `37bf17cee133da14d270803d094e1cbcfba2f1f2`, wallet tree `1b8a466fbaca6bc7f70681b33594c9b0b75cd045` and Nakamoto tree `5b53a923c702ad45464348c319edde139877d3cf`. It funded an ephemeral sender and used Frank wallet code for one signed 2 XPI payment at the SDK-calculated fee. It checked pending history, mined one block, and read matching confirmed sender and recipient history through Chronik. This run used the exact historical macOS daemon SHA-256 `fa5177a32b1b3589300b8dfacc861f27d9a553885a56a3f6a59e2462291792e7` in a newly allocated regtest datadir with disconnected P2P and loopback RPC and Chronik. The first attempt passed the selected case but the suite-level all-tests guard exited nonzero because the remaining 12 tests were intentionally out of scope. The focused rerun exited zero and explicitly reported one pass. [Raw focused log](../../../lotus-private-release-evidence/v2-website-sdk.jP83P7/frank-one-send-regtest-retry.log)

The [focused runner](../../../lotus-private-release-evidence/v2-website-sdk.jP83P7/run-frank-one-send-regtest.sh) checks the exact Frank source and supplied candidate daemon hash before invoking the same case on the binary's native host. It consumes a reviewed regtest binary with the wallet's ordinary fee and signing settings. The current Frank wallet only admits regtest and the existing Vase live gateway is pinned to the old regtest profile. Public testnet signing through these consumers requires a versioned SDK descriptor and an explicit admission decision for the approved testnet. Keep this compatibility boundary visible in the V2 release ledger. [Frank profile and wallet code](../../../frank-preview-scratch/lotus-launch-fee-profile.q358BKqz/src/packages/wallet/lotus-v2/network.ts) · [Vase gateway check](../../wallets/vase-web/src/live-wallet.js)

### Public testnet proposal for review

The separate `lotus-v2-public-testnet-1` proposal uses RPC and Chronik genesis `521d3eb412e23caa89167d624df2a69923c98ce5bbb73a3780563c36823e0000` in native digest order, CAIP-2 `bip122:521d3eb412e23caa89167d624df2a699`, signing ChainID `cb673694c6030b48577df30d655bff56db7ec5ad25b8df72c1c405d3a592d6d8`, and HRP `txpi`. The profile and 20 positive and negative identity vectors are available to the website worker for private fixture design. The current review registry SHA-256 is `2863a6a076a517ac76796854b7b27d3f69dad3c4c77f75bb2b45981ae424aa1d`. This proposal is source-independent and awaits owner approval and daemon implementation. Leave the current SDK selectors and preview defaults tied to the verified regtest. [Proposal record](../../docs/lotus-v2/network-profiles/release-testnet-review/README.md) · [Review profile](../../docs/lotus-v2/network-profiles/release-testnet-review/profiles-v1.json) · [Review vectors](../../docs/lotus-v2/network-profiles/release-testnet-review/vectors-v1.json)

The Explorer proxy can use native-order checkpoint hashes once a source-pinned runtime registry is generated. A loopback mock based on the proposal's exact identity fields accepted the native-order block-1 checkpoint and rejected the reversed checkpoint, a different genesis and a different runtime epoch. Running the unmodified proxy with the standalone proposal registry exited with its expected profile admission error. This is configuration behavior exercised against a mock upstream. [Explorer profile gate](../../explorer/v2/server.mjs) · [Mock result](../../../lotus-private-release-evidence/v2-website-sdk.jP83P7/explorer-testnet-mock.log)

### Current Linux build input

The current private source-only candidate is V2 `0181586ad43c8c903964aaa08640c81150ec41d5`, tree `afc33eb923a15be792b5d311f0d144933e223935`, on shared engine `df7a60d60ccad28e6865c82f712162b86eea8e5d`, tree `657228ec7fbf0a73bdfdd54facc69c693e7d0850`. The private parent pin is `d8ed564913aa9b85e751b55956f31046757fea94`, tree `379d3fa7024973f1a165efe8ba1d7a3857cd192f`, with ABC base `c201a6b551185f38e5adbcd57f96c7c66af15004`. The build uses the registered Linux toolchain image `sha256:d677016a1336b89965ef8047b36f753ae8ecc6be68a7cacc0aeeb9f3833101b7`. The provisional `lotus-v2-testnet-placeholder-0181586a` registry row matches the source-derived `-testnet` fields above. `lotus-v2-regtest-0181586a` is a separate row for the same source. Candidate binary hashes and runtime checks are pending. The older verified preview endpoints still use the admitted regtest. [Source-derived profiles](../../docs/lotus-v2/network-profiles/release-testnet-review/profiles-v1.json) · [Private Linux build log](../../../lotus-release-artifacts/v2/overnight-20261128.wHBB9SSK/linux-build-2.log)

### Candidate-facing payment runner

The [existing-node smoke](../../../lotus-private-release-evidence/v2-website-sdk.jP83P7/one-send-existing-regtest.mjs) reuses a coordinator-owned, quiescent regtest node. It checks the exact CLI hash, Frank source, RPC and Chronik genesis and signing domain, Chronik index profile and current tip before mining a mature disposable output. The wallet makes one signed payment, then the runner reconciles pending and confirmed history, RPC, and native Explorer. A historical rehearsal produced native transaction ID `bae505cece55c4d9f98cf90f6adaca3d19f62b29b6ccee9c632f697ef586f75e`, 2,000,000 atoms transferred, 287 bytes and 287 atoms fee at height 103. The receipt SHA-256 is `81e8ec816b32e6a24bbd305eb51ece8495c510d18ed2eb305ae7dd1120485c26`. The initial harness attempt passed a Node Buffer to the SDK's Uint8Array-only boundary and stopped before payment. Converting the ephemeral seed to Uint8Array resolved it. [Receipt](../../../lotus-private-release-evidence/v2-website-sdk.jP83P7/receipt-rehearsal.K5FUcO/receipt.json)

From the reviewed Frank worktree's `packages/wallet` directory, run the following once the candidate's private regtest node and binary hash are attested. The script prints the receipt to standard output and expects a statically source-pinned registry row.

```sh
TSX_TSCONFIG_PATH="$PWD/tsconfig.jest.json" node --import tsx "$SMOKE_JS" \
  "$FRANK_ROOT" "$LOTUS_CLI" "$CLI_SHA256" "$RPC_COOKIE_PATH" \
  "$LOOPBACK_RPC_PORT" "$LOOPBACK_CHRONIK_PORT" "$REVIEW_REGISTRY" "$REGTEST_PROFILE_ID"
```

### Regtest-qualified Linux artifacts

Use V2 source `01ee783e801606c1ccc08a23e875bffa56b17096`, tree
`ff20ca92cf90e7fdb3c6b25f88c8bf94f65c2c51`, shared engine
`de028fdf2e83367d5a2ae2706e11881769c92c59`, and private source-pin parent
`ee2e18c21dff0930918e0b2a3b79954413ad0b9e`. The exact Linux amd64 daemon,
CLI and seeder linked with native C++ Chronik and MDBX. Daemon SHA-256
`9e0ce2f64689bec3a94fe59e8ee3c2ace4d44e523b9cf3e36590e73e57fcabae`.
The CMake and porting fixes supersede the failed compile/link pins. The
profile values are unchanged. Use the separately versioned
`lotus-v2-testnet-placeholder-01ee783e` row for provisional fixtures and
retain the admitted historical regtest in current application selectors.
The exact regtest artifact and SDK checks passed. The same-volume mined
RPC and Chronik receipt is
`5ec5c9337e12358bc1fcf05effa33e26de963bc7f40f20ace6c05ba8e91402ae`.
The reproducible daemon, CLI and seeder archive is
`178747af99ab664cc7a23005d02950c37988ea8b256f1141dd02882194bdadcf`.
The pinned Frank wallet sent 2,000,000 atoms in 287 bytes with a 287-atom
fee and confirmed through RPC and Chronik at height 103.
[Exact regtest package and wallet evidence](../../../lotus-release-artifacts/v2/workflow-20261128.D28dpoOj/REVIEW.md)

The actual `-testnet` boot on that binary reached the source-pinned genesis
and stopped at native Chronik's missing undo check for the symbolic genesis
spend. V2 retry `5e8fa08fa05f3ad3cff102d56ee1bac08319a7af` keeps the
genesis bytes and leaves its symbolic spend out of both Chronik ledger
views. Its exact two-peer test is pending.
[Candidate evidence and binaries](launch-v2-qualification-2026-11-28.md)

### Verified two-node private testnet

The exact Linux amd64 source is `5e8fa08fa05f3ad3cff102d56ee1bac08319a7af`,
tree `732c127a15f67fc29d845ecf7dbeda92cb85e42c`. Daemon SHA-256
`4d6cf9616021256b357025b4fc69e084ad0d1255e7da3dd80e23a43d9de94e37`.
The versioned profile is `lotus-v2-testnet-placeholder-5e8fa08f`. The
global review registry SHA-256 is
`f91faf3213e2395274c9f7ec6f1ba9f80999b38731e888072569a2e16405f290`.
Its RPC genesis, reverse-order Chronik genesis, signing ChainID, CAIP-2
and `txpi` HRP are recorded above. Chronik index profile ID
`7cd89c95aec29cd3bbcf9beda31c959a5442e1f7a52c5457fd608a8ec0e592f4`.
[Versioned registry](../../docs/lotus-v2/network-profiles/release-testnet-review/profiles-v1.json)

Two new `-testnet` nodes negotiated inbound and outbound P2P v2 over
an explicit WebSocket URI. The miner produced native v7 block 1, RPC
hash `000035d0bb953b33fa272a1b30273d530463bd44fcee8b8b299fb34914fbf6e0`.
The peer received it, and both nodes matched the RPC tip and both native
Chronik anchors. Both processes exited cleanly. RPC raw genesis has two
transactions. The two Chronik ledger views index the genesis coinbase
and omit the symbolic spend. Use the relayed height-1 receipt and the
versioned provisional testnet fixture for integration work. Browser
Connect signing stays disabled. The existing active previews use the
admitted historical regtest. [Exact runtime events](../../../lotus-release-artifacts/v2/private-topology-runner-20261128/5e8fa08f-noble-fast/topology/run/events.jsonl)

Rerun locally against the same checksummed binaries and locked Linux image.

```bash
build="$HOME/repos/lotus-release-artifacts/v2/overnight-20261128.wHBB9SSK"
runs="$HOME/repos/lotus-release-artifacts/v2/private-topology-runner-20261128"
profile="$runs/5e8fa08f-noble-fast/profiles-v1.json"
LOTUS_TOPOLOGY_IMAGE="$(cat "$build/toolchain-image")" \
  "$runs/run-candidate.sh" "$build" 0 fast "$profile" \
  lotus-v2-testnet-placeholder-5e8fa08f \
  txpi1q4zxw7d5lwk9wc0jef64yargge8cjaul3r04fwtk98fqk59y0qczsf0m8ztjy \
  "$runs/5e8fa08f-rerun-$(date -u +%Y%m%dT%H%M%SZ)"
```

This result supports private native WebSocket and Chronik tip agreement on
the provisional profile. The public proposal remains separately gated.
[Release decision and binary checksums](launch-v2-qualification-2026-11-28.md)

The exact testnet candidate also passed the isolated four-node crawler,
DNS discovery, reorg, retained-volume restart and Chronik catch-up
trial. The exact regtest artifact archive SHA-256 is
`3368bf2ec8ab970d4c45614d8f915bbf026b515a6fbaae1b97f9109f86aa3119`.
The same candidate passed the 287-byte, 287-atom Frank payment smoke on
its source-pinned regtest profile. Use these inputs for provisional
integration and internal release review. [Extended network verdict](../../../lotus-release-artifacts/v2/private-topology-runner-20261128/5e8fa08f-network-verdict.json) · [Exact archive, SDK and checksums](../../../lotus-release-artifacts/v2/workflow-20261128.D28dpoOj/REVIEW.md)

The testnet receipts establish proof-of-work confirmation. The ordinary
Avalanche path still needs a reviewed native stake verifier and a
measured operator quorum. Keep finality claims gated on that work.
[Source and test blockers](launch-v2-qualification-2026-11-28.md)

At the morning handoff, localhost port 5088 served the Vase worker's
current provisional Chronik preview. Its indexed and authoritative
anchors agreed at height 4. The running daemon measured
`da8c4ac70a168dd05893d1d006d211cd731a5e07c0172d90f3e9d8867f5c96d6`.
Use this as a loopback preview with the same profile identity. Reproduce
the exact qualified artifact with the command above, which checks
`4d6cf961…`. The previously listed 4191 and 4192 endpoints had stopped
responding. [Vase worker status evidence](../../web/lotus-net/review/vase-testnet-status-20261128.md)
