# Snowstorm simulator porting ledger

Scope: simulator arithmetic, decoder, calibration and sizing work that could be
ported to `daemon/lotusd/src/snowstorm/`. Reviewed on 2026-11-01. Nothing here
changes the daemon.

Paths used below:

- **Evidence**: `/Users/shammah/.gemini/antigravity/brain/81ca0285-02fd-4894-a877-b02ecdece37f/scratch/.scratch/tps_scaling_20261031/ribbit_repair_20261031/`.
  `H` is its `snowstorm_fountain.h` (sha256 `86a0c9a2…`), `C` its
  `snowstorm_rateless_stream.cpp` (`59341403…`). Not modified: both hashes, the
  binary hash (`89d92ab6…`) and the table hash were rechecked after all runs.
- **Scratch**: `/private/tmp/claude-501/-Users-shammah-repos-lotus/61cd8ffd-454d-4c5b-854d-57df1fc8f9b2/scratchpad/sim-review/`.
  Every "ran" number comes from there (`out/`, `runs/`, `review.cpp`, `bench.cpp`,
  `calib.cpp`, `pyref.py`, `mletrue.py`, `calref.py`, `llrgap.py`, `deltas.py`).
- **Daemon**: `daemon/lotusd/src/snowstorm/` in this checkout.

## Bottom line

The simulator's decoder is defective, so its decode rates, its frozen table and
every sizing result built on them describe a weaker decoder than the daemon's. The
report's main sizing number does not survive the correction: the 16-cell floor goes
from -13.1% to +5.3% ongoing bytes at 100 TPS.

Most arithmetic is already in the daemon and is as fast or faster. The one large
gain worth porting is batched sketch extension, at about 2000x. Field, schedule, ID
and cell bytes match within the simulator's index range, but the protocol around
them does not, so simulator sizing and exclusion formats cannot be ported directly.

## Ledger

Benefit figures are from `bench.cpp` on arm64 under load from other jobs (best of
3 to 5 repetitions) unless marked otherwise. Use them as ratios.

| # | Candidate | Source | Intended semantics | Independent reference | Compatibility | Measured benefit (origin) | Rec. | Check required |
|---|---|---|---|---|---|---|---|---|
| 1 | Inline PMULL/PCLMUL multiply | `H` L196 | GF(2^64) mod x^64+x^4+x^3+x+1 | `pyref.py`, daemon `mul`, `mul_portable`; soft branch too (4M: 0 mismatches) | Same field | 1.27 vs 1.98 ns/op dispatched; portable 19.9 (ran) | **Adapt**: keep runtime detection; inline only inside batch kernels selected after dispatch | Vectors on every backend. x86 PCLMUL was not run here |
| 2 | Sim quadratic solver / `GF64Tables` | `H` L284, L356 | Solve u^2+u=D for trace-0 D | Python oracle, daemon `solve` | Defective; rejects about half of solvable D | Daemon 5.1 ns vs sim 17.2 (ran) | **Reject** | None. Keep the daemon solver |
| 3 | Sim pure-cell classifier | `H` L881-L901 | Identify singletons and pairs | Algebra; 200k pair test | Defective; c=0 pairs never classified | Daemon decodes 100%; sim 50% at c=±2, 0% at c=0 (ran) | **Reject** | None |
| 4 | Precomputed item powers | `H` `RatelessItemSeq` | Hold x, x^3, x^5 per item | Vectors | Same values | Daemon `ItemPowers` already does this | **Already present** | None |
| 5 | Double-seeded isqrt for schedule | `H` L413, L440 | Least next index, exact | Daemon `schedule_next` | Same results: 8,497,408 boundary and random cases to 2^39, 0 mismatches, 0 correction steps | **Negative**: sim 53 ns/hit vs daemon 41 at 74,894 (ran) | **Reject** | None. Exactness holds; there is no speed gain to take |
| 6 | Persistent per-ID schedule cache | `H` L501-L535 | Memoize index lists | `cache` mode | Unbounded; pollutable by remote input (finding B) | Not applicable to unknown IDs | **Reject** | Any lookup of an unknown ID must not insert |
| 7 | Batched sketch prefix extension | `H` L628 `ensure_prefix` | Extend prefix walking each item once | Daemon `encode` over the same range | Internal only; cells must stay identical | N=8192 to 4096 cells: 10.5 ms vs daemon `cache_range` 19,964 ms; N=1000: 0.92 vs 1,929 ms (ran). Daemon `encode` is 13.6 ms and 0.74 ms, so `cache_range` alone is the slow path | **Adopt the method**, rewrite to daemon bounds | Cell equality with `encode` for arbitrary and non-contiguous ranges; no allocation in the `noexcept` path; `insert_symbol` also shifts O(symbols). Fix before Node calls it on a peer-influenced range |
| 8 | Aligned cell storage | sim AoS `H` `GF64Cell` | Cache-friendly residual math | Timing | Internal | Daemon SoA 0.71 vs sim AoS 1.02 ns/cell subtract (ran) | **Reject AoS**; daemon already SoA and 64-byte aligned | None |
| 9 | Dense incremental sketch update | `H` L580-L620 | Update a cached prefix on add/remove | Timing, `encode` equality | Internal; relies on a cached sequence and a dense prefix | 15-19 vs 962-974 ns/op at 4096 symbols (ran). Sim figure excludes first-use schedule walk | **Adapt**: per-admitted-item index arrays, bounded by `max_items`, direct index when the cached range is contiguous | Cell equality after random add/remove; memory charged in `stats()`; never populated from decoded or remote IDs |
| 10 | Worklist peeling, batched inversion | `H` L952, L1205 | Peel to fixpoint | `out/curves.txt`, daemon peeler | Daemon already has both, plus validation | Corrected sim vs daemon, d=64: 61.5/51.2 us; d=512: 702/860; d=4096: 8.4/12.3 ms; d=16384: 41.6/90.4 ms. Batch inverse 13.2 vs 293 ns/element (ran) | **Reject port**; do not trade away validation. Profile the daemon above d=4096 separately | Any later speedup keeps the audit and raw-cell checks |
| 11 | Immutable snapshots, reusable residuals | `C` L2218, L2583 | Reuse a residual across rescue | 20,000 adversarial daemon sessions | Sim mutates the retained `inv_residual`; daemon `raw_` is immutable | 0 raw or residual invariant violations in daemon (ran) | **Reject sim form**; daemon design stands | Keep the invariant test |
| 12 | Frozen S/F/InverseHalfCDF table | `H` L1494-L1860 | Quantile map from d to cells | Regenerated: `gen_orig` reproduces the shipped hash `02d4fa64…`, proving it was built on the defective decoder | Calibrated to wrong decoder; loaded from CWD with no integrity check beyond magic and G | See finding D | **Reject the table and loader. Adapt the method**: generate from the daemon peeler, pick the quantile deliberately, embed with a hash test | Decode rate at each table point via the daemon peeler; generator checked in with reproduce steps |
| 13 | Cached T_r calibration | `H` L3075-L3510 | Exact or upward run-score thresholds | `calref.py` exact atoms | Different model: K=32 binomial vs daemon K=8 hypergeometric LLR | K=8 all r, K=16 r<=26, K=32 r<=7: P/budget max 0.9996; DP branch is not upward at K>=64 (finding E) | **Reject thresholds**. **Adopt** exact-fraction enumeration as a test-only slow reference | Slow reference at boundaries. Numerical calibration remains no asynchronous security proof |
| 14 | Conservative score calculations | Daemon `voting.cpp` (sim has no equivalent model) | Exact log2 ratio with directed safety | `calref.py`, `llrgap.py` | Local decision, not consensus | Max error 2.23e-12 log2; 0 threshold-side disagreements (ran) | **Adapt**: add the reference test; no directed margin exists today | Run on x86, where `long double` differs: arm64 here has 53-bit `long double`. Include the exact-boundary case in finding E |
| 15 | Fast occupancy MLE | `C` L973 | Maximize occupancy likelihood by binary search | `mletrue.py` exact likelihood, exhaustive scan | Local policy only; daemon has no estimator and its indices reach 2^39, so the `precomp_lp0` table cannot be copied | 2.9 ms vs 359 ms at m=16384; 335 us vs 6.3 ms at m=2048 (ran). Fast is right where slow is wrong (finding C) | **Adapt**, local only, after finding D is settled | Integer-only arithmetic or stated float tolerance; lower-of-tie rule; m gate; saturation returns censored; validated counts; never drives a wire or vote decision |
| 16 | Partial-peel and residual-occupancy bounds | `C` L6217-L6250, `H` L1910 | Bound the remaining difference | 20,046 failed honest peels | Daemon has `max(stuck+1, abs(c0))` per spec | peeled+3 <= d held in all 20,046 (ran) | **Adapt narrowly**: peeled+3 as an honest lower bound on d only | Never use as a lower bound on cells, or against unverified cells. See finding F |
| 17 | 16-cell fallback floor | `C` L5833, L6217 | Larger response after a failed poll | Reruns with corrected decoder | Daemon requester chooses ranges and the spec fixes `n=max(stuck+1,abs(c0))`, so this needs a spec amendment. No wire change | Evidence -13.1% does not hold; corrected +5.3% at 100 TPS, +2.6% at 7 TPS (ran) | **Reject now**; re-evaluate only on a daemon-level model | Daemon-level measurement. Do not cite simulator percentages |
| 18 | 64-cell fallback floor | same | Same | Same | Same | Corrected: 100% initial decode, +39.9% bytes (ran) | **Reject now**; a reliability option to revisit with item 17 | Same |
| 19 | Four-cell minimum poll | `C` L7700-L7790 | Larger first poll | Same | Spec requires first request `[0,1)` | Corrected: +34.8% at 100 TPS, +20.7% at 7 TPS, consistent across seeds (ran) | **Reject** | None |
| 20 | Compact exclusion encodings | `H` L2294-L2590 | Bitmap/rank16/Elias-Fano exclusions | 1311 round-trip shapes under sanitizers | Daemon wire uses a raw ascending list; adopting is a wire change | Not measured on the daemon. Report's `sub_c6` values are simulator-only | **Superseded by the contract:** contract v2 and later define `raw`, `bitmap` and `rank` encodings with canonical forms (§6.1, §6.2). The simulator codec and its Elias-Fano mode are not ported; its 1,311 shapes are reused as test inputs only (corrected 2026-11-01; this row first said to reject them) | Would need canonical-form enforcement: non-minimal RAW is accepted today (802 vs 126 bytes) |
| 21 | REPLY_MATCH candidate proof | `C` L5743-L5974, L8286 | Bind a match to a candidate set | Read | Daemon has no such field. In the sim, zero proofs above 8192 slots | None | **Reject** | None |

