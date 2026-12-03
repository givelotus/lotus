# Snowstorm node inventory: implementation, contracts, build status

Date: 2026-11-01. Lane: existing implementation, public API, frozen contracts, build and test status.

Inputs: parent `snowstorm/node` at `4117c40259`, daemon `snowstorm/node` at `4cb465f6ec`. Unless a path says otherwise, paths are relative to `daemon/lotusd/src/snowstorm/`. No source was changed. Both checkouts were clean after every run.

Evidence labels:

- **[RAN]**: verified by executing it here.
- **[READ]**: verified only by reading code.
- **[GIT]**: verified from git objects.

## 1. Conclusions

1. **`SnowstormNode` does not exist.** The header declares it (`include/snowstorm/node.h:49-96`). There is no definition in `src/`, no `node.cpp` in `CMakeLists.txt:5-24`, and no definition on any ref (`git log --all -S'SnowstormNode::on_tx_admitted' -- src/snowstorm/src` finds nothing). [GIT]
2. **The acceptance suite cannot run.** `test-snowstorm` fails to link on exactly 13 undefined symbols, all `SnowstormNode` members. CTest reports `snowstorm_acceptance` as `Not Run`, and `snowstorm_acceptance_determinism_processes` fails because the binary is missing. [RAN]
3. **Primitives work.** GF(2^64), cells, schedule, sketch, peeler, store and short IDs pass their complete frozen cases when run per case in a diagnostic binary (§6). This is not acceptance evidence.
4. **Sessions, Pending and voting wave code are built but never executed in-tree.** `libsnowstorm.a` exports 83 `Pending`/`VotingState`/`SessionModel`/`SessionResponder`/`SessionRequest` symbols, and none of them is linked into the test binary. `DECISIONS.md` cites supplemental tests, but they are not in this worktree. [RAN]
5. **Base for daemon integration: `origin/main` (`666033be0e`).** Not this base, and not `ecashd`. Porting the core is cheap: `src/snowstorm/` is self-contained, and the merged tree builds and fails with the same 13 symbols (§8). [RAN]
6. **The frozen contract and the proposed spec revision disagree.** The manifest freezes the session protocol, hypergeometric voting and old Pending. The proposed revision in the parent's `.scratch/oneshot/` (round 27) replaces all three and marks 81 of the 104 cases `REPLACED / ADAPTED`. Writing `node.cpp` against the frozen headers would build the protocol that revision removes, so the contract amendment has to be settled first. The spec lane owns the current text; I did not read `lotus-snowstorm-spec`.

## 2. Component matrix

"Frozen conflict" means a conflict with the current frozen contract. "Proposed conflict" means a conflict with `.scratch/oneshot/{SPEC,TESTS}-PROPOSED.md` as tracked in this parent.

