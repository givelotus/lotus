# Snowstorm paper and simulator against the contract and core: reconciliation

Written 2026-11-05 by an independent analyst. This file is analysis only: it does not amend the contract, and it changes no code, test, oracle or paper. "Verified" means I read the bytes or ran a check. "Inferred" means I reasoned from source or documents without running anything. No build or heavy run was made, because less than 20 GB of memory was free. The only things run were small Python field checks, kept in `/Users/shammah/repos/lotus-snowstorm-wt/scratch/paper-recon/`.

Unless stated otherwise, line numbers are:

- `S L…`: `docs/lotus-v2/snowstorm.md` at `49550d72ee` (v5.26). All the cited lines are identical at v5.25 (`d920717222`). v5.26 changed only §1.5 items 11 and 12, and the status lines.
- `P-core`, `P-ribbit`, `P-conf`, `P-eval`, `P-tim`, `P-lim`: the paper's `sections/core.tex` and `appendices/{ribbit,confidence,evaluation,timing,limitations}.tex`.
- `FH`: the simulator's `snowstorm_fountain.h` (`794fe869…`). `SIM`: `snowstorm_rateless_stream.cpp`, as I read it at `6949206e…` (see §1.3).
- Core paths are relative to `src/snowstorm/` at `16c6d70147`.

## 1. Identities

### 1.1 Specification

| Item | Identity | Notes |
|---|---|---|
| Contract named in the brief | v5.24, span `456f606e259091fd71c6fe7ea567aaeb52f68350ae3a3ee95d757af28d5d495a` at `795f2db505` | Verified. The hash covers the span including its markers and the trailing LF, which is how `check_frozen.cmake` hashes it. The archive is `archive/snowstorm-core-v5.24-span.md`. |
| Contract at the time of writing | **v5.26** at `49550d72ee` (2026-11-05 20:59), span `8822efcb3490f701eb24a30af839818b3fc6c4058b5deaa783bd92d65680d164` | The branch moved twice while I read it. v5.25 (`d920717222`, span `d50367bb…5530`) and v5.26 change only §1.5 items 11 and 12 (holding, loser drop, the frozen-body exemption). Since v5.13, no rule in §2–§8 has changed except two small §5.4/§7.1/§7.3 notes. The working tree's `snowstorm.md` was clean against HEAD. |
| Contract the core implements | v5.12, with v5.13 recorded | `CONTRACT.md` says "Contract v5.13 status" (span `28a967ae…`). The last behaviour commits follow v5.12 (`bef1fa3b02`, `8902b79948`), and `1e1f5b39e1` records v5.13. The v5.26 status line says the node and tests "neither has been updated for this text" (S L3). |
| Older spec tree (reference, unchanged) | `lotus-snowstorm-spec` at `1468e1c881`, `snowstorm.md` `f4968d2a…`, span **v1** `a8bf64af…` | Its contract is v1: hypergeometric LLR, `K=min(D,8)`, sessions. |
| `main`'s `docs/lotus-v2/snowstorm.md` | `4c8d4d8b…` at `0050589884` | The RatelessMiniblock design, which says it is "implemented & verified" (§2.2). |

### 1.2 Code

| Branch | Commit | Checkout | State |
|---|---|---|---|
| `snowstorm/node-impl` | `16c6d70147` (merges tests `d06140cd37`) | `/Users/shammah/repos/lotus-snowstorm-wt/impl` | Clean |
| `snowstorm/node-tests` | `d06140cd37` | `/Users/shammah/repos/lotus-snowstorm-wt/tests` | Clean; 432 `BOOST_AUTO_TEST_CASE` |
| `snowstorm/daemon` | `20870e7e8e` | `/Users/shammah/repos/lotus-snowstorm-wt/daemon` | The working tree is dirty (another agent: `txmempool.*` and one test). I read commits only. Its `src/snowstorm` tree `bd5bb74efd` is **byte-identical** to the core's tree at `16c6d70147`, through "import core at contract v5.13" (`8e53ee9fba`). The daemon includes only `snowstorm/v2/node.h` (`src/node/snowstorm_core.h:10`) and has no miniblock code. |

### 1.3 Paper and simulator