## Convention comparison

**Same (ran; 17,290 records, sim = daemon = Python, 0 mismatches):** field and
reduction, multiply, square, powers, inverse, trace, the schedule for 2,022 items up
to index 74,894, SipHash short IDs (200 cases plus a known-answer test), cell values
and the 28-byte little-endian serialization.

**Not the same; never treat as equivalent:**

| Topic | Simulator | Daemon |
|---|---|---|
| Decoder | Defective solver and classifier | Correct; `out/curves.txt` matches the patched simulator |
| Index range | Capped; sentinel 74,895 reads as "contained" (`contains_at(unknown,74895)` true 2000/2000) | `max_symbol_index` up to 2^39-1 with typed exhaustion |
| Message flow | POLL carries cells; REPLY_MATCH/DIFF/CELLS; probe indices 2^k-1 | REQ(ranges) to SYMBOLS(cells, root vote, exclusions); first range `[0,1)` |
| Who sizes the reply | Responder | Requester |
| Exclusions | Five-mode encoding, compact-size headers | Raw ascending list |
| Match proof | 16-byte field, zero above 8192 | None |
| Voting | K=32, binomial T_r, R_item=253, R_root=244 | K=8, hypergeometric LLR, Broot=35, Btx=12 |

## Verified findings: what I ran

### A. Decoder

Two defects, confirmed by Python and by the daemon:

1. `H` L319 `if (r == pivot_tr1_bit) continue;` skips a basis row, leaving rank 62.
   `gf64_solve_u2_plus_u` then rejects about half of solvable inputs: 49 of about 107
   sim/daemon mismatches were solvable, and Python agrees with the daemon on them.
2. `H` L900-L901: the c=0 branch tests `s5 == s1^2*s3`, which is true only when
   x^2*y^2*(x+y)=0, so opposite-sign pairs are never classified.

Both are in all three copies: the repair directory, its parent and
`preserved_baseline`. The corrected build needed only those two edits (`diff
h/fountain_orig.h h/fountain_fixed.h`). The simulator's own regressions pass on both
builds, so they do not detect this.