| Component | Declared | Implemented | Kind | Run status | Frozen conflict | Proposed conflict |
|---|---|---|---|---|---|---|
| GF(2^64) | `include/snowstorm/gf64.h` | `src/gf64.cpp`, backends and dispatch at `:43-50,85-96,117-124` | Functioning primitive | T1 5/5 PASS [RAN] | None | None. Tests marked `UNCHANGED` |
| Cells and decoding | `cell.h` | `src/cell.cpp`, `src/cell_decode.cpp` | Functioning primitive | T2 3/3 PASS [RAN] | None | None. `UNCHANGED` |
| Schedule | `schedule.h` | `src/schedule.cpp:48-88` | Functioning primitive | T3 3/3 PASS [RAN] | None | None. `UNCHANGED` |
| Sketch cache | `sketch.h` | `src/sketch.cpp`, `src/sketch_engine.h` | Functioning primitive | T4 2/2 PASS [RAN] | None | None. `UNCHANGED` |
| Peeler | `peeler.h` | `src/peeler.cpp`, `src/peeler_engine.{h,cpp}` | Functioning primitive | T5 6/6 PASS [RAN] | None | Retained; decode-time reference moves into one-call decoding (spec §6.2) |
| Message codec | `messages.h:14-78` | `src/messages.cpp:22-228` | Functioning for 3 kinds | Goldens and limit cases PASS. The 100,000-malformed case stops at Node after 2 assertions, so **that workload has not run** [RAN] | None | **Replaced.** Wire version 3 with POLL, REPLY_MATCH, REPLY, REPLY_DIFF (`SPEC-PROPOSED.md:107`) vs version 1 with request, symbols, close (`messages.h:14`) |
| Snapshot store | `setstore.h` | `src/setstore.cpp:111-288`, `src/store_engine.h` | Functioning state machine | T6 3/3 PASS [RAN] | None | Tests adapted. Snapshot and pin paths are slated for editing, and a frozen-batch archive is added |
| Short IDs | `short_id.h` | `src/short_id.cpp` | Functioning primitive | Covered by a T6 vector [RAN] | None | Retained |
| Limits | `types.h:167-197` | `src/limits.cpp`, `src/limits.h`, `src/params.h` | Functioning pure helper | Reached through primitive tests | None | Resource section is rewritten |
| Reconciliation sessions | none public; internal only | `src/session_request.*`, `src/session_responder.*`, `src/session_model.*` | **Internal parts, no owner.** Nothing correlates messages, routes replies or starts or ends sessions | Never executed in-tree [RAN: 0 symbols linked] | None | **Slated for deletion** (`TESTS-PROPOSED.md`, STEP 3 removal list) |
| Pending pool | `FetchState` etc. in `stats.h:75-90` | `src/pending.{h,cpp}` (284 lines) | **Internal class, no owner.** Node must apply `PendingEffect`, recount support after each close and apply cross-model effects (`pending.h:26-31,54-57`) | Never executed in-tree [RAN] | None | **Rewritten.** Adds policyWaiting, FINAL-in wait and full item-state transfer (`SPEC-PROPOSED.md:234-236`). `pending.cpp:209-213` instead marks `local_rejected` and drops donors |
| Voting mathematics | `voting.h:33-57` | `src/voting.cpp:50-107` | Functioning pure helper | 4 math T13 cases PASS [RAN] | None | Tests kept as historical arithmetic; the normative rule becomes binomial evidence |
| Wave and root-match evidence | none public | `src/wave.{h,cpp}` (`VotingState`, `reconciled_evidence`) | **Internal class, no owner.** The evidence callback, candidate tracking and freeze decision all wait for Node | Never executed in-tree [RAN] | None | **Replaced.** Hypergeometric LLR and signed saturating Lambda (`wave.cpp:97-131`) vs binomial consecutive-run evidence with a three-success floor (`TESTS-PROPOSED.md:11-12`) |
| Conservative voting preview | none public | `src/voting.cpp:108-122`, `src/voting_preview.h` | **Preview helper only.** Pure, in `detail`, unfrozen. Nothing calls it except `verify/` | 8,716,677 checks PASS [RAN] | None | `verify/voting_early_tests.cpp` is slated for replacement |
| `SnowstormNode` lifecycle | `node.h:13-96`, `stats.h` | **Nothing** | **Declaration only.** 15 members, of which tests use 13 (the move operations are not referenced) | Link failure [RAN] | Missing: frozen target of the whole suite | API changes: UpperCamelCase names, `GetAdmissionAuthorization`, `AdmissionMode`, `ProtocolAnomaly`, epochs on `Frozen`, `spentInputKeys` on the handle |
| `Stats`, audits, `Action` | `stats.h:14-292`, `node.h:35-47` | **Nothing** that populates them | Declaration only | n/a | n/a | Revised |

### Declarations, helpers and models

- **Declarations only:** `SnowstormNode`, `Config`, `TipParams`, `PeerCaps`, `Action` and all of `stats.h`.
- **Preview helper:** `preview_voting`. It takes `transaction_ready` from the caller and chooses no policy (`voting_preview.h:6-8`).
- **Harness models, not protocol implementations:** `test/harness/host.cpp` (1,961 lines) keeps expected fetches, models and rejection state as independent truth, and drives real Node instances through the public API. It cannot stand in for Node. `test/oracle/` holds slow arithmetic and replay models.

### What Node has to build [READ]

This is the responsibility that the internal parts assign to Node:

