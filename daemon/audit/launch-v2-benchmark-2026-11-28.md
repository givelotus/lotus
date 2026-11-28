# Lotus V2 benchmark preparation

The public target is 100,000 transactions per second. The initial same-Linux admission pair and bounded native confirmation path completed. All 18 windows in the three-round sweep completed. Sustained relay, mining, native Chronik indexing and quorum finality remain unmeasured.

## Paired runtime inputs

| Input | Exact reference | Evidence |
| --- | --- | --- |
| Retained V2 baseline | Linux ARM64, source `cfd7fad8d4173ea80b5260e8711e61bd30459e20`, tree `2b0869bcf39438b201209d242c2e2091ba0833dd`. GCC 14 executable SHA-256 `4327adbfa9943a95ab15ad44ac14c99fa97a7c34b7b386b2b7f18f12f6c6e054`. Clang executable SHA-256 `58bf4b57e26a00c52419ce64e315ae3492f4acb17828bb62c60437dc9d6bd1f2`. | GCC 14 runtime passed the previous isolated native Chronik regtest restart. Both executable hashes were independently checked before this preparation. |
| AMD64 harness runtime | Existing local image `sha256:d677016a1336b89965ef8047b36f753ae8ecc6be68a7cacc0aeeb9f3833101b7` | Offline 96 MiB utility probe confirmed x86-64, Python 3.11.2, procps, GNU timeout, Bash, and SHA-256 tools. It ran zero daemons. Docker Desktop on Apple Silicon provides x86-64 emulation. Use one physical Linux AMD64 host for claims about production AMD64 performance. |
| Selected AMD64 Ubuntu Noble build and benchmark environment | Local image `sha256:f0c1b64769da60cb1c8f50593673cd10ca2c4a72312b25195aa2049df9c5b462` derived from the existing Noble toolchain. | Offline probe confirmed the harness dependencies, GCC 13.3.0, CMake 3.28.3, Boost 1.83 and zstd. It includes the Asio headers missing from the first Bookworm build environment. |
| ARM64 harness runtime | Historical native daemon runtime `sha256:04e298b9e6e895b03c055183fc54ecf88c1e107f51b5efe2c92715dff4341bf6` | Offline utility probe found Python and procps absent. The runtime still supports the retained restart path, which keeps its verifier in another image. |
| Matching AMD64 release baseline | Pending a build of the pre-rebase V2 source with the final candidate's compiler, flags and platform | Existing AMD64 V1 binaries answer a different comparison. The ARM64 pair uses different compilers over one source tree, so its host-side preparation establishes harness compatibility with those inputs. |

The candidate build and private topology have priority on the shared slot. The prepared runner and hashes are in `~/repos/lotus-release-artifacts/v2/benchmark-2026-11-28`. The host-side `arm64-toolchain-control-preflight` validated both historical ELF executables and compiled the workload adapters against the exact source. Its status is `PREPARED_ZERO_NODES`. Bash syntax and ShellCheck passed for the launcher and its two generated scripts.

## AMD64 baseline preparation

The detached `baseline-self-contained` checkout contains only the exact historical
commit and its tree, with its own object database. Git connectivity passed.
The `baseline-build-cell.sh` flags match the candidate build recipe for
Release mode, wallet disabled, native Chronik and MDBX enabled,
and Chronik plugins disabled. The staged `run-baseline-build.sh` selects
the same exact Noble image and retains the compile log and executable
checksum. CMake 3.28's protobuf rule expects a nested file path on the
historical source. The build cell logs a build-directory-only
`chronik/native/chronik-proto/proto -> ../proto` alias and hashes both
generated files after building the native protobuf target. The historical Git tree stayed mounted read-only. The first build reached
489 of 489 and failed during GNU gold linking. A warm retry kept the
source, image and flags fixed, selected the candidate's system GNU BFD
linker, and recorded a build-directory-only CMake include for the native
archive dependencies. It linked baseline daemon SHA-256
`9c75c4c287b876aed61a63d644fbb30a900ea9743abdf269e21e74f1c4fc99c9`.
Both generated native protobuf files were byte-identical to the candidate's.

The no-node adapter preflight ran on `0181586a`, `46f92f16`, and
`6a05ff0b02eed8d13a7c301d3f92a16e951b8796` (tree
`1a0cf85eac8d4c0bc6e04b59a97c85cc38f9250c`). On all three, the
workload adapter compiled with the same compatibility choices as the baseline. The generated text
differed only in the output path. Both sources expose the benchmark's
ordinary submission, batch test and submission, mining, amount and mempool
RPCs. Both regtest signing ChainIDs are the all-zero domain. The baseline
genesis is `1974af31d01f0a6fdc73ce1d3cd26074a3581bf5fdb137bcff96739339917afe`
and the rebased source selects
`5297d8c90656af6365bd4c2280f100b13b6fee2e9d909cd29eb509fa3feb7605`.
Their monetary implementations differ and their RPC currency scales are
1,000,000 and 100,000,000 satoshis per unit. The harness queries the scale
from each node and compares fixtures paid in satoshis. A measured result
can compare the two complete daemon revisions after runtime confirmation
of a common transaction format and acceptance boundary. It cannot
attribute the difference to the ABC rebase alone.

