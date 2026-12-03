# Snowstorm node core review

Reviewed: commit `78b6974c1b` (`snowstorm/node-impl`), against `src/snowstorm/CONTRACT.md` at `53fc0da18f` (contract v4.3).
No source, test, contract or oracle was changed. All builds and diagnostic patches are copies under the scratchpad:
`/private/tmp/claude-501/-Users-shammah-repos-lotus/61cd8ffd-454d-4c5b-854d-57df1fc8f9b2/scratchpad/work`.
That directory holds the review drivers `t7.cpp` (T7 fixture and link scenarios), `t8.cpp` (scripted cases), `t9.cpp` (timing against `SnowstormNode::apply` directly), `t10.cpp` (fuzzer), `m.py` (model), and `sweep/` (raw results).

All trace times are microseconds.

## Summary

| ID | Severity | Finding | Where the fault lies | Reproduced |
|---|---|---|---|---|
| B1 | Blocker | Two-against-two preference lock: T7 stuck trials | Contract §8.2 with K=D | Yes, exact T7 seed |
| B2 | Blocker | A node goes permanently deaf to slow peers and stops every freeze | Contract §6.9 | Yes, including honest `PeerCaps.rtt` |
| H1 | High | FINAL-in with stored preference OUT: body stays out of `W`, node never freezes | Contract §§8.2, 8.4, 8.5 | Yes, scripted |
| H2 | High | Crafted reply costs 0.7 s of apply time and is not charged; polls cost far more per unit than §12 reports | Code, `peeler_engine.cpp:161,165`, and contract §12 | Yes, timed directly |
| M1 | Medium | Acceptance never exercises B2: T16's "RTT jump" has no jump | Test | By reading, B2 shows the consequence |
| M2 | Medium | §5.7 says four nodes suffice; D7 calls K of 8 or more the practical floor | Contract | By reading |
| L1-L6 | Low | See below | Code | By reading |

**T7 verdict:** the node implements the contract faithfully. The stuck state is legal under v4.3, so this is a **contract defect**, not a node bug. T7's setup is legal too, though unusually favourable to the lock. Larger D avoids it in everything I ran on the real node, but a model shows that K=D with an exact half split at any even N locks the same way.

Both blockers end at the next `TipChanged`, which resets all state. A stall therefore loses pre-consensus for the rest of the tip. It does not kill the node.

## Task 1: T7 stuck trial

**Trial:** `delta=100 trial=8 seed=16003495287348616245`, four nodes, K=3, a=3, zero jitter, 500 µs link delay.

**End state** at t=60 s, reproduced exactly: all nodes are in epoch 2 with active=76 and retired=24. n0 and n1 have W=76, X=0. n2 and n3 have W=73, X=3. No round has a root success, nothing times out and no idle cut is due.

### Event chain for L2

L58 and L62 follow the same path. From `scratchpad/work/tr8.txt`:

```
t=5000  n2 item L2 pref 1->0 in=0 out=1              holder learns peers lack it
t=5000  n3 FETCH L2 from p12
t=5500  n3 [admit] body L2 - -> A                    §7.1 row 8, stored OUT
t=29000 n0..n3 FROZEN epoch=1 size=8                 8 commons
t=29000 CUT epoch=2 selected n0=89 n1=80 n2=84 n3=82 L2 IN at n2, n3 only
t=29500 n0, n1 FETCH L2                              first-round epoch replies: n2, n3 abstain
t=30000 n0, n1 [admit] body L2 -> A                  stored OUT (§§7.1, 7.4)
t=31000 n0, n1 pref 0->1 in=1 out=0                  each saw 2 YES, 1 NO
t=31000 n2, n3 pref 1->0 in=0 out=1                  each saw 2 NO, 1 YES
t=33000 n0, n1 pref 1->0 in=1 out=2                  roles swap
t=33000 n2, n3 pref 0->1 in=2 out=1
t=35000 n0, n1 pref 0->1 in=3 out=2
t=35000 n2, n3 pref 1->0 in=2 out=3
t=37000 n0, n1 pref 1->0 in=3 out=4
```

The pattern repeats forever. Near t=30 s the counters are in=14985 and out=14984.

### Why it cannot leave the cycle

- Self is not in the sample, so with K=D=3 and two nodes on each side, every node sees two opposing votes and one matching vote.
- §8.2 moves each node to the side it cannot see itself on. All four move at once, so the split is preserved and only the labels swap.
- The largest support for any item is 2, below a=3, so no item reaches FINAL.
- Root matches never exceed 1, so §8.7 cannot freeze.
- §5.4 has no due cut, since `W` is nonempty, and no rule times out a nonfinal item.

The code matches §§7.1, 7.4, 8.1, 8.2 and 8.3 at every step (`node_recovery.cpp:63-123`, `node_vote_rules.h:35-41`, `node_round.cpp:182-218`).

### Decision

This is a legal state the contract permits. The owner requires that nothing stall without an adversary, and no adversary is present, so §8.2 is defective at K=D. The test is not at fault: §5.7 says at least four nodes are required, and T7 uses four. Its zero jitter is what makes the lock durable.

### Frequency

T7 seeds, four nodes, zero jitter, measured to a limit of 3 s to 60 s. Healthy trials finish within 108 ms, so the result is bimodal.

| delta | Stuck / trials |
|---|---|
| 0, 1, 2, 3, 10 | 0/1000 each |
| 30, 50 | 0/1000 each |
| 100 | 86/996 (8.6%) |
| 200 | 72/1000 (7.2%) |
| 300, 500, 1000 | 0/1000 each |

**delta=1000 does not behave the same way.** It is 0/1000, slowest 71 ms. In the delta=300 trial I traced, every node selected all 300 differences at the rollover cut, so no holder asymmetry remained for epoch 2 to split on. I only inspected that trace for this; the reason for 0/1000 at delta 30 and 50 is measured, not traced.