- Correlate tip, session, request and poll, and own connection generations and responder pin tokens.
- Sweep responders when store pins expire (`DECISIONS.md:41-42`).
- Own wave-evidence lifetimes and clear models after the last scoring wave.
- Discover donors before compaction, and install a Done-only fetch before releasing model support (`DECISIONS.md:47-50,67-68`).
- Recount decoded-plus support from open models after every close (`pending.h:55-57`).
- On suspension, keep confidence for own and surviving Pending IDs (`pending.h:28-29`).
- Prove that omitting minus erasure is caught by the post-commit reference invariant, which is a required mutation test (`CONTRACT.md:59`).
- Report every byte in allocation accounting.

## 3. Daemon hooks on this branch [GIT]

There are none beyond build registration:

- `git grep -il snowstorm -- ':!src/snowstorm'` returns only `src/CMakeLists.txt`: the option at `:19-21` and `add_subdirectory` at `:839-843`.
- No `net_processing`, mempool, validation, RPC or init code references Snowstorm.
- `origin/main` has zero case-insensitive matches for `snowstorm` anywhere in its tree.

Related but unconnected code exists on `main`: `src/lotus_v2/commitment.cpp:336,366` (`TransactionSubtreeARoot`, `BuildTxSubtreeA`, the proposed RootFn), `src/avalanche/preconsensus.cpp:47`, `src/lotus_v2/mempool_overlay.*`, `src/lotus_v2/set_reconciliation.*`, `src/net/full_mempool_reconciliation.*` and `src/net/txrelay_index.*`.

The parent's canonical `docs/lotus-v2/snowstorm.md` on `reconcile/daemon-stack` says "implemented & verified in `lotusd`". That claim does not describe this core. See §8.

## 4. Frozen contracts and manifests

| Item | Location | What it pins | Enforcement |
|---|---|---|---|
| Acceptance manifest | `ACCEPTANCE.sha256`, digest `4aa896175e94e472f645c2d7ca25552a3efb079a789dd8aaca203b0e318906db` | 46 rows: 42 files, 1 normative span, 3 CMake spans. Rows cover `CONTRACT.md`, `include/snowstorm/*`, `test/{oracle,harness,acceptance}/*`, the check scripts and `test/CMakeLists.txt` | `test/check_frozen.cmake`: exact inventory (extra or missing files fail, `:162-177`), no symlinks, path restrictions, unique markers. Passes: 46 entries [RAN] |
| Normative spec span | parent `docs/lotus-v2/snowstorm.md:7-224`, `a8bf64af...1a238` | The marker-inclusive specification | Same checker, via `SNOWSTORM_SPEC_ROOT` |
| CMake spans | `src/CMakeLists.txt` `option`, `registration`; `CMakeLists.txt` `test-registration` | Option default OFF, the registration, and entry into `test/` | Same checker |
| Trust anchor | Outside the manifest, by design (`CONTRACT.md:26`) | Reviewed commit plus manifest digest | Human process, see below |
| Historical anchors | `becda82213` (original, manifest `f4c5b178...`), `bc1107c390` (suspension), `e09f8e8f08` (live support); span hashes `1adfb6b9...`, `71294dfc...` | Immutable history (`CONTRACT.md:5-9`) | Convention; `stack-review.json:3826+` lists the commits |
| Parent pins | `daemon/sources.json` (v2 pin `4cb465f6ec`, tree `49d3e6b3`, `stack_review_sha256`), `daemon/stack-review.json` | Exact source | `make -C daemon source-verify` (not run) |
| Proposal input digest | `.scratch/oneshot/*` cites `a8d6f14d...5019` | Review bundle, not frozen | Review scripts only |

### Enforcement gaps [READ/RAN]

