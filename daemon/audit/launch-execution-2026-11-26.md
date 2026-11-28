# Private Lotus launch execution

This record starts from the clean release integration branch at `e3dcaa310b`.
The canonical working checkout and all service data are preserved. No public
actions were taken.

| Lane | Evidence and current outcome |
| --- | --- |
| Source and fixup ledger | [Exact pins and provenance](launch-source-ledger-2026-11-26.md). Both fold gates completed with residual coverage. Four portability fixes already exist in the private V2 replay. Shared teardown fixes folded locally into `cf5197ccd2`. Its tree matches the original and the three rewritten owner commits have an explicit range-diff. |
| V1 | [Qualification and PR review](launch-v1-progress-2026-11-26.md). Exact 12.7.2 portable Mac verification, 14 focused unit tests, 28 offline release checks, and payments across the scheduled boundaries passed. The exact Linux daemon and CLI linked and passed the isolated RPC/Chronik smoke. All 523 build targets completed. The Clippy continuation completed the Linux release checks and verified the AMD64 archive. Both Guix attempts failed during the same pinned `guix pull`. The repaired replay-protection functional test passed. The owner selected Maff’s published V1 for private qualification. Its exact v12.1.0 Arm64 archive passed bounded wallet tests. December qualification is scoped to Maff’s chain. Cross-fork payment comparison is outside the release gate. |
| ABC rebase | The shared and Lotus V2 replays, including their portability and fixture repairs, are pinned at parent commit `054f5004ca` in the isolated source checkout. The retained compatibility suffix is in a separate trial. These are private source candidates awaiting builds and runtime checks. See the workspace and decision log below. |
| V2 release | [Workflow and artifact rehearsal](launch-v2-release-progress-2026-11-26.md). Separate V2 tags produce build artifacts. A later, approved manual dispatch publishes. Exact GCC 14 Linux ARM64 candidate `cfd7fad8d4` passed a same-volume native Chronik restart on ordinary regtest. Identical receipt digest `318ca104d8365d0921def477905f940283c8047ef6d422d3c315f89bee45993d`. The production amd64 and public network qualifications remain open. |
| Benchmark | [Matrix and raw result](launch-bench-progress-2026-11-26.md). Three-node fixture smoke on `0464de78` accepted 32 signed and 32 OP_TRUE transactions. Real paired load runs require a frozen post-rebase candidate and comparable native Linux builds. |
| Site, Explorer, Vase and SDKs | [Execution record](launch-ecosystem-progress-2026-11-26.md). Explorer 29, Vase Web and Nakamoto 27, Dart 134, Rust 88 and latest native Vase local payments passed. Exact profile and checkpoint gates exercised across restart. Separate site rehearsal at `a0630d2c` verified 18 routes, 6,109 local links, the mobile practice-wallet flow and offline shell, and seven rollback response digests. See the candidate archive below. |
| Frank and Rapture | [Execution record](launch-frank-progress-2026-11-26.md). Local commit `37bf17cee` exercised 318 Nakamoto tests, two type checks, and three live fee tests. #2121 qualifies as an SDK fee change on ordinary regtest. The [Rapture qualification packet](rapture-qualification/README.md) verifies the historical ordinary runtime binding and rejects the unrelated indexed capture. A new branded artifact and funded plugin runtime remain pending. |

## Rebase trial workspace

`~/repos/lotus-snowstorm-wt/scratch/launch-abc-c201a6b5.uc127QXJ` holds
an independent clone on `integration/abc-c201a6b5`, the pre-rebase refs,
`source-plan.log`, `rebase.log`, and `rebase-decisions.tsv`.
Verified upstream supersessions include the linked worktree Git metadata fix
and pruning already-finalized Avalanche ancestors. Retained resolutions
include the standalone unchecked mempool test, MDBX backend conversion,
initializing the original and new peer handlers together, and keeping
upstream's default-disabled bloom while matching the point where the shard
service begins advertising. Every replayed merge requires the relevant
build and tests before adoption.

The source-tool resume fix at `d9b7c0c616` prevents restarting the shared
stack replay after resolving a Git conflict. All 28 source routing tests
passed after stabilizing the local fixture that verifies fast-forward
publication against a disposable bare repository. The launch runs have
never published remotely.

The 415-action shared replay finished at `57f6456e37c65956bb5ce2d01ddc89a11f7e9a0b`.
The MDBX cleanup and in-process Chronik shutdown repairs were folded into
their original owners, `a3817dcda2` and `3763bcb886`. The repaired
tree `f2f22ff21135613c1f8dddd5d1598186c4369f9e` matches the separately
preserved unsquashed repair tree exactly. The first and second replay maps
are in `shared-rewritten.tsv` and `shared-owner-fold-rewritten.tsv`.

