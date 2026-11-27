# Private Lotus launch execution

This record starts from the clean release integration branch at `e3dcaa310b`.
The canonical working checkout and all service data are preserved. No public
actions were taken.

| Lane | Evidence and current outcome |
| --- | --- |
| Source and fixup ledger | [Exact pins and provenance](launch-source-ledger-2026-11-26.md). Both fold gates completed with residual coverage. Four portability fixes already exist in the private V2 replay. Shared teardown fixes folded locally into `cf5197ccd2`. Its tree matches the original and the three rewritten owner commits have an explicit range-diff. |
| V1 | [Qualification and PR review](launch-v1-progress-2026-11-26.md). Exact 12.7.2 portable Mac verification, 14 focused unit tests, 28 offline release checks, and payments across the scheduled boundaries passed. The exact Linux daemon and CLI linked and passed the isolated RPC/Chronik smoke. The build is finishing its unit targets. Guix is queued. The owner selected Maff’s published V1 for private qualification. Its exact v12.1.0 Arm64 archive passed bounded wallet tests. Alex’s current release has separate rules and needs a cross-release runtime check. |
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
Keep both profiles and receipts versioned. The exact first Linux gate
lives at `v2-linux-native-4d310308.P1JwLKNL/` under the trial directory.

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
specifies an approved shipping payout. Keep the indexed fee window and
Snowstorm suffix distinct until the final runtime profile is selected.
The tested old ARM64 build remains available as comparison evidence.

The existing private V1 release queue admitted the exact amd64 12.7.2
build under the shared lock. Its newly linked daemon and CLI passed
peer-disabled genesis, verifychain, and RPC/Chronik header and transaction
parity. The read-only macOS bind caused a false `-dirty` version suffix
through stale Git stat metadata. A refreshed writable alternate index
confirmed the tree content is clean, and a clean-version rebuild remains
a release gate. Independent Guix A and B remain queued in the existing durable runner behind the native build. See
`~/repos/lotus-release-artifacts/v1/queue/state.json` and `native-linux.log`
there for live state. The V2 ARM64 restart was completed before this lease.

## Release decisions

- Maff’s Lotusia v12.1.0 is the owner-selected V1 qualification target.
  Keep 12.7.2 as a comparison artifact. The current releases from the two
  projects do not establish two-way replay protection. Alex's public guide
  documents acceptance of both the old and Lotusia signing domains from
  Napoleon. Runtime compatibility and any givelotus V1 follow-up release
  still need evidence and a separate owner decision. See the V1 report
  for source, archive identifiers and the signed transaction test plan.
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