- **The manifest does not authenticate itself** (`check_frozen.cmake:3-6`). The current digest appears in tracked files only as a hardcoded value in `.scratch/impcd/iteration-{4,5,6}` validators and a findings note in `iteration-1`. `CONTRACT.md:83,85` points to `.scratch/orchestration/`, which is absent from this worktree. One exists in `lotus-snowstorm-spec`, which I did not read.
- **Enforcement runs only with `ENABLE_SNOWSTORM=ON`**: CTest `snowstorm_acceptance_frozen`, the `check-snowstorm-guards` target, or the script directly. `.github`, `daemon/Makefile` and `daemon/scripts` do not reference the option or target, and the default is OFF. No CI runs the check.
- **Not frozen:** `src/`, `docs/DECISIONS.md`, `verify/`, `.clang-tidy`, the source list in `CMakeLists.txt` and the `verify` registration. That is intended for `src/`. It also means the preview proof is outside the freeze and outside `check-snowstorm` (`verify/CMakeLists.txt` adds a bare `add_test`). `ctest -L snowstorm` skips it.
- **Stale prose:** `docs/lotus-v2/snowstorm.md:3` says the core has not been implemented, and `CONTRACT.md:3,18` still speak of a future library. The sub-Node modules exist. The prose is still correct that no node implementation exists.

### Amendment process [READ/GIT]

Rule (`CONTRACT.md:32`): nobody may change a frozen file to make an implementation pass. A demonstrated defect stops dependent work and is reported with evidence. Hashes, tests, trial counts and the marker span must not be changed as a workaround.

Two amendments set the precedent, `bc1107c390` and `e09f8e8f08` (`CONTRACT.md:7-9`):

1. A concrete defect is demonstrated.
2. The user explicitly authorizes the correction (`e09f8e8f08` states this).
3. The parent spec span changes, with the new hash and old hashes recorded in `CONTRACT.md` as provenance (parent commits `569bbdbba6`, `935d55afc0`).
4. A separate source commit updates the harness and adds regression cases, keeping all prescribed counts, and regenerates four manifest rows.
5. The new manifest and commit anchor are recorded separately for independent review.

Since `e09f8e8f08` no frozen path has changed (`git diff e09f8e8f08 HEAD` on the frozen paths is empty). [GIT]

The proposal describes a heavier path for its larger change (`TESTS-PROPOSED.md`, "Files and freeze/removal plan"): a correction commit that keeps old files hashed but unregistered, a parent pointer commit, external review, a separate removal commit for listed paths, then one module per source commit with STOP gates.

Practical constraint: new frozen artifact classes, such as a table digest, need a change to `check_frozen.cmake:80-97,140-141`, which is itself frozen.

## 5. Independent oracles and guards

| Oracle | Checks | Independence | Status |
|---|---|---|---|
| `test/oracle/field.*` | Bitwise GF multiply, power, inverse, trace, root substitution, small brute force | Includes no production headers (guard `check_no_oracle.cmake:43-53`) | 66,493 self-test checks PASS [RAN] |
| `test/oracle/schedule.*` | Restoring integer sqrt, SplitMix64, inverse-CDF step, direct enumeration | Same | Same |
| `test/oracle/model.*` | Own `Cell` type, direct encoding, Zero/One/Two postcondition check, log replay | Same | Same |
| `test/oracle/self_tests.cpp` | Hand-derived vectors for all of the above | Runs without the library | Same |
| `test/harness/host.cpp` truth | Expected fetches, models, Pending, rejection; Done checked against captured raw snapshot; RootMatched against candidate truth | Public API only (`check_no_oracle.cmake:68-90`); bans `#define private` | Compiled; **cannot run without Node** [RAN] |
| `verify/voting_early_tests.cpp` | Integer-combinatorics recomputation of the preview LLR, exhaustive D 1..12 | Links only `voting.cpp`; unfrozen | PASS [RAN] |
| `check_no_oracle.cmake` | T14 include boundary | Text scan, stated as insufficient alone (`:3-5`) | 52 core, 7 oracle, 4 host files PASS [RAN] |
| `check_determinism.cmake` | T15 byte-identical transcripts across two processes | Needs the linked binary | FAILS: no binary [RAN] |

### Tests that depend on the old admission or Pending semantics

Mechanical count of semantic tokens per case, from reading the test bodies. `adm` counts admission and body-result tokens (`BodyStatus::`, `on_tx_admitted`, `awaiting`, `local_rejected`, binding fields). `pen` counts Pending and fetch-state tokens (`.pending`, `probation`, `FetchState`, `.donors`, `.confidence`, `unavailable`, `suspended_unadmitted`).