The new engine retains ABC's full-ID transaction manager and a dedicated
Lotus short-ID tracker. The relay lock changes and Chronik shutdown need build and runtime
verification. The first three known teardown guards and the four known
V2 portability changes are in their owning commits. Header and clock
ports were also folded and checked against separately saved patch trees.

The complete private source pin is parent `054f5004ca`, shared
`ac3310f322df67691d265196e1999c497a5a6185` /
`43f122a4c571ce9091d12987f816f246f28f35bc`, and V2
`4d3103083789dba8a313f793faeb4af2b120f303` /
`32a01299d1192fd6f7a31ec3e6cbe0bc344bb450`. Private source verification,
macOS CMake configuration and locked Cargo resolution passed. Published
source verification correctly rejects those unpublished pins. The
`initial-candidate-ledger.tsv` maps all 590 replay actions to exact
candidate commits and trees. SHA-256 is
`890fc3733005350bf2706b4bee77802ea229a9784bc35f2a33d290e0ecccd347`.
Per-commit builds and runtime tests on these trees are pending.

Ordinary regtest on the amended source has source-derived RPC genesis
`5297d8c9…`, which is distinct from the wallet-tested `1974af31…`.
Keep both profiles and receipts versioned. The exact first Linux gate lives at
`v2-linux-native-4d310308.P1JwLKNL/` under the trial directory. Linux amd64
read-only preflight and the synthetic profile/restart vectors passed.
The detached waiter at PID 4093 will use the existing memory threshold and
heavy-build lock after the original V1 queue terminates. Its state is
`queue-state.json` there. The upcoming runtime checks do not admit the
older wallet profile or enable Browser Connect signing.

### Retained V2 compatibility and Snowstorm

All 49 commits in `0b33a07108..058cdb9e38` are distinct by stable patch
ID and subject from the clean starting V2 history and the replay.
The private suffix trial at `suffix.WVi4j4tV/` currently stops at
`79995d5df2`, the reward split. Its older parent contained a staged
coinbase state from `e93c90ab6b` and complete expiry selection from
`7816804be3` that the rebased base omits. Before resolving reward
accounting, restore or establish equivalence for those prerequisites
across connection, mining, snapshot and fast sync. In a separate scope,
31 functional conflict files now parse and 30 active Python modules
import. Their chain-derived vectors need runtime regeneration. The
older treasury default and the clean rebased default differ. Neither
specifies an approved shipping payout. The expiry selector and the pending
coinbase snapshot codec now exist together on private prerequisite commit
`3b84d4fc0ad348eb534b35828b5d612b0016b606`, tree
`1855be077e276ff342a23d838f427a38d35b7049`. The codec preserves the
old bytes for existing callers. The new selector and codec need coherent
integration with validation, undo, templates and fast sync. The source-only
port is under `v2-suffix-prerequisites.ULRIfh3R/`. Keep the indexed fee window and
Snowstorm suffix distinct until the final runtime profile is selected.
The tested old ARM64 build remains available as comparison evidence.

The exact 12.7.2 amd64 daemon and CLI passed peer-disabled genesis,
verifychain and RPC/Chronik header and transaction parity. The original
runner completed all 523 build targets and stopped before packaging
because Rust 1.93.0 was provisioned without Clippy. The read-only source
mount also produced a false `-dirty` version suffix. The private retry
at `~/repos/lotus-snowstorm-wt/scratch/v1-linux-clean-continuation.1Bhm868C`
adds the checksum-verified Clippy component and uses a refreshed writable
alternate index. Its detached waiter PID 54404 is behind the original
V1 queue and uses the same guard and lock. Guix A is still waiting for at
least 12 GiB available, with B behind it. See
`~/repos/lotus-release-artifacts/v1/queue/state.json` for live state.

The inherited replay-protection test on exact macOS `f0f5a61a3c`
previously tried to spend coinbase output zero, the height commitment.
The isolated test-only repair uses the miner payout and its actual value.
It passed the full original pre-activation, activation, mempool and block
assertions. See `~/repos/lotus-snowstorm-wt/scratch/launch-v1-replay-fixture.n1M14aUp/check.Sk6NqvNm/functional.log`.

## V2 peer discovery

The exact source `4d310308` assigns Lotus V2 its own network magic and
ports and clears DNS and fixed seeds on mainnet and testnet. The retained
`bitcoin-seeder` crawler still opens a socket and sends a raw P2P VERSION
message (`src/seeder/bitcoin.cpp`). V2 requires a WebSocket handshake on
its P2P port (`src/net.cpp`), so the crawler cannot qualify V2 peers on
this source. Its cold-start source is the configured DNS seed list
(`src/seeder/main.cpp`), which is empty. The V2 release archive contains
only the daemon and CLI.

