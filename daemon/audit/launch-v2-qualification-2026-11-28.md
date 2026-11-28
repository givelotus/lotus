# Lotus V2 private qualification, November 28

**Public testnet is a no-go.** The rebased source is pinned for private
qualification. The separate public identity is still a proposal, the frozen
functional gate failed, and the native-stake port has only been qualified as
a private trial. All execution remained private.

| Source | Commit | Tree |
| --- | --- | --- |
| ABC base | `c201a6b551185f38e5adbcd57f96c7c66af15004` | `77b2fc9cf9b0569580ec67ffa81dedf00109e742` |
| Shared engine | `de028fdf2e83367d5a2ae2706e11881769c92c59` | `41347f2b1dd5372a177147757beab0c253416fbd` |
| Lotus V2 with seeder | `5e8fa08fa05f3ad3cff102d56ee1bac08319a7af` | `732c127a15f67fc29d845ecf7dbeda92cb85e42c` |
| Private source-pin parent | `ef2e2fd426774a12e771294845e23b1081def180` | `0bf568740d27dd703dd84c9659178ea25b9f0b9e` |

The private source verifier passed for both tiers. The fee-rate repair
`819cb7eebd7301f25020f1bd748632d2c5fcdd50` was needed at `4d310308`.
It is split between logging owner `795180e89211495a993dde8c8aa992f858bff38e`
and chain interface owner `defeb96919cf005bfcf3b0a8240d4c4c56d6826f`.
The shared folded tree matches the unsquashed shared repair. The fee-only
rebased V2 delta matches the reviewed fee repair patch ID exactly.
The first Linux compile reached job 282 and exposed a stale include for the
deleted snapshot header. Removing it in V2 relay owner
`b3bcb21d049c4e1dff316d23246bca17caf99f62` superseded the failed
`0181586a` source. The relay owner retains its native SealedHeader behavior.
The first Ubuntu compile also exposed stale snapshot fee defaults, the
NodeClock conversion for WebSocket packet timing, and obsolete full-ID
manager calls in short-ID reconciliation and staged admission. The
diagnostic traversal found one additional failure in Chronik's generated
Protobuf output path. The exact source-owner map
`noble-source-owner-map-01ee783e.tsv` records the ten additional repair boundaries.
These repairs preserve the separate full-ID and short-ID trackers, the
staged duplicate predicate and microsecond clock units. The full compile
then exposed two omitted archive dependencies in the daemon and seeder
link graphs. The fee controller's arithmetic dependency and the
Chronik host's validation dependency are explicit in their owning CMake
commits. Configuration and linking passed on `01ee783e`.
The seeder is a distinct V2 feature at the candidate tip. Its patch ID matches
the reviewed V2 WebSocket seeder patch `870c356b5d7e48aa079dd48a16c2f6fcde0d2371`.
The reviewed compatibility replay still stops at reward split `79995d5df2bb`.
Its pending-coinbase and expiry changes need integrated validation, mining, undo,
snapshot and fast-sync coverage. The separately reviewed Snowstorm host
`6fefddbe166f741ed7f91c56260e97c8b54a3646` limits Snowstorm to regtest.
This private candidate has ordinary Avalanche. [Prior execution](launch-execution-2026-11-26.md)

Source bundles and the exact parent patch are in the private
`~/repos/lotus-release-artifacts/v2/overnight-20261128.wHBB9SSK` evidence
directory along with `SOURCE-5e8fa08f.SHA256`, the source plan and runner scripts.
The source bundles verified as complete. The original Linux runner stopped
on host-only Git alternates. The self-contained checkout fixed that path
issue. Its Debian Bookworm compile later hit the obsolete snapshot include,
then exposed missing coroutine headers in system Boost 1.74 on the corrected
source. The current build uses Linux amd64 Ubuntu 24.04, GCC 13.3.0 and
Boost 1.83, with native C++ Chronik and MDBX. The private toolchain image is
`sha256:f0c1b64769da60cb1c8f50593673cd10ca2c4a72312b25195aa2049df9c5b462`.
The image derives from the held Ubuntu toolchain plus the recorded distro
zstd and test dependencies. `NOBLE-TOOLCHAIN.SHA256` pins the recipe,
package inventory and runners. Daemon build and runtime use no egress.
The runner uses the shared heavy-work lock and 12 GiB process-group guard,
with two jobs, a 5 GiB container limit and a 7 GiB host admission threshold.

