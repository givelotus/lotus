# Math lane review

Independent review of `4335fa4953..09279f32c5` on `snowstorm/node` in `daemon/lotusd`,
covering eight commits under `src/snowstorm/`. Paths below are relative to
`daemon/lotusd/src/snowstorm/` at `09279f32c5` unless stated.

Scratch code and raw outputs are in
`/private/tmp/claude-501/-Users-shammah-repos-lotus/61cd8ffd-454d-4c5b-854d-57df1fc8f9b2/scratchpad/math-review/`
(`mine/`, `out/`). No source in the lotusd checkout was edited. Builds used a clean
`git archive` at low priority. The machine's load ran from about 50 to 80 throughout, so
every absolute time here is noisy and ratios are the useful part.

## Verdict

**No Blocker or High finding. No cell, field, schedule or wire behaviour changed, and no
mismatch with an independent implementation of the spec was found.** The math is right.
The problems are claims about cost and about test coverage, and one claim in a commit
message is false.

Fix before Node calls the budgeted extension on a peer range:

- M1: `work` under-reports schedule walks past the row, and the "walks at most once" claim
  is false. Contract v4 §12 now defines charging in terms of this number. Ranges reachable
  under v4 are over-charged rather than under-charged (measured), so the exposure depends
  on Node enforcing the range rules before calling the engine.
- M3: a probe cell above the prefix can stop the full prefix being cached at large M.

The peeled+3 bound, the occupancy estimator and the exact reference are all correct for
what they claim. The directed LLR is correct and dead under the current contract.

**Contract moved during this review.** I was asked to judge against v3 (`2380e4e4cb`). v4
(`52931ad887`, spec `bc37612471`) landed while I worked, and it changes three answers: §12
now states the 128-byte bound per record type, §6.8 now lends the residual cells to the
sizing policy, and §12 now specifies budgeted extension and its unit. Findings note both.

## Findings

Labels are severity, then evidence: confirmed by execution, confirmed by trace, or
suspected.

### Medium

**M1. "Walks a schedule at most once" is false past the row, and `work` does not report
those walks. Medium, confirmed by execution.**

`src/sketch.cpp:80-81` and the `9d19e98844` message claim a peer's sequence of ranges walks
a schedule at most once in total. That holds only inside the 32-entry row. `for_each_hit`
(`src/sketch.cpp:113-128`) restarts a walk from the row's end for each range past it
(L124-127), and nothing retains the position. The early exit at L115 only helps when a
range falls between the last hit and the next.

Reported `work` counts item visits and staged hits. It does not count cursor steps below
the range, hits that `stage_hit` finds already published, or binary searches.

| Shape | First walk | Each later one-cell extension | Reported work |
|---|---|---|---|
| N=8192, max 2^39-1, at max/2+k | 428,339 steps | 129,480 steps (15.8 per item) | 8,196 |
| N=262112, max 64m+4096 | 8.2M steps | 420,941 steps | 262,116 |

64 such extensions at N=8192 take 8,286,720 steps, 19 times the first walk (1103 ms).
At N=262112 they take 26.9M steps and 3.6 s. At m=8192 and the node's own index limit it
is trivial, at 1166 steps.

The author's test `repeated_high_index_ranges_do_not_repeat_walks`
(`test/v2_math_sketch_tests.cpp:226-245`) reads `work` only, and its ranges descend from the
top, where the early exit always applies. Removing the early exit entirely (mutant S9)
survives.

Why Medium: under v3 and v4 only prefixes and probe indices `2^j-1 <= set_size` can be
requested. Over exactly that reachable set (`mine/reach.cpp`, `out/reach.txt`), reported
work exceeds real cursor steps:

| Sequence | Reported | Cursor steps | Time |
|---|---|---|---|
| N=8192, 13 probes to 8191 | 251,466 | 132,504 | 7.2 ms |
| N=8192, prefix doubling to 74892 | 483,732 | 36,279 | 14.2 ms |
| N=262112, 17 probes to 131071 | 10,547,592 | 5,691,674 | 581 ms |