Track seed bootstrap and the crawler as distinct launch gates. First
exercise explicit WebSocket peers from fresh datadirs on the selected
profile. Then qualify a WebSocket-capable crawler with its own initial
peers and state, filtered DNS answers, and fresh-client discovery. Public
testnet and mainnet require separate seed lists, operators and DNS approval.

The private seeder source patch is `870c356b5d7e48aa079dd48a16c2f6fcde0d2371`
on `4d310308`. The packaging patch is `45d510b2b45b60e1354426b0a0491441d0785306`
on `85174d9500`. Both patches, checksums and verification evidence are in
`~/repos/lotus-release-artifacts/v2/seeder/`. The crawler uses native V2
WebSockets, verifies genesis before address gossip, and serves only verified
routable default-port addresses. Seeder state is keyed by genesis and signing
ChainID. The release patch adds the seeder and its checksum while keeping
native C++ Chronik with MDBX selected. The packaging fixtures and historical
rehearsal passed. The macOS build is blocked by existing fee-rate interface
and logging errors at the V2 source pin. A linked Linux build and live
fresh-client DNS discovery are open. Public DNS and baked-in seed hosts remain
separate owner decisions.

## November 27 live release status

- The Give Lotus V1 comparison source `f0f5a61a3ceb3687848a899881990d5e4579105e`
  completed the clean native AMD64 continuation. Archive SHA-256
  `5e7e385dbad3a279ee98c958c5f6c01143e29cddfb86e761e2ed245d4d3b5474`.
  The archive is in
  `~/repos/lotus-snowstorm-wt/scratch/v1-linux-continued.2rJ3S0cW/linux-native-output/package/`.
  Both Guix attempts stopped in the pinned toolchain's `guix pull` derivation
  with a NAR serialization error. Rechecking the selected Maff release and
  deciding whether to ship a Give Lotus build are independent of those binaries.
- GCP read-only inventory found `lotus-v2-vase-preview` running on Arm64 in
  `lotus-network/us-central1-a`. IAP SSH measured daemon SHA-256
  `4327adbfa9943a95ab15ad44ac14c99fa97a7c34b7b386b2b7f18f12f6c6e054`,
  matching the retained `cfd7fad8d4173ea80b5260e8711e61bd30459e20` build.
  Live RPC reported regtest genesis `1974af31…`, zero peers and networking
  disabled. This is the Vase preview documented under
  `web/lotus-net/hosting/vase-vm/`. The rebase gate on `4d310308` was still
  waiting for local build admission. No other V2 VM appeared in that project's
  Compute Engine inventory.

## Rebased V2 Linux compiler retry

After Docker recovered, the private Linux AMD64 retry on `4d310308` got
through CMake and reached step 225 of 500 before the structured logger's
old `CFeeRate` storage assumption triggered compile errors. Full source
and compiler output are under `v2-linux-native-4d310308.P1JwLKNL/run.T66PXw70`
in the launch scratch directory.

The isolated correction is source commit
`819cb7eebd7301f25020f1bd748632d2c5fcdd50`. It captures the exact
fraction for the deferred log and explicitly creates the chain interface's
zero admission rate. Syntax checks passed on the failing addrman unit,
the node interfaces and the revised logging test. Patch application
reproduces the committed tree. The exact patched Linux build and runtime
suite remain open. Rapture's Rust, Dart and Frank generated bindings
passed the read-only drift checker. The result covers the current
private registry.

## Release decisions

- December V1 qualification follows Maff’s Lotusia v12.1.0. The published
  ARM64 archive passed wallet payments on both sides of 2nd Kings. Use the
  exact Maff release for any platform checks tied to the announcement.
  Keep the comparison artifacts and replay-policy findings in the V1
  report. A Give Lotus downstream maintenance build and any claim of
  payment separation across forks each need separate review.
- Frank #2121 can be considered separately as an SDK merge after rechecking
  its exact head and checks. Rapture application rollout has a separate gate.
- Site publication requires approval of the exact public archive and
  production rollback target. The measured 264-file archive from
  `a0630d2c84597aa92e3b3c6ceda7dc6bb5a49262` has SHA-256
  `cd8b66d86a541d621d18fba119f76f45dda3c71e3e58e0277bf23ae0f70607a4`.
  Evidence and archive are in
  `~/repos/lotus-snowstorm-wt/scratch/launch-site-a0630d2c.h21Pfi`.
  Later working site changes require their own archive check.
- V2 testnet and mainnet need separate network profiles, qualification and
  approval. Browser Connect signing remains disabled.