| Artifact | Identity | Status |
|---|---|---|
| latex repo HEAD | `5f1e2177e5` | The last snowstorm commit is `7b47fa1` (2026-10-26). **`main.tex` is modified and uncommitted, and `sections/`, `appendices/` and `README.md` are untracked.** No tags exist. |
| `main.tex` | `00d8703f…` | It sets `\paperversion{0.1}` and the date "31 October 2026". It has not changed since 2026-10-31 23:54. |
| Current sources | `core.tex` `e0bed20c…`, `ribbit.tex` `60b059ed…`, `confidence.tex` `d03f6a23…`, `evaluation.tex` `bef73493…`, `timing.tex` `2c9f97a2…` | Modified 2026-11-05 20:26. They carry the decoder-correction notices and the recovery study. |
| Pre-correction copy | `.scratch/pre-gf64-correction-20261101-221435/` with `SHA256.json`: `main.pdf` `80d88c7f…`, `snowstorm-core.pdf` `cdf451fb…` | Verified. It differs from the current sources only in `core.tex`, `evaluation.tex`, `timing.tex`, `ribbit-sizing-results.tex` and `tps-results.tex`. **`ribbit.tex` is byte-identical**, so the paper's decoder specification never had the bug (§4.4). |
| Tracked simulator in the paper directory | `snowstorm_async_msg_sim.cpp` `fa66007c…`, committed in `19f310a` (2026-10-26) | **A different, older simulator.** It implements "1-hash-per-frame RatelessMiniblock" frames of 32 cells and an "ξ-regularized hypergeometric supermartingale" (lines 20–33). It is not the simulator behind the corrected results. |
| Recovery study simulator | `corrected_sweep_20261101/` under `~/.gemini/antigravity/brain/81ca0285…/scratch/.scratch/tps_scaling_20261031/`: header `794fe869…` ✔, binary `snowstorm_rateless_stream_128k` `7e9e2c07…` ✔, `memguard_exec.py` present, decoder table `calib_v=2` digest `0x67c203c1a0a0dcdf_d041bd4b13254b9b` (from the report, not recomputed) | The linked files exist. All 18 result files in `audit.json` match their hashes. |
| Recovery study source | It was `6949206e…` (the report's hash), and matched when I first checked. **At 2026-11-05 21:05:56 it was overwritten in place.** It is now `a66ed784…`, and no copy with the study's hash exists under the evidence root or the latex scratch. | **Provenance hazard.** The binary `7e9e2c07…` survives. I read SIM line references before the overwrite: the overwrite added lines, and my readings are from before that shift. |
| Report | `.scratch/recovery-evidence-20261105-202410/original-report.md` `8559729f…` | Read in full. Two of its claims disagree with the source (§3, notes a and b). |
| Original handoff | `.scratch/handoffs/lotusd-snowstorm-orchestration.txt` `4347aeb2…` (2026-11-01 16:40) | The "v0.1 handoff". Its sizing guidance (the 16-cell floor and the 7/100 TPS findings) predates the decoder correction. |

**Which artifacts are "published v0.1".** Confidence: medium on what the artifacts are, low on whether they were ever published.

- Nothing Snowstorm-related is under `/Users/shammah/repos/lotus-papers-site/` (last commit `963d4e6`, March 2026). No repository has a tag, and every PDF is git-ignored.
- `main.tex` stamps every build "Version 0.1, 31 October 2026", **including the post-correction builds**. The current `main.pdf` (`72dfd4b2…`), `snowstorm-core.pdf` (`0ee5423f…`) and the recovery snapshot `main.pdf` (`46392238…`) all print "Version 0.1".
- The v0.1 artifacts that predate the correction are:
  - `papers/snowstorm/snowstorm.pdf` (`2ee3f3cd…`, 2026-10-31 23:58), the earliest v0.1 build;
  - the pre-correction snapshot (`80d88c7f…` and `cdf451fb…`, 2026-11-01 16:46), which carries a source manifest.
- Treat those as the v0.1 artifacts to preserve. Because the current builds also print "Version 0.1", a v0.1 label alone no longer identifies a single document (question Q3).

## 2. The architecture actually implemented

**Verdict: the contract and the core are fixed-K POLL with in-reply fallback. There are no miniblock streams, no cross-peer coupled decoding and no adaptive hypergeometric sampling.**

- **Sampling.** K is latched at `min(D, sample_size=37)` and is at least 7. It is drawn uniformly without replacement each round (S L725, L733, L735; `include/snowstorm/v2/node.h:39`).
- **Messages.** A POLL carries the poller's dense prefix or probe cells. The reply is REPLY_MATCH, REPLY_DIFF, a REPLY with a fallback prefix, or REPLY_ABSTAIN (S L349–357, L414–432).
- **Decoding** happens within one reply against the poller's `Ref` (S L473). Retained-reply rescue is rate-limited (S L477).
- **Confidence** is a binomial gate `a_K`, an integer lattice score `e'_K` and exact run thresholds `T_r` (S L870–914). It is not hypergeometric.

**Where the "32-cell miniblock streams, coupled decoding, adaptive hypergeometric sampling" description comes from.** It is the pre-contract design. All of the following describe it:

- `main`'s `docs/lotus-v2/snowstorm.md` (`4c8d4d8b…`). Its status says "implemented & verified in `lotusd` (`src/net/v2_protocol_handler.*`, …)". Its line 27 has "seeded random 32-cell partition", line 29 "Cross-Peer Coupled Peeling", and §6.1 "Adaptive Hypergeometric Peer Sampling (K_t)".
- The same text, preserved in `docs/lotus-v2/research/snowstorm-superseded-designs.md` (L35, L37, L192, L302–329).
- The banner of `docs/lotus-v2/mempool-reconciliation.md`, dated 2026-10-24 ("Production Protocol Specified … miniblock … hypergeometric peer sampling"). The contract adopts only that file's §§1–4 lifecycle and rejects its identifiers, Merklix zoom, Avalanche voting and wire commands (S L38).
- The paper directory's tracked `snowstorm_async_msg_sim.cpp`.
- Partly, contract v1, which has hypergeometric LLR confidence with a plug-in `M1hat` but rateless-IBLT sessions rather than miniblocks. Its code survives only for the frozen v1 suites (`src/voting.cpp:67-74`; porting ledger, "Superseded by the node").

**It is superseded.** The contract says it "takes precedence over historical Snowstorm descriptions" (S L11, L38), and that `main`'s file "describes an earlier mechanism … it is simply not this core" (S L23). The banner of `mempool-reconciliation.md` and `main`'s status line are still stale: they call a superseded design production and implemented.

**The paper's current design is the same family as the contract.** P-core L52 has fixed K sampled uniformly. P-ribbit L85–104 has a one-shot POLL with MATCH, DIFF or fallback in the reply. Its "Ribbit" (P-ribbit L6–34) is the **same construction** as contract §2/§4: the same field, the same 28-byte cell `(c, s1, s3, s5)` and the same integer rateless-IBLT schedule. The recovery simulator's `FH` implements that same field, cell and schedule:

- **Same, by run:** porting ledger L60–62, 17,290 records with 0 mismatches against the daemon.
- **Same, by my reading:** `FH` L437–475 against S L181–185.

## 3. Mapping: contract and core against paper and simulator

"Same" means the same mechanism, not the same numbers. Confidence formulas, calibration tables and performance figures are attributed to their source in each row and are never combined.

| Topic | Paper / simulator | Contract / core | Verdict |
|---|---|---|---|
| **Sample size K** | **Paper:** `3≤K≤D` (P-core L52). **Sim:** evaluated at `K=32, D=128, N=500` (report §1.2). | `K=min(D,37)`, latched, lowered only when `D` falls; `D<7` opens no round (S L725, L733). | **Intentional.** D7 and D13 (`docs/DECISIONS.md:194`). The floor of 7 is an owner decision. |
| **β and the null** | **Paper:** `p0=(1+β)/2`; assumes `β_adv<1/3`; tables at `β=1/5`, `ε=1e-9` (P-core L52, L85; P-conf L28, L88). | `p0=(1+β_max)/2` with `β_max=1/5` "a parameter of that bound, not a liveness claim" (S L872). `ε=1e-9` in the built-in table. | **Same null.** The contract's liveness claim is about 10% hostile peers (S L1217), not <1/3. |
| **Success gate `a_K`** | `a_K=min{y: Pr[Bin(K,p0)≥y]<1/2}` (P-core L86; P-conf L33). | Same definition (S L874). | **Same.** |
| **FINAL-in gate** | None beyond `a_K`. | `g(K)=max(a, ⌈5K/6⌉)`, 31 at K=37 [SIM] (S L876). | **Intentional.** Recorded at S L876 and L896. It only removes qualifying paths. |
| **Preference update** | Paper: a counter moves when more than K/2 vote for a side (P-core L75). | Reversed hysteresis `t_in/t_out`, cap 2. A conflict rule with a plurality floor, cap 8, and a tie coin [SIM] (S L749–868). | **Intentional.** [SIM] rules; D19 for the coin. |
| **Confidence formula: paper** | `e_K(y)=-ln Pr[Bin≥y]`, a real number. `T_r` is the least attainable score with null mass `≤ b·2^-(r-2)`, `r≥3`, certified by exact rationals (P-core L89–98; P-conf L49). | — | Kept separate. |
| **Confidence formula: simulator** | A cached DP `T_r` at K=32, `R_item=253`, `R_root=244`. Its "strict upward" rounding fails above K=32 (porting ledger L72, finding E). | — | Kept separate. Rejected for porting (ledger #13). |
| **Confidence formula: contract** | — | `e'_K(y)=⌊2^4·(-log2 tail)⌋`, an integer. `T_r` comes from an integer recursion with `Q=2^120` and upward rounding. Budgets are `ε/2` per item side and `ε` for the root (S L878–896). Run-table digest `6efe908b…95b2` for K=3..64 (porting ledger, Stage B). | **Intentional.** D11. **Do not combine** it with the paper's real-valued `T_r`. The K=32 row's `R` values (244, 253) match the simulator, but the `T_r` values differ by construction. |
| **Field, cell, schedule ("Ribbit" vs "Integer Rateless IBLT")** | P-ribbit L11–34; `FH` L384–475. | S L150–152, L170–185; core `gf64.cpp`, `cell.cpp`, `schedule.cpp`. | **Same construction.** The simulator's index range is capped at 74,894, with a sentinel bug (ledger L68); the contract allows indices to `2^39-1` and caps a message at 74,892 cells (S L359). |
| **Quadratic solver** | **Paper:** the standard even-degree method with `θ=z^61`, verified (P-ribbit L54). **Sim (legacy):** a defective basis (`FH` L322). **Sim (fixed):** correct. | S L152; core `gf64.cpp:336-341`, `field_tables.h:44-60`. | **Core: correct, and always was.** The simulator had the bug (§4.4). |
| **Pair classification** | **Paper:** `c∈{-2,0,+2}`, one δ, verify `s5`, schedule inclusion and signs (P-ribbit L42–50). **Sim (legacy):** the `c=0` branch is wrong (`FH` L930, L971–979). **Sim (fixed):** correct. | S L174–179; core `cell_decode.cpp:29-46`. | **Core: correct.** The simulator had the bug. |
| **Peeler** | **Paper:** a worklist, a per-pass claim ledger, no iteration cap (P-ribbit L62). **Sim:** a one-shot working copy; the retained residual is mutated; claims are not rechecked against the original cells (ledger #11, finding B). | S L191–197: raw cells immutable, decode audit, hostile-input checks. | **Intentional.** The core's peeler is stricter, and the simulator's peeler is not ported. |
| **Poll shapes** | Prefix, plus a sparse probe at `2^k−1`. The first prefix is 1 cell (`exp_poll_min_cells=1`). | Prefix mode 0, probe mode 1 `{0}∪{2^j−1}`, cumulative mode 2 (S L357). `poll_floor_cells=1` (`sizing.h:81`). | **Same**, plus mode 2 for catch-up. |
| **Fallback and rescue** | The fallback travels in the same response. Rescue can find bodies but can't add or upgrade votes (P-core L66–68; P-ribbit L100–104). The simulator rescues without a rate limit. | Same rules (S L428, L473–477). Rescue is limited to 1 retry per `rescue_interval=125 ms`, one per call (S L477–479). | **Same semantics.** The rate limit is an intentional difference (S L479). |
| **Reply sizing** | **Sim FB128_Q90:** `m = clamp(max(2n, S90(|Δcard|), S90(peeled+2), min(128, S90(|R|+|R'|)), S90(MLE δ̂)), 1, MAX)` (SIM, historical responder path L6940–6975; report D4 §2). | `min(room, max(fallback_floor_cells=16, fallback_cells))`. The built-in uses `d = max(gap, peeled+3 or 3, MLE)` and `required_symbols(d)=⌊13d/16⌋+8` (S L490; `sizing.cpp:23-26, 88-100`; `node_responder.cpp:446-466`). | **Same structure, with different constants and no calibration.** The contract says the policy is open (S L483). Ledger #17–18 rejected 16- and 64-cell floors on the *earlier* evidence. No recorded decision addresses 128/q90 under the corrected decoder. See §4.8. |
| **Decoder calibration table** | **Sim:** `calib_v=2`, quantiles 5%–100% in 5% steps, 2000 trials per grid point, grid `{0..64} ∪ round(64·1.1^k) ≤ 4096`. Its header records the decoder version, the field polynomial, the schedule version, the grid digest, the seed and a contents digest (`FH` L1537–1560, L1595–1650). | None. `SizingModel::digest()` is all zero for the built-in (`sizing.cpp:31`) and isn't exposed in `Stats`. | **Missing in the contract.** Don't import `calib_v=2`; regenerate for the core peeler (§4.5). |
| **Confidence calibration table** | Sim: the cached DP `T_r`, keyed by magic and `G` only (ledger #12–13). | The canonical bytes have a tag `snowstorm-run-table-1`, `s`, `β`, `ε` and the K range, plus SHA-256. Two generators must agree (S L910–912). `Stats.run_table_digest`. | **The contract is better.** This is a different kind of table from the decoder calibration, and the two must stay separate. |
| **Ordinary admission** | Into `U`, not the epoch (P-core L36; `exp_open_u_admission=1`). P-core L157 says the paper's earlier tables used a model where admissions joined the epoch. | Into `U` (S L223, L286). | **Same.** The earlier results don't apply. |
| **The cut** | Capture all of `U`'s eligible membership (P-core L38). SIM `cut_open_u_into_idle_working_epoch` (L2686) cuts only when idle, **skips FINAL-out IDs** (`& ~final_out_bits`, L2693) and skips effective-OUT conflict IDs. | Idle cut with triggers, a cut rate and pacing. **The return step returns retired (FINAL-out) bodies and discards all item state** (S L274). The losing side of a conflict becomes active, stored OUT (S L286, D6). | **Divergence: FINAL-out retention at idle cuts** (§4.2). The rest is intentional (D6, D10). |
| **Freeze** | Root run qualifies, `W≠∅`, no FINAL-in item Pending (P-core L107). | Same, plus "no resync pending" (S L1035). | **Same.** |
| **Frozen batches and overlays** | Immutable until the tip; `O_k=∪E_i` (P-core L44–46). | S L290–303. `Frozen` carries `E_k` rather than `O_k` (S L303, recorded). | **Same.** The event shape is an intentional difference. |
| **FINAL lifetime** | "FINAL decisions are immutable for the item lifetime" (P-core L92). SIM keeps FINAL-out until rollover. | Same sentence (S L918), but "an idle cut … end[s] the lifetime". | **Divergence**, as in the cut row. |
| **Historical service** | An ahead responder serves the batch read-only. A behind responder abstains. No Snowstorm repair across a prefix split (P-ribbit L87; P-lim L10). | The state is selected by prefix root, with the epoch only a hint (S L420–423). Read-only, no fetch (S L307, L430). Adds catch-up §6.11 and collision repair §6.12. | **Same service semantics.** Catch-up and repair are intentional additions. |
| **Difference estimation** | `|Δcard|` is a lower bound. A failed peel gives `≥ peeled+2`. An empty cell is not an upper bound (report D3). | `|Δcard|` is a lower bound (S L489). A failed peel gives `≥ peeled+3` on honest cells (S L488). Empty cells are lent to the MLE, but **no text says they aren't an upper bound** (S L490). | **Same principle.** `+3` against `+2` is intentional: with a correct decoder, a stuck cell holds at least 3 items (ledger finding F; `difference_floor.h:26-32`). |
| **Backlog metrics** | Required: backlog, oldest waiting age, decode failures, unfinished epochs as censored data (P-eval L258; P-tim L35; report D4 §3). | §10 has no such fields (S L1055–1059). | **Unintended gap** (§4.7). |
| **Round timing** | `4×` the `a_K`-th reply estimate, never shrinking within a tip, with backoff (P-core L142). | `deadline_factor=4` (`node.h:41`). Growth and decay, capped at 16 s; late records (S L497–521). | **Same base.** Decay is intentional (D14). |
| **Exclusions** | Elias–Fano on fallback, bitmap or rank on DIFF (P-core L148). | raw, bitmap or rank (S L386). | **Intentional** (ledger #20). |
| **MATCH proof** | Sim: a zero proof above 8192 slots (ledger finding "Shortcut equivalence"). | Always a nonce-keyed proof (S L404). | A limitation of the simulator. |

**Performance figures, by source. None of them transfers to another source.**

- **Paper recovery study** (SIM `6949206e`, binary `7e9e2c07`, FB128_Q90, N=500, D=128, K=32, 250 TPS, honest, 120 s, two seeds):
  - median epoch duration 2,340–2,538 ms;
  - final fallback decode failure 0.88–2.74%;
  - reconciliation bytes 2,021–2,102 B (sent plus received) per committed transaction;
  - not every pre-specified gate passed (P-eval L237–239).
- **Ledger reruns with the corrected decoder** (simulator `59341403…`, 100 TPS): Arm A 168.12 KB/s; a 16-cell floor +5.3%; a 64-cell floor +39.9% (porting ledger, finding D).
- **Contract node figures** are cut-pacing latencies and freeze counts (S L259–268, §13), from the node.

Notes on the report:

- **(a)** Report D4 §2 gives "128 cells (3,072 B)". SIM `BYTES_PER_CELL=28` (L277), so 128 cells are 3,584 B. The paper doesn't repeat the figure.
- **(b)** Report D3 §2 gives the calibration grid as `{1,2,4,8,12,16,24,…}`. `FH` L1559 gives `{0..64} ∪ round(64·1.1^k)`.

## 4. Requirement status

Each needed change is classified as one of: **A** agreement semantics; **W** wire change; **B** implementation bug fix; **P** tunable operating profile; **T** tests or documentation only.

### 4.1 Ordinary admissions stay outside the working epoch until its cut: **satisfied**

- **Contract:** S L208 (`U` is outside every advertised set, root, cell and capture), S L223, S L286 ("Arrivals after a cut stay in `U`"), and the worked case S L311–324.
- **Core:** `node_sets.cpp:198` (`admit`) sends an ordinary body to `U`. Only a live current-epoch target (§7.4 row 1) activates.
- **Tests:** `T17_ordinary_arrival_changes_no_root_cell_vote_capture_or_run`, `T18_no_assignment_by_admission_itself`, `T18_nonidle_request_declined_and_arrivals_after_a_cut_stay_open`, `T18_completeness_with_no_age_filter_or_count_limit`.
- **Daemon:** it forwards mempool admissions as journal `TxAdmitted` events. Inferred from `snowstorm_host.cpp`; not traced line by line.
- **Change:** none.

### 4.2 Frozen-item state kept for the epoch's lifetime; cleanup must not reset decisions: **partly satisfied; one semantic divergence**

**Frozen batches.** Satisfied.
- **Contract:** S L239, L301.
- **Core:** frozen bodies are never reclassified (`node_sets.cpp` removal of the frozen class).
- **Tests:** `T20_batches_immutable_under_removal_and_later_voting`, `T20_memory_excludes_per_epoch_copies`.

**Memory cleanup.** Satisfied.
- The core has no paging of item state. `items_` entries end only with a lifetime: removal, freeze, idle cut or tip.
- The simulator's bug (`release_inactive_slot_pages` resetting `is_final`, report §5.1) has no counterpart in the core.

**FINAL decisions within one epoch number.** This diverges.
- **Contract:** the return step of every performed idle cut "returns all active and retired bodies to `U` and discards all item state". Any `final_in_waiting` record ends, and "The epoch number does not advance" (S L274; S L918, where "an idle cut … end[s] the lifetime").
- **Core:** `node_idle.cpp:65-99` (`items_.clear()`, retired→open).
- **Simulator:** keeps FINAL-out until rollover. Its idle cut excludes `final_out_bits` (SIM L2693), and the bits clear only at the freeze (SIM L2625).
- **Recorded rationale:** S L274–278 and D10 (`docs/DECISIONS.md:197`): avoid "v2 stranding", where retired and active-OUT bodies wait for the tip.
- **Consequences:** a FINAL-out body re-enters at the next idle cut, stored IN, with fresh counters. A FINAL-in Pending decision is dropped while `W` is empty.
- **This is the owner's call (Q1).**
- **Class: A.** Wire is unaffected.
- **Tests affected if the rule changes:**
  - `T18_return_step_is_unconditional_with_recovery_epoch_zero`
  - `T27_veto_exit_by_idle_cut`
  - `T38_pair_alone_waits_in_u_through_an_idle_cut_and_a_tip_clears_it`
  - `T19_frame_votes_before_the_cut_are_discarded_by_it`
  - `T18_a_reply_after_a_return_step_that_selects_nothing_decodes_against_the_new_reference`
  - the oracles `cut_model` and `vote_model`

### 4.3 Historical replies decode against the correct captured scope, set and indices: **satisfied by construction; one test gap**

- **Scope.** Every reply echoes the 82-byte header, which holds the tip, epoch, prefix and `poll_id`. A mismatch makes the slot terminal (S L343, L446). Late replies are discarded (S L450).
- **Set.** A historical responder encodes raw `IDs(E_e)`, uses root `ρ(O_e)` and sends no exclusions (S L422). The core does this in `node_responder.cpp:469-472` (`encode_ids(raw, prefix…)`).
- **Indices.** REPLY cells are always the dense prefix `[0,m)` (S L357). The simulator's defect was in its `shared_poll_indices` path (argon handoff, "repaired historical REPLY_CELLS/shared_poll_indices path"). The contract's wire can't express a non-prefix reply, so that defect has no counterpart.
- **Poller side.** A REPLY peels against the current `Ref` with one invariant residual. A DIFF checks against the captured `A_cap` (S L462–475).
- **Tests:** `T20_historical_polls_answer_batches_read_only`, `T34_historical_service_stages_nothing`, `T46_every_retained_overlay_root_matches_over_its_own_ids`, `T43_a_short_reply_decodes_against_the_frozen_ids`, `T22_capture_survives_live_set_change`.
- **Gap, inferred:** no test sends a poller a fallback REPLY from a historical-state responder whose epoch number differs from the poller's, and checks the decode and votes. **Class: T.**

### 4.4 Corrected GF(2^64) solver and pair classification, with independent vectors: **the core is correct; fixed vectors are missing**

**What the correction was.** There were two simulator defects in `FH`, both switched by `g_fix_gf64_solver` and present in every copy (ledger finding A):

1. **The quadratic solver's table.** `GF64Tables` builds the solving basis by elimination but skips pivot row 61 (`if (!fix_solver && r == pivot_tr1_bit) continue;`, `FH` L322). My independent Python port (`gf64_check.py`) shows the effect:
   - Columns 58 and 63 get no pivot.
   - 990 of 2000 random trace-0 `D` are rejected (49.5%).
   - The fixed table rejects 0.
   - Because `solve` verifies `u²+u=D` (`FH` L373), the bug gives false rejections, never wrong roots.
2. **The `c=0` (opposite-sign) pair.**
   - `classify_cell_fast` tested `s5 == s1²·s3` (`FH` L930). For a real pair this is `e1^5+e1^3e2 = e1^5+e1^3e2+e1e2^2`, which needs `s1·(xy)^2=0` and so is never true.
   - My check: 0 of 500 genuine pairs passed the legacy test, and 500 of 500 passed the invariant `s1·s5 = s3² + s1³(s3+s1³)`.
   - The legacy `finish_solve_pair` for `c=0` also skipped the `s5` check (`FH` L971–979).
   - The fix applies the `c=±2` invariant and solver to `c=0`.

**Effects.** The decode rate, the frozen sizing table (since replaced by `calib_v=2`) and every earlier sizing and throughput result describe the defective decoder (P-core L154–156; P-eval L4–5). The paper's *specification* (`ribbit.tex`) is byte-identical before and after the correction, and already prescribed the correct method.

**The core never had either bug.**
- **Solver.** `trace` is bits 61⊕63 (`gf64.cpp:329-334`). `SOLVE_TABLE` uses the θ=x^61 construction `a_i=Σ_{j>i}θ^{2^j}` (`field_tables.h:44-60`). `solve` verifies the root (`gf64.cpp:336-341`).
- **Pairs.** `decode_pair` takes `count∈{-2,0,2}`, uses one δ for every sign case, and checks `s5`, both schedule inclusions and the sign sum (`cell_decode.cpp:29-46`).
- **My port** of the core's table construction to Python disagrees with schoolbook arithmetic on none of 3000 trace-0 and 3000 trace-1 inputs (`core_port_and_vectors.py`).
- **Ledger finding A:** the corrected simulator and the daemon decode at equal rates at every listed point.

**Existing regression coverage.** All of it is randomized, and the acceptance tests use an independent oracle.
- **Acceptance tests,** against `test/oracle/field.cpp`, which uses schoolbook multiplication and an iterated-squaring trace and shares no production code:
  - `T1_million_distinct_pair_solves` (`kept/field_tests.cpp:149`)
  - `T1_million_each_trace_class`
  - `T2_exhaustive_small_sign_reference_cells`: every sign/reference mask, `c=0` included, for IDs 1..8, plus 10,000 random signed pairs (`kept/cell_tests.cpp:64-97`)
  - `T2_reject_million_scale_high_degree_and_random_cells`: every decode is rechecked by `oracle::verifies_decode`
- **Math-lane guards** in `test/v2_math_decoder_guard_tests.cpp`:
  - `solver_solves_every_solvable_quadratic`: 4M inputs and every single-bit `x`
  - `every_signed_pair_is_classified`: 300k inputs, all three sign shapes
  - These build their inputs with production `gf64::square`, so they check themselves but are not independent.

**Missing: fixed known-answer vectors.** I drafted a candidate file from an independent Python schoolbook generator:
- **File:** `/Users/shammah/repos/lotus-snowstorm-wt/scratch/paper-recon/gf64_vectors.json`, from `core_port_and_vectors.py`.
- **Contents:** 16 trace-0 `D` with their minimum roots (8 of them rejected by the legacy simulator table), three trace-1 inputs (θ, x^63, θ⊕5), 12 pair cells at `c=-2/0/+2` with expected items, and 6 negative `c=0` cells that pass the legacy test and fail the invariant, so each must be Undecodable.
- **Before freezing:** check it against a second independent implementation, such as Sage/PARI or the Python `galois` package. Add the single-bit inputs for bits 58 and 63.
- **Owner:** the test lane, in `test/v2/acceptance/kept/{field,cell}_tests.cpp` or a new vectors header. Optionally the contract can list them as goldens in §2/§4.1.
- **Class: T.** The core needs no change.

### 4.5 Decoder calibration separated from reply sizing; caches identify decoder, schedule and table version: **the interface is separated; calibration and identity are missing**

**Satisfied.** The interface separates the coding model `SizingModel` (`required_symbols`, `decode_probability`, `digest`) from the decision `SizingPolicy` (`include/snowstorm/v2/sizing.h:86-112`; S L485). The confidence run table has a proper identity (S L910; `Stats.run_table_digest`).

**Gaps:**

1. **The built-in model is not a calibration.**
   - It is `⌊13d/16⌋+8`, and `decode_probability` is a 99/100 step (`sizing.cpp:23-30`).
   - Its comment claims "at or above the ledger's q99 for d from 8 to 4096".
   - Against the ledger's own daemon quantiles it falls short at d=32 (34 against q99 35) and d=64 (60 against 61).
   - **Class: B** for the claim; **P** for the formula.
2. **No quantile is chosen.** The quantile is implicit in the model. The paper's principle needs `S_q(d)` with `q` chosen by the policy. **Class: P.**
3. **No identity.**
   - The built-in digest is zero and isn't in `Stats`.
   - The contract should require a sizing table's identity to name the field polynomial, the cell format, the schedule law version, the decoder or peeler revision (including the claim limit), the grid, the trial count, the quantile convention, the seed and the generator commit. `calib_v=2`'s header is a good model (`FH` L1537–1560).
   - Its v1-upgrade path, which guesses the decoder version from `S(16)` (`FH` L1724–1730), and its working-directory loader should not be copied.
   - **Class: P** in the contract, **B** in the core plumbing.
4. **Text missing in the contract.** "A q90 lookup at an estimated difference is not a 90% end-to-end decode probability" (report D3 §2). **Class: T.**

### 4.6 Cardinality difference only a lower bound; an empty probe cell not an upper bound: **satisfied in code; one clause missing**

- **Contract:** S L489 (cardinality) and S L488 (failed peel, honest cells only). Nothing about empty cells. **Add the empty-cell clause. Class: T.**
- **Core, `fallback_cells`** (`sizing.cpp:91-99`):
  - `d = max(gap, peeled+3 or 3)`.
  - The MLE can only *raise* `d`.
  - `probe_bracket` is ignored.
  - An estimate that is censored or empty falls back to `2·poll_cells` when any residual is nonzero.
  - So no empty cell lowers the reply.
- **Hardening, optional.** `estimate_occupancy` returns `empty`, meaning d=0, when the index-0 residual is zero and every other residual is zero too (`occupancy_estimate.cpp:51-54`). The built-in discards it, but a host-supplied `SizingPolicy` could treat it as exact. Document this in `occupancy_estimate.h` and the §6.8 clause. **Class: T.**
- **Tests:**
  - `T22_equal_sizes_with_nonzero_difference_decode_and_get_no_minimal_reply`
  - `T26_forged_cells_give_the_same_peeled_plus_three_with_no_effect_beyond_sizing`
  - `T26_all_empty_and_all_nonempty_residuals_are_safe`
  - the math tests `index_zero_recognizes_empty_and_forged_differences`, `floor_is_neither_a_forgery_proof_nor_an_exact_value` and `forged_patterns_steer_the_estimate_up_to_the_caller_bound`

### 4.7 Bounded memory; report backlog, oldest waiting work, decode failures and unfinished epochs: **memory bounded; reporting mostly missing**

**Memory is bounded.**
- **Contract:** S L1117–1168.
- **Tests:** `T12_state_stays_bounded_through_256_admit_and_remove_cycles`, `T20_memory_excludes_per_epoch_copies`, `T12_admission_capacity_is_atomic_and_removal_releases_space`.

**Reporting.** What exists and what is missing:

| Metric | Core `Stats` (`include/snowstorm/v2/stats.h`) | Daemon `getsnowstorminfo` (`20870e7e8e`) | Gap |
|---|---|---|---|
| Open backlog size | Per-body class (L19). The host counts it. | `bodies.open` (`snowstorm_host.cpp:4059`) | — |
| Age of the oldest open body | No admission time is kept | None | **Missing** |
| Unfinished epoch: start time, elapsed, rounds | Only the epoch number and the current round's start (L76–83) | None | **Missing** |
| Epoch duration and batch size | `BatchObservation` has a size but no time (L53–58) | `batches` | Duration **missing** |
| Fallback decode outcomes (full / partial / none; rescue completions) | Per-slot state only, which doesn't distinguish an undecoded vote from a decoded one; `rescues_deferred` | None | **Missing** |
| Latency from admission to freeze | — | `admit_to_freeze` p50/p90/max, completed items only (`snowstorm_host.cpp:4291-4302`) | Unfinished items aren't reported alongside it |
| Operating-envelope alert | — | None | Host policy (report D4 §3) |

**Class:** B or P (observability). It is not A and not W. It needs §10 text and the core fields; a host could track the oldest open age itself from mempool entry times.

### 4.8 The 128/q90 sizing principle: **translate it; don't import the numbers**

**The construction.** The coding construction matches the paper's tested sketch: the same field, cells and schedule, and a correct decoder. But the core's peeler, claim limits, index range, wire framing, sizing inputs, `K=37`, exclusion codecs and rescue rate all differ. So the decoder calibration can be regenerated and compared with `calib_v=2` at its grid points, as a consistency check. The operating profile (floor 128, q=0.90) is evidence only for the simulator's protocol. The corrected decoder makes the simulator's single-reply decode rates comparable; it does not make its epoch dynamics comparable.

**What the principle means for the core:**

1. Calibrate `S_q(d)` with the core peeler for `q ∈ {.5,.75,.9,.95,.99}` with the identity of §4.5. Ship it as an embedded table with a hash test, with the generator in-tree (`contrib/bench/snowstorm/` or `src/snowstorm/bench/`).
2. Set the fallback to `max(fallback_floor_cells, S_q(d̂))`, where `d̂` is a lower-bound-respecting estimate. Keep `poll_floor_cells=1`.
3. Choose `fallback_floor_cells` and `q` from daemon-level runs, or from a §9-conformant simulator driving `SnowstormNode`. Use matched burst and pause recovery cases as in P-tim L26–36 and P-eval L258, and report censored backlog.
4. Until then, the default is the owner's choice (Q2).

**Wire:** none. A 128-cell REPLY is 3,724 B, against `B=2^21` and a cap of 74,892 cells (S L359). **Agreement:** none. Sizing cannot change roots or decoded votes, only abstentions and timing (S L485). **Class: P.**

## 5. Change list, by dependency

What already satisfies the requirements:
- Open-`U` admission and cut selection (§4.1).
- Frozen-batch immutability and retained overlays (§4.2, first part).
- Historical service (§4.3).
- The field, solver, pair decode and peeler (§4.4).
- The lower-bound handling in `fallback_cells` (§4.6).
- The §12 memory bounds.
- The confidence run table and its identity.

| # | Change | Class | Owner, files | Depends on | Tests affected |
|---|---|---|---|---|---|
| 1 | Owner decision Q1: keep or replace the return step's discarding of FINAL-out and FINAL-in-waiting at idle cuts | A | Owner | — | — |
| 2 | Amendment v5.27: record this mapping's intentional differences. §6.8: separate calibration from policy, add the identity, add the q-lookup caveat, add the empty-cell clause, add a profile table (floor and q marked as profile). §10: backlog age, unfinished epoch, decode-outcome counters, sizing digest. If Q1 changes the rule, §5.4 and §8.4. Optionally, §2/§4.1 goldens | A (only through item 1), P, T | Contract author: `docs/lotus-v2/snowstorm.md` span plus a v5.26 archive, `DECISIONS.md` D10, a new D-row for sizing, `CONTRACT.md` table | 1 | — |
| 3 | Fixed GF(2^64) and pair vectors, cross-checked by a second implementation | T | Test lane: `test/v2/acceptance/kept/field_tests.cpp`, `cell_tests.cpp`, a vectors header. Oracles unchanged | — | New cases only |
| 4 | Poller-side historical fallback REPLY test | T | Test lane: `frozen_tests.cpp` or `catchup_tests.cpp` | — | New case |
| 5 | Calibration generator over the core peeler; quantile-parametric `SizingModel`; embedded table and digest; correct or fix the q99 comment | P, B | Math lane: `src/v2/sizing.cpp`, `sizing_builtin.h`, `include/snowstorm/v2/sizing.h`, the bench generator | 2 (§6.8 text) | `T26_*`; new table-hash test |
| 6 | `Stats` fields and counters for §4.7; expose the sizing digest | B | Node lane: `include/snowstorm/v2/stats.h`, `src/v2/node_*.cpp` | 2 (§10 text) | New `Stats` cases; `check_map_coverage` |
| 7 | If Q1 changes the rule: `return_step` keeps retired bodies and FINAL state until rollover, and selection skips FINAL-out | A | Node lane: `src/v2/node_idle.cpp:65-99`, `node_sets.cpp` selection; test lane: `cut_model`, `vote_model` | 1, 2 | The tests listed in §4.2 |
| 8 | Bring the node and tests from v5.12/13 to v5.26: mostly §1.5 host items, plus §5.4/§7.1/§7.3 notes | per item | Node and test lanes | 2 | Per the contract's change tables |
| 9 | Daemon: sizing arguments (`-snowstormfallbackfloor`, `-snowstormfallbackq`); `getsnowstorminfo` backlog age, epoch durations, decode counters, unfinished-epoch censoring; envelope warning log | P, B | Daemon lane: `src/node/snowstorm_host.cpp` (config around L996–1041, info around L4059–4302) | 5, 6, re-import of the core | `snowstorm_host_tests.cpp`; functional `feature_snowstorm_scenarios.py` |
| 10 | Daemon-level burst and pause recovery runs to choose the floor and q | P | Measurement lane, under `memguard` | 5, 9 | — |
| 11 | Stale banners: `mempool-reconciliation.md` ("Production Protocol"); `main`'s `snowstorm.md` status ("implemented & verified") | T | Contract author, at merge to `main` (S L25) | — | — |

## 6. Outstanding asynchronous security assumptions

| Assumption | Paper | Contract | Difference |
|---|---|---|---|
| Adversary fraction | `β_adv<1/3` in **every honest node's sampled neighbourhood**. No bound under eclipse or clique partitions (P-core L52; P-lim L4, L8) | `β_max=1/5` is a parameter of the bound, not a liveness claim. The model supports liveness at about 10% hostile, not 20%. Two-sided freezes occurred at 20% (S L872, L1217, L1233–1238) | The contract claims less and has evidence for it. |
| Conditional response model | The binomial calibration needs a bound on gated acceptance under sampling without replacement and asynchronous responses; a bound on simultaneous supporters doesn't bound supporters across response times; this is open (P-core L112–114; P-conf L133) | Same obligation, stated as open. Without-replacement sampling "appears no worse" by calculation, not proof. Correlated and nonstationary preferences and network convergence are open (S L1045) | Same. Neither proves it. |
| What `ε` bounds | A local false FINAL or freeze per run start, growing with rounds | The same, and explicitly **not a split-freeze probability**, with no liveness claim (S L1039–1043) | The contract is more explicit. |
| Timing and partial synchrony | No GST model. Timeouts adapt (`4×` the `a_K`-th estimate) and no bounded freeze time is claimed (P-lim L4, L12) | No GST model either. Duration is capped by `max_round_duration` at 16 s; the bound counts rounds, not time; it can outlast a tip (S L1041, L1330). The model has tick synchrony (S L1241) | Neither assumes partial synchrony. Liveness under asynchrony is unclaimed by both. |
| Selective reply delay | Not analysed | Not excluded: there is no normative adversary model. The conflict fallback's default floor depends on the owner deciding whether delay is in scope. An omniscient delay attacker makes a two-sided freeze cheaper (S L761, L772–823) | **Open in the contract only. The paper is silent.** |
| Silent peers | Silence can't create a success or move a preference (P-conf L137) | From K≥9, exactly `K−a` silent peers shed every item, and the cut repeats without limit, paced by §5.4. Silent peers on a sparse mesh stall an honest network from about 12% (S L745, L866, L1172–1181) | **The paper's claim is stronger than the contract's evidence.** |
| Peer count | `3≤K≤D` | `D<7` takes no part in its own rounds; one crash in a full mesh of 8 turns rounds off (S L725–731) | Intentional (owner decision). |
| Eclipse and Sybil | None claimed. Stake identity would be needed (P-lim L10) | None. Inbound peers can inflate `D` (S L1343) | Same. |
| Prefix splits | No repair rule; the next block resets (P-lim L10) | Catch-up after `prefix_mismatch` (§6.11) and collision repair (§6.12), with model evidence only | The contract adds a mechanism; its adversarial behaviour is unmeasured. |
| Network for the measurements | Honest only (`β_adv=0`), no packet loss, 1 Gbps NICs, N=500, D=128, 120 s horizon (report §1.6; P-eval L213–239) | The node harness is one loaded machine. The model is lock-step (§13) | Neither has evidence from an adversarial asynchronous network at the paper's scale. |
| Valid bodies some honest nodes refuse | Not addressed | An open defect: it stalls unrelated traffic with no attacker. The fix is an owner decision (status; S L1196) | Contract only. |

## 7. Questions for the owner

- **Q1.** At an idle cut, should FINAL-out and FINAL-in-waiting decisions be discarded within the same epoch number, as contract D10 does now, or kept until the epoch's freeze, as the simulator does and requirement 2 reads? Keeping them brings back the D10 stranding risk until the next freeze or tip.
- **Q2.** Until the core-peeler calibration and daemon recovery runs exist, should the default fallback floor stay at 16, or move to a provisional 128? In both cases q would be a stated profile value.
- **Q3.** Which file is the "published v0.1": `snowstorm.pdf` (`2ee3f3cd…`), or the 2026-11-01 snapshot (`80d88c7f…`)? Should post-correction builds stop printing "Version 0.1"?
- **Q4.** The recovery study's source `6949206e…` was overwritten at 2026-11-05 21:05. Does anyone hold a copy? Without it, the study's numbers can be reproduced only from the surviving binary.

## Scratch artifacts

All three files are in `/Users/shammah/repos/lotus-snowstorm-wt/scratch/paper-recon/`:

- `gf64_check.py`: schoolbook GF(2^64), a port of the simulator's legacy and fixed tables, and the pair-invariant check.
- `core_port_and_vectors.py`: a port of the core's solve-table construction, and the generator for the draft vectors.
- `gf64_vectors.json`: the draft known-answer and negative vectors. Not yet cross-checked by a second implementation.
