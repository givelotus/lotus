# Private Lotus launch execution

This record starts from the clean release integration branch at `e3dcaa310b`.
The canonical working checkout and all service data are preserved. No public
actions were taken.

| Lane | Evidence and current outcome |
| --- | --- |
| Source and fixup ledger | [Exact pins and provenance](launch-source-ledger-2026-11-26.md). Both fold gates completed with residual coverage. Four portability fixes already exist in the private V2 replay. Shared teardown fixes folded locally into `cf5197ccd2`. Its tree matches the original and the three rewritten owner commits have an explicit range-diff. |
| V1 | [Qualification and PR review](launch-v1-progress-2026-11-26.md). Exact 12.7.2 portable Mac verification, 14 focused unit tests, 28 offline release checks, and payments across the scheduled boundaries passed. Linux/Guix admission requires 12 GiB available. PR #323 is an owner decision about when and whether to change the signing domain. |
| ABC rebase | Independent copy of the clean pinned stack, replaying shared engine against `c201a6b551185f38e5adbcd57f96c7c66af15004` with daemon source tooling. This is a rebase trial. The clean baseline stack is still available and the V2 child is untouched until shared replay and qualification. See the workspace and decision log below. |
| V2 release | [Workflow and artifact rehearsal](launch-v2-release-progress-2026-11-26.md). Separate V2 tags produce build artifacts. A later, approved manual dispatch publishes. Exact GCC 14 Linux ARM64 candidate `cfd7fad8d4` passed a same-volume native Chronik restart on ordinary regtest. Identical receipt digest `318ca104d8365d0921def477905f940283c8047ef6d422d3c315f89bee45993d`. The production amd64 and public network qualifications remain open. |
| Benchmark | [Matrix and raw result](launch-bench-progress-2026-11-26.md). Three-node fixture smoke on `0464de78` accepted 32 signed and 32 OP_TRUE transactions. Real paired load runs require a frozen post-rebase candidate and comparable native Linux builds. |
| Site, Explorer, Vase and SDKs | [Execution record](launch-ecosystem-progress-2026-11-26.md). Explorer 29, Vase Web and Nakamoto 27, Dart 134, Rust 88 and latest native Vase local payments passed. Exact profile and checkpoint gates exercised across restart. Website rollback restored the seven recorded response digests and public-mode build withheld private assets. |
| Frank and Rapture | [Execution record](launch-frank-progress-2026-11-26.md). Local commit `37bf17cee` exercised 318 Nakamoto tests, two type checks, and three live fee tests. #2121 qualifies as an SDK fee change on ordinary regtest. The private indexed Rapture candidate uses a different network and has no newly qualified runtime artifact. |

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

The shared-engine trial reached action 252 of 415. ABC's full-transaction
download manager now owns behavior once implemented directly in the peer
manager. The in-flight handoff separates that stock path from the Lotus
short-ID transport. It still needs explicit lifecycle and test review.
Rebasing Lotus V2 and selecting the Snowstorm suffix follow the shared tier.

The existing private V1 release queue admitted the exact amd64 12.7.2
build under the shared lock. It is compiling offline with native Linux
package verification configured after completion. Independent Guix A and B
remain queued in the existing durable runner behind the native build. See
`~/repos/lotus-release-artifacts/v1/queue/state.json` and `native-linux.log`
there for live state. The V2 ARM64 restart was completed before this lease.

## Release decisions

- V1 existing expiry schedule or separately qualify PR #323.
- Frank #2121 can be considered separately as an SDK merge after rechecking
  its exact head and checks. Rapture application rollout has a separate gate.
- Site publication requires approval of the exact public archive.
- V2 testnet and mainnet need separate network profiles, qualification and
  approval. Browser Connect signing remains disabled.