All 86 stuck delta=100 trials have the same shape: each nonfinal item is 2 IN and 2 OUT with a counter difference of at most 1.

T7 itself lists only deltas 0, 1, 2, 3, 10, 100 and 1000, so only delta=100 fails. That is about 86 of 7000 trials, on fixed seeds, so the failures recur on every run.

### Dependence on jitter and loss (delta=100)

| Link | Stuck / trials | Slowest finishing trial |
|---|---|---|
| Jitter 1 µs | 21/300 | 108 ms |
| Jitter 5 µs | 27/300 | 84 ms |
| Jitter 20 µs | 0/300 | 2.8 s |
| Jitter 100 µs | 0/300 | 305 ms |
| Jitter 500 µs | 0/300 | 146 ms |
| Jitter 2000 µs | 0/300 | 1.4 s |
| 1% loss | 0/300 | 575 ms |

On a real network the lock escapes, sometimes after seconds. Stuck trials at 1 and 5 µs were stuck at the 3 s limit only.

### Does larger K or D avoid it?

**Real node, T7 fixture, delta=100:** 0 stuck in every case.

| N | K | Trials each |
|---|---|---|
| 5, 6, 7, 8, 10, 12, 16 | N-1 | 200 |
| 8 | 5 | 200 |
| 16 | 8 | 200 |
| 20 | 8 | 100 |
| 38, 39 | 37 (N=38 is K=D) | 40 |

Constructed `--split N/2` runs at N=4 to 16 with delta 30 to 1000 also gave 0/40. In those runs holders hear NO votes a round before non-holders capture the item, so the exact split at a shared round start never forms. Epoch-2 first-round abstentions are what create it in T7.

**Model of §8.2 alone** (`m.py`: lock-step, all votes visible, start at the stated split, 100 seeds, 5000 rounds). This is a model and was not shown on the real node.

| N | K | Holders | Locked | Max rounds to unanimity |
|---|---|---|---|---|
| 4 | 3 | 2 | 100/100 | - |
| 6 | 5 | 3 | 100/100 | - |
| 8 | 7 | 4 | 100/100 | - |
| 16 | 15 | 8 | 100/100 | - |
| 38 | 37 | 19 | 100/100 | - |
| 8 | 5 | 4 | 0/100 | 12 |
| 16 | 8 | 8 | 0/100 | 14 |
| 5 | 4 | 2 | 0/100 | 2 |
| 39 | 37 | 19 | 0/100 | 4 |

So: larger K does not fix it by itself, since K=D at even N keeps the anti-majority swap. D>K, which randomizes the sample, or odd N escapes in the model. Default `sample_size=37` means any network with D of 37 or less runs at K=D. The exact split at those sizes is much rarer than at N=4 and was never reached on the real node.

### Candidate remedy tested

This is a diagnostic only, not a proposal to apply unreviewed. In the scratchpad copy, a round whose votes reach neither side's `a` applies the §8.2 update only on a node-seeded coin (`DIAG_COIN`, `node_round.cpp` in `scratchpad/diag`). That breaks the simultaneous swap: delta=100 gave 0/1000 and delta=200 gave 0/400, slowest 55 ms. It was not checked against the vote oracle or any safety argument.

Randomizing round deadlines by up to 25% did **not** help (25/300 stuck), so perturbing deadlines is not enough.

## Blockers

### B1. Two-against-two preference lock (contract §8.2)

See Task 1. T7 cannot pass under v4.3 on these seeds. Real-world exposure is narrow (K=D, exact half split, jitter under 20 µs), but the contract permits it and the acceptance suite is gated on it.

### B2. Permanent deafness to slow peers (contract §6.9)

**State:** a node's round duration settles below the true RTT of some sampled peers while at least one quick peer replies with a non-match. It then stays there.

**Mechanism:**

1. A late reply matches no open slot and is discarded before any measurement (`node_poller.cpp:77-80`; `measure` is at `:89`). A slow peer's estimate therefore never rises above its stale value. §6.9 defines an estimate only from a "complete correlated reply" and §6.10 groups late replies with uncorrelated ones, so this is faithful to the text.
2. Growth needs `Y + U' >= a` (`evidence.cpp:23-26`, `node_round.cpp:75-76`). At K=3, a=3 one non-match gives Y=0, U'=2, so the duration does not grow.
3. §6.9 therefore decays to `N`, which is `deadline_factor` × the a-th estimate. The node keeps sampling, and keeps discarding.
4. Item votes from the slow peers never arrive, so the node keeps its stale preferences. With a=3 at K=3, one deaf node blocks every other node's item unanimity and root success.

§6.9 justifies the predicate as stopping when "waiting could not have helped". That holds for root success only. Waiting would have delivered the item votes and the estimate.

**Trace** (`--delta 100 --trial 40 --hetero 20000`, delays 100 to 20100 µs, default caps): stuck in epoch 1 through 120 s.

- n1: active=108, W=33, X=75, retired=0, no FINAL, `dur=13264`, one peer estimate 3316 (4 × 3316 = 13264), the other two never measured, `stale_replies=751`.
- n0, n2, n3: active=33, retired=75, W=8, X=25, durations of 146-150 ms, root y=2 of 3.

**Reproductions** at delta=100, four-node K=D unless stated. "Honest caps" means `PeerCaps.rtt` equals the true RTT at connect.