**Harness: every Node test inherits these.** `host.cpp:266-290` (`has_fetch_support`, `expected_pending`: Pending is live fetches plus open decoded-plus), `:372-385` (suspension model), `:635-637` (fetch-state comparison), `:1126-1145,:1344` (admitted body-service rule), `:1428-1445` (result to awaiting, suspension sweep, `local_rejected` marking), `:1450-1456`, `:1555` (callback clears only a matching-hash awaiting record), `:1565-1571`.

**Strongest direct dependence:**

| Case | Location | adm | pen |
|---|---|---:|---:|
| `T12_suspension_preserves_awaiting_admission_and_existing_confidence` | `adversarial_tests.cpp:787` | 36 | 66 |
| `T8_pending_depends_on_current_fetch_or_live_decode_provenance` | `session_tests.cpp:945` | 10 | 27 |
| `T8_awaiting_admission_survives_donor_disconnect_until_callback_or_tip` | `session_tests.cpp:771` | 6 | 14 |
| `T12_height_failure_tables_exhaust_without_eviction_or_refetch` | `adversarial_tests.cpp:250` | 14 | 10 |
| `T8_live_body_result_validation_and_stale_precedence` | `session_tests.cpp:270` | 21 | 3 |
| `T10_wrong_body_is_peer_local_and_policy_rejection_is_not_fraud` | `pooling_tests.cpp:346` | 17 | 1 |
| `T10_fake_failures_cleanup_all_references_and_repeated_sources` | `pooling_tests.cpp:246` | 14 | 2 |
| `T13_pending_lambda_survives_result_timer_and_transfers_on_admission` | `voting_tests.cpp:434` | 6 | 6 |
| `T8_awaiting_admission_survives_timer_and_transfers_score` | `session_tests.cpp:489` | 4 | 7 |
| `T12_pending_and_fetch_union_capacity` | `adversarial_tests.cpp:428` | 3 | 6 |
| `T8_disconnect_retries_known_alternate_without_waiting_old_result` | `session_tests.cpp:721` | 7 | 4 |
| `T12_eight_simultaneous_donors_and_ninth_replacement` | `adversarial_tests.cpp:515` | 3 | 5 |
| `T8_tip_reset_cancels_awaiting_old_body_callback` | `session_tests.cpp:531` | 4 | 5 |
| `T10_late_failed_token_cannot_poison_reconnected_honest_admission` | `pooling_tests.cpp:381` | 7 | 0 |
| `T10_matching_invalid_collision_rejects_late_valid_body_explicitly` | `pooling_tests.cpp:410` | 6 | 0 |
| `T9_three_node_pending_reference_holder_and_absent_peer` | `pooling_tests.cpp:206` | 5 | 1 |
| `T10_done_honest_donor_survives_false_not_found` | `pooling_tests.cpp:286` | 5 | 2 |
| `T10_failed_donor_slots_released_for_honest_ninth` | `pooling_tests.cpp:321` | 5 | 1 |
| `T8_body_result_ignored_hash_fields_do_not_become_contract_errors` | `session_tests.cpp:335` | 7 | 1 |
| `T8_same_peer_positive_after_negative_and_removed_readmitted_id` | `session_tests.cpp:651` | 4 | 1 |
| `T13_admission_after_completion_invalidates_captured_root_and_evidence` | `voting_tests.cpp:573` | 2 | 0 |

**Host service and admission ordering:** `Host_body_admitted_notification_survives_disconnect_but_not_tip` (`determinism_tests.cpp:756`), `Host_removal_flushes_token_associated_admission_once_before_removal` (`:948`), `Host_body_callback_guards_and_policy_install_boundaries` (`:658`), `Host_body_request_and_serve_callbacks_reject_mutation` (`:861`).

**Do not depend on these semantics:** the 23 cases marked `UNCHANGED`, which are T1-T5 and the four math T13 cases. The three T6 cases match only on the store's own `.admit(` calls, pass without Node, and are marked `REPLACED / ADAPTED` by the proposal for store reasons, not admission reasons.