That is about 55-65 ns per reported unit under load. So the charge is sound if Node refuses
everything outside the v4 lists before reaching the engine. The engine API itself accepts
any range to `max_symbol_index` and gives no such guarantee. §12's unit, "one schedule hit",
is not what the code counts past the row.

Reproduce: `obj-arm64/cost_new repeat`, `obj-arm64/reach`, built by `mine/build_cost.sh`.

Fix: charge every cursor step and search to `work`, and correct the comment and message.
Test against a counted schedule rather than against `work`.

**M2. Fragmented ranges cost far more than one call. Medium for v1 ranges, Low under v3 and
v4, confirmed by execution.**

Bounded by `max_cells x N`, and memory is bounded by `max_cells`, so this is not unbounded.
It is also vastly better than the code it replaced. But "bounded by the items and the cells
it adds or moves" hides the constant (`out/fragment.txt`):

| Case | One call | One cell per extension |
|---|---|---|
| N=8192, 4096 cells | 6.66 ms | 107 ms ascending, 453 ms descending, 740 ms shuffled |
| N=262112, 65536 cells | 821 ms | 4.76 ms each, about 312 s in total |
| Store sequence, m=8192, 49184 cells descending | | 14.4 s, worst call 62 ms |

`StoreEngine::cache_range` (`src/setstore.cpp:209-219`) calls the plain unyielding path and
reserves exactly `needed` on each miss, so growth is O(cells) per miss. That is
pre-existing. v4 §12 requires a range a peer can reach to go through budgeted extension;
this is the entry point that must change.

**M3. A probe cell above the prefix can stop the full prefix being cached. Medium, confirmed
by execution at engine level, effect on Node suspected.**

With `max_cells=74892`, a set of at least 131,071 items makes probe index 131071 reachable.
Once cached, it counts against the limit. Then `begin_extension({0,74892})` returned
`capacity` at N=262112 (`out/reach.txt`, "refused [0,74892)"), and
`src/setstore.cpp:216` refuses the same case by trace. The cache has no eviction, so a
single probe poll holds this until the store resets. Node does not exist yet, so I do not
know whether it falls back to `encode` or draws an abstention. v4 §12 does not say that
probe cells live outside the `max_cells` cached prefix.

Fix: keep probe cells out of the prefix cache at that size, or reserve room for the probe
list. Decide this in Node's design.

**M4. The occupancy estimate is steerable by a forged pattern and reports it as a plain
`estimate`. Medium, confirmed by execution; it is a caller obligation, not an arithmetic
defect.**

`src/occupancy_estimate.cpp` has no goodness-of-fit check. Forged cells at m=65536 aimed at
d=100 returned 100, and aimed at d=10000 returned 10059. Low 8 cells empty and the next 56
full returned 10. Eight empties at the top of m=65536 returned 227,756. All are status
`estimate`, bounded only by `upper_bound`.

The commit's "forged patterns stay bounded" is accurate. But the bound is the caller's
`upper_bound` and nothing else. A policy using this to size a reply must cap it by
`reply_cell_room`, which v4 §6.8 does in the sent-length formula. An obligation for the
policy, recorded so nobody reads `estimate` as validated.

Under v3 the estimator could not be called through `FallbackInput` at all, as it held counts
and no per-index pattern. v4 (`include/snowstorm/v2/sizing.h:59-62`) lends the residual and
a workspace, which resolves that.

### Low

**L1. `work` and the budget doc understate publication. Low, confirmed by execution.**
The doc at `src/sketch_engine.h:52-58` says a call may exceed its budget by one step, which
is true: per call, `work <= budget + max(one item, publication)`. One item is `1+2H`, with H
the item's hits to the range end. I measured a maximum call of 88 units over 200,000 IDs at
2^39 (H sampled to 91 at 2^39, 62 at 16.8M). Publication reports `3*missing + suffix + cached`,
about 3S at most (98,304, or 1.5S, seen at S=65536; 65,570 over budget at N=262112). The real
moves are 5 columns times O(S log S), plus the O(S) dense refresh, and are not reported. Time
was 2.44 ms for alternating ranges at S=65536. `begin()` filling and add or remove during an
extension are unbudgeted, and small. v4 §12 says "one cell written or moved", so this is a
gap against the unit's wording.