| Scenario | Unchanged node, stuck | With late measurement, stuck |
|---|---|---|
| Fixed delays up to 20 ms, default caps 1 ms | 35/60 | 0/60 |
| Fixed delays up to 20 ms, honest caps | 0/60 | not run |
| Delays up to 2 ms, honest caps, ×16 jump at t=10 ms | **19/60** | 0/60 |
| Same, ×3 jump | 0/60 | not run |
| Two fast/slow groups (0.2 ms and 20 ms), caps 1 ms | 60/60 | 0/60 |
| Same, honest caps | 0/60 | not run |
| N=8 K=7, two groups, caps 1 ms | 30/30 | not run |
| N=16 K=15, two groups, caps 1 ms | 15/15 | 0/15 |
| N=8 K=5 or N=16 K=8, two groups, caps 1 ms | 0 stuck | not run |
| N=8 K=7, N=16 K=15, honest caps, ×16 jump | 0 stuck (slowest 11.9 s) | not run |

Trial 0 of the ×16 jump case is still stuck at t=300 s, in epoch 1. "Late measurement" is a scratchpad patch (`DIAG_LATE`) that updates the estimate when a reply arrives after its round closed. Those runs confirm the mechanism: removing only that discard cures all four scenarios tried. The patch uses an unbounded map, so a real fix needs a bounded form.

**Honest caps at connection do not protect a node.** A later RTT rise of more than `deadline_factor` is enough at N=4. Underestimated caps are enough at any tested K=D. §11.6 requires a measured `rtt`, but cannot make it stay right.

## High

### H1. FINAL-in with stored preference OUT (contract §§8.2, 8.4, 8.5)

**Where:** `node_round.cpp:211` sets finality and leaves preference alone, by design per its comment. `node_round.cpp:184` then skips all updates. `node_sets.cpp:270` builds `W` from stored preference only.

**Input:** K=32, a=20. Twelve rounds of 19 NO (a majority, below `a`), then unanimous YES.

**Reproduced** (`./t8 final`):

```
after 12 rounds 19 NO:    in=0 out=12 pref=OUT final=0 effective_in=0
at FINAL-in (3 rounds):   in=3 out=12 pref=OUT final=1 effective_in=0
after 60 more unanimous rounds for {c,x}:
                          in=3 out=12 pref=OUT final=1 effective_in=0 frozen=0 rootrun=0
```

The item is final, immutable and outside `W`. Every peer's root includes `x`, so this node can never match or freeze until a tip reset or removal. No anomaly is raised.

The text allows it: §8.2 updates only nonfinal items, and §8.5 builds from stored preference. §8.5 even ranks "FINAL-in first" among "stored-IN bodies", which suggests the combination was not considered. It needs only a sustained minority-to-majority shift, so I would not assume an adversary is required, though I did not produce it from an unscripted mesh.

The simplest contract change is for FINAL-in to set stored preference IN. I did not test that.

### H2. Peel cost: uncharged replies and underpriced polls (code, contract §12)

**Cause:** `PeelerEngine::apply_delta` runs a `vector::erase` or `insert` on the sorted reference for every claim (`peeler_engine.cpp:161,165`), so a peel costs O(claims × |reference|). A sample of a reply run put 452 of 715 `handle_reply` samples in `memmove`, and 312 of the 715 in the `apply_delta` commit path. The rest of the `memmove` was not attributed.

**Measured directly on `SnowstormNode::apply`,** so no harness audit is included (`./t9`, -O2, Apple arm64):

| Frame | M | Bodies held | Claims / cells | Frame size | Apply time | Charged |
|---|---|---|---|---|---|---|
| Reply | 65536 | 30000 | 40000 / 74892 | 2.1 MB | **0.70 s** | None |
| Reply | 65536 | 1 | 40000 / 74892 | 2.1 MB | 0.31 s | None |
| Reply | 2048 | 2000 | 4096 / 7000 | 196 KB | 18 ms | None |
| Poll | 65536 | 1 | 12000 / 20000 | 560 KB | 56 ms | about 80k units |
| Poll | 65536 | 1 | 3000 / 5000 | 140 KB | 8 ms | about 20k units |
| Poll | 2048 | 1 | 4096 / 7000 | 196 KB | 12 ms | not recorded |

A reply needs an open slot, so one peer gets one such call per sampled round. The node is single-threaded through `apply`, so a peer sampled in each round can hold a core at about 3 MB/s, at 0.7 s per reply. K hostile slots cost K × 0.7 s per round. §12 prices only responder work and has no budget for reply peels. It limits claims, so this is bounded work, but the bound is quadratic.

For polls, 56 ms over about 80k units is about 0.7 µs per unit, against the 5 to 90 ns one-run figure in §12. At the default `16C` peer rate (3.4M units/s at M=65536), arithmetic gives more than 2 core-seconds per second from one peer. I calculated that rate and did not sustain it. §12 says its figures are provisional.

Limits of this measurement:

- Polls with 40000 claims, or against 30000 held bodies, drew `REPLY_ABSTAIN` at once. I did not determine which limit fired, so these poll figures may not be the worst case.
- M=262144 was refused by `Config` validation in my driver, so nothing above 65536 was measured.
- Severity depends on deployed M. At M=2048 this is minor.

**Fix direction:** sort the delta and merge once per commit (`O(claims log claims + |reference|)`). Decide in the contract whether reply peels draw from a budget.

## Medium

### M1. T16 does not exercise an RTT change

`T16_loss_and_rtt_jump_eventual_exact_reconciliation` (`timing_tests.cpp:162`) builds links with a constant delay and `initial_rtt=1000`. The largest mismatch is ×3, below `deadline_factor=4`. No link changes during the run, which is why B2 passes the suite. A ×3 jump is also clean in my runs, while ×16 is not.

### M2. K=3 is both required and below the stated floor

§5.7 says at least four nodes are required, and T7 runs K=3 with `a=3`. D7 calls K of 8 or more the practical floor. At K=3, one deaf or split node blocks all unanimity, which is what makes B1 and B2 so sharp. The contract should say what K=3 owes, because the owner's no-stall rule is currently applied to a configuration the decisions log already discounts.