Token counts show direct mention, not semantic correctness. A case with a low count can still depend on these semantics through the harness.

## 6. Build and test results

Machine shared with other builds (load about 14 on 18 cores at start). All builds used `ninja -j6`.

### Configure [RAN]

```sh
cmake -S /Users/shammah/repos/lotus-snowstorm-node/daemon/lotusd \
  -B /Users/shammah/repos/lotus-snowstorm-node/daemon/.build/snowstorm \
  -GNinja -DCMAKE_BUILD_TYPE=RelWithDebInfo -DENABLE_SNOWSTORM=ON \
  -DSNOWSTORM_SPEC_ROOT=/Users/shammah/repos/lotus-snowstorm-node \
  -DBUILD_WALLET=OFF -DBUILD_QT=OFF -DBUILD_ZMQ=OFF -DBUILD_CHRONIK=OFF \
  -DBUILD_SEEDER=OFF -DBUILD_IGUANA=OFF -DBUILD_LIBBITCOINCONSENSUS=OFF \
  -DENABLE_UPNP=OFF -DENABLE_NATPMP=OFF -DENABLE_MAN=OFF -DBUILD_TX=OFF -DBUILD_CLI=OFF
```

Result: rc 0. CMake warns that `BUILD_QT`, `ENABLE_MAN`, `ENABLE_NATPMP` and `ENABLE_UPNP` are unused.

### Results

Run from `daemon/.build/snowstorm`.

| Command | Result |
|---|---|
| `cmake -DSNOWSTORM_SOURCE_ROOT=<lotusd> -DSNOWSTORM_SPEC_ROOT=<parent> -P <lotusd>/src/snowstorm/test/check_frozen.cmake` | rc 0, 46 entries verified |
| `cmake -DSNOWSTORM_SOURCE_ROOT=<lotusd> -P .../check_no_oracle.cmake` | rc 0 |
| `ninja -j6 snowstorm snowstorm-oracle-self-tests snowstorm-voting-early-tests snowstorm-acceptance-objects` | rc 0, 42 steps. The library and all 15 acceptance and harness objects compile |
| `ninja -j6 test-snowstorm` | **rc 1.** 13 undefined symbols, all `snowstorm::SnowstormNode::*`: constructor, destructor, `on_tx_admitted`, `on_tx_removed`, `on_tx_body_removed`, `on_tx_bodies_result`, `on_message`, `on_timer`, `on_peer_connected`, `on_peer_disconnected`, `on_new_tip`, `on_block_disconnected`, `stats` |
| `./src/snowstorm/test/snowstorm-oracle-self-tests` | PASS, 66,493 checks |
| `./src/snowstorm/verify/snowstorm-voting-early-tests` | PASS, 8,716,677 checks |
| `ctest -L snowstorm --output-on-failure --timeout 120 -E 'snowstorm_acceptance$'` | 3 of 4 pass: oracles, frozen, no-oracle. `snowstorm_acceptance_determinism_processes` FAILS, "must name the linked acceptance binary" |
| `ctest -R '^snowstorm_acceptance$' --timeout 60` | **Not Run**: no executable |
| `ctest -R snowstorm_voting_early` | PASS |

`check-snowstorm` was not invoked. It depends on `test-snowstorm`, which fails to link. Enabling Snowstorm also makes the top-level `check` target depend on it (`test/CMakeLists.txt:7`).

### Per-case diagnostic [RAN; not acceptance evidence]

`CONTRACT.md:77` requires real linking for acceptance, and no stub is permitted. To learn which cases still work, I relinked the same objects using the recorded link command in `daemon/.build/snowstorm/diag/link.cmd`, with `-Wl,-no_fixup_chains -Wl,-undefined,dynamic_lookup`. No stub or source change is involved: an unresolved Node call traps at address 0. Each case ran alone in its own process, at its complete prescribed workload.

Results: `diag/cases.txt`, `diag/cases.json`, `diag/cases.log`. Total wall time 32 seconds.