N=262112, M=65536, by budget (`obj-arm64/cost_new publish`):

| Budget | Calls | Max overshoot |
|---|---|---|
| 1 | 262,113 | 65,569 |
| 4096 | 2,717 | 64,670 |
| 65536 | 172 | 36,096 |

Total work was 11,311,838 in each. The worst call was 24-35 ms, which I could not attribute
given the load.

**L2. "32 covers nearly every item" is false at large indices. Low, confirmed by execution.**
`src/sketch.cpp:75-78`. Share of items with more than 32 hits (mean, max):

| Range end | Mean | Max | Over 32 |
|---|---|---|---|
| 65,536 | 21.34 | 47 | 0.77% |
| 528,384 | 25.51 | 54 | 7.65% |
| 16,779,264 | 32.43 | 62 | 48.3% |
| 2^39 | 53.22 | 91 | 99.91% |

Correct at v4-reachable indices. False at "the index limits a node derives" for M large
enough. The row costs 128 B per item and helps little there.

**L3. Memory wording. Low, confirmed by trace and execution.** The +160 B, 1.3 MB and 42 MB
figures are right. Engine total is 216 B per item of capacity: 56 record, 128 row, 32 for
slots (1,769,696 B at m=8192; 56,617,440 B at m=262112). Under v3, "records are at most 128
bytes" could be read as per ID, and I would have raised this as Medium. v4 §12 settles it as
per record type and states 184 B and about 48 MB, which omits the slot table (32 B per item,
8.4 MB more). The capacity is bounded by `max_items`, with rows reserved at construction,
and it is counted.

**L4. The honest floor comment is wrong about errors. Low, confirmed by execution.**
`src/difference_floor.h:21-22` says an error "rules out honest input". An honest peel hitting
`max_claims` reports `Error::capacity`: d=40, max_claims=4 gave error capacity, item_count 4,
about 135 stuck cells, and no floor. The result is sound but loses a valid bound. The honest
test at `test/v2_math_floor_tests.cpp:56-61` uses `else if (floor)`, so honest errors are
skipped without a count.

**L5. The exact reference pins no §8.3 value. Low, confirmed by execution.** The reference
itself reproduces the spec's table when I drive it (see below). But no author test holds a
`T_r` value, so the wrong budget exponent (E6) survives. The commit's stated reason is that
the definition was expected to move. It has now settled, and the vectors should be added.
It also does not model the `Q=2^120` round-up, and could differ at atoms on the boundary.
`TailProductScore` is not the v3 score.

**L6. "Placement exactly on the budget boundary" is not exercised exactly. Low, confirmed by
execution.** `test/v2_math_exact_tests.cpp:105`. Mutant E2 (`>` to `>=`) survives because no
vector has cumulative probability equal to the budget.

**L7. Hardware selection is untested. Low, confirmed by execution.** Mutant F4 never selects
hardware kernels and survives. Nothing tests that PMULL or PCLMUL runs where available. The
loss is performance only.

**L8. Decoder guard `unknown_lookups_...` is near-vacuous for the peeler. Low, confirmed by
execution.** `test/v2_math_decoder_guard_tests.cpp:171-218`. It observes engine and store
state, so a private static ID cache in the peeler (G6) survives. It does catch insertion into
the engine (G5).

**L9. The no-allocation test is inactive in the default build. Low, confirmed by trace.**
`test/v2_math_sketch_tests.cpp:347` needs `SNOWSTORM_TEST_COUNT_HEAP`, which is off under the
default `USE_JEMALLOC=ON`. It passes with counting on in my non-jemalloc build. `edge_values`
at `test/v2_math_field_tests.cpp:32-37` omits 0; my harness included it, with no failure.

**L10. Directed LLR is dead code. Low, confirmed by trace.** Nothing calls it. §8.3 says
decisions use no float, `docs/V2-TEST-RETIREMENT.md:172-173` retires T13, and
`docs/plans/snowstorm-node/protocol-alignment.md:262` retires the functions it bounds. Remove
it with the v1 LLR, or say why it stays.