## Low (by reading, not reproduced)

- **L1.** `node_idle.cpp:26` and `node_recovery.cpp:349`: `if (record.waited) clear_deadline` removes the deadline of a record that waited, retried and is now `awaiting_admission`, so the §7.5 limit no longer applies to it. A veto prevents this at the rollover path, but I found nothing preventing it in `return_step`.
- **L2.** `node_recovery.cpp:82`: §7.1 row 2 over an existing probation Pending item with preference IN calls `make_active` with no recompute. It is corrected at round end.
- **L3.** `node.cpp:127`: `apply` catches `bad_alloc` after partial mutation, returning `capacity`. That departs from §1.4 atomicity.
- **L4.** `node_sets.cpp:265`: `recompute_candidate` is O(|bodies|), where §8.5 states cost by affected edges.
- **L5.** `node_sets.cpp:430`: ties in `pair<Incarnation, BodyPtr>` fall to pointer order if a host supplies duplicate incarnations. `TipChanged` does not validate incarnation uniqueness. This is address-dependent only when the host breaks its contract.
- **L6.** `node_poller.cpp:102`: a header mismatch counts as a measurement, which §6.9 does not specify either way.

## Requested checks

| Check | Result | How established |
|---|---|---|
| No asserts, unchecked allocation or overflow from the wire | Clean | Read `wire.cpp`; fuzz below. `peeler_engine.cpp:166` is a live `assert` on a path decode guarantees, since builds have no `NDEBUG`. `setstore.cpp` asserts are not reachable from v2 |
| Unbounded work from the wire | Bounded but quadratic | H2 |
| Old-round replies never counted later | Holds | Poll IDs unique; `node_poller.cpp:71-80` counts them stale |
| Terminal abstentions cast no vote and do not reduce K | Holds | Read; T13 |
| K latched per epoch | Holds | `node_round.cpp:43,83`; reset at `node_sets.cpp:424,539`, `node_journal.cpp:173`. `latched_k=0` after a reset until the first round, per §8.1 |
| Frozen batches immutable | Holds | Read; T20; reorg case below |
| Overlays after reorg-like tip change | Holds | `./t8 reorg`: same context repeated, gen 1 to 2, epoch 1, prefix empty. A retained overlay view keeps its root and batch size. All four nodes then freeze the same new overlay |
| Peeler cells immutable; unknown ID never inserts into persistent caches | Holds | `items_`, `records_` and `ItemIndex` lookups use find only |
| Exclusions serialized and validated, nothing from simulator truth | Holds | Read `wire.cpp`, `node_poller.cpp` |
| Determinism | Holds | No clock, thread or unordered use in v2 (grep). Full traces hash identically across three runs with ASLR (`f7f0c29056e76cc0`, delta=100) and two runs (`ed3df17f9909f65b`, delta=1000). Pointer sorts at `node_sets.cpp:307,468` affect membership only |
| §8 vote rules in `node_vote_rules.h` | Match §§6.6, 8.2, 8.3 | Read |

### §5.4 idle

| Rule | Code | Result |
|---|---|---|
| Cut only when idle with no pending resync | `perform_cut` | Matches |
| Due when `U` changes, `W` empties with bodies present, or idle discovery | `cut_due_` setters; `node_idle.cpp:9-12` | Matches |
| Declined cut stays due | `cut_due_` retained | Matches |
| `auto_cut` off: disclosure counted, no cut due | `node_idle.cpp:10-11` | Matches |
| Return step: bodies to `U`, items discarded, records dormant, `final_in_waiting` ended, root run cleared | `node_idle.cpp:15-46` | Matches, except L1 |
| Selection: topological, ties by incarnation, no peer input | `node_sets.cpp:429` onward | Matches, see L5 |

### §7.1 discovery

| Row | State | Code (`node_recovery.cpp`) | Active | Idle |
|---|---|---|---|---|
| 1 | In `Ref`, retired or frozen | 67-70 | Matches | Matches |
| 2 | Open bodies | 72-85 | Matches, see L2 | Matches |
| 3 | Donor over quota | 87-90 | Matches | Matches |
| 4 | Rejected | 92 | Matches | Matches |
| 5 | Dormant record | 94-106 | Matches, including suspended | Matches |
| 6 | Suspended | 108 | Matches | Matches |
| 7 | Probation | 110-118 | Matches | Matches |
| 8 | Otherwise | 120-122 | Matches | Matches |

## Sanitizers and fuzzing

**Fuzz** (`t10.cpp`, ASan and UBSan): four live nodes, M=64, real frames between them, with 70% of frames to the target mutated by bit flips, truncation, extension and overwritten count fields. Also random failing `BodyOutcome`s and repeated `TipChanged`. Four seeds of 3000 episodes applied 4.44M frames with no sanitizer report, no exception and no non-ok `last_error`.

This fuzz has limits: small M, no successful body outcome, and it reaches deep decode states only as far as mutated real traffic does.

**Acceptance under ASan and UBSan:** see "Not reached".

## Not reached

- The sanitized acceptance run, which excludes T7 static, had not finished when this was written and was left running. Its log so far has no `runtime error`, but that is not a pass. Its output is `/private/tmp/claude-501/-Users-shammah-repos-lotus/61cd8ffd-454d-4c5b-854d-57df1fc8f9b2/scratchpad/work/acc-asan.out`, which ends in an `EXIT` line when done.
- `docs/DECISIONS.md` was read only for the entries cited here (D7, D14).
- `run_table.cpp` and schedule and cell internals were not reviewed. I relied on the independent oracles there.
- §12 byte accounting and the per-record 128-byte bound were not checked.
- B1 at N above 4 is shown in the model only. H1 is scripted only, not from an unscripted mesh.
- Whether the B2 and B1 remedies interact, or preserve the safety argument, was not tested.
- L1 to L6 were not reproduced.