## Runtime and artifacts

The private Linux amd64 build passed. Exact executable checksums are in
`bin/SHA256SUMS` beside the build log `linux-build-9-noble.log`.

| Linux amd64 binary | SHA-256 |
| --- | --- |
| `lotusd` | `4d6cf9616021256b357025b4fc69e084ad0d1255e7da3dd80e23a43d9de94e37` |
| `lotus-cli` | `b8101487bbb436a8c29fae379d43df69f0196722ea6714d4dee42a3ce168dbc9` |
| `lotus-seeder` | `40e997a212de99fcf566b01371237c52b621d0d82dc7e36090879bc3830e01a1` |

Two fresh actual `-testnet` nodes negotiated WebSocket P2P v2 and
agreed through RPC and native Chronik on relayed height 1,
`000035d0bb953b33fa272a1b30273d530463bd44fcee8b8b299fb34914fbf6e0`.
The evidence SHA-256 is
`7477d1ab1f1f56c7dbebb5e2fa6321943d15a3944c996dfd4433b62f3e0bd810`.
The preceding build `01ee783e` qualified regtest packaging and the
funded SDK smoke, and stopped at testnet genesis because the symbolic
Bitcoin-output spend had no undo. The current candidate preserves the
canonical genesis with both raw transactions. Both Chronik ledger indexes
include the coinbase and exclude the symbolic transaction. [Exact testnet events](../../../lotus-release-artifacts/v2/private-topology-runner-20261128/5e8fa08f-noble-fast/topology/run/events.jsonl)

The four-node extended trial passed a competing-branch reorg, retained
volume restart at height 2, RPC and Chronik catch-up to height 4, and
checkpoint rollback with matching replay. A fresh node with no configured
peers discovered the crawler's verified default-port record through
isolated authoritative DNS, negotiated P2P v2 WSS and synced to the same
tip. These were no-egress Linux containers on one host. Ordinary Avalanche
was disabled in this topology. The first DNS harness ceiling expired while
the second serial crawl was active. The bounded 75-second retry passed.
[Extended verdict and raw receipt paths](../../../lotus-release-artifacts/v2/private-topology-runner-20261128/5e8fa08f-network-verdict.json)

The regtest artifact-only rehearsal produced two identical archives,
SHA-256 `3368bf2ec8ab970d4c45614d8f915bbf026b515a6fbaae1b97f9109f86aa3119`.
RPC and native Chronik stayed identical across a mined-volume restart
and all five identity rejection controls passed. The restart receipt
SHA-256 is `ebe3505db66b6e24814c245aa75d8e5547858f99206d3736499c8c89c3bf29bf`.
The V2 workflow files were integrated locally at `f68346181e` and match
the isolated rehearsal bytes. Both V1 workflow files match the prior blobs.
[Archive](../../../lotus-release-artifacts/v2/workflow-20261128.D28dpoOj/exact-linux-5e8fa08f/package/rehearsal-a/lotus-v2-private-rehearsal.tar.gz) · [Provenance](../../../lotus-release-artifacts/v2/workflow-20261128.D28dpoOj/exact-linux-5e8fa08f/package/provenance.json)

The current exact daemon accepted one Frank/Nakamoto signed 2,000,000-atom
regtest payment. It used a 287-atom fee and a 287-byte native transaction.
RPC, native Chronik and wallet history confirmed it at height 103.
The receipt SHA-256 is
`de4ed5ba17e7060461e8fbd5c31525516ddf1b8880eba664be44e7b4542756af`.
[Funded SDK smoke](../../../lotus-release-artifacts/v2/workflow-20261128.D28dpoOj/exact-wallet-5e8fa08f/receipt.json)

A previously measured Linux ARM64 pair belongs to
`cfd7fad8d4173ea80b5260e8711e61bd30459e20` and qualified a native
Chronik restart on historical regtest. The GCP Vase preview attestation
belongs to that ARM64 binary, with networking disabled and zero peers. A fresh
read-only inventory reached an expired reauthentication gate.
[Historical artifacts and restart](launch-v2-release-progress-2026-11-26.md)

## Tests and benchmarks

