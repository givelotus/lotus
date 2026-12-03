# Snowstorm contract v3: independent re-review

Reviewed 2026-11-01 at daemon `2380e4e4cb`, parent `5da2759c38`, span SHA256 `7173ef43…74cd0` (recomputed from the commit, and it matches). The v2 archive also recomputes to `ba7c0de3…a930`. Host claims were checked at `daemon/lotusd` `origin/main` `666033be0e`. Nothing was edited except this file. No implementation exists, so "confirmed" means a hand trace of the text or a calculation. Nothing ran against a node. The simulation lane's outcomes were not used: [SIM] rules (D8 on chains, D9, D10, `min_cut_interval=0`) are judged on their text only.

Labels are the same as in `contract-v2-review.md`.

## Verdict

**Not ready.** v3 is a large improvement: every v2 blocker except B7 is closed in the text, B1 subject to its simulation, and the `T_r` mathematics checks out exactly. What stops it:

1. **One blocker remains: the retirement map (B7, narrower).** At least 9 cases marked `Adapted` with "Same" obligations have a recovering node with an empty `W`. Under v3's idle rules that node never has a Pending item, so their `run_until(... pending ...)` conditions can't fire. `T9_full_mesh` keeps assertions that v3 contradicts. This is the same class of defect as v2's B7, and it is cheap to fix.
2. **One High changes the input to an owner decision.** §13 and D6 describe a host-refused variant or conflict as stalling "a minority". By calculation, a 65/35 split stops the **majority** too: about 3.3 million rounds to freeze at K=32. My own v2 H2 called those runs "long" without computing them, and v3 repeats that wording. If D6 was accepted as a minority stall, it was accepted on a wrong premise.
3. **One new High.** Read literally, the failure-mark quota lasts "for the life of the connection", so honest long-lived peers are permanently muted.

The rest are Mediums, mostly one-sentence fixes. Several affect oracles, so they should be fixed before the oracles are written.

## Remaining blockers and Highs

### B7 (still open, narrower). The map promises fixtures that cannot work as adapted

**Confirmed by trace against the test code.**

The counts are honest: a script finds 22 Kept, 62 Adapted, 7 Changed and 13 Retired, and the 104 names match `BOOST_AUTO_TEST_CASE` one for one. Node counts and `D<3` moves are now flagged. T12_fifty and T16_loss are correctly `Changed`. The problem is in what "Adapted: same final assertions" still hides.

- **Idle recipient (new class).** §7.1 row 8, idle column, creates a dormant record outside `P` and `Ref`. These cases give the recovering node 0 no body at all, then wait on or assert its Pending state:
  - `T9_three_node_pending_reference_holder_and_absent_peer`, which also requires a `-x` peel, impossible when `x` is not in `Ref`
  - `T10_fake_failures_cleanup_all_references_and_repeated_sources`
  - `T10_done_honest_donor_survives_false_not_found`
  - `T8_awaiting_admission_survives_timer_and_transfers_score`
  - `T8_tip_reset_cancels_awaiting_old_body_callback`
  - `T8_same_peer_positive_after_negative_and_removed_readmitted_id`
  - `T8_awaiting_admission_survives_donor_disconnect_until_callback_or_tip`
  - `T7_echoed_root_never_authenticates_fake_raw_body`
  - `T12_pending_and_fetch_union_capacity`

  The map says "Same" or "same shape" for most. Each needs a common body so `W` is nonempty, and the map should say so. Otherwise a test author will either weaken the wait or file a false contract defect.
- **`T9_full_mesh_5_20_100_nodes_with_always_on_pooling`.** The map says to keep "the per-call invariant". Two parts of the case conflict with v3:
  - `BOOST_CHECK_LE(wave.k, 8U)`, `saw_rare_sample` and the sample-size filter pin K=8, while the default is 32.
  - `positively_decoded[node].insert(item).second` forbids a second positive decode at a node. Under v3, a FINAL-out `x` leaves `Ref` as retired, and a peer still holding `x` decodes `+x` again (§7.1 row 1 then ignores it). Its comment's reason, that Pending-then-admission prevents redecoding, doesn't survive FINAL-out. Bernoulli(2/3) holders with at least 2 holders produce minority items at 5 nodes, so this is reachable. Whether a given seed hits the window is not established.
- **`T8_ten_sessions_with_all_removal_reasons_and_live_churn`.** It has 80 distinct bodies per node, no common ones, and a final `candidates_equal`. This is the single-holder idle path that puts T12_fifty and T16_loss in `Changed` as [SIM]-conditional. It should sit there too.
- **`T7_static_reconciliation_7000_fresh_trials`.** The `candidates_equal` still passes, but for a different reason. With 8 common bodies `W` is never empty, so single-holder differences reach FINAL-out and candidates match on the commons alone. The test's point, that differences reconcile, is no longer asserted. Add an assertion on what was decoded and fetched.
- **`T13_pending_lambda_survives_result_timer_and_transfers_on_admission`.** It replies from one peer per round, so v3's majority counters never move and "assert transfer of both" is vacuous. It needs more than K/2 replies. This is a redesign rather than a port.