---

# Re-review: node core at `f9d43dac78`, contract v5.7

Node `f9d43dac78` on `snowstorm/node-impl`, contract v5.7 (daemon `b04f677ba0`), tests `3b021d931b` on `snowstorm/node-tests`, reviewed from archives under `/Users/shammah/repos/lotus-snowstorm-wt/scratch/review-node/` (`$R` below). Everything ran under `memguard 8`, at most `-P4`, with wall-clock alarms, on a machine also carrying other work, so timings are upper bounds. `-O3 -DNDEBUG` for timings, `-O1` for tests and mutants. Nothing in any repository changed except this appended section.

## Verdict

**No blocker.** B1, B2, H1 and H2 are fixed in the code. One new High in the code (R1, an uncharged path before the budget check) and one in the tests (R2, a stack overflow inside T7 static, the test the T7 verdict rests on). The cache's invalidation is complete. Of 117 mutants, 32 survive: 11 are equivalent or controls, and 21 are test gaps, with a working test for 11 of those at `$R/extra/review_tests.cpp`.

## Ranked findings

| ID | Severity | Finding | Where | Evidence |
|---|---|---|---|---|
| R1 | High | A `mode=2` poll does uncharged work before the budget check: 1 ms per 176-byte refused poll at 30000 bodies | Code, `node_responder.cpp:295-303` | Timed directly |
| R2 | High | T7 static writes past `std::array<bool, 4> frozen_once`, with 8 nodes, on every run | Test, `session_tests.cpp:273` | ASan, unmodified test |
| R3 | Medium | Test gaps in votes, the catch-up reference, `mode=2` service and retained overlays: mutants survive the whole fast suite | Tests | Mutants, each with a test that kills it |
| R4 | Medium | `Mutation:` lines false at K≥7: T37 exact half, T7 stuck seeds, T17 worked case, T19 body after freeze | Tests | Mutants passed by hand |
| R5 | Medium | `release_round`'s and `return_step`'s invalidations aren't pinned, and nothing runs the suite with the cache check on | Tests | P03, P04 |
| R6 | Low | Six of nine pacing clauses of §5.4 have no test | Tests | H03 to H08 |
| R7 | Low | Remaining single-clause gaps: Z01, Z06, R02 | Tests | Mutants |
| R8 | Low | The end-of-run merge in the peeler is dead work on the node's only path | Code, `peeler_engine.cpp:316` | E03, E04, reading |
| R9 | Low | `reference_cells_` has no row in §12, and test switches sit on the production path as global atomics | Contract, code | Reading |

### R1. Uncharged `mode=2` work before the budget check

§12: the cost is "charged to both buckets before any work". §6.11: "Budget is charged at §6.4 step 4 on this raw set, before any proof." `handle_poll` needs the raw set's size for the cost, so it sorts `IDs(O)`, walks `A` and takes the union, at lines 295-303, and only then compares with the budget at 308-315. A refusal charges nothing and doesn't start the 500 ms interval (line 266 reads only `cumulative_served`, set only at 317), so a peer whose bucket can't pay repeats this without limit.

**Sequence.** `$R/extra/x_time refuse 65536 30000 0 1 2000`, M=65536, 30000 active bodies, `-O3 -DNDEBUG`: peer 1 sends one maximal poll to drain its bucket, then 2000 small polls at one instant.

| Refused poll, 176 bytes | Mean `apply` |
|---|---|
| `mode=0` | 0.2 µs |
| `mode=2`, 30000 bodies, M=65536 | 998 µs |
| `mode=2`, 8000 bodies, M=16384 | 90 µs |
| `mode=2`, 4000 bodies, M=4096 | 45 µs |

No frozen IDs in these rows, so `collect_frozen_ids`' sort is on top. So about 1000 polls a second, 176 kB/s, would take the whole owner thread, charged to no bucket. **What limits it:** the attacker needs its bucket below the poll's cost. A bucket refills at 16C per second, so holding it empty takes real charged polls, about 32 a second at this size, each drawing a full reply from the node. It is also reached with no draining at all once the node-wide bucket is empty, which §12 says honest load can do at maximum M. That is why this is High and not a blocker: it needs a drained bucket, it costs the thread and not state, and the fix is small.

**Fix direction.** Check the budget against a count kept at hand, and build the sets after the charge. `sketch_.size()` plus the batches' stored sizes is an upper bound on the raw set, needing no walk. Charging that needs §6.11 to allow a bound, since it says "this raw set".

**Test to add.** Drain a peer's bucket and count `collect_frozen_ids` calls or allocation on a refused `mode=2` poll: T34's byte-level checks can't see this, since a refused poll's balances are unchanged either way. A white-box count of `AllocationObservation` across the refused call would.

### R2. Stack overflow in T7 static

`session_tests.cpp:273` declares `std::array<bool, 4> frozen_once{}`. The move to K≥7 made the mesh `MIN_NODES`=8 nodes, and lines 279, 285 and 298 index it by `NodeId`.

**Evidence.** `session_tests.cpp` unmodified, built with `-fsanitize=address`, first trial:

```
ERROR: AddressSanitizer: stack-buffer-overflow
  [7312, 7316) 'frozen_once' (line 273) <== Memory access at offset 7316 overflows this variable
```

**What it does.** Nodes 4 to 7 write `01` bytes over whatever follows. Under the no-coin mutant this crashed at `delta=100 trial=4` with `memory access violation at address: 0xc01010101`, which is a heap pointer with its low four bytes overwritten, and Boost then reported 289 passed for a one-case run. The baseline passes by stack layout. Nodes 4 to 7 also read their "first batch" flag from that memory, so the check that a first batch is the commons alone isn't reliably run on them. **The 387 of 387 includes a run with undefined behaviour in the test the T7 verdict rests on.**