Decode rate, 400 trials, sim / corrected / daemon:

| d | n | Sim | Corrected | Daemon |
|---|---|---|---|---|
| 2 | 1 | .22 | 1.00 | 1.00 |
| 8 | 8 | .17 | .85 | .85 |
| 16 | 16 | .10 | .87 | .87 |
| 32 | 32 | .07 | .97 | .97 |
| 128 | 128 | .02 | 1.00 | 1.00 |
| 512 | 512 | .01 | 1.00 | 1.00 |

Corrected and daemon rates were equal at every listed point. Report section 1.2's
"a 1-cell sketch cannot peel d>=2" is false for the daemon, which decodes d=2 from
one cell every time.

### B. Hostile input (questions a, b, c)

**Immutable cells and contradictions.** Daemon: a zero cell at a scheduled index
gives `run.error=10` (`inconsistent_symbols`), raw unchanged, no toggle, and rerun
returns the error with 0 items. 20,000 random adversarial sessions: 13,710 ok, 6,290
terminal errors, 0 invariant violations. Simulator: reports `contradiction=1,
peeled=1`, validates nothing against the original cells, and its retained
`inv_residual` is mutated by `apply_net_ref_delta` (`C` L2218).

**Unknown lookups inserting into schedule caches.** The report's `contains_at` fix
holds (1000 unknown IDs, 0 inserted). The same bug remains elsewhere: 1000 forged
one-cell replies add 1000 entries through `get_seq` in `apply_claim`.

| Remote-reachable instance | Location |
|---|---|
| `peel_working_copy_oneshot` claim | `H` L1011 (inserts before the schedule check) |
| `peel_working_copy_with_pred` claim | `H` L1264 |
| Reference delta | `C` L2232 |
| Byzantine paths | `C` L5601, L5607 |

Also read: `C` L6836 needs review. Local-set uses at `H` L584-L859 and `C` L510, L534
take admitted IDs. The parent and `preserved_baseline` copies still have the
`contains_at` insert at L521. The table clears only at a new height (`C` L441).
Daemon: no persistent schedule cache; 1000 forged sessions are harmless.

**Remote input on the simulator (sanitizers):**

| Input | Result |
|---|---|
| `set_size=2^30` | `2*max(r,set_size)+64` overflows; release aborts with `[FATAL]` |
| Count at INT32_MAX | `add_item` overflows |
| Count INT32_MIN | `abs` undefined (`H` L1935) |
| L=INT32_MAX | `eval_ll(U+1)` overflows (`H` L1987); release returns 2147483647 |
| Unvalidated index | `prefix.resize(max_idx+1)` allocates 6.4 GB at 2e8; unguarded on the REPLY_CELLS path |
| Unsorted indices | Accepted |
| Peer `set_size` | Drives a reply up to 74,894 cells (about 2.1 MB) for a 1-cell poll |

From reading, the daemon guards these in parse, `valid_cell_count`, `check_ranges`
and the session budget. `MAX_UNIVERSE_SLOTS` and bitset arrays are simulator
structures and must not become limits: an ID outside the universe is dropped
(`find_tx`), which a node cannot do.

**Exclusions.** 1311 shapes up to |R|=200k: wire size equals the formula and round
trips hold, with no sanitizer errors in fuzzing. Two defects: the charged length
depends on the flag at |E|>=65536 (524,294 vs 409,606 bytes), and decoders accept
non-minimal RAW.

### C. Occupancy MLE (question d)

**The objective is the true occupancy likelihood, not an approximation.** I expected
correlation between cells and found none: P(next>j|i) telescopes as the product of
k/(k+2), so per-item inclusions are independent Bernoulli(2/(i+2)) under ideal draws.
Exact check by inclusion-exclusion in 160-digit arithmetic, m=2..10, U=64 (48 at
m=10), 1,022 patterns: pattern probabilities sum to 1, true MLE equals composite MLE
in all 1,022, and both are unimodal in Delta throughout. This is equivalence for occupancy
only; it ignores counts and sums, which also carry information.

**Boundaries.** All cells non-empty puts the maximum at U, which the code reports as
censored. **Ties are real:** m=9, non-empty {2,3,4,8}: L(1)=L(2) exactly in `Fraction`
arithmetic. Fast returns 2; slow and an ascending scan return 1. Choose one rule.

**The agreement target is the exhaustive scan, not the old grid.** 207,180 small
cases: slow differs from fast 72 times, fast from a strict-ascending scan 68 times;
all 10 printed fast differences are this tie. On 2,981 honest large sketches, fast
matches a local scan every time and slow differs on 32, always with lower likelihood:
up to 0.66 nats and 88 in the estimate (d=1019: slow 1083, fast 1171). `C` L970's
"identical ... return values" is false. The slow version's coarse branch loses a
maximizer that sits on the grid.

**No precise estimate from tiny sketches.** 4000 trials:

| m | true d | Censored | Median of uncensored |
|---|---|---|---|
| 2 | 2 | 88% | 1 |
| 8 | 8 | 69% | 5 |
| 16 | 16 | 50% | 14 |
| 16 | 32 | 94% | 14 |
| 32 | 32 | 27% | 29 |
| 64 | 64 | 8% | 63 |

Uncensored values are biased low near saturation, and relative RMSE is at least 0.19
even at m=64. The fallback site gates m>=4, but receive sites `C` L6821, L6888 do not;
m>=4 is not enough. Require enough empty cells, and treat counts as unverified.

### D. Sizing (question g)

**Reproducibility.** Rebuilding from source reproduces the logged bytes exactly at
trial 1 (Arm A 6,901,594; FB16 6,194,264). Evidence CSV means match the report.