**L11. Benchmark claims need restating. Low, confirmed by execution.** See "Benchmarks".

**L13. Nothing in the author's suite exercises indices above 2^32 in the row. Low, confirmed by
execution.** `src/sketch.cpp` guards the row with `record.last <= max uint32`. Removing that guard (R5)
produces wrong cells at `cell 240782342158`, and the author's tests pass. The commit says tests cover
"past the row and every cached shape". The guard is correct. It matters only at very large
`max_symbol_index`, beyond what v4 can reach. Add an aimed range to the random test, along with a remove
sequence that reaches a stale cursor (S8).

**L12. Smaller points. Low.**
- `MAX_OCCUPANCY_CELLS` is 2^20 and the wire limit 74,892. 2^20 cells took 212 ms and 65,536
  took 12 ms. Trace and execution.
- §2 says squaring uses byte tables, while hardware kernels square with the carry-less
  instruction. No behaviour differs; the commit message says so, the spec does not. Trace.
- Suspected, untested, pre-existing: `target("aes")` on GCC aarch64 (old `gf64.cpp` L43) and
  `_mm_cvtsi128_si64` on i386. Lambda attribute placement was not tried under GCC.
- Suspected, for Node: v4 §12 keeps a staged extension for a later poll, and `begin_extension`
  refuses while one is active. Node must define what a poll with a different range does, or a
  peer can park an extension. Add and remove stay exact in that state (differential below).

## Attack results by area

### 1. Batched and budgeted extension against encode

`mine/spec.h` is my own implementation of the §3 schedule and cell definitions, using no
production code. `mine/diff_sketch.cpp` drives random sequences of add, remove, readmit,
growth, cancel and budgeted steps, and compares against `encode` and the spec after each.

| Run | Trials | Cells compared | Result |
|---|---|---|---|
| Plain, random ranges | 30,000 | 476,951,352 | no mismatch |
| ASan and UBSan, random ranges | 3,000 | 47,731,219 | no mismatch, no report |
| Plain, ranges aimed at real hits | 30,000 | 426,932,403 | no mismatch |
| ASan and UBSan, ranges aimed at real hits | 3,000 | 42,744,457 | no mismatch, no report |

The 30,000-trial run included 216,245 extensions, 8,501 cancels, 64,899 removes and 107,185
adds during extension, 176,407 growths, 666,527 capacity boundaries and 501,828 readmits.
Random ranges at high indices often hold no hit, so I added the aimed ranges.

Work and memory are bounded as stated in M1, M2 and L1.

### 2. PMULL and PCLMUL kernels

- Reduction is correct by trace. The polynomial is irreducible (`gcd(x^(2^32)-x,P)=1`,
  `x^(2^64)=x`). Execution: `mine/field_edge.cpp` ran 4,432,450 comparisons on each backend
  (465 edge values in all pairs including 0, plus 2M random), against my schoolbook multiply.
  Zero bad on arm64 (backend 1) and under Rosetta (backend 2). It also covers inverse, batch
  sizes, in-place, offsets and atomic zero refusal.
- Baseline builds (`-mcpu=generic`, `-march=x86-64`): disassembly has `pmull` and `pclmul` only
  in `hardware_kernels::*` and `mul_pmull`/`mul_pclmul`, with no VEX. No other unit has any.
- x86 detection reads CPUID.1:ECX `bit_PCLMUL`. Correct by reading. No alignment is required.
- x86 ran under Rosetta only, never native.

### 3. Per-item index arrays

Bounds, resizing, removal gaps, stale indices and readmission are correct by trace and by the
differential. Removal copies the last row, a readmitted row is rewritten, and indices past 32
bits fall back to walking. Capacity is bounded by M. See L3 for bytes. Mutants R1, R2, R3, R6,
R7 are killed; R4 is equivalent (falls back to search). R5 is a real test gap; see L13.

### 4. Exact reference

`test/v2_math_exact_reference.h` includes only Boost and the standard library, so it shares
nothing with production. Driven with §8.3's score (`mine/exact_v3.cpp`), it matches the spec:

| K | a | e(a) | e(K) | Spec value checked |
|---|---|---|---|---|
| 3 | 3 | 35 | | R=24, T=840 |
| 8 | 6 | 26 | 94 | first T_6=564, R root 42, item 44 |
| 16 | 11 | 25 | 188 | T_3 564/564, T_4 570/581 |
| 32 | 20 | 17 | 377 | T_3 572/585, T_4 635/649 |
| 64 | 39 | 16 | 754 | T_3 594/611 |

`mine/exact_v3_check.py` independently reproduces K=3, 8 and 16. See L5 and L6 for gaps.

### 5. Occupancy estimate

- Likelihood derived independently: telescoping the §3 rule gives `q_i=i/(i+2)`.
  `mine/sched_law.cpp` over 4M samples of the spec schedule: worst marginal |z|=1.90, worst of
  45 pairs |z|=2.16, to index 4096 only.
- Exhaustive: `mine/occ_check.py` compares 13,598 patterns in exact fractions, with prefix m=2
  to 13 and 4 sparse sets including 2^40-1. 0 bad, 9 exact ties all taking the lowest value, no
  non-unimodal shape.
- Extremes (`mine/occ_extreme.cpp`) are all finite, with no FE invalid or divide-by-zero, and
  200,000 fuzz runs had 0 bad. m=0 censored; index 0 empty reports empty; none empty censored
  `too_few_empty`, or 727,173 with gates off; one top index nonempty censored `above_upper`.
  2^20 cells at the domain top gave 381,061,510,625. Bisection takes at most 41 steps.