**Corrected copy** (`std::array<bool, MIN_NODES>`), `$R/extra/inst/session_fixed.cpp`: the node at `f9d43dac78` passes all 7000 trials, 96,332,121 assertions. So the T7 result stands, and it now has clean evidence. No other per-node array of that form turned up in a grep of `std::array` in the acceptance directory.

### R3. Test gaps with a test ready

Each mutant passed the whole fast suite, 363 cases. Each test below passes on the unmodified node and fails on its mutant. All are in `$R/extra/review_tests.cpp`, suite `review`, and link against `$R/obj/test`. `$R/extra/revmut.py <ids>` reruns them.

| Mutant | What it breaks | Contract | Review test |
|---|---|---|---|
| P10 | A partially decoded reply's exclusions no longer vote NO | §6.6 | `partial_reply_exclusion_votes_no` |
| P09 | A fully decoded reply may exclude a non-member | §6.6 | `decoded_reply_excluding_a_non_member_is_a_reconstruction_mismatch` |
| U15, Z02 | The catch-up decode reference lacks `IDs(O)`, so a short reply from a peer one body ahead doesn't decode | §6.11 | `catchup_decode_reference_includes_frozen_ids` |
| R01 | `mode=2` is charged on the ordinary set, not the cumulative one | §6.11 | `mode_2_is_charged_on_the_cumulative_raw_set` |
| R03 | A cumulative fallback lists no exclusions | §6.11 | `mode_2_fallback_lists_exclusions` |
| Z07 | A retained overlay count is off by one, so an older overlay root draws a wrong proof. T46 asks only about the newest | §6.11 | `an_older_retained_overlay_root_matches_over_its_own_ids` |
| U20 | Any peer can answer a probe by echoing its `poll_id` | §§6.5, 6.11 | `a_probe_answer_from_another_peer_is_stale` |
| U22 | Leaving catch-up clears the run | §6.11 | `leaving_catchup_keeps_the_root_run` |
| F05 | With `auto_cut` off, K isn't relatched at a rollover | §8.1 | `k_relatches_at_rollover_with_auto_cut_off` |
| P03 | See R5 | §6.7 | `cache_after_freeze_with_auto_cut_off` |

P10 and U15 are the two that matter most: one is a vote, and the other is catch-up's main path once `O` is large.

### R4. `Mutation:` lines that no longer hold at K≥7

- **T37 exact half, `vote_rule_tests.cpp:161`.** "Without the coin, this start keeps its labels swapped." False: the no-coin mutant V01 passes all 24 trials at 8, 10 and 12 nodes. The setup gives half the nodes a body that the other half fetch, so fetch timing breaks the lock-step that §8.2's lock needs.
- **T7 stuck seeds, `late_reply_tests.cpp:296`.** "The listed seed keeps its 2:2 split." False: V01 passes all 201 trials. That seed was a K=3 case at v4.3.
- **So what does pin the coin?** The unit-level `T37_tie_coin_only_at_a_full_sample_with_one_draw_per_round` kills V01, V03 and V05, alone among the T37 and T7 cases that ran. T7 static does too, once R2 is fixed: on the corrected copy V01 runs out its wait at `delta=1000 trial=12 seed=11615174064402436006`, and the unmodified node passes that seed. **That is a live seed for T7 stuck's list,** which replaces the one that stopped meaning anything.
- **T17 worked case, `arrival_tests.cpp:267`.** Its line says a node taking C IN from one disclosure, or an admission touching the epoch, "ends at a different set or freezes an AB root". False: A01 (row 8 starts IN) and A03 (admission clears the run) both pass it, and no mutant in this review failed it. Instrumented, both orders take the first branch and freeze ABC. So the `froze_first` branch is never exercised, and accepting either `{A,B,C}` or `{A,B}` means no end state it can reach fails. T13 and T17's other cases kill A01 and A03, so the behaviour is covered; this case adds little. It should assert the branch it takes at this seed, or drop the line.
- **T19 body after freeze, `recovery_tests.cpp:614`.** "Keeping the target across a freeze votes a later epoch." Z09 keeps the target across a freeze, in both places that stop it, and all 23 T19 cases pass, because after this case's freeze `W` is empty and §7.4 row 2 applies for that reason alone. Admit a second body before the freeze, so `W` is nonempty in the next epoch. Z08, the same change with `return_step` intact, is redundant by design.
- **T43's dropped clause reads harmless.** The count of K polls and `sent.back()` still catch U16b (the probe takes a slot) and U17 (the probe goes first). The gaps around the probe are U20, U22 and Z01, above and in R7. §6.11 still says "at K=3 too", which can go.
- **T32's dropped clause is harmless.** S01, S02 and S03, its three lines, all still die in `T32_abstention_reason_follows_the_epoch_hint_and_state_selection_does_not`.
- **T11_100000's altered root is fine.** Y02 (no penalty on a bad poll) and Y03 (penalty on an uncorrelated reply) still die there. Y01 is equivalent, since `node.cpp:227` returns before `handle_poll`, so that `case` at `node_responder.cpp:251` is unreachable. Its `truth(0).contains(id_x)` shows a fetch reached the host, not that `x` reached `A`, which is weaker than before but is pinned elsewhere.
- **T8 same peer** still kills A04, its votes-by-lifetime line. Its epoch check under `overflow_journal` is now trivially true, which costs nothing.
- **T17's `if_ab` and T19's shorter runs:** `if_ab` still kills A03. T19's shorter run isn't the cause of its gap above.
- **Tests that say less than before:** T13's `run_max` check moved from `==24` to `>=3`, and F02 still dies in it.

### R5. Is the cache's invalidation complete? Yes, and it isn't pinned