The frozen source passed all 548 native Chronik C++ cases. Its aggregate
C++ and utility gate exited 1. The relay unit test at
`src/test/txrelay_tests.cpp:1822` still passes a microsecond duration to
the rebased `NodeClock::time_point` API. Its fixture-only patch is staged
as `unit-fixture-candidates/txrelay-nodeclock.patch` in the artifact
directory. Avalanche's processor test failed on a minimum quorum stake
value and its staking rewards test used a legacy payout with the native
coinbase. The transaction CLI vectors retain earlier denominations and
formatting. Iguana reached a missing pytest setup dependency. The test-only
dependency overlay now includes pytest, websocket-client and zstandard.
[Aggregate build and test log](../../../lotus-release-artifacts/v2/overnight-20261128.wHBB9SSK/tests-check-5e8fa08f.log)

The focused functional retry passed the WebSocket seeder and the
parallel-admission versus serial-admission test. Both Avalanche finality
fixtures stopped before reaching quorum because each generated stake was
5,000 XPI and the fixture configured a 1,000,000 XPI dust threshold. The
public quorum gate has a separate source blocker. Ordinary Avalanche
extracts a legacy `PKHash` from the stake coin's stored script bytes. The
fresh `-testnet` can fund only native v7 coins, and legacy transactions
may spend only legacy coins. A qualified native stake-ownership policy
and a genuine quorum run are required before enabling launch finality.
[Proof destination check](../../../lotus-release-artifacts/v2/overnight-20261128.wHBB9SSK/build-source/src/avalanche/proof.cpp) · [Native coinbase requirement](../../../lotus-release-artifacts/v2/overnight-20261128.wHBB9SSK/build-source/src/validation.cpp) [Focused log](../../../lotus-release-artifacts/v2/overnight-20261128.wHBB9SSK/tests-focused-5e8fa08f-with-deps.log)

A single-daemon live `-testnet` reproduction confirmed the destination
blocker. `5e8fa08f` rejected a signed proof naming an actual native coinbase
with `non-standard-destination`. The reviewed verifier port on private
trial `a6d79759b0edd0a40149d0a685f22927796e7143`, tree
`b0455c06144889fc1fdf625aad2e7eb87b7533e3`, linked and passed four
focused Avalanche C++ cases. Its testnet proof RPC displayed the native
type-1 stake address and reached `immature-utxo` at the unchanged
2,016-confirmation gate. Both one-node diagnostic runs lowered dust only
to reach the destination check. The trial leaves consensus genesis,
proof wire, thresholds and the frozen artifacts intact. The default-policy
mature quorum result appears below.
[Original rejection](../../../lotus-release-artifacts/v2/private-topology-runner-20261128/5e8fa08f-stake-negative/receipt/events.jsonl) · [Trial build and tests](../../../lotus-release-artifacts/v2/native-stake-viability-20261128.65icGA2p/native-stake-trial.log) · [Trial live receipt](../../../lotus-release-artifacts/v2/native-stake-viability-20261128.65icGA2p/stake-maturity-1/receipt/events.jsonl)

The same Linux amd64 image on an Apple arm64 host completed 18 timed
regtest admission windows against `cfd7fad8`, alternating side order.
Baseline and candidate medians were 915 and 902 tx/s for individual RPC,
1,011 and 989 tx/s for arrays of 50, and 842 and 836 tx/s under concurrent
reads. The observed ranges overlapped. Candidate loaded read-pair
p50/p95/p99 were 3.74/8.44/13.19 ms. This measures origin admission in
five-second windows.

A separate bounded run reconciled all 32 signed native spends through
both WebSocket peers, the mined block and all three Chronik views.
Zero-to-two-peer sampling estimated 6.77–7.16 MiB additional RSS per peer,
including startup activity. The raw observations record allocated chainstate,
block and Chronik bytes. The provisional testnet recovery observations were
594 ms from rejoin to the winning reorg checkpoint and 456 ms from
observer reconnect to the RPC and Chronik catch-up checkpoint, including
polling. Sustained downstream rates and finality under load remain unmeasured.
[Benchmark ledger](launch-v2-benchmark-2026-11-28.md) · [Admission chart](../../../lotus-release-artifacts/v2/benchmark-2026-11-28/paired-steady-1/paired-admission.svg) · [Read latency](../../../lotus-release-artifacts/v2/benchmark-2026-11-28/paired-steady-1/loaded-read-latency.svg) · [Recovery chart](../../../lotus-release-artifacts/v2/benchmark-2026-11-28/topology-5e8fa08f-extended-observations/recovery-checkpoints.svg)