**Configs behind the report's numbers.** All arms: `--multi-epoch --block-interval-ms
30000 --post-block-obs-ms 15000 --nodes 500 --degree 128 --k 32 --fanout 8
--exp-zero-self-block-delay --exp-div-pct 3 --exp-dc-nic-mbps 1000
--exp-deadline-abstention --exp-excl-encoding --exp-fix-cum-round-cap --exp-parked-snap
--exp-parked-wait-ms -3 --heights 1 --trials 3 --seed 0x20261025 --tps-scaling-run
--exp-open-u-admission --exp-enlarged-excl-fix --cont-rate {7,100}`, with threads 1 at
100 TPS and 2 at 7 TPS, plus `--exp-fb-floor-cells N` and/or `--exp-poll-min-cells 4`.
Seeds 0x20261025, 0x20355268, 0x204494ab. Metric: `ongoing_pre_recon` over 30 s.

Reruns use threads 1 throughout. Change from each table's own Arm A, 3 seeds; per-seed
changes in brackets:

| Arm, 100 TPS | Evidence (defective decoder, shipped table) | V1 (corrected decoder, shipped table) | V2 (corrected decoder, regenerated table) |
|---|---|---|---|
| Arm A KB/s | 229.73 | **168.12** | 268.53 |
| FB16 | -13.1% [-10.2, -7.7, -20.0] | **+5.3%** [+6.2, +2.7, +6.9] | -20.6% [-29.0, -18.9, -10.8] |
| FB64 | +4.6% [+1.6, +23.7, -7.9] | +39.9% [+44.7, +34.1, +41.0] | -13.2% [-30.8, +4.5, -5.5] |
| PM4 | +7.5% [-0.6, +29.1, -2.4] | +34.8% [+32.8, +34.4, +37.0] | -9.5% [-29.3, +11.5, -1.7] |
| FB16+PM4 | +1.3% [-1.8, +11.8, -4.2] | not run | not run |
| FB64+PM4 | +10.6% [+8.1, +18.7, +6.3] | not run | not run |

| Arm, 7 TPS | Evidence | V1 | V2 |
|---|---|---|---|
| Arm A KB/s | 63.67 | 64.71 | 64.40 |
| FB16 | +4.6% [+3.1, +2.2, +8.3] | +2.6% [+9.1, -1.7, +0.5] | +4.6% [+7.7, +3.3, +2.7] |
| PM4 | +23.4% [+24.7, +21.1, +24.6] | +20.7% [+21.6, +18.3, +22.4] | +21.3% [+20.9, +24.0, +19.0] |
| FB16+PM4 | +32.2% [+36.7, +31.7, +28.2] | not run | not run |
| FB64 | +15.6% (one seed, screen only) | not run | not run |

| 100 TPS detail | Evidence A | V1 A | V1 FB16 | V1 FB64 | V1 PM4 |
|---|---|---|---|---|---|
| Initial fallback decode | 64.5% | 85.2% | 88.8% | 100.0% | 89.3% |
| Inclusion latency, ms | 4892 | 3166 | 3251 | 3108 | 3317 |
| Bytes per committed tx | 2155 | 1450 | 1497 | 2010 | 1953 |

What this establishes:

- **Fixing the decoder alone** cuts Arm A at 100 TPS by 27% and inclusion latency by
  35%, more than any policy flag in the report.
- **The 16-cell saving is a decoder artifact.** With the shipped table it becomes a
  small cost on all three seeds. V2's saving comes from undersizing: its median table
  leaves Arm A at 37.2% initial decode and FB16 at 58.8%.
- **The confirmed claims are the 7 TPS ones.** FB16 modestly up, PM4 and combinations
  up by a similar amount under every decoder. "64 cells improves decoding at more
  bandwidth" holds under V1 and is far more expensive than the report's +4.6%.
- **"Four-cell polls regress" needs care in the evidence data.** At 100 TPS they
  commit the most (3508.7 vs 3204.3) and cut bytes per commit 2.0% against Arm A. FB64
  is -1.6%. Only 7 TPS was a clear regression there. Three seeds at 100 TPS also show
  sign changes for FB64, PM4 and FB16+PM4.
- **None of this is daemon performance.** These are simulator protocols with a
  responder-sized reply. They rank policies within one simulator only.

**Table against the daemon.** Minimal prefix for the daemon peeler (`out/quant.txt`):

| d | q50 | q99 | Shipped S(d) | Regenerated S(d) |
|---|---|---|---|---|
| 8 | 7 | 12 | 11 | 7 |
| 16 | 13 | 20 | 21 | 13 |
| 32 | 26 | 35 | 40 | 25 |
| 64 | 49 | 61 | 77 | 49 |
| 128 | 96 | 112 | 149 | 96 |
| 256 | 188 | 209 | 289 | 188 |
| 512 | 371 | 396 | 569 | 370 |
| 1024 | 733 | 784 | 1125 | 734 |
| 4096 | 2907 | 3002 | 4452 | 2903 |

The regenerated table is correct as a median: daemon decode at S(d) is 0.49 to 0.72.
The shipped table works only by accident, as a near-q99 at small d and 43-48% above
q99 from d=512. Choosing a median as a target produces the V2 failures, so a port
should choose the quantile on purpose.

### E. Calibration (question e)

**Simulator T_r, against exact fractions:**

| K | Checked | (r,kind) cases | Max P_accept/budget |
|---|---|---|---|
| 8 | All r <= 44 | 84 | 0.9974 |
| 16 | r <= 26 | 48 | 0.9993 |
| 32 | r <= 7 | 10 | 0.9996 |

No case exceeds budget and no case splits on float summation order. In the DP region
it accepts 1 to 9 fewer atoms than the exact prefix, so it is conservative there. Not
independently checked: K=16 r>26 and K=32 r>7, up to R=253, because atom counts are
too large. Those rely on the DP.

**"Strict upward" DP rounding fails above K=32.** `step_prob` versus exact, in
machine epsilons: K=8 +57.2, K=16 +61.5, K=32 +46.8 (minimums, all upward), but K=64
-205.9, K=128 -408, K=256 -845, K=512 -2162, K=1024 -1590. K=2048 is numerically
meaningless. Do not reuse this DP above K=32.

**Daemon LLR, against exact:** 1,856 finite outcomes, D from 8 to 1e6: maximum error
2.23e-12 in log2, at D=1024. It uses nearest rounding with no directed margin. Of
30,502,184 positive multisets compared exactly at threshold 35, the float and exact
sides never disagree. A further screen of 137,047,870 found 2 within 1e-6: one exact
hit (D=25, M0=15, M1=16: L(8)=1 exactly, 35 times) and one at 2.66e-7, far above the
error. Exact boundaries are therefore reachable, so keep a slow reference test there.
Only arm64 was run. This is numerical evidence about a test statistic, not a security
argument; the spec already says T=25 is not an agreement proof.

### F. Failed peels as bounds (question g)

Honest cells, daemon peeler, 20,046 failed peels: peeled <= d-3 always, because a
stuck non-empty cell holds at least three items. So d >= peeled+3 is valid for honest
cells under a correct decoder.

These are not bounds:

- **`InverseHalfCDF(m)` as a lower bound after a failed peel.** With a correctly
  calibrated table, true d lies below it in up to 3.1% of failures (uniform d). With
  the shipped table the rate is at most 0.1%, only because the table is miscalibrated.
- **`S(peeled+2)` as a cell lower bound.** S is a median; at the regenerated S(d),
  about half of honest decodes succeed with that many cells or fewer. The reported
  "+3 if non_empty_after>=6" branch does not exist in the source.
- **Anything derived from forged cells.** `peeled_count`, `first_attempt_decoded` and
  `abs(sym0)` are attacker-controlled until validated.

## Verified findings: what I only read

**Ground truth in decisions (question f).** With `--exp-enlarged-excl-fix`, no
`obs_true_*` read reaches a decision. Reads at `C` L6682, L6934, L6983-L6991 are
guarded to the unfixed path above 8192 slots. L6744 and L7073-L7085 are metrics.
Cross-node writes `expected_reply_deliver_ms` and `resp_behind_epoch` feed only
`u_late` and `u_beh`, which go to statistics (`C` L7647, L8400), and `modal_W` at
L7850 is diagnostic. Remaining simulator shortcuts in decisions:

- REPLY_MATCH sets `W_j_bits` from the captured candidates only at 8192 slots or fewer (`C` L6520-L6530), so larger universes leave it unset.
- Reconstruction above 8192 uses live `known_bits|pending_bits` (`C` L6940), while the
  8192 path uses captured `Ref_sids` (`C` L6955). The two paths are not the same rule.
- `find_tx` is a global oracle that drops unknown IDs.

**Shortcut equivalence.** The commitment is not built at every size: the responder
sends `CandidateProof16{}` above 8192 slots and the requester expects it
(`C` L5743-L5974, L8286-L8288), regardless of the flag. REPLY_CELLS exclusions are
count-checked, never subset-validated.

**Protocol structure.** Daemon `next_range` is `max(stuck+1, abs(c0))`, and the spec
fixes this and the `[0,1)` first request, so sizing changes need a spec amendment.
The daemon has no MLE, no sizing estimator and no `node.cpp` in this checkout.
`encode_snapshot` walks the change log per request, so its cost scales with changes
since the pinned sequence; I did not measure it.

## Report claims that did not hold

| Report claim | Finding | Basis |
|---|---|---|
| FB16 saves 13.1% at 100 TPS | Decoder artifact: +5.3% when corrected | Ran |
| FB64 costs "only +4.6%" | +39.9% corrected; evidence seeds ranged -7.9 to +23.7 | Ran |
| 64.5%/73% initial decode, and failures attributed to protocol sizing | Mostly the defective decoder: 85.2%/97.7% corrected | Ran |
| "1-cell sketch cannot peel d>=2" | Daemon and corrected sim: 100% at d=2 | Ran |
| `contains_at` fix removes table pollution | Same insert remains on `apply_claim` paths | Ran |
| Real 64-bit proofs at all sizes | Zero 16-byte proofs above 8192; `compute_candidate_proof_bits` and `verify_candidate_proof` do not exist | Read |
| Earlier sweeps "100% valid", "7..2000 TPS" | Defective decoder; 600 s vs 30 s horizon; 8+ source hashes; logs hold only rates 0,1,3,7,25,100,250 | Ran for decoder; read for the rest |
| "Bit-for-bit" u16k equivalence | Numbers equal, but comparisons span differing builds; `screen_7tps_armA_u16k.log` has no provenance header; honest-only at two rates, no >65535 or byzantine test | Read, CSV compared |
| Regression suite as described | Actually 3 blocks with other parameters (|R|=100, d=10); captured-vs-live negative case not asserted; passes on both defective and corrected builds | Ran pass; read content |
| Exclusion "4-byte LE headers" | Compact size | Read |
| `compute_experimental_fallback_target_cells`, `estimate_diff_from_residual_sketch`, `MAX_FOUNTAIN_CELLS`, `--exp-force-u-slots` | Not in the hash-matching source; line anchors do not match; the real flag is `--universe-cap`. Real `n_peel=S(peeled+(decoded?0:2))`, probe bound is uncapped at 512, cap is 74,894 | Read |
| `C` L970 "identical return values" | 32/2,981 large sketches differ, slow worse | Ran |
| "Strict upward" DP rounding | False at K>=64; fine at K<=32 | Ran |

## Report claims that did hold

- Same-seed Arm A values are deterministic and reproduce from source.
- At 7 TPS, FB16 costs modestly and PM4 costs about 20% or more.
- Excl encoders' wire size equals the charged formula, within a given flag setting.
- With the fix flag on, `obs_true_*` does not reach decisions.

## Adopted into the daemon (Stage A, lane MATH)

Commits are on `snowstorm/node` in `daemon/lotusd`, on top of `4335fa4953`. Figures come from `src/snowstorm/bench/math_bench.cpp` on arm64 with other jobs running (load 15-20 on 18 cores, best of 5 to 9 runs unless noted). Use them as ratios. x86-64 ran only under Rosetta: its tests pass, but its timings describe translated code.

| Ledger # | Commit | What was adopted | Reference used | Compatibility | Measured benefit |
|---|---|---|---|---|---|
| 7 | `9d19e98844` | One schedule walk per item for each extension, with monotone walk state per admitted item. Adds `begin_extension` and `continue_extension`: budgeted, with staged cells published atomically | `encode` for each published cell, over random extension orders with add and remove interleaved. No heap use, checked in the sanitizer build | Internal; cells identical. `SketchCache::cache_range` unchanged in signature. Node needs a store pass-through for the budgeted calls | N=8192 to 4096 cells: about 17,000 ms to 5.76 ms (2951x). N=1000: 1833 to 0.67 ms (2728x). Old figure is a one-run reimplementation in the benchmark. Direct `encode` is 13.27 ms |
| 1 | `01dcf0d7f3` | Carry-less multiply inlined into per-backend kernels (`batch_inv`, `inv`, `item_powers`, new batch helpers). Runtime dispatch kept, chosen once per kernel | Independent schoolbook multiply against every kernel on every available backend, including software | Same field; results unchanged | Multiply 1.83-1.93 to 1.23-1.39 ns. x^3,x^5 7.1 to 2.2 ns. Batch inverse 12.26 to 11.72 ns: little gain because each step depends on the last. Software 15.4-16.6 ns |
| 9 | `4ad1b20c7c` | Up to 32 schedule hits per admitted item, plus direct index for a leading contiguous run. Longer schedules walk on from the last stored hit | `encode`, including past the row, in every cached shape and after random add and remove | Internal; cells identical. 160 more bytes per item of capacity, charged in `requested_bytes` (1.3 MB at 8192 items, 42 MB at 262,112). Each record stays within 128 bytes | Remove 854 to 53-66 ns (13-16x). **First add only 854 to about 750 ns:** a new ID needs its schedule once. The 15-19 ns figure excluded that walk and does not apply to either operation here |
| 13 | `05b54da2f7` | Test-only exact-fraction reference: tails, `success_threshold`, small-K run enumeration, budget placement. Score is a parameter, for the coming lattice score. No T_r values | Hand vectors checked with Python `Fraction`, one-by-one enumeration | Test only. Not yet compared with production, which has no `success_threshold` or `run_qualifies` | None; it is a check |
| 15 | `a31fc6d1fa` | Local occupancy MLE: exact likelihood, lower-of-tie rule, gate of 16 cells and 8 empties, explicit censoring. Not wired into a policy | Exact integer lowest maximum over every pattern of up to 10 prefix cells and four sparse index sets; item independence in exact fractions | Local only; no wire or vote effect. The contract's `FallbackInput` has counts only, and this needs indices | m=16384: 1.50 ms against 5616 ms for a full scan (3748x). m=2048: 0.13 ms against 84.8 ms (643x). Agrees with the scan on both. Accuracy: m=256, d=128 RMSE 0.095; m=1024, d=1024 RMSE 0.061. All of m<=16 censored |
| 14 | `6456c354ce` | Directed margin 2^-30 and threshold classification (reached, below, uncertain), as new helpers beside `voting.cpp`. Nothing calls them yet, and `voting.cpp` is unchanged | 100-digit values on 21,055 ratios (worst error 7.05e-12); exact integers on 31,699 of 130,490,123 multisets at threshold 35, including all 6 exact hits, which classify uncertain | Local; v1 statistic. Contract v2 replaces it with the binomial rule, so this has value only if the log ratio stays | None; it is a check. Same results under Rosetta with 64-bit long double |
| 16 | `aa117d2549` | `honest_difference_floor`: peeled+3, under honest input only | Real peeler: held in 15,056 honest failed peels. Tests show one forged cell gives 3 at true d=0, and d=1000 through one cell also gives 3 | Local only; not called yet | None |
| 2, 3, 6, 11 | `09279f32c5` | Rejected items, pinned by tests only: all of 4,000,000 sampled `x^2+x` solve; 300,000 signed pairs classify; received cells unchanged under contradiction and 5,000 forged sessions; 1,000 unknown IDs change nothing retained | Algebra, public API | Tests only | None |

**Open:** the sizing table (item 12) was not regenerated. It still needs a chosen quantile and a measurement plan.

### Corrections after independent review

These change the table above. The review is `math-lane-review.md`. Commits are `06b431240a..897fb283c2`, on top of `b585b35da4`.

- **Item 7, "one walk per item":** false past the 32-entry row, where each extension below the walked position repeats the walk from the row's end. `work` now counts every generator step (`af19e9392e`). Units are not equal in time: on one loaded run a unit took 5-10 ns on most shapes and about 90 ns where generator steps dominate, so a time limit derived from `work` must assume the dearest shape.
- **Item 9, "Remove 13-16x":** overstated, because the benchmark removes items right after adding them, with their lines hot. The review measured 4.5-13x in cold or random order at 8192 to 262,112 items, and expect about 150-900 ns for a real remove rather than 53-66 ns. `snowstorm-math-bench updates` now reports a shuffled pass as well (7x, single pass under load, at 8192 items).
- **Item 9, row size:** 32 hits covers nearly every item only at indices a peer can reach. About half of items exceed it by 2^24 and nearly all by 2^39. The reservation is unchanged.
- **Item 15, recorded estimates:** 1002 and 8309 hold now in any mode order, since each benchmark mode reseeds (`897fb283c2`). They depended on order before, and a full run gave 1052 and 8288. The ratio against a full scan compares bisection with the same likelihood scanned, and says nothing about accuracy.
- **Item 15, trust:** an `estimate` is not validated against hostile cells. A peer can steer it to any value up to the caller's `upper_bound`. No goodness-of-fit check was added, because a forged pattern drawn from the model looks honest (`0d7a36e233`).
- **Item 14:** removed in `69086b95ff`. Contract section 8.3 takes no float and nothing called it.
- **Item 13:** now pins the section 8.3 check values through `LatticeScore` and the contract's rounded procedure (`a114842224`). The earlier "No T_r values" no longer applies.
- **Memory:** the engine requests 216 B per item of capacity: 56 record, 128 row and 32 for slots. The contract's 184 B omits the slots; this is with the contract owner.

## Node core (Stage B, lane NODE)

Implemented on `snowstorm/node-impl` against contract v4.3. Everything under `src/snowstorm/src/v2/` is new.

### Reused without change

| Module | Used for |
| --- | --- |
| `gf64`, `field_*`, `cell*`, `schedule*`, `scheduled_cells` | Cell arithmetic and the rateless schedule |
| `sketch` (`SketchEngine`) | Working-epoch cells, budgeted extension, `extension_range`, `encode` for fresh ranges |
| `peeler_engine` | Reply decoding, with received cells kept immutable and claims checked against them |
| `occupancy_estimate`, `difference_floor`, `cached_cell_limit` | Built-in sizing inputs and the cache limit |

### Changed

| Module | Change |
| --- | --- |
| `setstore.cpp`, `store_engine.h` | M3: the limit is now `cached_cell_limit`, tested at N=262112 with probe first and prefix first. M2: growth doubles, and `begin_extension`/`continue_extension`/`cancel_extension` add a budgeted path. `cache_range` stays for local use. The node never calls this store, so M2 cannot be reached from a peer through the node. |

### Superseded by the node, not edited

v1 `session_model`, `pending`, `voting`, `messages`, `limits` and `StoreEngine` as a responder store remain only for the frozen v1 suites. Their replacements are `v2/wire.cpp`, `v2/limits.cpp` and the `node_*` files. None of the v1 session logic was carried over, because v1 votes and pending records rest on rules that contract v3 and later replaced.

### New

`v2/siphash.h` and `v2/rng.h` are small local primitives. The run table comes from `v2/gen_run_table.cpp` per §8.3; its digest `6efe908b…95b2` for K=3..64 equals the test lane's second generator. The K=37 row added by v4.3 matches: `a=23`, `e'(a)=17`, `e'(K)=436`, `R` 263 and 272, `T_3` 578 and 595, `T_4` 643 and 660.

### Open and provisional

Sizing (`v2/sizing_builtin.h`) is a provisional minimal table. Idle behaviour, the §7.3 refused row and responder state selection each sit in one replaceable place: `node_idle.cpp`, `outcome_refused` and `select_state`. Item vote derivation, the preference update and the FINAL gate are pure functions in `v2/node_vote_rules.h`.

### Contract v4.5 update and peel cost (lane NODE)

`snowstorm/node-impl` merged contract v4.5 (`17b4fc1421`) and implemented Q7, Q8's cut rate and Q10, plus the peel fix H2. The peeler's reference and claim edits moved to `src/claim_index.h`, a crit-bit tree in a reserved array, with one reference merge per run. Cut-rate rules are in `node_idle.cpp`. A later vote revision still touches only `node_vote_rules.h`.

### Contract v5 ready items (lane NODE)

On `snowstorm/node-impl`, not pushed: `b168904b2f` wire kinds 5 and 6, poll mode 2 and a SipHash for any length; `586bfcd57c` the §6.9 late record; `60cf63a436` §8.2's rules and caps, the D19 coin, the FINAL-in gate, §5.4's second side, §8.5's preferred member, contested state and bucket rule, and §7.3's new outcomes; `964f2c6ad0` §6.12 repair; `04262a9b9b` questions Q15 to Q19.

For Stage C: §1.5 item 12's drop steps are host-only, as CONTRACT.md's table says, so the core has no code for them. The host must return `HoldSpaceAvailable` when a holding slot frees, must name a body with `hold_limit`, and may ignore `HeldEvictable` for a body in its mempool.

Left for v5.1, each behind one seam: hold denial's mark lifetime (`clear_conflict_marks`), catch-up completion (cumulative polls and repair scope 1 abstain, and `frozen_conflict_with_network` isn't emitted), K lowering (`rules::lowers_k`).

Contract v5.1 (lane NODE), not pushed: `0df083f2f0` outpoint marks, `K=min(K,D)`, the §6.7 retry rate, the late record and §6.11 catch-up; `5f1517816b` recomputes W when a tracked body of any class changes a conflict set or parent. CONTRACT-QUESTIONS Q21 and Q22 hold the readings; Q22 is the small-K behaviour that Stage C will meet on regtest.

Contract v5.3 (lane NODE), not pushed: `2a332fdbb5` applies the core two-spender test, the restart bit, the bound at one spender, no bound bit under a denial bit, the no-record contested state and overlay lookup by index. The FINAL-out switch is gone. The probe already followed the round's polls, and `mode=2` and REPAIR_REQ already had separate timers. `Config.evidence_gate = true` is refused at construction, since only the flag-off path exists. Readings are in CONTRACT-QUESTIONS Q23. `2fe1a21b18` stops reporting a contested body as blocked. `7cb02b243c` merges the tests at `f575c69764` and is the commit for Stage C to import. The acceptance cases it still fails are in Q22 and Q24.

Contract v5.5 (lane NODE), not pushed: the merge is `34be2326d8`. The derived `contested_bound`, a recompute when a body activates beside an open or retired rival, and a cumulative round's own sizing bank are in. First peels stay unbudgeted, as §12 says, and a disabled case now measures them at about 200 ms for a maximal reply at M=65536, about ten times §12's estimate (CONTRACT-QUESTIONS Q26). Q25 is the host policy's place in that bank, and Q27 lists where the node still allows K below 7.

Contract v5.6 (lane NODE), not pushed: the merge is `5329901952`. `2c46982d6f` the derived bound, `8a917ec880` the floor of K at least 7 with the white-box cases moved to K=8, `c1d08bcd07` the conflict rule's fallback, `b9caa7da1a` pacing after a repeated idle cut, `e3d02aba72` the contract author's ruling that closure clears a stored-OUT member's IN run. The ruling's two failing T27 cases pass after it. Q26 now holds a measurement: about 185 to 235 ms per maximal reply at M=65536, most of it not claims.

Contract v5.6.1 (lane NODE), not pushed: the merge is `eea76a37fe`. Closure now blocks every contributing child with a parent out of the final `O ∪ W`, kept or not, stored OUT or not, contested or not, and activation beside a tracked parent recomputes. Oracles at `5acfad269f` predate this, so the T27 cases stop at "dependency flag differs" until the test lane changes `constraint_model.cpp`.

First-peel cost and contract v5.7 (lane NODE), not pushed, stable at `f9d43dac78`. `6e868a0bcb` drops the peeler's raw rebuild for replies. `fd2f5c5dd0` keeps Encode(Ref) and Ref's IDs between replies, updated by `ref_delta` and dropped at a cut, tip or freeze. `71348f7afb` takes the schedule step's 128-bit division out, with the same result. The simulator's `snowstorm_fountain.h` gave only its dense prefix lookup: its `itab.get_seq` and `apply_claim` insert unknown IDs into a persistent table, which the porting check forbids, and peeler cells stay immutable. `84ba279852` the plurality floor from `Config`, `d3d62927f2` the pacing hold, and `ebaa9d9e4b` pins closure for a Pending child, which needed no code. Q26 has the measurements and the options left.

Contracts v5.8, v5.9 and re-review R1 (lane NODE), not pushed, stable at `6b90f13b1c`. `91cb8e4246` makes a live FINAL-in body block every body conflicting it and reports the anomaly per pair, storing no pairs. `27294f65ac` adds `contested_min_time`: a set's bound bit needs its rounds and the time since its earliest clock's first start, which a restart doesn't move. `ebdf651f58` charges `mode=2` polls and scope 1 repair requests from counts, before building any set, taking a refused poll at 30000 bodies from 998 us to 0.1 us. The rest of the re-review is recorded in `CONTRACT-QUESTIONS.md` Q31.

Daemon re-review N2 (lane NODE), not pushed, stable at `712c768921`. A frame's disclosed IDs now share one walk of the conflict sets and one recompute. A poll disclosing 10,000 bodies goes from 2.0 s idle, 16.6 s busy and 46.6 s for conflict pairs to 0.015, 0.033 and 0.034 s, in a driver with no host. Q32 records the one reading it changes, and the core's side of N1. L4 stays open.

Contract v5.10 (lane NODE), not pushed, stable at `02b16de939`. Merged with no behaviour change: the code matches §7.1's frame, one `discover_all` per peel or `missing`. Q32 records how a POLL fits.

Contract v5.11 (lane NODE), not pushed, stable at `e8775125b4`. `8cafb0330d` tests a frame's IDs in ascending order. The twin comparison needed no change. Q33 records that §7.1's figure for small frames misses the recompute a tracked parent causes, with measurements. L4 stays open.

Alone update, Q34 and contract v5.12 (lane NODE), not pushed. `7f30033b77` updates an activated child with no rival without a walk: the fetched-cone path went from 20.5 s and 10,005 walks to 0.020 s and 6 at 10,000 bodies, and a 10,000-seed differential test found no difference. Stable at `dcfe14b910`. `310399f650` takes Q34's `has_active_child`, so a parent admitted after its active child blocks it at once. That costs a walk for each parent when a cone arrives children first. `eaf1c62631` lets an idle cut that returns a body ignore `min_cut_interval` (Q35). `cf682e9419` keeps a FINAL-in veto when a twin joins its Pending item (Q36). Per (donor, ID) `hold_budget` backoff is held back because the outcome can't say which limit refused it (Q37). Acceptance at `cf682e9419`: 428 of 430, plain and reference-check. The two failures are `T39_hold_budget_backs_off_per_donor_and_id` (Q37) and `T19_frame_votes_before_the_cut_are_discarded_by_it`, which relies on the old interval.
`8861679573`, by the author's ruling on Q36, lets a FINAL-in record wait whether or not a twin is active, so a failed retry after a join no longer ends the record and its veto. Acceptance there: 428 of 430 plain and reference-check, the same two failures as at `cf682e9419`.
Contract v5.13 (lane NODE), not pushed, stable at `16c6d70147`. `d60a4c7512` backs off a `hold_budget` refusal by its `hold_scope`: per (donor, ID) for a donor-scoped refusal, bounded by each donor's mark quota inside the locally rejected limit, and per ID for a node-scoped one. The outcome is rejected unless `hold_scope` comes with `hold_budget` and with nothing else. Plain and reference-check acceptance pass 432 of 432 with the test lane's v5.13 cases. The experimental stall cut is a scratch patch, not on the branch.

## 2026-11-07: contract v5.27 in the core (branch snowstorm/node-impl-v527)

- Sizing calibration of the core's own reply peeler, `snowstorm-gen-sizing-table` at `ada8f97432`: 2000 trials at 107 grid points ({1..64} and round(64*1.1^k) to 3855), q 0.50/0.75/0.90/0.95/0.99. Digest `ebcd701b72ab3dd5208d1ef932f17dd10d71288c9ebfab583357093137a52466`, recomputed independently in Python. Its q99 at d=32 and d=64 is 35 and 61, the ledger's daemon values; S_0.9(40) = 36 against the uncalibrated 40.
- The built-in uncalibrated model stays the default (§6.8, T55); a host selects the table with `calibrated_sizing_model(q)`. Floor default 128.
- §10 fields adopted under the test lane's names. `epoch_elapsed` runs to the latest apply (Q39), which T55's unfinished-epoch case doesn't accept.

## 2026-11-08: contracts v5.28 to v5.30 in the core (branch snowstorm/node-impl-v527)

- Q40 (v5.28) `f8aea13f42`: a peel reserves 2 claims per cell plus 16 and grows on demand up to its limit. The rerun gives the same result, claims and order, shown byte for byte against full and one-claim starts. T12 passes. The test-only control `snowstorm/v2/testing.h` (`set_initial_claims`) is at `9676f14549`.
- Q1 kept evidence (v5.28) `9db9a5e00d`: the idle-cut return step clears only the root run. Selection condition 4, condition 1 through kept active bodies, admission row 1 while idle, `min_cut_interval` on every idle cut, and K relatch after an idle cut clearing kept nonterminal runs only. Repeat pacing becomes unreachable in practice (Q41).
- Pending FINAL-out markers (v5.28) `19b35d56ca`: bounded at P and charged to the first donor, with `final_out_markers_refused` counted.
- Yield (v5.29, v5.30): `5a3ce38775` declares `HeldEvictableWithdrawn` and the counters. `8939f4bd41` adds candidates, trials, the yield run, W_y, both counter rules, no reversal, yield fetches, and marker counters. Readings are in Q42 to Q44. The harness needs a `HeldEvictableWithdrawn` case before the acceptance target builds.

## 2026-11-08: contract v5.31 in the core (branch snowstorm/node-impl-v527)

- Pacing removed `f6d119b035`. `repeat_cut_hold` is still declared, read by nothing, until the test lane retires the three acceptance cases that set it (Q45). Admission's unreachable idle test is gone (`56d75b0201`).
- C3: a peel makes at most two attempts, fixups `646bbd07aa` and `6462a42eb0` into `f8aea13f42` and `9676f14549`.
- C7: the epoch starts at its first performed cut, `73f955e832`.
- C5: the removal marker was already in `8939f4bd41`. Its test is fixup `ab422166c3`.
- C1, P1, C2, C4, C6, C8: `plan_yield` is rewritten as a fixpoint, fixup `21a431a45f`. `yield_moves_refused` is declared in fixup `f95bad87af` into `5a3ce38775`. Readings are in Q45 (`b55a5163b7`).
- Fixups aren't autosquashed. T27's five cases still stop at the harness's working-root check.

## 2026-11-08: contract v5.32 in the core (branch snowstorm/node-impl-v527, history rewritten)

- Backups: `backup/node-impl-v527-pre-v532` (the v5.31 tip `b55a5163b7`) and `backup/node-impl-v527-v532-squashed` (the fixups squashed, nothing dropped yet).
- Dropped: kept evidence `9db9a5e00d`, markers `19b35d56ca`, the pacing removal, the idle-branch removal, the v5.31 C7 commit and the C5 test. v5.27's return step, pacing, `repeat_cut_hold` and epoch stats are back.
- Yield `861c4cc848` has no markers. Its directions are released at every performed cut and rollover. New: `e61eca7299` withdraws named bodies at a cut or rollover. Readings Q41 to Q44.
- T52 passes on the tip `34ffcdf41e`. T18 still fails until the harness's cut check goes back to v5.27.