**The code is complete.** Every single Ref change goes through `with_ref`, `sync_ref` or `ref_delta`, and each bulk change (`freeze`, `reset_for_tip`, the return step) invalidates first. Evidence, independently of reading: with `SNOWSTORM_REFERENCE_CHECK_ABORT=1`, which recomputes from nothing at every use and aborts on any difference, the fast suite passes 363 of 363, and the sanitized fuzz below passes with it on, a quarter of its seeds with `auto_cut` off.

**The survivor is not redundant.** P03, no invalidation in `release_round`, survives only because the freeze's `perform_cut` at `node_sets.cpp:915` invalidates through `return_step` when `auto_cut` is on. With `auto_cut` off nothing else does. Sequence, in `cache_after_freeze_with_auto_cut_off`: `auto_cut=false`, `EpochCutRequest`, a fallback reply fills `reference_cells_`, all MATCH to the freeze, then a body and an idle round's fallback reply. On P03 with the check on, that reply aborts. So it is load-bearing, and the coordinator's note of "redundant" holds for the default config only.

P04, no invalidation in `return_step`, passes the plain suite but aborts in `T29_arrival_spread_over_many_rounds_with_staggered_cuts` under the check. So the suite reaches the stale state and can't see it. **Add a build with `SNOWSTORM_REFERENCE_CHECK_ABORT=1` to the acceptance run:** it costs nothing in code and kills P04 with no new test. It does not kill P03, which needs the test above. No acceptance case with `auto_cut` off reads K or the cache after a freeze, which is also why F05 survives.

### R6. Pacing