- Accuracy (`out/occ_accuracy.txt`, spec schedule, not production's iterator). Recorded entries
  reproduce within sampling error:

| m, d | Censored | Bias | RMSE | Commit said |
|---|---|---|---|---|
| 32, 16 | 90.8% | -0.329 | | 90%, -0.335 |
| 64, 32 | 21.4% | -0.043 | 0.138 | 20%, -0.044, 0.135 |
| 256, 128 | 0 | +0.010 | 0.097 | 0, +0.010, 0.095 |
| 1024, 1024 | 0 | +0.011 | 0.062 | 0, +0.011, 0.061 |
| 4096, 8192 | 8% | +0.010 | 0.056 (n=92) | 7%, -0.006, 0.050 |

Unrecorded entries the commit did not report:

| m, d | Censored | Bias | RMSE or n |
|---|---|---|---|
| 17, 2 | 13.7% | -0.050 | 0.322 |
| 17, 4 | 76.8% | -0.373 | |
| 17, 8 | 99.8% | -0.656 | n=4 |
| 24, 12 | 98.6% | -0.476 | |
| 32, 8 | 9.1% | -0.004 | 0.221 |
| 48, 24 | 56.8% | -0.152 | |
| 64, 16 | 0 | +0.019 | 0.188 |
| 64, 64 | 99.4% | -0.427 | n=12 |
| 128, 64 | 0 | +0.018 | 0.137 |
| 128, 128 | 89.2% | -0.210 | |
| 256, 256 | 25.9% | -0.031 | 0.085 |
| 512, 512 | 0.1% | +0.010 | 0.083 |
| 512, 1024 | 100% | | n=1 |
| 1024, 2048 | 98.3% | -0.193 | n=5 |
| 2048, 2048 | 0 | +0.002 | 0.042 |
| 2048, 4096 | 64.3% | -0.070 | 0.076 |
| 4096, 4096 | 0 | +0.007 | 0.029 |
| 16384, 8192 | 0 | -0.001 | 0.011 |
| 16384, 32768 | 0 | +0.001 | 0.020 |
| 16384, 65536 | 100% | | |

m<=16 is always censored, as stated. From d=2m to 8m it is mostly 100% censored. Survivors near
the gate are biased low by selection, consistently with the commit's note. Tiny surviving
samples (n=1 to 12) should not be read as rates.

The gate's boundary at 16 informative cells is not pinned: O7, counting index 0, survives.

### 6. Directed LLR

Python with 70 digits over 52,293 finite tuples (`mine/llr_check.py`): 0 containment failures.
The worst production error is 9.86e-12 at (0,1014,2,629,149), above the commit's sampled worst
of 7.05e-12, and far below the margin of 2^-30 (9.31e-10). Table worst of 5.082e-12 is
independently confirmed. Outward rounding holds by trace, including infinities. Population 1024
is in the table. The bound holds. It is dead under v3 and v4; see L10.

Mutants L4 and L6 survive since they differ only at exact equality on an interval the margin
keeps away from it. L5 survives because 1 ulp is far smaller than the margin, so containment
holds without it. These are close to equivalent, not meaningful gaps.

### 7. peeled+3

True for honest cells with hash-derived IDs. `mine/floor_search.cpp` tried to break it with spec
residuals, common items, sparse and prefix cells and two-stage delivery:

- 500,000 random trials, 194,375 honest failures: 0 violations, 0 errors, 0 stuck cells with fewer
  than 3 unpeeled items, 0 false peels.
- 60,000 with single-bit IDs: 0 violations.
- 60,000 with IDs in 1..64: 0 floor violations, but 11 false peels and 6 errors. First: false peel
  of `0xb` from `{8,d,10,13,14,26,2d,35,36,3a,3c}`.

No honest counterexample via stalls. Scope is stated correctly in the commit and in v4 §6.8, with
two precisions. "Correct peeler" also assumes no false decode, which needs at least 5 items in a
cell and is about 2^-64 per attempt for hash-derived IDs, and low-entropy IDs do reach it. And the
bound is on the difference from the reference at that run, as `item_count` counts only that run.
See L4 for the honest error case.

### 8. Simulator defect guards

The first mutant I tried, zeroing theta bit 61's image in `src/field_tables.h` (G1), survived. That
is not a gap: the daemon's table is a linear map whose kernel is `{0,1}`, and the mutation is
equivalent or nearly so there. The simulator's defect lies in its Gaussian elimination. So I ported
that solver (`snowstorm_fountain.h` L284-370) into the scratch `gf64.cpp`:

- G7, ported solver without the skip line: guard suite passes, so the port is faithful.
- G8, with `if (r == pivot_tr1_bit) continue;`: **killed** at
  `test/v2_math_decoder_guard_tests.cpp:47`, `solver_solves_every_solvable_quadratic`.
- G2, c=0 classifier requiring `s5==s1^2*s3`: **killed** at line 85.

Both guards work.

## Mutation results

Run against the author's suite in scratch copies (`mine/mutate.py`, `out/mutation.txt`). Each commit
has at least one killed mutant.

| Commit | Killed | Survived |
|---|---|---|
| `9d19e98844` sketch | S1-S7, S10, S11 | S8 (cursor not clamped, killed by my differential at trial 74), S9 (cost only; M1) |
| `01dcf0d7f3` field | F1, F2, F3, F5, F6 | F4 (performance only; L7) |
| `4ad1b20c7c` rows | R1, R2, R3, R6, R7 | R4 (equivalent), R5 (wrong cells above 2^32, killed by my aimed differential at trial 8; L13) |
| `05b54da2f7` exact | E1, E3, E4, E5 | E2 (L6), E6 (L5) |
| `a31fc6d1fa` occupancy | O1-O6 | O7 (gate boundary) |
| `6456c354ce` LLR | L1, L2, L3 | L4, L5, L6 (near-equivalent) |
| `aa117d2549` floor | P1-P4 | none |
| `09279f32c5` guards | G1b, G2, G3, G4, G5, G8 | G1 (equivalent), G6 (L8); G7 is the control |

Two survivors break results and the author's suite should have caught them. S8 is a stale cursor after
a remove, which gives wrong cells (`count 0 vs 1`). R5 truncates indices above 2^32 into the row. My
differential kills both. The code under test is correct in both places; the mutants only show that the
author's tests would not notice a regression there.

## Canonical behaviour

`git diff` over the range: 25 files, all under `src/snowstorm`. `include/` and `messages.cpp` are
untouched, `schedule.cpp` additions only, and `cell.cpp` only routes `item_powers` through
`odd_powers`.

T1-T6 by diagnostic relink: pass=22, fail=0 (`out/t1_t6.txt`), with Node symbols unresolved.
**Not acceptance evidence.** Author's `snowstorm-math-tests`: 44 cases pass in 19 s, and the commit
figures reproduce (15,056 failed peels; 130,490,123 multisets, 6 uncertain, 31,699 checked; table
error 5.08e-12; bound 1.046e-10; worst 7.05e-12). x86 under Rosetta: field, guard and sketch suites
pass, backend 2. The LLR, occupancy, floor and exact suites also pass there with the same figures as
arm64 (`out/x86_llr.txt`).

## Benchmarks

**Sketch.** Fair, and conservative. The commit's "replaced" code is a reimplementation in the
benchmark (`bench/math_bench.cpp:53-73`). It matches the old `insert_symbol` in the part dominating
cost, testing each item against each index, but shifts one vector of cells rather than 5 columns. The
real old code is slower than the model:

| Doubling to 4096 | Commit's replaced model | Real old | New |
|---|---|---|---|
| N=1000 | 1833 ms | 4702 ms | 0.94 ms |
| N=8192 | 17,009 ms | 27,991 ms | 7.74 ms |

About 5000x and 3600x under this load, single run. The commit's 2728x and 2951x stand as lower
bounds.

**Removes.** The 13-16x overstates the gain. `bench_updates` (`bench/math_bench.cpp:235-242`) removes
right after adding the same IDs, so cache lines are hot. `replaced_update` also omits get and put, which
slightly favours the old code. My colder runs (`out/new_cold.txt`, `out/old_cold.txt`):

| N, 4096 cells cached | Old cold | New cold | Ratio | Old random order | New random order | Ratio |
|---|---|---|---|---|---|---|
| 8192 | 4651.5 ns | 360.4 ns | 12.9x | 1257.4 ns | 153.9 ns | 8.2x |
| 65,536 | 7844.0 ns | 901.2 ns | 8.7x | 1668.9 ns | 368.0 ns | 4.5x |
| 262,112 | 6610.5 ns | 502.0 ns | 13.2x | 3147.8 ns | 344.2 ns | 9.1x |

Cold means batches of 64 after a 512 MB sweep. Random order means no sweep, in shuffled order. So the
gain is real, about 5-13x rather than 13-16x. The absolute 53-66 ns does not hold for a remove that is
not right after its add: expect about 150-900 ns. Single runs under load, so read the ratios loosely.

**Occupancy.** The 643x and 3748x compare bisection with a full scan of the same likelihood. True, and
not informative. I measured 583x and 7719x under load (`out/author_occ.txt`). Run alone, the bench finds
1002 and 8309 as recorded. In a full bench run it finds 1052 and 8288, because `rng_state` is global
(`bench/math_bench.cpp:25`), so the recorded values depend on which benches ran first. The accuracy table
is close to the recorded one: m=4096, d=8192 gave 6.5%, +0.003, 0.051 (n=187).

**Budgeted steps.** The claim of parity holds at N=1000 (0.97 ms budgeted, 0.96 ms one call). At N=8192 I
got 7.99 and 6.50 ms under load (`out/author_bench.txt`), so about parity, within this noise.

**Field.** "Called versus inlined" is fair. Part of the x^3 and x^5 gain is table squaring replaced with
carry-less squaring, which the commit does state.

## Not checked

- Native x86-64. All x86 evidence is Rosetta.
- GCC and Linux builds. Everything here was Apple Clang on arm64 and x86-64 translation.
- The default jemalloc configuration of the no-allocation test.
- Any Node integration, as there is no Node yet: M3, the range refusal behind M1, and the v4 charging
  rule are obligations I could read but not run.
- `sched_law` beyond index 4096. Higher indices rest on the derivation and the differential.
- Worst-case rotation count in `merge_runs` by proof; I measured it rather than deriving it.
- Whether the v4 spec text in other sections affects this lane. I read §§2-4, 6.1, 6.8, 8.3 and 12.