The extended functional run finished with exit 1 and reported 212 passed,
99 failed and 121 skipped out of 432 cases. Skips include 89 wallet cases
because this artifact disables the embedded wallet. The WebSocket seeder,
WebSocket-only peering and parallel admission tests passed. The earlier
attempt had passed all 108 test-framework checks, then a metrics import
failure caused the reporter to create a symlink with an empty target and
exit its result thread. The completed retry ran the original daemon and
test cases with a reporter copy that skipped that symlink and retained the
import failure as a test result.
[JUnit and log checksums](../../../lotus-release-artifacts/v2/overnight-20261128.wHBB9SSK/FUNCTIONAL-5e8fa08f.SHA256) · [Per-test functional results](../../../lotus-release-artifacts/v2/overnight-20261128.wHBB9SSK/functional-5e8fa08f-results.tsv) · [Extended functional log](../../../lotus-release-artifacts/v2/overnight-20261128.wHBB9SSK/tests-functional-5e8fa08f-with-deps.log)

The retry hit its 5 GiB Linux cgroup ceiling. An in-run snapshot recorded four
OOM kills. The compact-block case reconstructed the block and then lost its peer
during validation. Its result is inconclusive under that resource limit. The
separate full-block case reached the header size check and rejected the block
before requesting its payload. The fixture still waits for a payload request
before checking the rejection.
[Memory observation](../../../lotus-release-artifacts/v2/overnight-20261128.wHBB9SSK/functional-memory-observation-1.txt) · [Review-only fixture patches](../../../lotus-release-artifacts/v2/overnight-20261128.wHBB9SSK/unit-fixture-candidates/SHA256SUMS)

The crash-recovery fixture attempted 5,000 outputs in one transaction against
V2's 256-output cap. A staged fixture patch preserves all 5,000 entries across
20 transactions. The shared mature-coin helper also used an XEC scale for XPI
RPC values, inflating the fees paid by several old Chronik fixtures. Its staged
patch uses the node's currency metadata. Both patches passed syntax and apply
checks. The currency helper returned identical atom counts for mocked XEC and
XPI. The distinct Chronik legacy-bridge fixture had a second XEC conversion
in its own wallet helper. The failing 100-byte transaction was reconstructed
from the retained block and matched its logged transaction ID. It paid
4,999,501,000 atoms against a 1,000,000-atom cap. The separate fixture patch
uses RPC currency metadata. Offline checks preserve the intended 1,000-atom
fee for both XPI and XEC. The exact daemon passed four live checks with the
fixture-only overlay, including Chronik block info, raw transaction, Chronik
V2 legacy bridge and the daemon legacy/native bridge. The last fixture uses
the native mining address for its native coinbase. The crash-recovery
fixture patch still needs a live run.
[Fixture manifest](../../../lotus-release-artifacts/v2/overnight-20261128.wHBB9SSK/unit-fixture-candidates/SHA256SUMS) · [Focused live results](../../../lotus-release-artifacts/v2/overnight-20261128.wHBB9SSK/unit-fixture-candidates/chronik-rerun-3/RECEIPT.SHA256)

The separate `a6d79759` default-policy trial consolidated a 14,990 XPI
native stake on fresh `-testnet`. It rejected the proof at 2,015
confirmations, then verified, registered and retrieved it at 2,016
confirmations. RPC and native Chronik matched at height 2,118. Release
thresholds were unchanged and the node remained below quorum with one proof.
The event receipt SHA-256 is
`b4f7977ab500c7e1a045805d49b7e814197b8dd4200c72acc3984edf1427dde0`.
The supervisor exited zero and released the heavy-work lock.
[Default-policy runner](../../../lotus-release-artifacts/v2/native-stake-viability-20261128.65icGA2p/default-stake/README.md) · [Default-policy receipt checksums](../../../lotus-release-artifacts/v2/native-stake-viability-20261128.65icGA2p/default-stake/mature-20261128T175829Z-1/RECEIPT.SHA256)