§5.4's "What ends it" has no test beyond T18's one case. H03 (a change to `U` doesn't end pacing), H04 (a disclosure does end it), H05 (later rounds stay paced), H06 (an empty cut doesn't end it), H07 (a tip doesn't) and H08 (a requested cut counts as a repeat) all pass the fast suite. H01, H02 and H09 die. Each is one short scripted case. The rule is provisional, and the worst outcome is rounds at the idle rate, so Low.

### R7. Other single gaps, no test written

- **Z01.** A probe answer carries over from an earlier round, against §6.11's "it ends at round end". T43's exit case needs an arm with a good probe in round 1, and a freeze and an abstaining probe later.
- **Z06.** `frozen_conflict_with_network` emitted outside catch-up.
- **R02.** The responder's interval is off by 1 µs, as T46 steps past 500 ms and not to it.

### R8, R9

- **R8.** The node resets the peeler before each peel and never calls `reference_change`, so the merge at the end of `run` (`peeler_engine.cpp:316`) is never read: E03, wrong powers there, and E04, no merge there, change nothing on any node path. It costs `O(|Ref|+c)` per reply on a path §12 calls expensive. Removing it from the node's path should save time. Not measured.
- **R9.** §12 has no row for `reference_ids_` and `reference_cells_`, at most `max_cells` cells. They are counted in `stats()` (`node.cpp:387`), so the bound exists and only the table lacks it. `reference_check.h` puts mutable global atomics on the reply path of production code, loaded per reply. It has no effect on a decision unless a test sets it.

## Scope 1: earlier findings

| Finding | Status | Evidence |
|---|---|---|
| B1, 2:2 lock | **Fixed** | Tie coin at `node_round.cpp:288` and `node_vote_rules.h:71`, one draw per full-sample round. V01 to V05 die, and K≥7 removes the K=3 case. No-coin sticks at the T7 seed in R4, the node doesn't |
| B2, deafness | **Fixed** | Late record, `node_poller.cpp:92-100`. P14, P15, P16 die in T16 and T52 |
| H1, FINAL-in with stored OUT | **Fixed** | `node_round.cpp:324`. V18 dies, though only in T27's random graphs: no scripted case names it |
| H2, peel quadratic | **Fixed** | Below |
| M1, T16 has no jump | **Fixed** | `T16_rtt_rise_after_connect_raises_the_estimate_through_late_replies` is new, and P14 dies in it. The older `T16_loss_and_rtt_jump` still has none. See `T7_two_latency` below |
| M2, K=3 and the floor | **Fixed** | `rules::MIN_K=7`, V19, V20 die |
| L1, deadline cleared | **Fixed** | `node_idle.cpp:79`, `node_recovery.cpp:433` |
| L2, row 2 without recompute | **Fixed** | `node_recovery.cpp:95` |
| L3, `bad_alloc` after partial mutation | Open | `node.cpp:135`, unchanged |
| L4, recompute is O(bodies) | Open | `node_sets.cpp:574`, not remeasured |
| L5, pointer tie on duplicate incarnations | Not rechecked | |
| L6, a header mismatch measures | Open | `node_poller.cpp:126` |

**H2 retimed,** one reply of 74892 cells, 2.1 MB, M=65536, 30000 bodies, `-O3 -DNDEBUG`, under load: 0.70 s before. Now **0.19 s** first with 62000 or 75000 foreign IDs, falling to 0.06 to 0.13 s on repeats, at 16388 fetches per reply, the per-donor limit. 0.18 s with 40000 IDs. 33 ms on the first reply that adds no ID and 6 ms after it, with the cached cells. So the worst seen sits within §12's 185 to 233 ms, and §12's "the fixed form hasn't been measured" can go. I didn't produce §12's shape of a reply that decodes nothing: at this cell count each of my differences still decoded up to the donor limit. A frame stating a `set_size` that index 0 contradicts costs under 0.1 ms and draws a malformed report.

`T7_two_latency_groups_settle_with_default_caps`' line, "without late replies ... the wait runs out": on P14 (no estimate from a late reply) it had not finished after about 13 minutes, against 2 s on the unmodified node, so I stopped it. That fits the line, since each stuck trial runs out its wait, but I have no failing output to show.

## Scope 2: new code against the contract

| Item | Result | How |
|---|---|---|
| `ref_delta` and the cell cache | Correct | Reading, abort-check suite, fuzz |
| Removed raw rebuild | Correct | Replies below the cached length read it; growth doubles from nothing, so raising a reply's length can't force an encoding each time |
| New schedule step | Correct | 6,000,000 `schedule_next` steps at extreme draws and indices, and 40,000 whole schedules, against the independent oracle: no difference (`$R/extra/x_sched`). The floating estimate only picks where an exact search starts, so it can't change a result |
| `ClaimIndex`, `flush_reference` | Correct | Reading; E01, E02 die; R8 |
| Closure rule | Correct | C01 to C04, C06 to C08 die. C05, written as a suspected bug, is equivalent: the loop stops at `!met` |
| Plurality floor | Correct | V10 to V15 die |
| Pacing hold | Correct by reading | R6 for its tests |
| K≥7 | Correct | V19, V20, K11 to K14 die |
| Coin | Correct | R4 |
| Hold outcomes, §7.3 | Correct | Reading against each row. T01, T02, T03, T05, T06, Z05 die |
| §6.11 trigger, exit, probe, spacing | Correct | U01 to U13, U16b to U19, U21, R04 die |
| §6.11 responder | Correct but for R1 | Reading; R3 for its tests |
| No assert, unchecked allocation or overflow from the wire | Holds | Below |
| Unbounded work from the wire | **R1** | Otherwise bounded per §12 |
| Unknown IDs and persistent caches | Holds | `sketch_.add` only on admission or activation (`node_sets.cpp:102,201`). `ref_delta` takes only Ref members. `claims_` is per peel |
| Peeler cells immutable | Holds | Residuals are copied by `append_residual` |
| One live `assert` | Unchanged | `peeler_engine.cpp:181`, on a path decode guarantees; not reached in the fuzz |

**Sanitized fuzz.** `$R/extra/x_fuzz`, library built with ASan, UBSan with no recovery, and the cache check aborting, M=4096, K of 7 to 9, 150,000 events a seed: valid and bit-flipped, truncated or padded polls in all three modes, replies, MATCH and abstentions, body outcomes in every status, admissions, removals, conflicts, variants, children, disconnects, cut requests, honest phases that freeze and mismatch phases that enter catch-up. **12 seeds, 1.8 million events: no sanitizer report, no assert, no cache mismatch, every seed finished.** Each reached 8 to 16 frozen batches and 345 to 688 catch-up rounds. The fuzz sends no repair frames.

## Scope 3: mutation results

117 mutants: 85 died, 32 survived. Lists are in `$R/mutants.py` and `$R/mutants2.py`, results in `$R/muts/results.tsv` and `$R/muts/results2.tsv`. Each ran its target cases and, if none failed, the rest of the fast suite. So "killed by" names only the first set that failed: a mutant dying in its target wasn't run on the others. The 5 heavy cases didn't run per mutant, except T11_100000 in the second list, and V01 on T7 static by hand. The 300-odd `// Mutation:` lines weren't all converted: these were chosen by risk, as asked.

| Survived | Meaning |
|---|---|
| P09, P10, U15, Z02, R01, R03, Z07, U20, U22, F05, P03 | Real gaps, tests ready (R3, R5) |
| P04 | Real, dies under the abort build (R5) |
| H03, H04, H05, H06, H07, H08 | Real, no test (R6) |
| Z01, Z06, R02 | Real, no test (R7) |
| C05 | Equivalent: the loop stops at `!met` |
| F03 | Equivalent: with `changed`, `y` affects only whether a repair starts, and the root differs anyway |
| F08 | Equivalent: a round opened since pacing was set, and the root differs after a freeze |
| P08 | Equivalent: §6.1 requires a cell, with index 0 holding `set_size`, and a finished peel then implies the size |
| A02 | Equivalent: a target's item already exists, so `fresh_item`'s argument isn't read |
| Y01 | Equivalent: unreachable, see R4 |
| E03, E04 | Equivalent on the node (R8) |
| Z08 | Redundant with the `return_step` reset. Z09 removes both (R4) |
| W01, U16 | A control, and my own no-op, replaced by U16b, which dies |

Highest-risk lines as asked: **tie coin** in R4. **T43:** U01, U02, U03, U16b, U17, U18, U19 die, and U20, U22, Z01 survive. **T32:** all three die. **T8:** A04 dies. **T11:** Y02, Y03 die, Y01 equivalent. **T17:** the worked case fails on nothing, and its other cases kill A03.

## Scope 4: weakened tests

**Nothing important passes only because it stopped checking,** with the exceptions above: T7 static (R2), T17's worked case and T19's body-after-freeze (R4). T17's `froze_first` branch is dead at these seeds. T43 and T32 lost nothing that matters. T11's wrong root is fine. T19's and `if_ab`'s shorter runs aren't what makes any of this weaker.

## Not reached

- `node_repair.cpp` and the repair frames in `wire.cpp`: neither read this time, nor sent by the fuzz. Acceptance's T47-series cases are the only evidence here.
- §12 byte accounting and the 128-byte bound: not checked.
- A sanitized run of the acceptance suite: only `session_tests.cpp`, for R2, and the fuzz above. T7 static under ASan stopped at the overflow, and was not rerun corrected.
- The `// Mutation:` lines not chosen above, and heavy cases per mutant.
- Timing of `collect_frozen_ids` in R1 at large `|O|`: my driver didn't reach a freeze at that size, so the rows have none. The cost only goes up.
- L4 and L5 weren't reproduced. An ID both in `O` and in `Ref` would break `ref_delta`'s invariance in a catch-up round. By reading, §7.1 and the frozen-conflict rule keep it out, and nothing tested it directly.