| Family | Pass | Trap at Node |
|---|---:|---:|
| T1 field | 5 | 0 |
| T2 cells | 3 | 0 |
| T3 schedule | 3 | 0 |
| T4 sketch | 2 | 0 |
| T5 peeler | 6 | 0 |
| T6 store | 3 | 0 |
| T7 reconciliation | 0 | 3 |
| T8 lifecycle | 0 | 13 |
| T9 pooling | 0 | 2 |
| T10 fakes and donors | 0 | 6 |
| T11 hostile input | 2 | 3 |
| T12 resources | 1 | 11 |
| T13 voting | 4 | 10 |
| T15 determinism | 0 | 2 |
| T16 timing | 0 | 6 |
| Host fixtures | 0 | 19 |
| **Total (104)** | **29** | **75** |

T14 has no Boost case; it is the guard script. The 29 passes made 321,447,636 assertions. All 75 failures are `memory access violation at address: 0x0`, and no Boost assertion failed. `T11_100000_malformed_messages_per_wire_type` and `T11_literal_valid_version_malformed_fields` each pass 2 assertions and then trap, so their workloads have not run. A trap hides anything after it, so a case that traps says nothing about the code it would have reached.

### Not run

ASan and UBSan, clang-tidy with `.clang-tidy`, the OFF-configuration baseline comparison, mutation tests, a full daemon build, and `make -C daemon source-verify`. `sources.json` records earlier math-only sanitizer results for the preview commit; I did not reproduce them.

## 7. Implementation notes for the Node author [READ]

- **Determinism across standard libraries.** `wave.h:39` and `wave.cpp:60` use `std::minstd_rand` with `std::uniform_int_distribution`, whose output is implementation-defined. T15 compares two processes of one binary, so it cannot detect libc++ and libstdc++ disagreeing. Sampling is local to a node, so this does not affect protocol agreement between nodes, but a transcript fixture would not be portable.
- **Floating point.** `voting.cpp` uses `long double` and `log_factorial.h`. On arm64 macOS `long double` is `double`; on x86-64 Linux it is 80-bit. Thresholds and scores may differ in low bits across platforms.
- **Invariant checks depend on the build type.** `SessionModel::assert_reference` compiles only without `NDEBUG` (`session_model.cpp:204`). The CMake RelWithDebInfo flags here are `-g -O2` without `-DNDEBUG`. A build that defines it drops the invariant that `CONTRACT.md:59` relies on.
- **Fixed sample size.** `params.h:26` sets `VOTING_SAMPLE = 8`, and `voting.cpp:63` uses `k = min(D, 8)`. The proposal requires K of at least 3 and leaves the K crossover open.

## 8. Base comparison [GIT, RAN]

`origin/ecashd` is **not a ref in this repository**: `git ls-remote origin` has no such branch. It belongs to `givelotus/bitcoin-abc`. The commit `578f015bdf` is present here and is an ancestor of `origin/main`, so I compared by SHA. The fetch was run without `--prune`.

| Compared with `4cb465f6ec` | `origin/main` `666033be0e` | `ecashd` `578f015bdf` |
|---|---|---|
| Merge base | `a367964741` (2026-10-22) | `d38c382061` |
| Commits only here / only there | 14 / 1,502 | 167 / 466 |
| First-parent commits since merge base | 591 | 414 |
| Tree diff (all) | 204 files, +11,500 / -16,862 | 1,513 files, +215,474 / -165,254 |
| Tree diff excluding `src/snowstorm` and `src/CMakeLists.txt` | 115 files, +11,500 / -1,431 | not computed |
| Merge of Snowstorm onto it (`git merge-tree`) | **Clean** | Conflict in `src/CMakeLists.txt` only |

Commit counts overstate the distance, because the stack was rewritten and bridges add old history. The tree diff is the real measure. Reference: `src/net_processing.cpp` differs by about 1,427 lines and `src/validation.cpp` by about 1,220. Files such as `src/net/relay_inventory_queue.h` and `src/lotus_v2/header_history.cpp` are missing here.