All nine native proofs cleared the default maturity and stake requirements
at height 2,349. Each node connected to eight distinct stake proofs over
WebSocket. Six of nine reported ready to poll by the end of the first
five-minute observation window. The replay reopened the checksummed funded
checkpoint, revalidated every proof, and started a fresh 36-connection mesh
on the same separate `a6d79759` binary. All nine authenticated their eight
peers and reported ready 426.776 seconds after mesh setup. All nine returned
RPC finality for the newly mined height 2,350 tip
`000010306c8391eec9b6de63fc44f9a03ed20cebf4d7dd4d66d8f6904a0afea4`.
Native Chronik marked the same block final. The mined-to-final observation
took 11.340 seconds, including polling, on one unloaded block. The trial
daemon SHA-256 is
`a4b0b96d380441cfbde02ff4b54a309452551104d8fafa9c1c7a1b084adb9b5b`.
The event receipt SHA-256 is
`2a49054f9a1d322244299a720f863c790bbb3c1ac7c04697f1246c8e744937d0`.
The replay exited zero, stopped its nodes and released the lock.
[First quorum receipt](../../../lotus-release-artifacts/v2/native-stake-viability-20261128.65icGA2p/default-stake/quorum-1/RECEIPT.SHA256) · [Passing nine-node receipt](../../../lotus-release-artifacts/v2/native-stake-viability-20261128.65icGA2p/default-stake/quorum-2/RECEIPT.SHA256)

## What lotus.net can use

The site record includes the admitted historical regtest fixture, loopback
Explorer and Vase preview checks, fresh SDK results, and a single funded
Frank wallet send with Chronik confirmation on historical regtest. Testnet
fixture design can use the separate provisional and proposed profile rows.
The site record now gives the qualified provisional profile, exact daemon
hash and the rerun command for the two-node WebSocket and Chronik check.
Its review registry fixtures can be used for provisional integration.
[Site and SDK inputs](lotus-net-v2-inputs-2026-11-28.md)

The current private testnet identity is profile
`lotus-v2-testnet-placeholder-5e8fa08f`, RPC genesis
`00000000847b57404820e16c3f539f35b56a75b8312d7d0f0bafa3f971563873`,
CAIP-2 `bip122:00000000847b57404820e16c3f539f35` and signing ChainID
`5f5e904cc5dfab62a8b62ee22551bca02e47a6d92d0de1f73c150e906bc3851b`.
The review registry records native Chronik order, HRP `txpi`, ports,
network and disk magic, and distinct regtest and devnet identities.
Browser Connect signing is disabled. All 28 new and 13 existing offline identity
vectors passed. [Profiles and vectors](../../docs/lotus-v2/network-profiles/release-testnet-review/profiles-v1.json)

The pool share and coinbase restart receipt from the site and wallet team
supports graceful restart of the older regtest pool. The sampled counters
reset by design. PPLNS weight across restart, replay deduplication and payout
equivalence are separate follow-up work after daemon qualification.
[Pool harness](../../wallets/node-pwa/test/smoke/pool-restart-proof.mjs)

## Remaining launch decisions

- Approve the exact `lotus-v2-public-testnet-1` proposal or provide an exact
  replacement. It uses native hash order on RPC and Chronik, genesis
  `521d3eb412e23caa89167d624df2a69923c98ce5bbb73a3780563c36823e0000`,
  CAIP-2 `bip122:521d3eb412e23caa89167d624df2a699` and signing ChainID
  `cb673694c6030b48577df30d655bff56db7ec5ad25b8df72c1c405d3a592d6d8`.
  Genesis bytes, initial state and consensus settings are in the proposal.
  Implementation and runtime verification follow approval.
  [Exact proposal](../../docs/lotus-v2/network-profiles/release-testnet-review/profiles-v1.json)
- Select the public quorum and mining payout policy. The ordinary Avalanche
  native-stake trial is available for promotion review. Rerun the full
  release gates on the approved profile and promoted source. Shipping
  Snowstorm requires selecting and qualifying its host and compatibility
  stack. Approve public seed operators, DNS names and rollout separately.
- Decide separately on Browser Connect signing and public release actions.
  The 100k TPS end-to-end throughput target remains unverified.
  [Benchmark ledger](launch-v2-benchmark-2026-11-28.md)