The exact linked AMD64 candidate `01ee783e801606c1ccc08a23e875bffa56b17096`,
tree `ff20ca92cf90e7fdb3c6b25f88c8bf94f65c2c51`, executable SHA-256
`9e0ce2f64689bec3a94fe59e8ee3c2ace4d44e523b9cf3e36590e73e57fcabae`,
passed the host-side no-node workload and binary verification.
See the checksummed `candidate-exact-01ee783e80-preflight` packet.

## Bounded provisional testnet observation

The replacement candidate `5e8fa08fa05f3ad3cff102d56ee1bac08319a7af`
(tree `732c127a15f67fc29d845ecf7dbeda92cb85e42c`, daemon SHA-256
`4d6cf9616021256b357025b4fc69e084ad0d1255e7da3dd80e23a43d9de94e37`)
passed the no-node fixture preflight and a separate two-node
WebSocket topology on `lotus-v2-testnet-placeholder-5e8fa08f`.
Mining RPC returned in 433.844 ms. The observer confirmed the same
height-one block through RPC and native Chronik after 1.889 s on the
origin and 2.774 s on the receiving peer, measured from mining start.
The checks ran serially and include observation overhead. They establish
one end-to-end checkpoint and leave individual relay time and index lag
unmeasured.

Each node had one peer at sampling. Origin and peer RSS were
308,318,208 and 308,490,240 bytes. Each had 16,789,504 allocated
chainstate bytes, 17,063,936 Chronik bytes and 34,615,296 block bytes.
These are allocation snapshots. A peer-count and height sweep is still
required to calculate incremental memory and storage growth.
The `topology-5e8fa08f-fast-observations` packet contains raw events,
a JSON summary and CSV with checksums. Sustained throughput and finality
remain unmeasured.

The extended topology on the same daemon recorded 594.359 ms from
rejoin initiation to the winning RPC and Chronik checkpoint, 455.756 ms
from catch-up initiation to the persistent node's RPC and Chronik
checkpoint, and 594.881 ms from the rollback checkpoint to replay
convergence. A fresh DNS-only node reached RPC and Chronik agreement
2.276 s after process start. Seeder startup to crawler verification took
60.514 s under the configured crawl interval. The
`topology-5e8fa08f-extended-observations` packet contains all raw event
offsets, boundaries, source and binary hashes, and the versioned profile ID.
These bounded timings include observer polling.

## Measured ordinary-regtest controls

The short same-Linux fixture pair passed on new three-node WebSocket
meshes. Both daemons admitted 32 signed 207-byte and 32 OP_TRUE 108-byte
native transactions through individual, JSON-RPC array and dedicated
batch submission. The `paired-fixture-1` raw records carry exact fixture
hashes. This phase took no throughput measurements.

The first comparative timed window accepted 4,580 in 5.011261 s on the
baseline (913.94 tx/s) and 4,731 in 5.011984 s on the candidate
(943.94 tx/s). This is one sample per side on the same emulated Linux
AMD64 guest using the ordinary regtest profile, fixed flags, all native
v7 spends and identical test controls. Its scope is origin RPC
admission. The `paired-admission-1` packet includes raw result JSON,
workload/environment receipts, CSV and SVG plots.

On the candidate, the separate bounded 32-signed-native phase matched
every declared transaction ID at origin, on the two actual WebSocket
peers, and in the same mined block reported by RPC and native Chronik
on all three nodes. The harness observed origin admission by 93.008 ms,
both peer mempools by 94.924 ms, all RPC block memberships by 166.921 ms,
and all Chronik pages by 211.639 ms after fixture submission began.
The mining RPC elapsed 12.767 ms. The observations include polling and
RPC costs. They do not isolate exact propagation or index lag.

For this phase, each node had two peers. RSS rose by 10,153,984,
7,712,768 and 8,105,984 bytes across the bounded window.
Allocated storage at each node stayed at 16,789,504 bytes for chainstate,
83,910,656 for the full Chronik directory, 16,789,504 for the native
subindex portion of that directory, and 34,615,296 for block files.
This is two samples at a fixed peer count and does not imply zero data
growth. The `candidate-native-phase-1` packet has the exact IDs,
observer events, resource CSV, raw logs and checksums.

## Three-round admission sweep and resource follow-up

The same Noble AMD64 guest completed all 18 warmed admission windows in
A/B, B/A, A/B order. Each run started fresh loopback nodes. The guest
reported no cgroup memory pressure or OOM events and a peak of
1,281,208,320 bytes across the sweep.

| Case | Baseline median tx/s (range) | Candidate median tx/s (range) |
| --- | ---: | ---: |
| Individual RPC | 914.81 (880.42–943.87) | 901.69 (894.60–909.81) |
| JSON-RPC arrays of 50 | 1,010.51 (1,006.44–1,013.50) | 989.22 (986.54–1,008.56) |
| Individual RPC with concurrent reads | 841.87 (829.47–850.20) | 836.14 (834.45–847.60) |