Examples of fixes on `main`'s first-parent history since the merge base: `bb29326d53` (reject output values `CTxOut` can't hold), `20615e979e` (cap claim pairs), `1fd8758f67`, `9f24bc1cdb`, `9954955235` (V2 input and output caps), `da5ac84958` (departed transaction re-indexed by relay), `60e57dbbe1` (harden P2P state). Because of the rewrite, a subject on this list could exist on the base under another SHA. I did not check each one.

### Self-containment

- 14 linear commits (no merges) on top of `a367964741`. 88 files under `src/snowstorm/`, plus 10 added lines in `src/CMakeLists.txt`.
- Core includes are standard-library, platform and its own headers only. `short_id.cpp` has its own SipHash; nothing from `crypto/` or `util/`. [READ]
- CMake needs `TestSuite` macros, `Boost::boost` and the top-level `check` target from the host tree. These work on `main`, as the build below shows.

### Port proof [RAN]

Merged tree `ba79acfabde5` (created with `git merge-tree`; an unreferenced object, no refs changed), extracted to `daemon/.build/snowstorm/port-main/src`.

| Check on `main` + Snowstorm | Result |
|---|---|
| `check_frozen.cmake` | PASS, 46 entries |
| Configure, same flags minus the unused ones and `BUILD_ZMQ` | rc 0 |
| `ninja -j6` library, oracles, preview, acceptance objects | rc 0 |
| Oracle self-tests / preview | 66,493 PASS / 8,716,677 PASS |
| `ninja -j6 test-snowstorm` | rc 1, same 13 undefined symbols, none other |

The per-case diagnostic was not repeated on this tree.

### Target

**Real daemon integration should target `origin/main` (`666033be0e`), on a `snowstorm/*` branch.** The current base lacks the published fixes, and host hooks written against its `net_processing.cpp` or `validation.cpp` would be written against stale code.

- `ecashd` is the wrong tier for the node adapter. Its tree does carry a smaller `src/lotus_v2/` (30 entries vs 204 on `main`) including `TransactionSubtreeARoot`, so that presence does not settle it. The rule in `daemon/AGENTS.md` does: Lotus-specific behaviour and the native wire format belong in V2.
- `daemon/AGENTS.md` on the canonical parent says Snowstorm stays on `snowstorm/*` branches and goes into neither stack unless the owner says so. That file does not exist on this parent base.
- Move the 14 commits before writing hooks, since `src/snowstorm/` moves cleanly. Whether they are rebased or merged is the owner's call. Do not hand-rebase a bridged branch (`AGENTS.md`).

### Parent coupling to resolve

- **The freeze check will fail against the canonical parent.** On `reconcile/daemon-stack` (`0050589884`), `docs/lotus-v2/snowstorm.md` is a different 492-line document with no normative markers (its extracted span is empty). The check passes only because this parent, 27 commits ahead and 46 behind (merge base `fff2d8d18d`), carries the marked spec. The parent branch needs to be reconciled, or `SNOWSTORM_SPEC_ROOT` must keep pointing at a parent that has the span.
- This parent's `daemon/sources.json` pins v2 at `4cb465f6ec`; the canonical parent pins `666033be0e`. Moving the base changes the gitlink and pin, and `daemon_sources.py` should write those.
- The submodule branch is local `snowstorm/node`; `origin/snowstorm/implementation` holds the same commit. Older `snowstorm/base`, `snowstorm/merklix-snowball` and `snowstorm/rateless-fountain` are not ancestors of the base and are not evidence for this core (`CONTRACT.md:5`).

## 9. Open questions for the caller

1. Is the frozen contract or the proposed revision the target? This decides whether Node gets written over the existing session and wave code at all. See conclusion 6.
2. Where is the reviewed trust anchor for manifest `4aa896...`? `.scratch/orchestration` in `lotus-snowstorm-spec` may hold it, along with the supplemental session and Pending evidence that `DECISIONS.md` cites. I was told not to touch that checkout.

## 10. Build artifacts left behind

All are ignored and under the directory you named: `daemon/.build/snowstorm/` (226 MB) with `diag/` and `port-main/`, plus `daemon/.build/snowstorm.{configure,lib-build,link}.log` and `snowstorm.undefined.txt` beside it. The checker also wrote its ignored scratch files to the parent's `.scratch/snowstorm-freeze-check/`.