Cases read again in this pass that hold up: `T7_honest_root_match`, `T12_height_failure`, `T12_suspension`, `T13_frozen_requires_both`, `T13_colliding_body`, `T13_rootmatched_candidate`. One detail for the two T12 entries: `ceil(F/Q)=9` is a true lower bound, but a `not_found` charges two marks, so filling the probation table at M=2 takes 18 donors on that path. The map says "at least 9", which is correct, and a fixture sized at exactly 9 would not reach suspension. The retirement entries, read as text and not re-traced against code this time, restore the sub-obligations I said v2 dropped (`T12_own_churn` bounded state, `T16_forced` blackout). The 19 `Host_*` cases are harness ports, which I did not read individually. A script found none using the affected state.

**Correction.** Add one map pass: an idle-recipient note on the listed cases, `T9_full_mesh` with `sample_size=8` or changed checks, and `T8_ten_sessions` moved to `Changed`.

### H2 (corrected). A variant or conflict split stops the whole network, not a minority

**Confirmed by calculation** (round-level model: each round's support is independent `Binomial(32,p)` on a stable root, using the normative `T_r`). **Host facts from v2's trace still stand.**

| Agreeing fraction `p` | Round success | Expected rounds to freeze, K=8 | K=16 | K=32 | K=33 | K=64 |
|---:|---:|---:|---:|---:|---:|---:|
| 0.65 | 0.69 at K=32 | 4.6e8 | 2.5e7 | **3.3e6** | 2.4e6 | 8.2e4 |
| 0.70 | 0.87 | 4.6e6 | 6.6e4 | **686** | 621 | 33 |
| 0.75 | 0.96 | 3.7e4 | 403 | **24** | 23 | 8.0 |
| 0.80 | 0.99 | 692 | 33 | **8.9** | 8.5 | 4.1 |

At 1 s per round (unmeasured) and a tip of a few minutes, K=32 practically stops freezing below about 72% agreement. So:

- A 65/35 split stops **both** sides for the tip. §13's "the majority's own runs are long too" understates this, and the heading "can stall a minority" is wrong.
- A roughly even split, which an ordinary first-seen double-spend race produces, stops everyone for the tip: neither side reaches `a=20/32=62.5%` reliably.
- The attacker's cost is unchanged: one variant or double spend per block.
- `protocol-alignment.md` Section 9 ("Documented limitation… minority stalls") and T33 ("no minority freeze") inherit the error. T33 should also pin the majority's outcome.

No invalid block results, and block fallback is unaffected. The effect is that Snowstorm can be turned off per tip for very little cost. D16 already states this blast radius for collisions; D6 does not.

**Owner question (narrow).** Given this corrected blast radius, is "override later" (Q2) still the answer? If so, §13 must state it and T33 must pin it. Neither override nor any other mitigation is needed to make the contract self-consistent, only the corrected statement.

### N1. Failure-mark quota has no reset, so honest long-lived connections are muted permanently (new)

**Rules:** §12 "for the life of the connection", §11.3, `stats.h` `failure_marks_charged`. **Confirmed by trace, if read literally. The text permits the other reading.**

§11.3 discards marks at a tip but doesn't mention per-connection charges, and it preserves connections. §12 says a connection that reaches `Q` is refused "for the life of the connection". Each `not_found` costs two charges (probation and unavailable), and an honest peer earns these whenever a transaction confirms or is evicted between disclosure and fetch.

At M=4096, `F=32896` and `Q=514`. An honest peer at one such failure per block reaches `Q` after about 257 blocks. Its disclosures are then refused until reconnect, and `PeerMisbehaved(failure_quota)` tells the host it misbehaved. The whole connection set degrades over days, and recovery falls back to whichever connections are young. Votes still flow, so nodes keep voting on items they can no longer fetch.

**Correction.** Charges and the over-quota flag reset at tip reset. This costs no security, since reconnects already buy a new quota. T35 should pin it.

### Accepted limitations, still real

These are "fixed" only by a provisional choice. **Corrected at v4:** an earlier version of this sentence said the coordinator reported owner answers to Q1 and Q3. It did not. The coordinator gave provisional answers, and no owner answer exists yet.

- **H1/D15:** identical overlays now work. A node with a losing prefix is isolated until the next tip, as stated.
- **H3/D16:** ground collisions, whole tip, about 2^32 work. Stated accurately.

## 1. Findings re-traced

| Finding | Status | Evidence and what's left |
|---|---|---|
| **B1** | **Resolved in text; empirical result [SIM]** | Traced §§5.4, 7.1 idle column, 7.4 row 2, return step. Single holder: its own `x` goes OUT after one round, `W` empties, the return step puts it back, and it reselects with whatever arrived. Peers hold it IN at their next cut. No retired or OUT strand remains. Residue: M1, M5 |
| **B2** | **Resolved** | Lattice, table and cap. All table values recomputed (below) |
| **B3 a–d** | **Resolved** | §8.4; §7.4 last paragraph; §7.5; §7.6. T31 covers them |
| **B3e** | **Mostly resolved** | The direction I raised is closed. The mirror case is not: M3 |
| **B4** | **Resolved for one connection** | `Q` arithmetic checks: 9 PeerIds at M=1, 64 at M≥112. One connection can no longer suspend recovery. Residue: N1, M4 |
| **B5** | **Resolved** | K can't change on a toggle while `D>=a`. Each lowering shrinks K, so resets are logarithmic per epoch, and K rises only where no run exists. `n>=a` holds because K is lowered before the draw. T30 is right |
| **B6** | **Resolved** | Blackout: grows to the cap, and the first healed round ends when replies arrive. One silent peer after a blackout costs about 16+8+4… s once, then decays. K=3 with one silent peer stays at the 16 s cap, since `Y+U'=3>=a`, which is bounded and stated (§8.1). Residue: M6 |
| **B7** | **Open, narrower** | Above |
| **H1** | **Resolved, with stated limit** | State selected by prefix; `E1=AB,E2=C` and `E1=ABC` reconcile; historical replies are read-only |
| **H2** | **Text wrong on blast radius** | Above |
| **H3** | **Accepted** | Stated accurately. `same_ids_different_root` exists |
| **H4** | **Resolved as a work bound** | Charge at most `C`, node bucket, base cost, charge before work, refund after. No fair share: about 7 maximal-poll peers at M=4096 can consume the node bucket, so honest polls abstain. CPU is bounded, as required. Availability under that load is not, and §12 says so only for honest load. See L5 |
| **H5** | **Resolved** | `last_error()` |
| **H6** | **Resolved by removal** | |
| **H7** | **Resolved** | Staleness by context; host holds entries above `S`; `S` equal to last applied is allowed; fixed tip slot; `last_good_seq` gone |
| **H8** | **Resolved; host claim holds with corrections** | Section 3i |
| **M1–M2, M3, M5, M6, M8, M9, M10, M11, M13** | **Resolved** | Correlation by fixed offsets; rows ordered with precedence paragraph; §1.5 item 5; `root_vote` as fault only; `TerminalCause` complete for §6.5 list; §8.8 definition; §1.5 item 9; §6.9 `D<3`; §1.6 no failure path; §5.1 `Ref`. Row 5 reopens part of M13: M4 |
| **M4** | **Resolved** | §1.5 items 4, 5; §11.2 capacity |
| **M7** | **[SIM]** | Text now states the concern |
| **M12** | **Stated, not changed** | §8.1 "Small K" |
| **Lows, wire traps** | **Resolved** | Every v2 Low checked, including `rtt<=0`, renamed `body_tx_hash`, `SizingPolicy` injection, any-order entries, `rejected_id_admissions`, `T8` retirement note, canonical rank, rank count before allocation, bitmap and rank wraps. Fixed-part sizes (156, 140, 167), caps (74892, 262123) and goldens recomputed by hand: correct |
| **D5 note** | **Resolved** | `policy_waiting` is gone |
| **Oracle and freeze gaps** | **Mostly resolved** | Oracles are named and T-groups have cases. Freeze step 1 records DECISIONS being outside the manifest |

## 2. New problems from the requested combinations

| Combination | Result |
|---|---|
| K latch, abstention, idle cut | **Sound.** Counts stay against K, K is unchanged by abstention, raises occur where no run exists. Only a wording slip: L2 |
| Donor quota, `max_donor_claims`, local-rejection marks | **N1, M4** |
| `max_round_duration` decay, RTT rules | **Bounded. M6** |
| Prefix-root selection, retained records, memory | **Sound.** O grows strictly, so prefix roots are unique per record; at most M records; no per-epoch copies; historical cost charged. L5 on the size of the charge |
| Return step with captures, recovery, overlays | Captures sound (§6.6 names return-step discard, new lifetimes get no vote). Overlays untouched. **Recovery: M1.** Cut timing: **M5** |

### Medium

**M1. The return step does not change what makes a record dormant.** Confirmed by trace. §7.2 defines dormant as `recovery_epoch` not equal to the current epoch. The return step makes live records "dormant as in §5.5 step 3", but an idle cut does not advance the epoch, so by §7.2 they remain in `P` and `Ref`, and after the cut §7.4 row 1 applies with item state that has been discarded. Two implementers will differ, and `set_class_model` needs one answer. Fix: "set `recovery_epoch` to 0".

**M2. Alternate donors are never registered in ordinary flow.** Confirmed by trace. Present in v2 too, and I missed it there. A Pending `x` is in `Ref`. So it can't be a positive decode, because it is subtracted from the residual, and when listed in `missing` by every peer holding it (poller cells exclude Pending), row 1 says "None". Only rows 5 (idle) and 7 (probation) register donors. So §7.2's "up to `min(D,8)` donors", "retry a known usable alternate" in §§7.3, 7.4, 7.5 are mostly dead, and `T12_eight_simultaneous_donors`, `T10_failed_donor_slots` have no path to them. A withheld body waits for host timeout and then goes through probation. Fix: row 1 registers the discloser as a donor when `x` has a live record, uncharged.

**M3. An admitted outcome after a resync can hold a record with no exit.** Confirmed by trace; needs overflow. A record is `in_flight`. Its body is admitted at `s` and removed at `s+1`, both lost to overflow. The capture at `S>s+1` omits it, so resync leaves the `in_flight` record alone. Then `BodyOutcome(admitted)` arrives: the record becomes `awaiting_admission`, and no `TxAdmitted` ever comes. If FINAL-in, it vetoes freeze until tip reset, since `final_in_wait_limit` covers only `final_in_waiting`. §7.5's "the veto therefore always has an exit" is true only because tip reset is one. Fix: apply the wait limit to FINAL-in `awaiting_admission`, and time out non-final awaiting records, or put a journal position in `BodyOutcome`.

**M4. Quota precedence and charging.** Confirmed by trace.
- Row 2 precedes rows 3 and 5, so an over-quota donor can't trigger an already-admitted reclassification, which creates no claim. This contradicts the reasoning given for suspended nodes in the same section. Move row 2 below row 3.
- Row 5 says a retargeted record "rejoins `P` and `Ref`", even if it carries a probation mark (§7.2 says otherwise, reopening part of v2 M13), and even if the node is suspended. State both.
- Departure (f): charging local refusals is the right call, or one peer fills that table with policy-refused transactions. But §6.10 lists quota exhaustion as attributable, and an attacker can aim it. Split conflicting spends so a minority node refuses what honest peers relay, and each refusal charges an honest first donor. Fix: a counted refusal with no `PeerMisbehaved` when the charges are refusals only, and report `failure_quota` only from `not_found`, unbound and invalid marks.

**M5. Declined cuts and the due flag.** Confirmed by trace. "It stays due until a cut attempt runs", and a decline during `resync_pending` is an attempt. An idle node with OUT and retired bodies then has no due cut after the resync, and row 1 means discovery won't re-trigger one. Bounded by the next `U` change or tip. Fix: "until a cut is performed". Related: §8.7 step 7 evaluates a due cut at round end, possibly during a `WireMessage`, while §5.4 says it happens on `TimerFired`. The two give different transcripts.

**M6. Which `normal` does decay use?** Confirmed by reading. `t` is an order statistic over "the sampled peers", the next duration is computed at round end, and the next sample has not been drawn. `next_round_duration` takes `normal` as an input without saying which. `vote_model` needs one answer. Fix: compute at next round start, after the draw.

**M7. Run table bytes are ambiguous.** Confirmed by calculation. "`R` for root and item… for `r` in `3..R`, `T_r` root then item" has two R values: at K=32, 244 and 253. What is `T_r` root for `r` in 245..253? Continuing the DP gives `r·e'(a)`; stopping gives "none"; a third author writes two separate lists. Is `R` inclusive? The two-generator procedure would catch this, at the cost of a contract amendment during Stage B. Fix: one list per scope, inclusive of R.

**M8. `daemon-boundaries.md` §10 contradicts D17.** It still says "reset first and then forward the re-adds", with `ConnectBlockReset` as the mark. That file is uncommitted and predates v3. Update it when host work begins, including the mark sites in Section 3i.

### Low

- **L1.** §5.4 "With `auto_cut` off, an idle disclosure… has no other effect" conflicts with row 8, which still fetches.
- **L2.** §8.1 "No run exists at those points": after an idle cut that finds no active or retired bodies, a current-target Pending item can still have one. §8.3 handles it correctly.
- **L3.** `T_r` is not monotone against `e'(a)` (K=32: `T_4-T_3=63`, `e'(20)=17`), so a vetoed root run can qualify and later stop qualifying. It delays only, and FINAL latches on first qualification.
- **L4.** "256-bit intermediates" covers the recursion, not `v(y)` or `e'_K(y)`: `5^128` is 298 bits and the exact `e'` comparison needs a tail to the 16th power. Both generators need bignums.
- **L5.** The budget charges 1 unit per raw ID, while a historical poll encodes `E_e` fresh at about 2·ln(m) cell updates per ID. Unmeasured, and the bound still holds at a different constant. §12's saturation sentence should also mention hostile load, with no fair share.
- **L6.** §13 lacks: 8 connections can fill `P` with slow fetches until host timeouts.

## 3. Author's departures

**a. `T_r` round-up recursion: valid.** Confirmed by calculation with two implementations written from the span (Python bigints; C++ with a 256-bit product).

- **Check values.** All match, for K=3, 8, 16, 32, 64, 128, including `a`, `e'(a)`, `e'(K)`, both R and both `T_3`/`T_4`. K=4 and K=5 match my v2 R. K=8 first `T_6=564`. C++ and Python agree at K=16.
- **The proof.** The induction on ceilings is correct. `2^r` scaling gives `b·2^-(r-2)`, summing to `b` over `r>=3`. The floor costs nothing, since the distribution is of the integer statistic. Monotonicity in each `Y_i` holds, so the stochastic-dominance extension is sound. "Holds for every greater length" isn't needed for the budget: reaching a length above R passes through R.
- **Exact comparison.** An exact-rational tail gives the **same** `T_r` at every length tested (K=3, 4, 5, 8, 16 to R or r≈40–49, K=32 to r=12): no differences. Exact probability at each `T_r` never exceeds the per-length budget, with a worst ratio of 0.9997, so it is not loose either.
- **Determinism.** Attainability is preserved, since a ceiling never rounds nonzero mass to zero, so "least attainable" is well defined. `M` stays below 2^122 and products below 2^244. No float appears. Portability issues are M7 and L4 only.
- **Cost.** K in 3..64 took `8.3·10^10` transitions, as stated, and K=64 took 50 s here against the stated 42. K=128 alone is `1.5·10^9`.

**b. B3e with no sequence comparison: acceptable.** The loss is one item state on a rare race, and the body returns through `U` and row 3. The hole is on the other side (M3).

**c. K raised at a performed idle cut and a tip: sound.** Item state is discarded at a return step, and at a tip everything is. It also stops a node staying small while idle.

**d. `max_donor_claims = max(16, P/8)`: sound.** Catch-up works: one fast donor takes about M/4 records and the others take the rest, with refusals retried next round. L6 is the only gap.

**e. Override removed: breaks no owner-confirmed admission rule.** It strengthens them: no vote can cause admission, and no consensus rule is added. §7.5 gives the veto its exit, as `protocol-alignment.md` Q6 required. **The brief I received does not contain "bounded parking".** The nearest texts are `daemon-boundaries.md` §9 (host-side block parking on a sealed header) and the stack decision on work-based preconsensus parking. If the phrase means a host holding a refused body in its own bounded pool, or parking a block, v3 permits both: a later actual admission enters `U` through the journal (§§5.2, 7.3), and the core is unaware. Please confirm the wording if you meant something else. One consequence: with H2 as corrected, block parking's MISS path becomes routine for every node on a split tip, so its deadline cost should be measured.

**f. Local rejections count toward the quota: right, but reporting needs splitting.** M4.

**g. `sample_size <= 128`, built-in K in 3..64: sound.** Default K=32 and any K to 64 are covered. Beyond that a host builds a table, about `1.1·10^12` transitions as stated, on the order of an hour on one thread at the rate I measured. That is plausibly offline only, despite "at startup".

**h. T12_fifty and T16_loss `Changed` and conditional: acceptable with the condition resolved before the manifest**, as the map says. A frozen test can't contain "if". The class is undercounted (`T8_ten_sessions`).

**i. `TipChanged` after re-admission, one settlement mark: holds at `666033be0e`, with corrections to the reasoning.** Confirmed by reading.

- **`ActivateBestChain` (`validation.cpp:7761`).** `cs_main` and `MempoolMutex()` are held across the **inner** loop (from :7811), not "its whole loop" as DECISIONS says. The outer loop releases them between segments. Inside, `ActivateBestChainStep` runs `updateMempoolForReorg` (:7700), including re-admission through ATMP and `LimitSize` (`disconnected_transactions.cpp`, end of `updateMempoolForReorg`). The inner loop runs until the tip is no worse than where it started, so the disconnect and reconnect settle in one section. Further ascent comes in later sections. Each section is a consistent, settled state, so one mark per section is right, but "a deep reorg costs one reset" (§11.3) depends on the fixed slot coalescing them.
- **`MempoolMutex()`** is `m_mempool->cs` (`validation.h:1489`), the lock journal writes already need, so no new lock is required.
- **Invalidate and park: `UnwindBlock` (:8039), reached from both.** One `cs_main` + `MempoolMutex()` scope (:8090) covers all disconnects. Re-admission runs from a `Defer` at scope exit (:8104), so the mark must be written after it, by an RAII object declared before `deferred` (destroyed later) or inside the lambda. It must also be written when `disconnectpool.isEmpty()`, where the update is skipped, and on the `ret=false` path, where re-admission is off and the mempool has been cleared. No `UpdatedBlockTip` fires here, so the journal mark is the only signal. This is a strength of D17.
- **Other tip changes.**
  - `ActivateVerifiedFastSyncPivot` (:4135): `cs_main` asserted, a short mempool lock, no re-admission. ATMP needs `cs_main`, so nothing interleaves. Its else branch (:4149) calls `ConnectBlockReset` with no tip change, so a hook there would produce a false mark.
  - `LoadChainTip` (:9675): before mempool load, covered by §11.4.
  - Snapshot activation (:11712, asserts the mempool empty at :11379): needs a host mark, which DECISIONS omits.
  - `PreciousBlock` (:7989): reaches `ActivateBestChain`.
  - Only `m_chain.SetTip` sites are these; `ConnectTip` and `DisconnectTip` have the two listed callers.
- **Clears.** `pool.clear()` is at `disconnected_transactions.cpp:64`, and `m_mempool->clear()` at :7053, both inside these sections. §1.5 item 7's expansion rule has nothing to catch at this commit outside tests.
- **Mark position.** `importMempool` removals (:7579) precede the first `ConnectBlockReset`. If the owner reads the journal without the mempool lock, it can forward those as ordinary removals before seeing a tip mark. Write the first mark at the first mutation of the section, or read only after settlement.
- **System-error return (:7586, :7674).** No mark on an early return unless RAII. Fatal path, so low impact.

## 4. Retirement map

Counts are honest and names match. In this pass I read 7 Adapted and 5 Changed case bodies, and ran a script over all 104 for Pending use, convergence-style final assertions and fixtures with no body on the recovering node. Every Changed case read is accurately described. Among Adapted cases, 13 are not plain ports: the 9 idle-recipient cases plus `T9_full_mesh`, `T8_ten_sessions`, `T7_static` and `T13_pending_lambda`. The map looks correct for the primitive, harness and codec cases, which are most of the 84 Kept and Adapted, although I sampled those lightly. It is wrong in the node-behaviour band, and that band is where test authors will rely on it. See B7.

## 5. Stage B readiness: the rework risk

Step 1 stands as you said. This separates what a reversal would actually break. Costs are by reading the map, not measured.

### What an owner reversal or simulation result would invalidate

| Decision reversed or changed | Existing cases invalidated | New groups and oracles | Size |
|---|---|---|---|
| **D9, D10 [SIM]** (idle rules, return step) | T12_fifty, T16_loss, T8_ten_sessions; idle-recipient fixtures only if W-empty behaviour changes | T18 return-step part, T19 idle column, T29; `set_class_model` idle branches | **Largest. Touches the shared model** |
| **D1** (OUT start) | T8 awaiting family assertions | T17, T19; `set_class_model` | Medium, same model |
| **D8 [SIM]** | None directly | T27, part of T18; `constraint_model` | Medium, contained |
| **D6** (override returns, or H2 changes the answer) | `T10_wrong_body` adds cases | T33 inverts; T27, T31 gain cases; headers grow | Medium. Additive unless replacement touches §8.5 |
| **D13** (latch) | `T13_rootmatched_candidate`, `T13_node_fresh` | T30, T21; `vote_model` latch | Small to medium |
| **D12** (quota) | T12_height, T12_suspension, T12_pending | T35 | Small |
| **D15, D16** (a rejoin or a repair, if ever chosen) | T11 goldens and malformed cases, if a new wire kind | T32 or T23 | Small but cross-cutting. Mechanical |
| **D17** (a `TipSettled` event) | None | T36, T25; event alphabet and harness host | Small |
| **D11** (`s`, `Q`, table) | None | T13 vectors, table bytes | **Trivial.** Regenerate in minutes |
| **D7** (K=33) | Fixture constant in voting cases (`1+32`) | T13 unaffected: 33 is in the table | Trivial if the constant is named |
| **D14, D18** | None | T21 part, T34 | Trivial |
| **Sizing** | None by design | T26 asserts rules, not numbers | None |

### Safe to build now on provisional decisions

No listed decision changes these:

- The **22 Kept** primitive cases and the math lane.
- The **19 `Host_*`** harness ports and T15 machinery, once the event alphabet is taken as stable. Only D17 would touch it.
- **Wire codec:** T11 (3), `T12_wire_vector`, T23's literal-bytes half, all goldens. Only a rejoin or repair decision changes them, and the coordinator has provisionally chosen neither.
- **Run table:** two generators parameterized on `s`, `Q`, `beta`, `epsilon`. Fix M7 first.
- **Commitment and history:** T28, and T20 apart from idle interaction.
- **`capture_model`** (T22), T26 bounds, T24, T34, and `journal_model` (T25, T36), parameterizing the tip event.

### Build last, or behind a seam

`set_class_model` is the risk concentration: T17, T19, T29, T31 and T32 all share it, and it encodes D1, D9, D10 and §7.1. Build it after the owner and simulation answer, or with idle behaviour as one replaceable function. The same goes for T18's return step and T27's chains.

### Do first regardless

Fix M1, M2, M5, M6 and M7 and the map pass before oracles are written from the span, because oracles written "from the span alone" would otherwise encode an arbitrary reading of them. Each is a one-sentence amendment and can change the span hash cheaply now.

**Summary of the risk.** Roughly 40–45 of the 104 existing cases plus the commitment, capture, journal and table oracles carry essentially no decision risk. A reversal of the [SIM] idle rules would cost one shared model, 3 new groups and about 3 existing cases, plus up to 9 fixtures if `W`-empty behaviour changes. No reversal I can identify invalidates the primitives, harness or wire.

## Reproduction

Scratch scripts, not part of the tree, under `/private/tmp/claude-501/-Users-shammah-repos-lotus/61cd8ffd-454d-4c5b-854d-57df1fc8f9b2/scratchpad/`: `tr.py`, `tr.cpp`, `trgen.py` (recursion), `exactcheck.py` (exact-rational comparison), `split.py`, `split2.py` (expected rounds), `mapcheck.py` (map counts).

## v4 verification

Narrow check at daemon `52931ad887`, parent `bc37612471`, read from the commits. The span recomputes to `e1435f34…9b80` and the v3 archive to `7173ef43…74cd0`. Hand traces and scripts only; no node exists. [SIM] rules are out of scope.

**Result: ready for Stage B test and oracle authoring on the provisional decisions. No blocker remains.** Freeze still needs the owner's answers and the simulation. V1 to V6 below are small corrections to make first, or alongside the affected cases.

**Provenance.** Span, `CONTRACT.md`, `DECISIONS.md` and `protocol-alignment.md` Section 9 now consistently say that Q1 to Q6 and K=32 are the coordinator's provisional choices and that no owner answer exists. The remaining "owner rule" and "owner-confirmed" uses refer to the original brief. I corrected my sentence above, and one more in Section 5.

### v3 findings re-traced

| Finding | Result |
|---|---|
| **B7** | **Resolved as a blocker.** Script: 22/55/14/13, 104 names match. Four entries need small fixes: V1 to V3 |
| **H2 wording, 72%** | **Resolved.** §13, §7.6, D6, T33, Section 9 and the override note agree, including both sides and the independence assumption. Still High as an open owner question. See V6 |
| **N1** | **Resolved.** §11.3 discards charges and flags; §12, `limits.h` and `stats.h` agree; T35 pins it |
| **Departure f** | **Resolved.** Both mark kinds count toward `Q`; the report fires only on fault marks alone; §6.10 and §13 agree. A connection stopped early by refusals can't later report, which is the intent |
| **H8** | **Resolved.** §§1.5 item 7, 11.3 and DECISIONS match `666033be0e` as I traced it: inner loop, marks on every exit, the unwind `Defer`, fast-sync else branch, snapshot, first mark |
| **M1** | **Resolved.** Return step unconditional, `recovery_epoch` 0, §7.2 agrees |
| **M2** | **Resolved.** Row 1 registers an uncharged alternate, capped at `min(D,8)` |
| **M3** | **Resolved** by timer. See departure a |
| **M4** | **Resolved.** Open body now precedes the quota row; row 5 handles probation and suspension. No stale row numbers in span, map or headers |
| **M5** | **Resolved.** Stays due until performed; resync reschedules; §8.7 runs idle cuts from `TimerFired` only. Wording nit: "Only `TimerFired` performs an idle cut" should read "automatic idle cut", since `EpochCutRequest` also performs one |
| **M6, M7** | **Resolved.** Next sample's `N`; one list per scope, inclusive |
| **M8** | **Open by design.** The uncommitted `daemon-boundaries.md` §10 still says "reset first". DECISIONS now has the correct sites; update that file at host work |
| **L1 to L6** | **Resolved** |

### New departures

**a. `awaiting_admission_limit` timer: sound.** It cannot strand: the exit fires on a timer even when `D<3`. It can end a record early if `TxAdmitted` is delayed past 30 s, for example while a resync holds the journal. The cost is only item state: the body enters `U` and row 2 can reclassify it. A veto ending early delays nothing and creates no invalid state. A new claim in the gap can fetch again, and a host refusal of "already held" adds a refusal mark until the admission arrives. Bounded by one tip.

**b. Floating point in sizing: cannot reach consensus, roots or a vote's direction, but "never a vote" is overstated.** See V4. Run tables, thresholds, scores and goldens are integer. T15 compares processes of one build, so it is unaffected, and §6.8 states that cross-platform comparison must fix the policy.

**c. Empty cut counts as performed and clears due: sound.** Nothing is lost, since every way a deferred body can become eligible changes `U` or passes through a return step, which re-arms or reselects. It cannot spin: an empty cut leaves no active or retired body and does not re-arm itself, and a nonempty cut gives a nonempty `W`. One cost: with a large permanently deferred `U` and `min_cut_interval=0`, idle disclosures can drive `O(|U| log |U|)` cuts at the rate of received messages, outside the responder budget. Rare in practice, since it needs many bodies conflicting with `O`. Worth one T18 case.

**d. `T9_full_mesh` with `sample_size=8`: sound.** The built-in table covers it, K latches at 8, and rare-sample checks stand. It no longer tests the default K, and the 5 and 20 node runs still use `min(D,32)`. The cumulative-root assertion is the right form, including after rollover re-votes (compare V1). "At most one `FetchBody`… while no failure occurs" assumes no Pending FINAL-out, which the default 500 µs result delay makes unreachable here.

### Map: the 9 idle-recipient and 7 newly Changed cases

All were read against their bodies: `T9_three_node`, `T10_fake`, `T10_done`, `T8_awaiting…timer`, `T8_tip_reset`, `T8_same_peer`, `T8_awaiting…disconnect`, `T7_echoed`, `T12_pending_union`, `T9_full_mesh`, `T8_ten_sessions`, `T13_pending_lambda`. The 7 new `Changed` and the 9 overlap in 4 cases. Each still tests its original point, and each can be written as described except for V2 and the notes below. `T7_static`, also read, is V1.

- `T9_three_node` and `T8_same_peer` need a scripted peer beyond the live counts in the Nodes column, since their assertions say so.
- `T10_fake`: "fetched after the first fails" holds only on the `not_found` path. On `invalid`/matched the record ends at once (§7.3), so the second donor is never fetched. Don't assert that fetch there.
- `T12_pending_union`: scripted peers that omit `c` vote it OUT each round, so `W` empties and return steps recur. The union assertions still hold, but scripted cells should include `c` to keep the run in the nonidle path it claims.
- `T7_echoed`: "the root run is unchanged" is true only because it is zero. A round without success clears any run (§8.3). See also V3.

### New interfaces

- **`ResidualCell`, `ResidualTerm`, `FallbackInput`.** Consistent and bounded: borrowed, `max_cells` entries, one reserved workspace, about 2.4 MB at the cap. See V5 for which residual is lent. T26 should also feed all-empty and all-nonempty lists, because the zero and infinite logs they produce must not reach an unchecked float-to-integer conversion, which would break §12's rule on remote input.
- **Extension charged as it runs.** Work is bounded by the buckets, plus at most one item or one publication per step. Gaps are in V5.
- **56 B + 128 B.** Arithmetic checks: 184 B × 262112 is about 48 MB. Rows are admitted-only and reserved at construction. Consistent across §12 and T34.
- **§1.5 item 10.** Consistent with item 9 and `daemon-boundaries.md` §9: no core state, event or wire message, and bounded by the host. It answers my question on departure e.

### Corrections

All Medium, all one or two sentences, none needing an owner.

- **V1. `T7_static` asserts a false final state. Confirmed by trace.** It says "on quiescence… candidates equal to the 8 commons, each difference outside `W` everywhere". But once the commons freeze, §5.5 steps 2 and 6 return differences to `U`, and every node now holds them, so the next cut selects them IN and they freeze too. Use the `T9_full_mesh` form: same cumulative root and no record in flight. Assert "difference outside `W`" only before the first freeze. With a new final assertion, this entry is also `Changed`, not `Adapted`.
- **V2. `T13_pending_lambda` counts are off by one round. Confirmed by trace.** "First with `x` present (`count_in=1`, `x` Pending)" can't happen in the disclosing round: §6.6 gives no vote to an item first appearing after capture. Add a disclosing round, so counters read 0, then 1 in, then 1 out.
- **V3. Reply checks versus peeling. Confirmed by reading.** `T7_echoed` requires "no decode, no record, no `FetchBody`" for a `root_vote` equal to the captured root, but §6.7 says peel "at reply entry" and §6.6 doesn't say the check comes first. State the order in §6.7: checks that need no reference run before the peel. Otherwise the test and a span-only implementer disagree.
- **V4. Sizing can change whether votes exist. Confirmed by trace.** A short prefix or fallback leaves a reply undecoded, and §6.6 makes it abstain. The cells sent also change the refund, and so whether a later poll draws `resource_limited`. So sizing, and any platform variation in it, can change abstentions, runs and FINAL timing. It cannot flip a vote's direction or affect a `REPLY_MATCH`. §6.8, the `ResidualTerm` comment and T26's "malicious samples cannot change votes" overstate this, and a T26 author would assert equal votes that can't hold. Say instead: sizing cannot change what a decoded reply votes, only whether a reply decodes.
- **V5. Extension and residual gaps. Confirmed by reading.** (a) On a mid-run abstention no reply is built, so the upfront bound's refund is undefined. T34 needs one answer. (b) §12's table lists no row for cached cells or the staged extension, though byte accounting requires one. (c) The paragraph should be scoped to the active state, because §5.6 says historical service keeps nothing. (d) Exact extension units depend on the algorithm, so T34 should assert bounds rather than exact balances. (e) `residual_cells` says "this attempt's residual", while `zero_residuals` says pre-peel. Say pre-peel, or an estimator gets different inputs across implementations.
- **V6. For the owner's D6 question. Confirmed by calculation.** The override note says override would not help "a split with no majority". It also won't help a 65/35 split if its trigger is FINAL-in: an item run faces the same binomial at a tighter budget, so it needs at least the 3.3 million rounds of §13. A FINAL-in trigger helps only above about 72%, and a lower split would need a trigger on majority preference, which is a weaker condition. The seam claim is fine for where the core changes, but the note should say this.

### Remaining Highs

- **H2/D6: open owner question, stated correctly. Confirmed by calculation; simulation pending.** Build T33 behind its seam.
- **N1-class and other v3 Highs: none remain.**
- **D15 and D16: real limitations, stated accurately, provisional.** D15 confirmed by trace; D16's cost is an estimate.