Each cell has three samples and the observed ranges overlap for each
workload. These are small local-screening samples. They measure
origin RPC admission, with Chronik and Avalanche disabled during
these timings. They contain no confirmed or finalized transactions
inside the measured window.

Under concurrent admission, median read rate was 5,202.36 RPC/s on the
baseline and 5,631.49 RPC/s on the candidate. Median p50/p95/p99 latency
for the two-RPC read pair was 4.13/9.11/12.97 ms and
3.74/8.44/13.19 ms respectively. The raw histograms, fixture and binary
hashes, command records, CSV, and both SVG plots are checksummed in
`paired-steady-1`.

The second bounded candidate control sampled the same three processes
at genesis with zero and then two negotiated WebSocket peers. The
observed RSS increase divided by two was 7,098,368, 7,290,880, and
7,505,920 bytes per peer. Startup activity contributes to this
single measurement, so it is not a steady-state cost model.

At each node the fixture changed total allocated Chronik disk space
from 17,063,936 to 83,910,656 bytes. The native subindex within that
directory changed from 274,432 to 16,789,504 bytes. Allocated block
files changed from 33,566,720 to 34,615,296 bytes. Chainstate stayed
at the same allocated 16,789,504 bytes. These filesystem allocation
samples include preallocation. They cannot determine logical bytes
per block or transaction. The `candidate-native-phase-peer-resources`
packet preserves the zero-peer, connected, funded, and mined samples,
the three native Chronik confirmations, and the corresponding hashes.

All benchmark processes and containers exited. Sustained relay,
mining, indexing and finality remain open at testnet load. The
100,000 transactions per second target remains unverified.

## Execution order

1. Run `run-matching-pair.sh BASELINE_BUILD_DIR CANDIDATE_RELEASE_DIR NEW_RESULT_DIR fixture` with the exact `5e8fa08f` candidate and same-toolchain baseline on the same Linux environment. The runner verifies clean source commits, trees, executable architecture and SHA-256 on the host, then checks the file hashes again inside the guest. Each side starts three fresh loopback-only nodes under a shared lock, host memory guard and guest cgroup. The short smoke verifies 32 signed and 32 OP_TRUE admissions and leaves throughput unmeasured. If a baseline is unavailable, two repeats of the exact candidate can establish fixture repeatability. The candidate fixture wrapper uses the actual build record, verifies the daemon checksum again inside the guest, and records `self-repeatability-control`. Such results provide no baseline comparison.
2. Run `run-pair.sh steady` with the matched inputs, alternating side order across three pairs. The existing workload measures individual admission, RPC batches of 50, and admission with concurrent reads. Retain failed runs and timing samples. This harness uses ordinary regtest, with Avalanche and Chronik disabled at runtime. It exercises the already built native Chronik binary only through daemon admission and mining. The confirmed source-specific genesis and fee settings must accompany results, since changing either can affect the fixtures. Use the separate testnet topology to measure native Chronik indexing and finality under the chosen quorum.
3. Join relay, mining and indexing observations by unique transaction ID. Audit finalization and drain under the selected quorum before calculating any end-to-end rate. Report RSS, size and recovery observations separately. Record a missing or incomplete stage as such in summaries and graphs.

The shortest timed candidate control reuses the same wrapper with
`admission` as its fifth argument. It executes one warmed
`single_tx_steady` window on the candidate after the fixture repeats,
with a 256 MB mempool cap per node. The runner retains source, binary
and workload hashes, exact invocation and raw per-writer results.
`graph-admission.py RUN_DIRECTORY` verifies a successful native v7
five-second window and exact writer-count reconciliation before writing
`admission-per-writer.csv` and `.svg`. The graph labels origin RPC
admission on private regtest. This control supplies one measurement
under the emulated AMD64 Linux guest and is outside the paired sweep.

A separate prepared `phase` mode hooks only the existing 32-signed
native fixture and enables Chronik for that isolated run. It reconciles
the declared unique IDs with origin admission, both receiving peer
mempools, the single mined RPC block on all three nodes, and the matching
native Chronik block transaction page at every node. It records timing
observations and before/after RSS and allocated disk sizes. This adapter
was compiled through the no-process workload preflight. Its output will
be a bounded ordinary-regtest diagnostic, with finality unmeasured.

The earlier macOS `0464de78` and other historical timings use separate sources or diagnostic configurations. [Previous benchmark evidence](launch-bench-progress-2026-11-26.md)

The rebased source includes the in-tree relay and Chronik read drivers.
The relay drivers use legacy MiniWallet flows, and the read driver builds
legacy P2SH history. Their results would be compatibility diagnostics.
The native release sweep needs native spends, native history and a
separately selected finality quorum. The private topology can supply
bounded measurements of its actual WebSocket, mining, gateway and recovery
checkpoints, with their own scope and hashes.
