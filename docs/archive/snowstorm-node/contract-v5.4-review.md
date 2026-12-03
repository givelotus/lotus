# Independent review of Snowstorm contract v5.4

Reviewed 2026-11-02. Parent `18e3392772` against `5608da2e77`, daemon `cbee16d702` against `396d62afed`. Scripts and raw output are in `/Users/shammah/repos/lotus-snowstorm-wt/scratch/review-v54/`. All numbers below come from there unless marked as hand reasoning. Nothing here ran on a node.

## Verdict: approve with changes

**The blocking rule and K=37 are sound.** I found no sequence at K=37 that strands a majority side because of blocking, and no new route to conflicting FINAL-in or freeze. Hashes, the header and the digest all check out.

**The small-K half doesn't meet the owner's bar as written,** and the stranding claim is false at small K. Three changes are needed before this goes to the node and test lanes. None of them touches K=37, `a`, `g`, `T_r` or the digest.

| # | Finding | Introduced by v5.4? | Change |
|---|---|---|---|
| B1 | K=3: one peer that answers but refuses a body stops every freeze until the tip, with no churn | **Yes, a regression** | K=3 keeps `t_in=3` |
| B2 | K=7 and 8: two silent peers stop every freeze and churn every round | No, left open | `t_in=a` through K=8 |
| B3 | K=3, 4, 5, 7: one silent peer means a unanimous double spend never flips. §8.5's "the bound ends that too" is false there | No, but v5.4 makes the false claim | Correct the text. Derive the bound's default from K, for the owner to decide |

B1 and B2 share one fix: **`t_in = a` for K≤8, `a+1` for K≥9.**

## Blocking findings

### B1. §8.1, §8.2: `t_in=2` at K=3 creates a state that can't freeze and can't leave

K=3 is the only K in the domain where `t_in<a` (computed for K=3 to 64: `t_in=2`, `a=3`). An item can stay IN on support that can never give a root success.

**Sequence.** N=4, K=D=3, three holders and one honest peer R whose host refuses body `x` under any `RefusalReason` that isn't a conflict, or whose fetches of it keep failing.

1. A holder polls two holders and R. `x` draws `y=2, n=1`. `y>=t_in`, so it counts IN and stays IN.
2. The holder's root contains `x` and R's doesn't. Root matches are 2, below `a=3`, so there's no root success.
3. R sees its own root matched by nobody.
4. `W` is nonempty and never changes, so no cut runs. **Nothing freezes for anyone, on any traffic, until the tip.** There is no churn and no signal.

| K=3, one refuser, 20 seeds | Nodes frozen | Rounds | Idle cuts |
|---|---:|---:|---:|
| v5.3.1 (`t_in=3`), `x` plus other traffic | 4 of 4, without `x` | 26 | 0 |
| **v5.4 (`t_in=2`), `x` plus other traffic** | **0 of 4** | never | 0 |
| v5.3.1, `x` alone | 0 of 4 | never | 1503 in 1000 rounds |
| v5.4, `x` alone | 0 of 4 | never | 0 |

§8.2's Small K check counts this as a pass: "one silent peer or one peer voting NO left the item IN at every node". That measures preference, not freezing. §8.1 says a lagging peer holds a freeze back "only until it fetches", and doesn't mention a peer that never can. This is §13's open refused-body defect in its most severe form, and it breaks "no stall without an adversary".

**What `t_in=3` costs at K=3:** one peer lacking `x` sheds `x` at every holder until it fetches. In the model with a 10-round lag, the other traffic freezes in 26 rounds without `x`, which then waits for a later cut (my model stops at that freeze). Alone, `x` freezes in 35 rounds, the same as under `t_in=2`, but with 17 idle cuts against 0. That is bounded churn against an unbounded stall. A silent peer at K=3 is unaffected either way, since the round is ignored.

**K=4 to 6 have a related cost that §8.1 should state, and I wouldn't change the rule for it.** With other traffic and one refuser, v5.3.1 froze everyone in 16, 12 and 10 rounds without `x`. v5.4 freezes the holders with `x` in 381, 49 and 26 rounds, and the refuser not at all. Nothing can tell a lagging peer's NO from a refuser's, and these K do have a way out, so v5.4's choice favours the lagging peer as the owner asked.

### B2. §8.1, §8.2: K=7 and 8 are the worst K in the table, and two silent peers stall them

The share of peers that can lack an item without shedding it is `(K-t_in)/K`:

| K | 3 | 4 | 5 | 6 | **7** | **8** | 9 | 10 | 12 | 37 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| v5.4 | .33 | .25 | .20 | .17 | **.14** | **.13** | .22 | .20 | .25 | .35 |
| Proposed | 0 | .25 | .20 | .17 | **.29** | **.25** | .22 | .20 | .25 | .35 |

| K=D, no other traffic to keep `W` nonempty, 20 seeds | v5.4 frozen | v5.4 idle cuts | Proposed frozen | Proposed idle cuts |
|---|---:|---:|---:|---:|
| K=7, two silent | **0 of 6** | 6000 in 1000 rounds | 6 of 6, 111 rounds | 0 |
| K=8, two silent | **0 of 7** | 7000 in 1000 rounds | 7 of 7, 42 rounds | 0 |
| K=7, two lagging for 10 rounds | 8 of 8, 18 rounds | 66 | 8 of 8, 24 rounds | 0 |
| K=8, two lagging for 10 rounds | 9 of 9, 17 rounds | 77 | 9 of 9, 20 rounds | 0 |

Two hung peers in a network of 8 or 9 is an ordinary fault, and it produces the same churning stall v5.4 was written to remove from K=4 to 6.

**Recommendation: use `t_in=a` for K≤8, including K=8. Don't use the recorded option, "`t_in=a` below K=8".** It leaves K=8 as the least tolerant K in the table, one peer in 8, between K=7 at two in 7 and K=9 at two in 9.

Why this form and where it stops:

- **It gives two invariants at K≤8.** Stays IN implies `y>=a`, so a root can succeed, which removes B1. Silence alone never moves a preference, since `y+n>=a` with `y<a` needs `n>0`, which removes B2.
- **The cost is the gap to `t_out`,** which falls from 2 to 1 at K=7 and 8. Smallest echo share that can hold two camps apart at K=D, by exhaustive fixed-point search: K=7 from 4 peers of 7 to 3, K=8 from 4 of 8 to 3. Both stay well above §13's 20% (1.4 and 1.6 peers), so "K of 8 or more is the floor" survives.
- **The coin still works.** With the proposed rule at K=D, K=3 to 8, every start and 100 seeds per start: no unresolved run. With the coin off as a control, the half split locks in all 100 seeds at K=3, 5 and 7.
- **It stops at K=9 because** `K-a` is then 3 or more, about a third of the sample at K=9 to 11. That's a judgement, and the owner may prefer another line. The same case at K=37 is 14 silent of 37, which the owner has settled.
- **It's a smaller test change at K=3,** which stays at 3 as v5.3.1 has it, so T7's K=3 pins don't move. **It's a larger one at K=7 and 8.** T21 and T22's "6 replies of 8 under `t_in=7`" must change, and §8.2's table column for K=8 goes from 7 to 6.
- **Evidence limit.** All of this is at K=D in a lock-step model. Nothing has run with sampling at K<D, which arises only when K is latched below a recovered `D` or `sample_size` is set low.

If the owner rejects the K=3 part, keep `t_in=2` and state B1's stall in §8.1 and §13. If the owner rejects the K=8 part, §8.1 must call two silent peers at K=8 a stall, not just shedding.

### B3. §8.5 "A blocked winner isn't stranded", §8.1: the bound is shorter than the run at small K

§8.5 says the bound ends a block because "the members are contested, a contested body isn't blocked, and FINAL-in lifts the mark". That needs FINAL-in or a freeze to be reachable. But contested nodes vote NO on both members, so if every node hits the bound first, support for the winner collapses and FINAL-in never comes.

Rounds to first qualify at constant `y`, from the table (`tablebin.py`, `runtable.py`):

| K | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 16 | 37 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `a` / `g` | 3/3 | 3/4 | 4/5 | 5/5 | 5/6 | 6/7 | 6/8 | 7/9 | 8/10 | 11/14 | 23/31 |
| Item FINAL-in, `y=K` | 24 | 15 | 11 | 9 | 7 | 6 | 6 | 5 | 5 | 3 | 3 |
| Root, `y=K` | 24 | 15 | 11 | 9 | 7 | 6 | 5 | 5 | 4 | 3 | 3 |
| Item FINAL-in, `y=K-1` | none | **none** | **none** | 27 | **53** | 26 | 21 | 15 | 11 | 5 | 3 |
| Root, `y=K-1` | none | **381** | **49** | 26 | **51** | 25 | 20 | 14 | 11 | 5 | 3 |

**Sequence.** K=D=7, N=8, one hung peer, a double spend where every answering node ends up on the same side at once. `y=6` every round. FINAL-in needs 53 rounds and a root needs 51. The bound fires at 30, every node marks the pair, all vote NO, and the pair leaves `W` for the tip.

The model agrees, with 200 of 200 seeds failing to resolve, and the result is the same under v5.4 and the simulator's reading (model limits below):

| K=D, one silent peer, start share | Bound 30: all on one side | Derived bound: all on one side |
|---|---:|---:|
| K=3, 2/3 | 0 of 200 | 0 of 200 (41). `a=3`, no bound can help |
| K=4, 3/4 | 0 of 200 | 200 of 200 (398) |
| K=5, 3/5 | 0 of 200 | 200 of 200 (66) |
| K=6, 5/6 | 200 of 200 | 200 of 200 (43) |
| K=7, 4/7 | 0 of 200 | 200 of 200 (68) |
| K=8, 7/8 | 200 of 200 | 200 of 200 (42) |
| K=9, 5/9 | 200 of 200 | 200 of 200 (37) |

K=6 and K=8 pass with 3 to 4 rounds of slack, and fail more often as the start gets closer: K=6 at 4/6 ended contested in 53 of 1000 seeds. K=3 with no fault at all, from a 2:2 start, ended contested in 6 of 1000. So §8.1's "K of 3 to 7 tolerates one lagging peer" is true for a lone item and false for a double spend if the peer stays silent. That conflicts with "a double spend must flip to one side, unless something is seriously wrong".

**This also corrects "a slow run still qualifies" in §8.1.** At K=4 that means 381 rounds per batch.

**Required: correct the text.** State in §8.5 that the bound only hands over to FINAL-in when `g` can be reached in time, and give the table in §8.1 or §13.

**For the owner: derive the default.** `contested_bound` is already a `Config` field. A default of `max(30, L(K)+17)`, where `L(K)` is the root's first qualifying length at `y=K-1` (at `y=K` for K=3), gives 41, 398, 66, 43, 68, 42, 37 and 31 for K=3 to 10, and **30 from K=11 up, so K=37 doesn't move.** The bound's purpose is to stop a pair holding `W` back, and at these K the rest of `W` is held back by the same slow run anyway. It doesn't help an exact half split (see N1), and it has run only in this model.

## Should fix, not blocking

### Clarity of the rule (check 5)

An implementer and a test author would disagree on these. Each needs one sentence.

- **C1. §8.5 "When blocking is read" names only replies.** A body can also become active, or a member leave, through an inbound POLL (§6.4 step 7 applies §7.1, and needs no sampling), a rescue retry (§6.7), `TxAdmitted` with a live target (§7.4), `TxRemoved` and `MempoolResync`. Say instead: "Step 2 reads §8.5's state as it stands when step 2 starts, after every membership event so far." The Changes entry already says nearly this, and the two should match. The same state applies to a member **unblocked** mid-round: it gets a run from that round's votes.
- **C2. Step 2 uses the blocking from before this round's counter updates.** The text implies this, since §8.5 recomputes at step 3, but doesn't say it, and it moves FINAL-in by one round. A member that overtakes in round `t` gets no run for round `t`. Say so, since T27 will pin it. K=37, margin 8, `y>=33`: overtakes in round 9, FINAL-in in round 12.
- **C3. An unadmitted ID isn't blocked.** A Pending item has no body, so no conflict, and it can build a run and reach FINAL-in. So a node that hasn't fetched B can reach FINAL-in on it up to 9 rounds sooner than a node holding B behind a kept A, and an admission mid-run clears the run. That's defensible, but a test author will trip on it. State it.
- **C4. Item or body?** §8.5's new sentence says "member" and the older one "blocked item". With a bucket twin under the same ID, a non-contributing member isn't a candidate, so literally "every other member" is blocked. Say whether that clears a run the item shares with a contributing body. Q16 is adjacent.
- **C5. "A kept FINAL-in member blocks it for good" has an exception.** Set A–B on `o1`, B–C on `o2`, all marked. A reaching FINAL-in lifts `o1` only. B is still contested through `o2`, so it "isn't blocked" and can run to FINAL-in beside A, which leads to `conflict_double_final_in`. Hand reasoning, three-way sets are unmodelled. Either a contested body conflicting with a live FINAL-in body gains no IN run, or the sentence names this.
- **C6. The FINAL-out path needs a mention.** A kept A at margin +8 can reach FINAL-out in 3 rounds at `n>=33`, while B at -8 stays stored OUT. With A retired, B isn't a candidate until it's stored IN, so `W` holds neither for rounds 4 to 9. It's still 9 rounds, and "until it's kept or contested" is right, but the gap in `W` is a surprise worth a clause.
- **C7. The "17 rounds" is loose.** With honest fully decoded replies a YES on B is a NO on A, so both margins move and **it's at most 9 rounds, 8 if B has the lower key.** If only B moves it's at most 16. It can't take 17: from -8, B reaches at most +8. "Such rounds" also assumes rounds where B has a majority, without saying that an A-majority round undoes one. "Level at the cap" needs A to avoid counting OUT while B counts IN, and that takes a peer voting YES on both or partial decodes, not lagging or silent peers. Suggest: "at most 9 consecutive majority rounds with honest replies, and 16 if only its own margin moves."
- **C8. Component versus pair in "the bound ends that too".** §8.5's bound needs the set to have no FINAL-in member, and a set is a connected component. A FINAL-in, conflicting only B, with C and D conflicting B and each other: no bound for the C–D pair. With honest votes C still overtakes, so this needs hostile double YES votes (C7). §8.5 already notes the immunity elsewhere, and this paragraph should point to it.

### Stale or inconsistent text (check 5)

I searched the spec, `CONTRACT.md`, `DECISIONS.md`, the retirement map, the procedure, `protocol-alignment.md` and the v2 headers.

- **§13 "Latched K", last sentence:** "With peers fewer than K and any fault, K below 7 has no margin (§8.1)". This contradicts the new §8.1.
- **§5.7:** "§8.1 says what K=3 owes". §8.1 no longer says that.
- **§0 and the status line:** "no test has run against it" and "neither has been updated or run against this text", while §8.2 now cites a scratch build at `7cb02b243c` with 365 of 374 cases. Both can be true, but say the scratch run is formula-only.
- **§0** lists its sources up to v5.3's review and omits the node's questions that v5.4 answers.
- **§13 "What the exact candidate has run":** its model doesn't block a stored-OUT loser, so it's no longer the exact candidate. §8.5 says so and §13 should too.
- **Changes entry for v5.4** omits the Q23 text in §7.3 and §8.5 (N3).
- **`V2-FREEZE-PROCEDURE.md` line 14:** the list of never-frozen contracts stops at v5.3 and should include v5.3.1. Line 15 onward is correct.
- **`DECISIONS.md` D6 row:** "amended in v5.1, v5.2 and v5.3" doesn't mention v5.4's blocking.
- **Oracle:** `test/v2/oracle/vote_model.h:46` at `7cb02b243c` still says `min(K, a+1)`. `CONTRACT.md` already lists this as to do.

No other statement of the old rule is live. `DECISIONS.md:458` is history.

**Bookkeeping.** Parent `18e3392772` still pins `daemon/lotusd` at `4cb465f6ec`, and so does `5608da2e77`. The worktree has `cbee16d702` checked out with the gitlink uncommitted, and that commit is reachable only from `snowstorm/node`. So the parent commit alone doesn't carry v5.4's header change. This predates v5.4.

### Not from v5.4, but relevant to the owner's bar

- **N1. A dead zone in §8.2's conflict rule.** At K=D with an exact half split among answering peers and an even count, neither `y>K/2` nor `n>K/2` holds for either member, so no counter moves. The coin only skips updates, so it can't break this. **The model gave 0 of 200 on one side at K=4, 6, 8, 10, 12 with one silent peer, and 0 of 40 at K=37, D=37 with two silent.** At K=37 it needs D of exactly 37, exactly 2 silent and an exact 18:18 split: N=39 and N=45 resolved in all seeds. The bound ends it, with the pair out. It's narrow at K=37 and more reachable at small even K. It's worth an owner decision, and I haven't proposed a rule.
- **N2. Lower `TxKey` is favoured.** At a level margin the lower key wins, so a node on the higher key flips after one round and a node on the lower key doesn't. In my K=37, N=200 model a 50/50 start went to the lower key in all 10 seeds. §13 mentions grinding `TxKey`, and this gives it more reach than that sentence suggests. Model only.
- **N3. The Q23 text states rules.** "With no spender left, nothing is marked, and a later body keeps the old clock" and the new end of the no-record case are behaviour. They match Q23's readings and I found no conflict with the rest of §8.5, so "text corrections" is fair, but they should be tested.

## The checks, in detail

### 1. Scope, header, hashes: all pass

- **Spec diff (read in full).** It changes the status line, the title, §0, §7.3, §8.1, §8.2, §8.5 and Changes. §8.3 and §13 are untouched. No other section changes, so the revision does only what it claims, apart from the omission in the Changes entry.
- **Daemon diff (read in full).** `CONTRACT.md`, `DECISIONS.md`, the procedure, the retirement map, `evidence.h` and `stats.h`. Comments apart, the only code change is the `t_in` expression.
- **Header at every K.** I compiled `vote_thresholds` from `evidence.h` and compared it with an independent exact-rational computation for K=1 to 64: **0 mismatches.** It differs from v5.3.1 at K=3 to 6 in the domain, with `t_in` 2, 3, 4, 5, and also at K=1 and 2, which are outside it. K=37 gives 24, 19, 31. `t_in>=t_out` at every K from 3 up. §8.2's table columns and every K claim in §8.1 match. At k=0 `k-1` wraps, which is harmless, since `D<3` opens no round.
- **Digest.** The test lane's second generator, run afresh for K=3 to 64: `6efe908bc475bcfe3be04148d44939035bcc278c08a6d5408a9dbf52d82595b2`, **matching.** `T13_built_in_table_digest` passes on the `build-impl` binary. My own generator, written from §8.3's text, agrees byte for byte in `a`, `e'`, `R` and `T_r` for K=3 to 16 and reproduces §8.3's check rows at K=3, 8 and 16. The table doesn't read `t_in`.
- **Archive.** Marker-inclusive, LF-inclusive extraction as `check_frozen.cmake` does it: v5.3.1 from `5608da2e77` hashes to `ff499b8808352ba717d53d6d873943098774c8bfc7799ca22df2bdc67be9fee5`. The archive file has the same hash, and is byte-identical. The v5.4 span hashes to `126f3cdc081df8a6a2b21176e1cb1207c1bf80fb777aa2db0995b01a07bc0cce`, as recorded in `CONTRACT.md` and the procedure.

### 2. Stranding: K=37 holds, small K doesn't (B3)

Blocking changes only one thing: whether a non-kept member builds an IN run. Which member is kept depends on margins alone, under both readings, so `W` differs only after an old-reading FINAL-in. That narrows the search.

| Attempt | Result |
|---|---|
| **Majority side stays blocked, K=37** | Not possible with honest votes. Worst case A=+8, B=-8: overtakes in round 9. Then FINAL-in 3 to 5 rounds later. |
| **Late straggler against the bound, K=37** | Single-node trace, `y=33`, margin 8: FINAL-in at round 12 from clock 0 or 15, 8 from clock 25, 4 from clock 29. `y=31`: 14, 14, 10, 6. Old reading: 3 and 5. **Cost at most 9 rounds, never stranded.** |
| **Both members blocked** | Only with a retired member and the other stored OUT (C6), which ends once it's stored IN, or with both conflicting a frozen or FINAL-in body, which is intended. |
| **A blocked member prevents contest** | No. The bound reads rounds and FINAL-in, never blocking. Only a FINAL-in member in the component prevents it (C8). |
| **Level at the cap, K=37** | Needs a peer voting YES on both, and then both have majorities. Then every node keeps the lower key, so it unifies rather than strands. |
| **Late reply** | Discarded (§6.5), so no decode and no row 2. It can't block. |
| **Reordered replies in a round** | §8.5 is a pure function of the state, so the same events in another order give the same result at step 2. Run clearing is event-sourced, so a block followed by an unblock clears a run where the reverse order wouldn't. Deterministic for a given transcript. |
| **Mid-round disclosure as an attack** | Costs little. A member with any run already has margin above 0, since a success in a conflict set is also a majority count, and outside one the margin reaches +2. So a zero-counter body can't clear an established run, only deny first-round credit. It needs the attacker's own conflicting body each time, and the host's per-outpoint limit applies. Hand reasoning. |
| **Repeated restart** | All state is in memory (§11.4), so a restarted node has no clock, mark or counters, and can avoid the bound **only at itself.** Other nodes' clocks are their own and keep running. It can lower K at small `D` once per value of K per epoch, clearing runs and not clocks (§8.1). No route to holding a pair anywhere else. Hand reasoning. |
| **More than 60 rounds through restart bits** | No. A set's clock is the earliest among its outpoints, so several outpoints can't take turns, and a clock carries on after a spender leaves. Hand reasoning. |
| **Bound reached, pair all of `W`** | `W` empties, a cut discards the counters and the contested bodies wait for a disclosure (§7.1 row 2). With peers still holding the winner, this costs a round or so. If every node is contested, nothing discloses and the pair waits for a block. §8.5 already says the last part. |
| **Small K** | **Fails, see B3.** |

### 3. Conflicting FINAL-in or freeze: no easier

**The argument, by hand.** Fix a sequence of votes. Then the v5.4 run paths are a subset of the old reading's, since blocking only clears runs. The two readings' votes differ only after an old-reading FINAL-in moved a node's `W`. In exactly those rounds the node sees `y_B>=g` while its kept side is A, and then `y_A<=K-g+h`, where `h` is the count of peers voting YES on both. For A to progress at that node needs `y_A>=a`, so `h>=a+g-K`: **17 of 37 at K=37,** and 3, 3, 4, 4, 4, 5 at K=3 to 8. So below those shares, the delay doesn't let the kept side progress. The other effect of the delay is that the node goes on voting for A for up to 9 more rounds, but a run for A elsewhere needs a `g`-level majority while this node's own sample shows `g` for B, which takes a partition, and §8.8 doesn't rule that out under either reading.

Blocking also removes one case: a node can no longer hold two concurrent IN runs before the bound, so `conflict_double_final_in` now needs a contested path (C5) or a Pending body (C3).

**§8.3's budget is untouched.** It never reads counters, `t_in` or blocking. Blocking can add run starts by clearing runs, and §8.8 already scales with those.

**The author's 610 runs don't reach this case, and mine mostly don't either.** `y_B>=g` at a node still keeping A needs most of its peers to have flipped first, by which time this node's own margin has usually moved. My cells at K=37, N=200, 10 seeds per cell and rule (3 honest, 36 with echo at 10% and 20% with 9 stop times and 2 follow-ups): the means of nodes frozen on each side differ by 0 between the two rules, those left out or unfrozen by at most 0.2 of 200, nodes contested by at most 1.0 and the last freeze by at most 1.1 rounds, with 0 two-sided freezes and 0 two-sided FINAL-in under either. Small K, 73 cells of 40 seeds: identical in all 73. So **"no change" is real but says little.** The scripted single-node trace above is what does reach the case, and it shows the cost is the 9 rounds.

### 4. Small K

- **Safety cost of a lower `t_in`: none to §8.3's bound, and little in practice.** At K=4 to 6 an item can now stay IN at `y=a`, so a freeze can happen at `y=a`, where v5.3.1 in effect needed unanimity. At K=D only one side can have `s-1>=a`, as `2(a+1)>K+1` at every K from 3 to 6. With K<D, the §8.3 budget covers it, and these run lengths are long. Conflict items don't read `t_in`.
- **The real cost is liveness,** at K=3 (B1).
- **Echo.** Smallest share holding camps apart at K=D (fixed-point search): v5.3.1 has no such split at K=3 to 6. v5.4 has one at 2 of 3, 2 of 4, 3 of 5, 3 of 6. All are far above anything §8.1 claims. So §8.2's "this argument doesn't apply" is accurate, and the cost is acceptable.
- **D19.** It still works. The condition reads `a`, not `t_in`. Under v5.4, 60 seeds per start at K=D, K=3 to 10: no unresolved run. Under the proposed rule, see B2, with coin-off controls locking where expected.
- **§8.2's unanimity figures depend on seed count.** It gives 6, 8, 8, 7 at K=3 to 6 from 30 seeds. My count: 6, 6, 10, 9 at 30 seeds and **14, 11, 24, 20 at 1000.** No lock, but the tail is long, and at K=3 it's what pushes a no-fault 2:2 past the bound (B3). I'd cite the larger figures or say "in 30 seeds".
- **Claims in §8.1 confirmed by model:** a connected silent peer at K=3 gives no freeze and no churn. Two silent peers at K=4 to 6 give no freeze and no churn. Two at K=7 and 8 shed every item.

## Proposed text

**§8.2 table and rule:** `t_in`, stay IN: `a` for K≤8, `a+1` for K≥9. K=3, 4, 5, 6, 7, 8 give 3, 3, 4, 5, 5, 6. The table's K=3 entry stays 3, and K=8 becomes 6. Then `evidence.h`: `return {k <= 8 ? a : a + 1, k / 2 + 1, a > five_sixths ? a : five_sixths};`

**§8.2 Silence:** "At K of 8 or less, `t_in=a`, so silence alone can't move a preference, and an item that stays IN can reach a root success. From K=9 up, exactly `K-a` silent peers shed."

**§8.1 Small K:** add B3's table, and state that K=3 needs every sampled peer to match, so a peer refusing a body sheds that body and other traffic goes on.

**§8.5:** C1, C2, C7, and "The bound hands over to FINAL-in only when `g` is reachable within it. At K=3, 4, 5 and 7 with a silent peer it isn't, and the pair leaves `W` for the tip", unless the owner takes the derived default.

## What was run, and what wasn't

**Run:**

- Hash and span extraction, header compile, exact thresholds, both table generators, T13.
- `pairsim.py`: lock-step double spend under §§8.2, 8.3, 8.5 to 8.7, with bound, lift, coin and both readings of blocking.
- `itemsim.py`: lock-step lone item with hysteresis, coin, freeze, idle cut, and silent, refusing and lagging peers.
- `run_single.py`: deterministic straggler. `echofix.py`: fixed points.

**By hand:** the diffs, the §3 argument, restart, reply order, mid-round disclosure, C5, C8, the 60-round limit.

**Limits of my models:**

- Written by me from the text, with no independent check against the node. Lock-step, one pair, no fetch, no holding set, no denial, no partial decodes, no loss.
- In `pairsim.py` every node holds both bodies from round 1, with a common background body so `W` stays nonempty, and no idle cut. A frozen node answers with its frozen side.
- In `itemsim.py` the "other traffic" body is always in `W` and is never shed itself. So its rows with other traffic understate shedding, and the "`x` alone" rows are the ones to read for shedding every item. Its idle cut is simplified.
- The "old" reading in `pairsim.py` is the Q20 simulator reading as described, not a port of that code.

**Not checked:**

- Nothing ran on the node, including B1. A node test of B1 and B2 should come before the contract is frozen.
- I didn't rerun or read the author's patched simulator or its 61 cells, and didn't reproduce the 365 of 374 result.
- Three-way sets, chains under flips, and dependency closure interacting with blocking were not simulated.
- §7.7 and K<D at small K with sampling: not examined.
- The Q23 readings were checked for consistency against the text, not exercised.

---

# Delta review of contract v5.5, with the K≥7 floor

Reviewed 2026-11-02. Parent `d3e5bfd2e4`, daemon `925a12268f`. Scripts and raw output are in `/Users/shammah/repos/lotus-snowstorm-wt/scratch/review-v55/`. The owner's K≥7 decision arrived during this review, so K=3 to 6 appear only where they say something about K≥7.

## Verdict

**Oracles and the node may take v5.5 now.** B1, B2 and B3 and all eight clarity items are resolved. The hash, `t_in` and `L(K)` all check, and K=37 is unchanged. Nothing below conflicts with work on v5.5, and each change below is small and local. Two conditions: don't write new tests that pin behaviour at K<7, and don't pin that the conflict rule moves no counter in the dead zone.

**v5.5 should not freeze as written.** It needs a v5.6 with the changes below.

| # | Change before freeze | Why | Cost |
|---|---|---|---|
| **F1** | **Close the dead zone: one `else if` in §8.2's conflict rule** | A double spend doesn't flip when it should, on the node, including K=37 at D=37 with 2 or 5 silent peers. My N1 understated this | Rerun §13's simulator cells. No change to `a`, `g`, `T_r`, 24/19 or the digest |
| **F2** | **K≥7: gate, Config and the text listed below** | Owner's decision. I found no hole in it, with three costs to state | About 8 gates and sentences, plus tests at K<7 |
| **F3** | **Owner decision: which silent share must a pair survive?** I recommend 20%, by computing the bound's `L` at `y=K-floor(K/5)` | At K=10 to 12, 2 silent peers (17 to 20%) put the pair out, every seed, even when every node agrees. K=37 survives 9 of 37 | Longer `W` hold under a pair at some K from 10 to 25, at most 72 rounds. K=37 stays 30 |
| **F4** | **Idle-cut pacing, or an explicit acceptance of the churn** | K≥7 removes the single refuser, but the same churn remains at `K-t_in+1` refusers, at every K | Hand-reasoned rule below, not run |
| F5 | Tests and small text: see "Smaller items" | | |

**F1 and F2 are needed. F3 and F4 are owner decisions, with my recommendation stated.** Safety isn't at issue in any of them: no run in this review, on the model or the node, froze both sides. **Corrected in the v5.6.1 delta below:** F1 as I proposed it does make a two-sided freeze cheaper. My attackers here were not sequential, so they couldn't show it.

## 1. Resolution of v5.4's findings

**Verified by running code.** v5.5's span SHA256 is `f3993fc9a74cbe0c43b9a5b3bc610c513b12541b475c1739185576fdd19be63b`. v5.4's archive hashes to `126f3cdc…`. For K=3 to 64, `vote_thresholds` and `default_contested_bound` from the code agree with a separate Python walk of the table, with 0 mismatches. K=37 gives `a=23`, `t_in=24`, `t_out=19`, `g=31`, bound 30.

| K | 7 | 8 | 9 | 10 | 11 | 37 |
|---:|---:|---:|---:|---:|---:|---:|
| `a` / `t_in` / `g` | 5/5/6 | 6/6/7 | 6/7/8 | 7/8/9 | 8/9/10 | 23/24/31 |
| `L(K)`, default bound | 51, 68 | 25, 42 | 20, 37 | 14, 31 | 11, 30 | 3, 30 |

| Item | Status |
|---|---|
| B1, K=3 `t_in` | Resolved, and now moot under K≥7 |
| B2, K=7 and 8 | Resolved. Node: 2 silent freeze all, 12 and 14 cuts per seed |
| B3, bound shorter than the run | Resolved for **one** silent peer at K≥7. Two silent is F3 |
| C1 to C4, C6 to C8 | Resolved by the text. C4's reading matches `node_sets.cpp:664` by reading |
| C5 | Named, no rule. See section 5 |

v5.4's stale text is fixed. **New stale text:** §13's dead-zone item repeats my N1 limits ("needs D of exactly 37, exactly 2 silent and an exact 18:18 split"), and those are wrong. See section 2.

## 2. The dead zone (F1)

### N1 was too narrow

**Formula, by hand, and confirmed by the model.** Take `p` and `q` answering nodes on each side. A node on A sees `y_A=p-1, y_B=q`, and a node on B sees `y_A=p, y_B=q-1`. **No counter moves anywhere when `p,q <= floor(K/2)`.** That's not only an exact half, and it grows with silence:

| K=D | Silent peers and zone (larger side:smaller side) |
|---|---|
| 7 | 2: 3:3. 3: 3:2 |
| 8 | 1: 4:4. 2: 4:3 |
| 9 | 2: 4:4. 3: 4:3 |
| 10 | 1: 5:5. 2: 5:4 |
| 16 | 1: 8:8. 2: 8:7. 3: 8:6 |
| 37 | 1: none. 2: 18:18. 3: 18:17. **5: 18:15 (55%). 8: 18:12 (60%). 10: 18:10 (64%)** |

"Silent" here means anything that casts no vote: crashed, a prefix mismatch, a resource limit, an undecoded reply. A node with a stale epoch counts.

**The zone doesn't depend on D.** It needs at most `2·floor(K/2)` answering nodes, so at K=37 it's a network with 36 or fewer answering, whatever D is. Above that it thins out quickly.

### Is it stable, and how long does it last?

**At K=D, and at K<D with 36 or fewer answering: forever.** No counter can move and no sample can change that. The coin only skips updates. In the model with no bound, N=39 and N=40 with 10 silent reached no unanimity in 3000 rounds, in any of 10 seeds. **The bound then ends it with the pair out.**

**At K<D with enough answering, it's slow or gone.** Model, K=37, rounds to unanimity from a half start, current rule:

| N, silent | 40, 2 | 40, 5 | 50, 10 | 50, 15 | 100, 20 | 100, 30 | 200, 40 | 200, 60 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Answering | 38 | 35 | 40 | 35 | 80 | 70 | 160 | 140 |
| Rounds, mean (max) | 2 (2) | **never** | 9.4 (16) | **never** | 5.1 (7) | 15.6 (28) | 5.3 (7) | 10.3 (12) |

So the worry is networks of about 45 nodes or fewer, which is a realistic size for this network, and D>37 doesn't help them. At N=200 with up to 20% silent it isn't a concern.

### Does it reach K=37 from realistic starts?

**Yes, on the node, at a low rate.** Scratch build of the node as of today's tree, derived bound, 20 seeds, seeds where the pair ended contested at every node:

| Cell | Current rule | With F1 |
|---|---:|---:|
| K=37, D=37, 2 silent, 22:14 | **1** | 0 |
| K=37, D=37, 5 silent, 21:12 and 22:11 | **1 and 1** | 0 and 0 |
| K=37, D=37, 2 silent 18:18, 3 silent 18:17, 5 silent 18:15, 8 silent 15:15 and 18:12 | 0 | not run |
| K=37, D=37, 2 silent 23:13 | 0 | 0 |
| K=37, D=39 (38 nodes, 2 silent, 23:15; 35 nodes, 5 silent, 21:14), D=44, D=49 | 0 | 0 |
| K=16, 2 silent, 5:10 and 11:4 | **6 and 2** | 0 and 0 |
| K=16, 3 silent, 11:3 | **5** | 0 |
| K=8, 1 silent, 2:6 and 6:2 | **4 and 5** | 0 and 0 |
| K=10, 1 silent, 3:7 and 7:3 | **2 and 2** | 0 and 0 |
| K=12, 1 silent, 4:8 | **2** | 0 |
| K=7 and 9, 1 silent, every start | 0, as the formula says | 0 |

Half starts land on the node because fetch timing breaks them, as the author found. Lopsided starts reach the zone. **I didn't trace that mechanism.** The seed counts are small, so read these as "it happens", not as rates. K=16 matters because `MAX_OUTBOUND_FULL_RELAY_CONNECTIONS` is 16, so a node without inbound peers runs near K=16.

**This fails the owner's bar:** 2 to 5 silent of 37 isn't "seriously wrong".

### The fix

```
if (y > K/2) count IN
else if (n > K/2) count OUT
else if (y + n >= a) {        // new
    if (y > n) count IN
    else if (n > y) count OUT
}
```

**What it leaves alone, from reading the change:** it reads `a` and doesn't change it. `g`, `T_r`, `t_in`, `t_out`, the digest and K=37's 24/19 aren't touched. §8.3's budget never reads counters, so the safety bound stands on the same argument as v5.5's. It acts only where no counter would have moved, and never at zero abstentions.

**Why the floor is `a`:** below it no root can succeed, so moving a preference gains nothing. It's the floor hysteresis already uses. **The tie that remains,** `y=n`, is the label swap the coin already handles, since `y<a` and `n<a` there.

**Results, model, seeds on one side, current rule then F1:**

| Cell | Current | F1 |
|---|---:|---:|
| K=37, D=37: 2 silent 18:18; 5 silent 15:18, 16:17, 18:15 (20 seeds each) | 0 | **20** |
| K=37, N=40, 5 silent, half start (10 seeds) | 0 | **10** |
| K=37, N=38, 5 silent, 4 balancers (10) | 0 | **10** |
| K=37, N=45, 5 silent, 5 echo (10) | 0 | **9** |
| K=37, N=60, 6 silent, 6 echo (10) | 7 | **10** |
| K=37, N=200, h=40 echo to round 5 then silent (10) | 4 | **9** |
| K=8, K=10, 1 silent, 1 echo (20) | 0 | **20** |
| K=8, 10, 12, 16, 20, every start, 1 to 4 silent where `y+n` allows a root | half starts 20 of 40 | **40 of 40** |

- **No cell got worse in the model's attacker cells or in any node cell.** Two-sided freezes were 0 throughout. **Corrected:** this line first said 72 cells. The count was 85, with 6 better and 0 worse. Those attackers held camps apart or voted one way throughout, and none froze one node and then moved the rest, so this line says nothing about that attack. See the v5.6.1 delta below. Contract §8.2's evidence repeats "72 attacker cells" from this line.
- **At N=200 most cells are unchanged,** but not all: rounds differ slightly at 40 silent, and the echo cell above changes. So §13's cells need rerunning on the real simulator. My model isn't that simulator.
- **On the node,** K=6 from 5:1 went from 8 of 40 contested to 0 of 40, before K=6 dropped out.

**Alternatives.**

- **Only in rounds with `n=D`, the coin's condition.** This leaves N=200 literally untouched, so no rerun. But it misses K<D, including N=40 with 5 silent and the N=45 and N=60 cells above. Not recommended.
- **Only at small K.** This fails, because K=37 reaches the zone.
- **A longer bound.** This fails: the bound's length doesn't move any counter.

**Cost.** One branch in `update_majority` at `node_vote_rules.h`, the same in `vote_model.cpp`, §8.2's text, and §13's item removed. Plus the simulator rerun. **Not run: the acceptance suite with this change.** I only ran my scenario cells.

## 3. The K≥7 floor (F2)

### What the contract needs

> **`D<7`.** No round opens and no round timer is scheduled, and responders still answer. K, the working epoch, runs, counters, marks and clocks are unchanged, and a clock doesn't advance, since it counts round ends. Admission, relay, an idle cut that's due and the two wait limits of §7.5 go on. A round already open finishes, with lost slots abstaining. A `PeerConnected` that brings `D` to 7 returns a `ScheduleTimer`.

And: `7 <= sample_size <= 128` in §1.4. In §8.1, "K is set or lowered only at a round start, and a round opens only with `D>=7`, so K is never below 7."

**"Takes no part in rounds" must not include answering.** A node with D<7 is someone else's peer. If it stopped answering, its peers would lose a voter. It stays an ordinary lagging voter to them, usually an abstainer once they freeze past it, which counts toward section 2's silent share.

### Holes I looked for

| Question | Finding | Checked by |
|---|---|---|
| Can K fall below 7 mid-epoch? | **No.** `can_open_round` gates first, and K changes only inside round opening, to `min(D,K)` with `D>=7`. `latched_k_=0` relatches the same way | Reading `node_round.cpp:30,48-56`, and a scratch gate at 7 |
| What happens to an open round? | It finishes. Slots abstain. `y+n<a` is ignored | Reading §6.9, §8.1 |
| The working epoch? | It stays. `W` holds until D returns or the tip. Nothing freezes, so `W` holds nothing back | Reading |
| Marks and clocks? | They stay and stop advancing, since `rounds_ended_` doesn't move. The bound can't fire while off, so going off can't put a pair out | Reading `node_sets.cpp:450-453` |
| Runs when D passes below 7 and back? | **Not cleared,** since K wasn't lowered. Runs are rounds, so a gap costs them nothing | Reading |
| Idle cuts while off? | §5.4's limit is off at the gate. A cut needs a due event and an idle node, and with no rounds `W` doesn't empty by voting. Scratch gate, N=7, D=6: 1 cut per node over 4 simulated s, nothing frozen, no churn | Node |
| Marks or `hold_limit` set by going off? | None. No path reads D | Reading |
| Table and digest? | **Keep the table at K=3 up, unchanged.** The digest covers those bytes. The rows go unread | Reading §8.3 |

**No safety hole.** With rounds off a node freezes nothing, and §8.1 already relied on that at `D<3`.

### What it costs

**1. Going off is easier to force, though not by much.** It takes removing `D-6` peers. An attacker can't evict outbound peers, and Sybils raise D rather than lower it, so this means holding slots or attacking the network. A node with 16 outbound needs 10 lost, against 14 at the old gate.

With slots already held, at low D, leaving is a little cheaper than staying silent:

| D | Peers an attacker holds to stop freezing by disconnecting | By staying silent |
|---:|---:|---:|
| 8 | 2 | 3 |
| 9 | 3 | 3 (churn) |
| 10 | 4 | 3 (churn) |

So the floor adds at most one slot's advantage, and only at D=8. **The outcome is no freezing at that node, recoverable, with no effect on other nodes beyond one more abstainer.**

**2. The worst flapping outcome is a node that freezes nothing while it flaps, nothing more.**

- A flap across 7 clears nothing and moves no clock.
- Lowering is the only thing that clears, and it stops at 7, so there are at most `K-7` clears per epoch, fewer than before.
- Each reconnect costs one `ScheduleTimer` and at most one round.
- Node, scratch gate, K=8, N=9, a pair at 6:3, one node losing 2 links (D 8 to 6), 10 seeds, 5 simulated s: at a period of 2 ms, 2 nodes per seed froze nothing and the rest were unaffected; at 20 and 200 ms all froze. Contested 0, two-sided 0, same A/B split as with no flap. Losing 1 link (D 8 to 7) at 2 ms: 1 node per seed froze nothing.

**3. A network at the edge goes off together.** A full mesh of 8 has D=7 everywhere, so **one crash turns rounds off at all seven others.** Blocks still work, and this isn't a stall, but double spends wait for a block. At 7 nodes or fewer there's no Snowstorm at all. **Rollout has the same cliff:** D counts only compatible, pollable peers, so during an upgrade many nodes sit below 7. The contract should state this, and `stats()` should expose it. Hosts should target at least 8 pollable outbound peers. **Test nets and functional tests need at least 8 nodes,** which is real memory on this machine.

### `t_in` at K=7 and 8: keep `a`

**Yes, keep it.** At `a+1`, two silent peers shed every item at K=7 and 8: 6000 and 7000 idle cuts in 1000 rounds with nothing frozen in the v5.4 review, against all frozen at 111 and 42 rounds now. Being the smallest valid K makes that stronger, since D near 7 or 8 is where silence is most likely.

The price is a hold-apart echo share of 3 of 7 and 3 of 8, against 4 of each. Both are above §13's 20%. Model at K=8 with no silent, 1 balancer: all land. 1 echo: pair out in all 20 seeds. So in the model K=8 doesn't withstand one hostile echoing peer on a double spend. I ran that only at `t_in=a`. §8.1's line that K of 8 is "the floor for tolerating a hostile peer" should say that holds for freezing, and not for landing a pair.

With the floor, `k<=8` selects only K=7 and 8, and I'd keep the formula as written.

**K=9 and 10 deserve a sentence.** `K-a=3` silent peers shed every item there, with no freeze and unlimited cuts: 7007 and 8008 cuts per seed in 4 simulated s on the node. K=7 and 8 with 3 silent are ignored instead, with 5 and 6 cuts. So K=8 tolerates that better than K=9. 3 of 9 is 33%, so I wouldn't change the rule, but the table isn't monotonic, and K=9 is also the slowest with 2 silent: 316 rounds at `y=7`, against 42 at K=8.

### K<7 text that should go

| Where | Change |
|---|---|
| §1.4 | `3 <= sample_size` becomes `7 <=`. Keep "a run table covering `3..sample_size`", or the digest moves |
| §5.4 Cut rate, §6.9, §7.5, §8.1 first line | `D<3` becomes `D<7`, and `D` to 7 |
| §5.7 | The worked case and "at least four nodes": rewrite for at least 8 |
| §8.1 Small K | "K from 3 to 7" becomes "K of 7 and 8". Drop the table's columns K=3 to 6. Delete "K=3 needs every sampled peer to match" and its three bullets, "K=4 to 6 with a peer that never holds a body", and the K=3 to 6 clauses of "Two silent peers" |
| §8.2 Coin | Drop "an exact 2:2 at K=3" and "at K=3 in T7". Keep K=D=19. "Even N from 4 to 38" becomes "from 8" |
| §8.2 `t_in` | Drop "From K=3 to 8 ...", "At K=4 the two bars are equal", and the echo shares below K=7. Keep "3 of 7 and 3 of 8" |
| §8.2 Small K check | Drop the K=3 refuser bullet. Rewrite the T35 bullet. Keep the K=7 and 8 results |
| §8.3 | Keep the K=3 row: it's a check value for bytes the digest covers. Say so |
| §8.5 bound | Drop columns K=3 to 6 in both tables, and the "Closer starts" K=3 and K=6 results. Drop "K=3 with a silent peer" and "At K=4 that holds the pair ... 398 rounds". Default becomes 68, 42, 37, 31, then 30 |
| §13 | Latched K: K is never below 7. Toy result at K=5 goes. Dead zone item goes with F1 |
| Code | `node.cpp:25`, `limits.cpp:18`, `node_round.cpp:30`, `node_idle.cpp:23,27`. Leave `run_table.cpp`'s domain alone |
| Tests | T35 (N1 at K=4), T7 at K=3, and others. 32 lines in `acceptance/*.cpp` name K=3 to 6. Not triaged |

Changes entries stay, as history.

## 4. Double spends and the silent share (F3)

**A third limit, separate from the dead zone: the bound beats the root run even at unanimity.** Past `g`, only the root can land a pair, and at a low `y` its run is longer than the bound.

| K | 7 | 8 | 9 | 10 | 11 | 12 | 16 | 20 | 37 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Default bound | 68 | 42 | 37 | 31 | 30 | 30 | 30 | 30 | 30 |
| Silent a pair survives, table, allowing 9 rounds | 1 | 1 | 1 | 1 | 1 | 1 | 3 | 4 | **9** |
| Share of K | 14% | 13% | 11% | 10% | 9% | 8% | 19% | 20% | **24%** |

**On the node, 2 silent peers at K=7, 8, 9, 10 and 12: contested at every node, in 19 or 20 of 20 seeds at every start, with F1 or without.** K=37 with 10 silent: the same, since root `y=27` takes 36 rounds. Lone bodies do freeze there, so it's a pair that loses. Nothing is unsafe.

Whether 27% silent is "seriously wrong" is the owner's call, and I'd say it is. **But 2 of 12 (17%) isn't,** and K=37 tolerates 24%, so the bar is uneven across K.

**Recommendation: compute `L` at `y=K-floor(K/5)`, so a pair survives 20% silent at every K.** Then the bound is:

| K | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16 | 20 | 25 | 37 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Today | 68 | 42 | 37 | 31 | 30 | 30 | 30 | 30 | 30 | 30 | 30 | 30 | 30 |
| Proposed | 68 | 42 | 37 | **72** | **46** | **46** | **36** | **33** | **49** | **38** | **37** | **31** | 30 |

K=37 stays at 30, and at K≥26 in the range I computed (to 64) it stays 30.

| Node, 20 seeds, contested seeds | Current rule | With F1 |
|---|---:|---:|
| K=10, 2 silent, 7:2, bound 72 | 6 | **0** |
| K=11, 2 silent, 8:2, bound 46 | 0 | 0 |
| K=12, 2 silent, 9:2 and 5:6, bound 46 | 0 | 0 |
| K=16, 3 silent, 11:3 and 7:7, bound 38 | 5 and 0 | **0** and 0 |
| K=20, 4 silent, 12:5, bound 37 | no result | 0 |

**F3 therefore needs F1.** Those are explicit bounds on the scratch build. **Cost:** an attacker-held pair holds `W` for up to 72 rounds rather than 31, at K from 10 to 25. **K=8 and 9 with 2 silent would stay out:** 2 of 8 is 25%, and 2 of 9 would need 333 rounds.

## 5. Idle cuts with refusers (F4)

**K=3's single refuser is gone, but the churn isn't.** It needs `y<t_in`, so `K-t_in+1` refusers, or `K-a` silent peers from K=9 up. At K=4 to 6 one refuser doesn't churn either, as the author reports. Those K drop out regardless.

| Node, body with no other traffic | Holders freeze | Cuts per seed per simulated s |
|---|---:|---:|
| K=7, 1 or 2 refusers | Yes, without the refusers | under 5 |
| **K=7, 3 refusers** | **No** | **2500** |
| K=8, 2; K=9, 2 | Yes | under 6 |
| K=7, 8, 9, 3 refusers, with other traffic | That traffic freezes, in 1 s | 2500 to 7000 |
| K=7, 2 refusers and 1 silent | No | 60 |
| K=8, 2 refusers and 1 silent | No | 50 |
| K=9, 2 refusers and 1 silent | No | 1750 |
| K=9, 10, 3 silent | No | 1750, 2000 |
| **K=37, 13 refusers / 13 silent** | Yes / no | 89 / 25 |
| **K=37, 14 refusers / 14 silent** | **No** | **24,000 / 6000** |

It's unlimited until the tip or other traffic, at every K, including K=37 with 14 of 37 refusing. That's §13's refused-body defect, already known at K=37.

**Node CPU.** The empty-cut exception can't apply: these cuts select a body, and "an eligible body is always selected" stands. §5.4's limit gives at most one per round, so cost per round is bounded. Measured: 24,066 cut-and-round cycles at K=37 took 0.89 s of CPU with one body, harness included, so about 37 µs per cycle. Rates above come from the harness's very short RTT. At a real 100 ms RTT that's about 10 cuts per node per second, well under 1% of a core for a small `W`. It's linear in `|U|`, and I didn't measure a large one.

**The real cost is polling, not cutting.** `W` is nonempty, so the node polls at full rate rather than once per `idle_poll_interval` (1 s): at K=37 and 100 ms RTT, 370 polls a second rather than 37, sent and received across the network, indefinitely, for one body 14 peers refuse.

**Memory.** The cells that outgrew a 4 GiB guard, here and in the author's runs, are the harness transcript: about 1.4 GiB per simulated second at K=7 with 3 refusers, linear, and the same cell with `retain_transcript` off finished under the guard. So that isn't a node leak. I didn't measure node memory directly.

**Recommendation: pace it, rather than limit it.** When an idle cut selects exactly the set the previous idle cut selected, and nothing has frozen since, the next round opens no sooner than `previous round start + idle_poll_interval`, as an idle round does. It selects the same bodies, so §5.4's rule stands. It doesn't touch `min_cut_interval`, whose nonzero values the contract warns about. A changed `U` or a freeze ends it. A lagging peer's case costs at most about 1 s per repeat until it fetches, only with nothing else in `W`. **This is hand reasoning and I haven't run it.** The alternative is to accept the churn and state its polling cost in §13. The CPU figures don't force a change, so this one is the owner's call.

## 6. The author's readings

| Reading | Verdict |
|---|---|
| **C4, per-item run blocking** | **Agree.** "Blocked only when it has an active body and none of its bodies is in `W`" removes the twin problem. `node_sets.cpp:664` sets it per body and the item test matches, by reading. Needs a twin test |
| **C5, three-way left reachable** | **Agree for now.** It takes three chained bodies and marks on both outpoints. The node at `node_sets.cpp:608` publishes the anomaly and blocks both, by reading, so neither freezes and the failure is toward out. But "unmodelled" shouldn't reach freeze: add one T27 case |
| **The +17 explanation** | **Slightly off, harmless in practice.** 16 behind plus 1 overtaking, then a run of `L`, qualifies at clock `L+17`, which equals the bound. §8.7 sets marks at step 3 and evaluates freeze at step 6, and `node_sets.cpp` fires at `>=`, so in that literal worst case **the mark wins by one round.** At K=7, FINAL-in's item run is 53, not 51, which is 2 short too. The 16-round case needs only one margin moving, though. With honest replies it's 9, leaving 8 spare, which is why the node lands. Either use +18, which costs nothing, or say "9 honest rounds with slack". By hand, not run |
| **Zero meaning derived** | **Agree.** `node_sets.cpp:450-452` has `bound != 0 &&` so off-table nothing fires, which matches "0 outside the table" and fails safe. Off-table is unreachable anyway, since Config validates coverage. `CONTRACT.md`'s warning about `node_sets.cpp:439` is already handled in today's tree. There's no longer a way to say "mark at once", and nothing needs one |
| **K changes within an epoch** | **Agree, with one stated cost.** Lowering raises the bound and unsets nothing. Under K≥7 the range is only 30 to 68 (72 with F3). **Raising fires a clock already past the new bound at the next round end,** so a pair at K=7 with clock 40 that relatches to K=37 goes out, though K=37 would land it in 3 rounds. It needs D to recover from about 7 to 11 or more mid-tip with a pair still unresolved at the relatch. It's safe and rare, and it costs one pair until the tip. Worth a sentence and a test, not a rule |

## 7. Smaller items (F5)

- **Lower `TxKey` (N2) shows on the node.** K=8, no silent, 6:3: 5 of 10 seeds went to the 3-node side, and K=37, 22:14 went to the minority in 1 of 20. Either way one side wins, which meets the bar, and F1 doesn't change this materially. §13 already covers it.
- **Add tests:** F1 at K=8 and K=37; the overtaking round; a twin under C4; the three-way anomaly; a relatch past the bound; the D<7 gate with an open round and a mark; a flap across 7.
- **`stats()`:** expose rounds-off state, per section 3.
- **Bookkeeping:** `daemon/lotusd` in the parent still shows as modified, so check the gitlink's state before relying on the parent commit alone.

## What was run, and what wasn't

**Running code.**

- A standalone build, in my scratch directory, of the snowstorm sources in `impl/` as of 08:19 today, including uncommitted node work from the node lane, with the scenario driver based on the author's `scen.cpp`. Three variants: unchanged, F1, and F1 at `n=D` only. Plus a D gate at 3 and at 7.
- Lock-step model `pairsim.py`, patched from v5.4's: K=D all starts at K=7 to 20; K=37 at N=38 to 200; attackers. It isn't §13's simulator.
- Table checks in section 1.

**Seeds.** Node cells used 3 to 40 seeds and model cells 10 to 40. Rates in section 2 are small-sample.

**By hand or reading:** the zone formula (then confirmed by model), section 3's hole table apart from the marked node results, the pacing rule, the +17 analysis, the K-raise case.

**Not run:**

- §13's simulator with F1, F3 or the K floor.
- The acceptance suite or oracles with any of these changes.
- The pacing rule.
- A large `|U|` under churn.
- Three-way sets on either model or node.
- Sparse topologies: every cell is a full mesh.
- Real network timing.
- K>64 for the bound in F3.
- The trace of how lopsided starts reach the zone.
- K=7 to 10 under sampling (K<D), since K latches low only after a D drop.

---

# Delta review of contract v5.6.1

Daemon `1f5d2fca11`, parent `3bd7aba270`, span `684b42961c1f8fdf00f6477f65e5e61eb41d33e7913ccaf205ad0b0a11bc1752`. Covers v5.6 (daemon `15763cc04d`) and the §8.5 rule added in v5.6.1. Scratch work is in `/Users/shammah/repos/lotus-snowstorm-wt/scratch/review-v56/`.

## Verdict

**Node and oracles may take v5.6.1 as working text. It isn't ready to freeze, and the fallback's safety claim in §8.2 must be withdrawn.**

Take the K≥7 gate, the bound and the closure rule as written. Make the fallback's floor a parameter, because I expect it to change. Don't treat §5.4's pacing as final.

**Blocking freeze:**

| # | Section | What | Who |
|---|---|---|---|
| B1 | §8.2 | The fallback makes a two-sided freeze much cheaper for an attacker who can delay chosen replies. At K=37, N=38: 3 hostile peers rather than 10. At N=60 and N=100: none rather than 12 and 18. The heading and items 3 and 4 are wrong | Owner: is selective reply delay in scope? Author: correct the text |
| B2 | §5.4 | Pacing adds 1 to 3 s of mean latency on ordinary traffic with arrival spread, not only at low rates, on a node | Author: use the delayed form or drop the rule |
| B3 | §13 | The simulator hasn't run the fallback, the bound, the floor, pacing or the closure rule, and it needs a sequential attacker and chains under flips | Author |
| B4 | §8.5 | Closure rule: the rule itself looks sound and cheap, but it has never run in a node or oracle, and it has a gap for Pending items. Node and oracle both still keep the run | Node, oracles |

**Not blocking:** the hash, table and floor text are right. Holding a pair open isn't cheaper under the fallback in the cells I ran. Repeated drops below K aren't a cheap reset. F3's real-time cost is true but needs fuller wording.

## B1. The fallback's safety (§8.2): a concrete break

**Where the reasoning fails.**

- Item 3 says two-sided FINAL-in "is a count of voters at those times, and it is what it was under the majority rule, however they moved." That's true of each moment, but the two moments differ. An attacker first freezes one node on A while support is high, then moves the remaining voters to B. The fallback lowers the cost of that second step.
- Item 4 says a hostile share "gets nothing it lacked", and that holding camps below `a` gives no run. It's right about holding, but it never looks at the exit. Below `a`, the fallback lets an attacker choose which way a node leaves, with only a plurality.
- To flip a node, v5.5 needs `y_B>=19`. v5.6 needs only `y_B>y_A` with `y+n>=23`, so 12 votes to 11 will do. If the attacker can delay honest replies past a victim's deadline, it can create that state without casting those votes.

**The sequence.** K=D=37, N=38, 3 hostile, 35 honest, of which 26 on A and 9 on B. Bound 30. Traced in the model by `t7.py`.

1. **Rounds 1 to 18.** One A node, X, gets all its replies plus hostile YES on A, so `y_A=28`, and it freezes A at round 18 (L(28)=18). At every other node A replies are dropped, so `y+n` stays below the floor, and hostile peers vote B to the B nodes. Those nodes make no move and gain no run.
2. **From round 19.** Hostile peers vote B at every remaining node, and A replies are dropped until `y_A` is 10 or 11 and `y_B` 11 or 12, with `y+n>=23`. The fallback moves nodes to B. The coin skips about half of them at K=D.
3. **Rounds 21 to 23.** `y_B` runs 18, 22, 34, 36, and from there no help is needed.
4. **Rounds 25 and 26.** 34 nodes freeze B, ahead of the bound.

**Result:** 1 node frozen on A and 34 on B, in 10 of 10 seeds. The same attacker without the fallback: 0 of 10, with every other node stuck at `y=10:11` and contested at round 30.

**Smallest hostile count giving a two-sided freeze in at least 5 of 10 seeds.** Model, searching over the split. "Floor 30" means the fallback requires `y+n>=K-floor(K/5)`.

| Cell | v5.5, no fallback | v5.6 | Floor 30 |
|---|---|---|---|
| K=37 N=38, suppression, s=0 | 10 | **3** | 7 |
| N=38, s=2 | 12 | 5 | 9 |
| N=38, s=4 | 14 | 7 | 11 |
| N=38, s=6 | 16 | 11 | 14 |
| N=45, s=0 | 9 | **1** | 6 |
| N=45, s=8 | 18 | 13 | 15 |
| N=60, s=0 | 12 | **0** (6 of 10 seeds) | 6 |
| N=60, s=6 | 18 | 8 | 14 |
| N=60, s=12 | 24 | 20 | 22 |
| N=100, s=0 | 18 | **0** | 9 |
| N=100, s=10 | 30 | 15 | 24 |
| N=100, s=20 | 39 | 30 | 36 |
| K=37 N=38, no suppression, s=0 / 2 / 4 / 6 / 8 | 11 / 12 / 14 / 16 / 27 | 12 / 13 / 13 / 14 / 27 | 11 / 12 / 13 / 14 / 27 |
| N=60, no suppression, s=0 / 6 / 12 | 18 / 22 / 26 | 20 / 22 / 24 | 18 / 22 / 24 |
| N=100, no suppression, s=0 / 10 / 20 | 33 / 36 / 39 | 36 / 39 / 39 | 33 / 39 / 39 |
| N=200, no suppression, s=0 / 20 | 66 / 72 | 66 / 72 | 66 / 72 |

**Corrected in the v5.7 delta:** the no-fallback figures at N=60 and N=100 here came from a starting margin that was too favourable to the defender.

Small K, K=D, with suppression (v5.5, v5.6, floor): K=10 5, 3, 4. K=12 5, 3, 4. K=16 6, 3, 4. K=20 7, 3, 5. Without suppression, K=8 to 20 stay equal or within 1. At K=7 and K=9 the search found none, and at K=8 none with suppression. That says only that this attacker failed, not that those K are safe.

**Intermediate floors at K=37, s=0, with suppression:** N=38 needs 5, 6, 7, 8 at floors 26, 28, 30, 33, and N=60 needs 4, 4, 6, 8. No floor restores v5.5: even at floor 33 the costs are 8 and 8, against 10 and 12.

**FINAL-in on both sides (suppression), N=38:** none / v5.6 / floor 30 all have 0 at h=5. At h=6, 7 and 9, only v5.6 gets it, in 10 of 10 seeds. At h=12, v5.6 and floor 30 get it and no fallback doesn't. At h=13, all three do. So v5.6 halves this cost too. At N=60 I saw two-sided freezes but not two-sided FINAL-in: 0 in cells up to h=16.

**What this attacker has to do, and the limits of the result.**

- It delays or drops chosen honest replies per victim per round: about 40 to 50% of replies at all victims, for 10 to 20 rounds. It knows each peer's preference. That's strong, but nothing in the contract rules it out. §2.4 refers to a superseded design, and there's no normative adversary model.
- It's a lock-step model with an omniscient attacker, not a node, so take the numbers as a relative measure. Real timing makes this harder, and a smarter attacker may do better. §13's simulator found two-sided freezes at 20% by another route.
- **Without selective delay, the fallback changes the cost by at most about 2, in either direction, and only at 30% hostile or more.** So against voters alone, the author's conclusion holds on these cells.

**Items the review was asked about.**

- **Holding a pair open is not cheaper.** Echo attacker, lopsided starts, N=38 to 200 with silent peers: 168 cells, 15 better with the fallback, 0 worse, no two-sided. The author's concession (`p-q+1` rather than `19-q`) didn't show up as a loss, because the zone already held camps for free under v5.5.
- **§8.8's K<D partition.** Static partition with replies lost across it, N=60 and 200, split .5 to .8, hostile echo 0 to 30%, healed or not: 96 rows, no two-sided freeze with or without the fallback. **A static partition isn't the danger.** A rolling per-victim partition is the suppression attack above, and it works at K<D (N=45 to N=100 in the table). So item 5's open point is answered for the worse.

**Recommendation.**

1. Owner decides whether selective reply delay is in scope. If it is, §8.2 can't stand as written.
2. Raise the floor from `a` to `K-floor(K/5)`, the same `y` the bound uses. Below it a pair can't land within the bound anyway, so moving gains little. It raises the cost (3 to 7, 0 to 6, 0 to 9, FINAL-in 6 to 12) but doesn't restore v5.5, as the table shows.
3. **The floor's price, measured on the node:** with bound default, 10 seeds, every cell at or below 20% silent behaves as v5.6: `split 37 5` and `split 37 2`, `split 8 1`, `split 16 3`, `split 10 2`, all 10 of 10 frozen and 0 contested. But K=37 with 9 silent, 22:7, goes back to v5.5's result: 5 of 10 seeds fully frozen and 62 contested nodes summed over seeds, where v5.6 has 10 of 10 and none contested. **Corrected in the v5.7 delta:** 62 was my harness stopping at 120 s. The author's 145 is right. So above 20% silent, the dead zone returns. That is the trade against the owner's stall bar, and I think it's the right one, but it's the owner's call.
4. Correct the §8.2 text: withdraw the heading's "doesn't make two-sided FINAL-in or a freeze easier", correct items 3 and 4, state the attacker this assumes, and replace "72 attacker cells" with this result.
5. Add the sequential attacker to §13's simulator.

This corrects my v5.5 delta. I proposed F1 with the claim that safety wasn't at issue, and the author's evidence cites my count. I've marked both places above.

## B2. Pacing (§5.4)

**Is it precise enough?** Yes, to implement. I wrote it from the text and the node lane wrote much the same. The text needs to state:

- whether an empty cut between two identical cuts ends the pacing (the node lane says yes, the text is silent);
- what an `EpochCutRequest` between them does;
- that discovery while idle isn't a change to `U`;
- that the flag isn't journaled, so a restart forgets it;
- which rounds count as "the first" after a paced cut.

**Liveness: none lost in the cells I ran.** All bodies froze in all cells. In refuse-late traffic the frozen counts match. Repeat rates fall as intended: K=37 r=14 from 24,000 cuts/s to 33, K=7 r=3 from 10,033 to 39 per 4 s, K=9 r=3 from 28,016 to 51.

**The disturbance is understated. This one is blocking.** The text expects "higher latency at low arrival rates with spread, by about one interval and possibly more". On a node (harness with a short RTT, patched snapshot), mean/max ms:

| Cell | No pacing | Pacing | Pacing after 4 s |
|---|---|---|---|
| K=16, 20 bodies in 10 s, spread 500 | 412/733 | **2420/3704** | 412/733 |
| K=16, 20 bodies, spread 2000 | 672/1599 | **3412/5024** | 672/1599 |
| K=16, 200 bodies, spread 500 | 441/932 | **1444/3715** | not run |
| K=16, 200 bodies, spread 2000 | 691/2378 | **2921/6314** | 691/2378 |
| K=37, 20 bodies, spread 500 | 348/658 | **2529/3569** | not run |
| K=37, 20 bodies, spread 2000 | 528/1232 | **3588/5127** | 528/1232 |
| K=37, 100 bodies, spread 2000 | 515/1374 | **2777/4746** | not run |
| K=8, spread 2000 | 979/2402 | **3479/5101** | not run |
| Spread 0 | 401/632 | 401/632 | |

These are 2 to 20 bodies per second, and the cost is still large at 20, so it isn't confined to low rates. With one body, each spread cell adds about 1.0 s. Nothing about variant B's result was run in §13's simulator, so whether its figures survive is still open.

**Fix tried:** pace only after the same set has repeated for 4 s or more (the value is provisional). Stream latency matches no pacing in the cells I ran, and one lagging node is unaffected. The refuser cost is full rate for 4 s, then paced: K=37 r=14 makes 96,210 cuts over 10 s, against 330 paced and 240,066 unpaced. So it bounds the long-run cost and not the first seconds. I recommend this form, or dropping the rule, which the text already offers as the alternative.

## B4. The closure rule (§8.5, v5.6.1)

**Reading.** The rule changes nothing in `W`, `X`, votes, counters or FINAL-out. The only thing it changes is when FINAL-in can arrive. Freeze reads the root run, `W`, the FINAL-in Pending veto and resync (§8.7), and none of those needs a child's item to be FINAL. So a chain lands through the root whether or not a child's run was cleared.

**Can a parent outside `W` hold a chain back for long?** Not through this rule.

| Case, K=37, single node, hand-scheduled votes (`lag.py`) | v5.6 | v5.6.1 |
|---|---|---|
| Plain parent at full OUT lead, y≥33: child FINAL-in | round 3 | round 6 |
| Depth 5, each level plain at full OUT lead, y≥33 | 3 at all | 6 at all |
| Parent pair at −8 against +8, y≥33: child | 3 | 12 |
| Depth 3, each a pair at −8 | 12 at all | 12 at all |
| y=31: plain parent / parent pair | 5 / 5 | 8 / 14 |

- The author's numbers hold: round 6, and no adding up along a chain, since counters at every depth move together. The pair case above overtakes in 9 rounds, with both margins moving. The author's 16, when only its own margin moves, I checked by hand.
- **The bound still fits, by hand.** Parent and child each spend at most 16 rounds behind, in parallel, then overtake, then L, then one more: `L+18`, exactly what `max(30,L+18)` allows.
- **A flapping parent costs only FINAL-in, and needs a hostile share.** For a plain parent to leave `W` and come back with the child still at `y>=31`, honest support must be 18 or less while `y_child` reaches 31, so 13 or more hostile of 37. Then the root can't qualify either. A chain model with hostile peers cutting a parent on and off every 1 to 8 rounds, in `c1.py`, gives identical rounds under both readings, which is expected, since `W` doesn't read the rule.

**Can it stop a double spend's descendants from ever landing?** Not this rule. There is a separate pre-existing route, the one §8.5's last paragraph calls untested:

- A child outside peers' `W` draws NO, so a parent's OUT period can reach real FINAL-out. A retired child stays out until rollover or an idle cut.
- **Ordinary case: fine.** At a 50:50 split the child sheds at every node, since `y` is below 24 and then below 19. The winner freezes alone and the child returns at the next cut, one batch later. Seen in the model at K=37 N=38 s=5, K=16 and K=10 with no attacker.
- **Hand trace of a gap, not run:** node X has `W={B}` with child B0 retired, and peers froze `{B,B0}` as one batch. X's root `ρ(O ∪ {B})` isn't retained by any peer, `W` isn't empty so no idle cut, no freeze so no rollover, and §7.1 row 1 ignores a disclosure of a retired ID. X then freezes nothing more until the tip. §6.11 says only "a superset whose extras nobody selects, or a node that froze the loser" can't exit, and this is neither. It needs X's OUT run to qualify while peers' didn't, which is rare without an attacker and has to be tested.
- **My model showed stranded nodes here (K=37 N=38 s=5: 106 of 660; K=10 N=11 s=1: 30 of 200), but I don't count them as a finding,** because that model has no retained roots, and those nodes had a root that peers would have retained in the real protocol. Only the hand trace above stands, and it applies when the batch was a single one.

**Is the contested child's later FINAL-in and lift harmful?** It's a small cost and not a safety problem.

- **Here it does add up.** A contested body enters `W` only after FINAL-in, so nested contested levels resolve one at a time: `L` per level. K=37: rounds 3, 6, 9, 12 at y≥33, and 5, 10, 15, 20 at y=31, against all at once under v5.6. Peers that froze keep voting, so `y` holds, and nothing is lost beyond those rounds. §8.5's "not cumulative along a chain" should say it applies to non-contested levels. §6.11's row "FINAL-in at gate `g` lifts the mark and it rejoins" should say parents first.
- A later lift means fewer FINAL-in members blocking rivals, so if anything it's safer.

**The rule narrows the state it targets but doesn't remove it.**

- With honest votes only, `y_child<=y_parent` always, so a child never finishes ahead of its parent, and the parent's FINAL-in then keeps it in `W`. The state therefore needs a hostile share, and the rule's "why" doesn't say so.
- **Sequence (`lag.py`, one node, votes scheduled by hand):** hostile peers vote YES on child, NO on parent. Rounds 1 to 3: `y_parent=23`, `y_child=33`, so the parent is kept with no run, and the child gets FINAL-in at round 3 under **both** readings. From round 4: flip votes as in B1. The parent leaves `W` at round 8, and the child stays FINAL-in on the losing side, blocking its rivals for its lifetime.
- From a split of 26 of 35 on A, that takes about 5 hostile (`y_child>=31`, L=5) plus the B1 delay, by hand. I haven't run the whole thing end to end.
- Not a reason to drop the rule, but the text shouldn't imply the state is gone.

**A gap: Pending items.** The rule says "its contributing body". A Pending item has none, so it isn't blocked, can reach FINAL-in (§7.5 has FINAL-in Pending items), and its state transfers unchanged when the body arrives (§7.4). So a child of an out-of-`W` parent can finish a run while its body is withheld, then land in the same state, with a freeze veto as well. By hand. The text needs to say either that this is accepted or what applies.

**Implementation state.** `node_sets.cpp` flags `blocked_dependency` only on kept bodies (the closure work loop), and the node lane is editing it, so the flag may have moved. CONTRACT.md says the oracle's `constraint_model.cpp` does the same, and the author's note says neither is evidence. **Nothing here has run the rule in either of them.** My chain model's 102 cells, flips, silent peers, flapping and rivals alike, show no difference between the readings and no FINAL-in outside `W`, so they don't exercise the rule beyond showing it harmless to `W`. T27's 79 cases are the first place to check.

## Check 1. Hash, scope, bound table

**All run, all correct.**

- v5.6 span `7dbf146f…` and v5.6.1 span `684b4296…` match with the trailing newline. Archives: v5.5 `f3993fc9…`, v5.6 `7dbf146f…`.
- v5.5 to v5.6 changes: status, §1.4, §5.4, §5.7, §6.8, §6.9, §7.5, §8.1, §8.2, §8.3, §8.5, §12, §13, Changes. v5.6 to v5.6.1: versions, the §8.5 paragraph, the D8 sentence, Changes.
- The bound table K=7 to 64, recomputed from the run table with `L` at `y=K-floor(K/5)`, matches: 7:69, 8:43, 9:38, 10:73, 11:47, 12:47, 13:37, 14:34, 15:50, 16:39, 17:37, 18:32, 19:30, 20:38, 21:33, 22:31, 23:30, 24:30, 25:32, then 30 from K=26. `y>=a` everywhere.
- K=37 is unchanged: `a=23`, 24/19, `g=31`, L=7, bound 30.

## Check 3. K≥7 floor and the refinement

**Text is fine. A repeated drop isn't a cheap reset.** By reading and hand, not simulated.

- Lowering K from k needs D<k, so `c` slots available gives at most `c` clears, and at most K−7, per epoch. It matches `rules::lowers_k` at round open.
- A flap across 7 with K≤D clears nothing, since K doesn't go below D's latch again and each value of K is used once per epoch. K rises only at rollover, idle cut or tip.
- So cost per epoch stays §8.1's table: 9/3, 26/7, 101/36.
- A drop below 7 and back below K lowers at once, with one clear, and can use up many values in one step.

Two side effects to state: lowering K raises the bound with the clock kept (K=12 to K=10: 47 to 73), and a latched low K lowers hostile tolerance (already in §13).

## Check 5. F3's real-time cost

**True but incomplete.** Measured on a node with a short RTT, time to contested at every node, under full growth:

| Cell | Time to contested |
|---|---|
| K=37 s=15 | 305 s (bound 30; same with flat 30) |
| K=10 s=4 | 993 s |
| K=16 s=6 | 441 to 449 s |
| K=8 s=3 | 497 s |
| K=7 s=3 | 921 to 929 s |

By hand, from about 0.4 s: 30 rounds is about 7 min, 73 rounds about 18 min. The text should add:

1. Doubling needs `Y+U'>=a` with `Y<a`. In F3's landing cases (≤20% silent, unanimous) `Y>=a` is a root success, durations decay, and the pair lands fast: K=10 s=2 in 0.3 s, K=16 s=3 in 0.1 s, K=37 s=9 in 0.1 to 0.2 s.
2. So the many-minute cases are mostly ones where the pair can't land anyway, or a hold.
3. K=37 already costs 5 to 7 min, so this isn't new. The added cost is at K=10, about 11 more minutes at worst.
4. If the tip interval is shorter than this, the bound never fires in that tip, and `W` is held to the tip.

K=8 s=2 6:1 stays contested (5 of 5), as the spec says.

## What was run, and what wasn't

**Run on a node** (my patched snapshot of `impl`, in-process harness, short RTT, full mesh): pacing latency and refuser rate, F3 timings, fallback and floor on dead-zone cells.

**Run in my lock-step models** (`sim2.py`, `advs.py`, `chainsim.py`, `lag.py`, not the contract's simulator): every attacker number in B1, hold-open, partition, chain cells and chain timings. N=100 suppression cells used a step of 3, N=60 a step of 2. The N=200 suppression search didn't finish and I stopped it.

**By hand:** the hand trace of the retired child, the Pending gap, the bound's fit for chains, the flapping threshold, all of check 3.

**Not run:**

- §13's simulator on anything here.
- The acceptance suite or oracles on anything here, including the closure rule.
- Any attacker on a node: B1 is model only.
- The child-window sequence end to end with B1.
- The retired-child gap, on anything.
- Real network timing, or whether selective delay is practical at these rates.
- Sparse topologies, or three-way sets.

---

# Delta review of contract v5.7

Daemon `b04f677ba0`, parent `d800d76609`, span `6d694b091aeeeea0d4fa8dbf5063fdba60c3f8245a1dd792e274634f4a4613fd`, which I recomputed and which matches. Node `f9d43dac78`: the 387 of 387 is as reported, and I didn't rerun it. Scratch work is in `/Users/shammah/repos/lotus-snowstorm-wt/scratch/review-v57/`.

## Verdict

**Not ready to freeze, but close on the text.** v5.7 applied the v5.6.1 findings correctly. Three text changes, two owner decisions and three pieces of evidence remain (section 5). The most important new points:

- **The bound is a safety parameter.** Raising it makes the sequential attack cheaper, so a bound of 1,000,000 isn't an option for K=8 or any other K.
- **My K<D table in §8.2 is wrong** in the no-fallback column, and the floor 30 column is unsettled, because my model and the simulator disagree by a factor of two.
- **§13 omits a no-attacker stall** the simulator found: 12 to 25% silent on D=37 and D=64 graphs.

## 1. B1 to B4, and K=37 with 9 silent

| Finding | Status against v5.7 |
|---|---|
| B1, fallback safety | **Text fixed, decision open.** Claim withdrawn, floor is `conflict_plurality_floor`, default `K-floor(K/5)`, attacker and limits stated. Still open: the owner's scope decision, and §8.2's table, which section 2 corrects |
| B2, pacing | **Text fixed.** Delayed form, what ends it, restart, costs. The author's two extra costs (a new body every 4 s never paces; a spread above 4 s brings back an interval) read as correct to me. T18 pins the hold. Discovery while idle and a requested cut aren't pinned yet, by the test lane's own note. §13's variant B hasn't run the hold in the six files named |
| B3, simulator | **Mostly done.** The sequential attacker, the floors and the dead zone have run. §13 and §8.2 still say they haven't, and need updating. "Chains under flips" ran as FC2 (2,160 runs, 0 dual, 9 off-chain), but `an_fc.txt` prints no closure-on against closure-off comparison, so I can't call that one answered |
| B4, closure | **Fixed in text and node.** `node_sets.cpp` at `f9d43dac78` flags non-kept children, by reading. The Pending limit is stated and T27 pins it. T27 runs the retired-child trace with a design-pending label |

**K=37, 9 silent, 22:7: the author is right, 145. My 62 was my error.** My harness stopped at 120 s, and the bound takes up to 261 s to fire at every node under round growth. Rerun with a 700 s horizon: 145 contested, which is 5 seeds of 29 nodes. At 120 s the same binary gives 62 again. The 8-silent cell gives 120, which is 4 seeds of 30, also matching the contract. I corrected my earlier line.

## 2. The simulator against my attacker

**Neither attacker is optimal, and each cell's true cost is at most the lower of the two.**

| K=37, delay, s=0, least hostile for a two-sided freeze | No fallback | Floor 30 | Floor `a` |
|---|---|---:|---:|
| N=38, both | 10 | 7 | 3 |
| N=60, simulator (30 fresh seeds) | 8 | 7 | 0 |
| N=60, my model as in §8.2 | 12 | 6 | 0 |
| N=60, my model, one-round start (30 fresh seeds) | 8 to 10 | **4** (24 of 30) | |
| N=100, simulator | 10 | 12 | 0 |
| N=100, my model as in §8.2 | 18 | 9 | 0 |
| N=100, my model, one-round start (30 fresh seeds) | 10 (16 of 30) | **5 or lower** (27 of 30) | |
| N=200, simulator | 15 | 20 | 0 |

**No-fallback column: the simulator is right and I was wrong.** My nodes started with a margin of 2, a head start nothing in the protocol gives them. The simulator gives an A node one counted round and aims at the lower-key member, which an attacker can arrange. With a start that flips in one round, my model reproduces its numbers: N=100 h=10 16 of 30 against its 17 to 19, N=60 h=10 30 of 30.

**Floor 30 column: unresolved, and the simulator's attacker doesn't look optimal.** On fresh seeds (`t9.py`, `t11.py`) my attacker gets 29 of 30 at N=100, h=9, margin 2, and 27 of 30 at h=5, margin 1. The simulator has 10 of 30 at h=10 and 0 of 30 at h=6.

- It isn't the choice of how many A replies to keep: highest against lowest made no difference (`t10.py`).
- It isn't winner's curse: those are fresh seeds.
- It isn't explained by the one-counted-round start, since by hand that also flips in one round.
- **So either the simulator leaves something unused, or my lock-step model is too kind to the attacker.** Timing of rounds is the leading untested difference. A trace of one cell, N=100, h=5, b=22, floor 30, on the simulator should decide it.

**§8.2's table has to change.** Replace its K<D rows with both sources, and qualify "no floor restores v5.5". At N=38 that holds. At K<D the gap between floor 30 and no fallback runs from none to about half, depending on which model is right.

**Is floor 30 defensible as the default? Yes, as a provisional default, and clearly over floor `a`.**

- **Against floor `a`:** floor `a` costs an attacker nothing at N>=60, in both models. With no attacker at all, on clustered meshes (`an_fc`, `inter` up to .5, 3,240 paired runs), two-sided freezes go 247 with no fallback, 255 at floor 30 (p=.057), 279 at floor `a` (p<.0001, and p=.0001 against floor 30). So floor `a` is worse even with no attacker.
- **Against no fallback:** it closes the zone at or below 20% silent, which the owner's stall bar needs. Simulator: N=38 with 5 silent, none stuck 1.0% against 0, and N=45 with 9 silent 0.2% against 0.
- **Its cost is narrow.** At K=37 with K=D it's only 8 or 9 silent. From 10 silent every floor is stuck, since `L(27)=36` exceeds the bound (`an_seq1`: 30 of 30 for all three). At 9 silent, N=38, the simulator has 4.1% stuck, on splits 5 and 6 only, the same as no fallback. At N=45 with 9 silent, 0.
- **How practical the attack is, in the simulator:** with arrival spread of even 1 tick (0.2 s), or traffic at rate 1, no setting reaches half at any N. With sight of 75% of peers or less, neither floor does, and no fallback does only at N=38 when the attacker guesses unseen peers (h=11, 22 of 30). Runs with any dual at spread 5, none/30/`a`: N=38 18/27/47, N=60 14/13/29, N=100 4/4/28. So under realistic conditions floor 30 tracks no fallback and floor `a` doesn't. In one blind cell (N=38, see .9) no fallback falls at h=11 and neither floor reaches half.

**If the owner rules selective delay in scope as a hard requirement,** no fallback (a value above K) is the only safe setting, and the zone comes back. That choice is already a `Config` value.

## 3. The bound on real nodes at K=8

**What's known.** `r4-rate9`: default bound 9 of 12 resolved, 1,000,000 bound 12 of 12. All three failures are split 6-3, none are 3-6 (Fisher p about .2, so weak). Successful tries finish in under 100 ms by the poll loop, so 43 millisecond rounds and the resolution take similar wall time.

The per-node logs are gone, so **that the bound fired before fetches finished is still a hypothesis.** The 6-3 asymmetry fits it. In 6-3 the majority holds the lower-fee body, so the minority has to take a lower-fee body through the holding path, while in 3-6 the fee-bump path is direct. I haven't confirmed that. One instrumented run decides: per node, clock start, mark time, rounds elapsed, and when each body was admitted at each peer.

**Why it isn't only a regtest artefact.**

- §6.9 lets a round end when replies are in, so the bound's real-time length is about `bound × RTT`. There's no floor.
- §8.5 derives 18 as rounds spent behind, with voters already holding both bodies. Nothing in it covers the time for voters to get there.
- A clock starts when this node tracks both, so a fast round rate races the fetch at peers. At K=37, 30 rounds is shorter than K=8's 43, so K=37 on a fast network is no safer.
- At 100 ms RTT, 30 rounds is 3 s, which probably covers propagation, but not a lost fetch and a retry.

**"Count only rounds in which the node held both bodies": no.** The clock already starts when the node tracks both, so this changes nothing at this node. The delay is at peers. A stronger form, counting only rounds where peers' votes show both bodies, gives an attacker or silent peers an indefinite hold, which is what the bound exists to end.

**Raising the bound: no. It weakens safety.** My model, one-round start, least hostile for a two-sided freeze (`t10.py`, best split, at least 5 of 10):

| Bound | N=38, floor 30 / none | N=60, floor 30 / none |
|---:|---|---|
| 30 | 7 / 10 | 4 / 9 |
| 45 | 7 / 10 | 2 / 7 |
| 60 | 7 / 10 | 2 / 6 |
| 100 | 7 / 10 | 0 / 4 |
| 300 | 3 / 6 | 0 / 3 |

Longer holds let X freeze at lower `y`, and give the flip more rounds. **§8.5 should say this:** the bound also limits the sequential attack.

**A wall-clock minimum: yes, as a floor, kept small, and only after the instrumented run confirms the cause.** A floor costs nothing where rounds are already slow enough. It needs no peer input, so no attacker can extend it. Its cost is that on a fast network it does hand an attacker more rounds, as in the table. By hand, that's partly offset, since a victim with dropped replies waits out its deadline (4 times the estimate), so it gets about a quarter of the rounds per second. A floor added on top of the rounds, rather than a floor under them, would add attack rounds at every RTT, so I reject that form.

**What I'd write in §8.5, after "The bound.":**

> **A minimum time.** A set's bound also needs `contested_min_time` to have passed since its clock started, 2 s by default, read at each round end. Zero turns it off. It doesn't restart, and it has no effect on a denial bit. Rounds can end as soon as replies are in (§6.9), so on a fast network the bound's rounds could end before peers have fetched both bodies, which this section's 18 doesn't cover. The default is under the bound's own length at an RTT of about 70 ms or more at K=37, where it changes nothing. On a faster network it gives an attacker more rounds, and a longer bound makes §8.2's attack cheaper (table). So this isn't to be raised to cure a slow fetch. Provisional; a review's model and one regtest cell; no node has run it.

**Tests and follow-up:** a T27 or T37 case for no mark before the time with rounds past the bound, and a mark at the first round end after it. Existing bound tests set zero or advance time. Rerun `r4-rate9` with the rule. The 2 s is my provisional value: it covers a regtest fetch timeout of 1 s and one retry, and it needs a real fetch-timeout default to be checked against, which I didn't find in `node.h`. The simulator's ticks are too slow for this floor to bind, so it can't test the fast case without scaling.

## 4. "`conflict_double_final_in` is emitted once"

**"Once" should read once per unordered pair, so the lane's reading of the anomaly is right. But the pin of 2 rests on a separate question the contract doesn't settle, and I think its answer is wrong.**

- **The anomaly count.** §8.5's first statement is about "directly conflicting bodies", so a pair. The T27 sentence stops at A and B, where the test does assert 1.
- **The node and oracle differ on a longer chain.** The node (`node_sets.cpp`, `double_final_reported`) emits unless both bodies are already flagged. The oracle lists each pair once. On A-B, C-D, then B-C, all FINAL-in, the node emits 2 and the oracle 3. By reading, not run. Pick per pair and change the node to track pairs.
- **The second anomaly depends on C entering `W`.** T27 at `f9d43dac78` observes C in `W` after B's FINAL-in, because neither A nor B is kept. §8.5's conflict rule says a body directly conflicting with "a live FINAL-in winner" is effectively OUT, and doesn't say whether B counts as a winner. The test lane has noted that §8.5 names only A and B.
- **Why that reading looks wrong (by hand, not run).** The test's C reaches FINAL-in only because it answers with full matches. With `y` from `a` to `g-1`, C gets a root run and no IN run, so C can **freeze** beside a live FINAL-in B. Another node where A didn't reach FINAL-in has B kept and can freeze B. That's a two-sided freeze on `o2`, and it contradicts this paragraph's claim that "the failure is toward the pair being out". It needs a hostile share and the kind of attack in §8.2, so it's rare, but it's the wrong direction.

**What I'd write:** in the conflict rule, "a body directly conflicting with `O_{k-1}` or with any live FINAL-in body, kept or not, is effectively OUT". And in the T27 paragraph: "emitted once per unordered pair; C then stays out, so all three are out until the tip". The T27 pin becomes 1, unless C reached FINAL-in before B, which still gives a second pair. The cost is C staying out until the tip, only in this anomaly. **That's for the author to decide.** If the author keeps C in `W`, the text should say so and own the freeze above.

## 5. What blocks a freeze

**Owner decisions:**

1. Is selective reply delay in scope? It sets the floor. My recommendation: floor 30, recorded as not resisting a fully omniscient delay attacker.
2. Whether to require a peer-selection rule, or a host rule replacing silent peers (item 7).
3. The decisions §13 already lists.

**Text:**

4. §8.2: replace the K<D table rows, and qualify "no floor restores". §8.2 and §13: say the simulator has now run the attacker and floors.
5. §8.5: state that the bound limits the sequential attack, and add the minimum time once item 8 confirms the cause.
6. §8.5: once per pair, and rule on whether a body conflicting a non-kept FINAL-in member can enter `W`, with node and T27 following.
7. **§13: record the stall on sparse meshes with silent peers.** It's in `an_fa6` and `an_fa7`, and I found no mention by searching v5.7. With no attacker, with 20% silent, the frozen share is .09 to .91 at D=37 and .10 to .92 at D=64, with stalls in 10 of 10 seeds at rate 1 or more, against 1.000 at full mesh. It begins at 12% silent (D=37: .73 to .98). `sample_mix=1` restores 1.000, and replacing a silent peer brings 1.0 at one setting (`v28check`), with eclipse effects still to review. That's a stall without an adversary, against the owner's bar. Silent peers on a static D=37 are the expected mainnet shape, given "reaching `D>=37` takes about 20 outbound". **I'd rank this first among these.** I only read these results and didn't review the model behind them.

**Evidence:**

8. An instrumented run of the K=8 failure, then `r4-rate9` with the rule.
9. Reconcile floor 30 at K<D: the N=100, h=5, b=22 trace.
10. A closure-on against closure-off comparison from FC2, and §13's variant B with the hold.
11. No attacker has run on a real node. I wouldn't hold a freeze for it if the owner rules the attacker out of scope, but it should be stated.

**Not blocking:** the hash, the floor text, the K≥7 text, the bound table at K=37, and the 387 tests as reported.

## What was run, and what wasn't

**Run:** the span hash. My model on fresh seeds, at margins 1 and 2, with the bound varied (`t9.py` to `t12.py`). My node harness on K=37 with 8 and 9 silent, to 700 s.

**Read only:** the simulator's six result files and `sim.cpp`'s attacker. I didn't rerun the simulator. `r4-rate9` and `conflictrate.py`. T27's case and the node's anomaly code.

**By hand:** the C freeze in section 4, the node-oracle difference on longer chains, the round-rate reasoning and the offset from victims' deadlines in section 3.

**Not run:** the minimum time on anything. The instrumented K=8 run. The simulator trace. The acceptance suite.

---

# Delta review of contracts v5.8, v5.9 and v5.10

Daemon `7831999694`, parent `a84ebf2b2f`, span `346239bb7579335a42bdb0b70e3a2044330b97b278782fb75e47dcbf189a3341`, against v5.9, span `6ff971bc...`, archived. v5.8, span `edffdec5...`, and v5.9 are covered here too, since I hadn't reviewed them.

## Verdict

**I couldn't break the frame rule.** No surviving run votes for a wrong root, and one frame is well defined for peels, replies and polls. The rule's text needs one correction, about the body commitment. It has no direct test yet.

**Item 13 opens no relay or denial problem I can find, and the class-blind allowance doesn't weaken it. It's the stronger rule.** The class-based "must" is the weak part, and the claim that the relay touches no `W`, root or run is wrong as written.

**The Denied row is correct for what it says, but N1's measured refusal is `hold_budget`, which the row doesn't cover.** That is the one Medium finding that bears on what the owner is deciding.

**The N1 citations are accurate.** K=7 isn't stated anywhere in the review or its logs. The derivation holds, with one small exception, and the text should mark it as derived.

**The digest and constants are unchanged,** shown below by four separate routes, with one route not run.

**v5.8 applies my v5.7 corrections accurately.** All its tables I checked match their result files. **v5.9's minimum time has one Low-Medium gap.**

N1 itself stays open, and so does the sparse-mesh stall in §13. Both fail the owner's bar that there's no stall without an adversary. The contract says so plainly. I rate them High as open problems, not as defects in this text.

| # | Where | Finding | Severity |
|---|---|---|---|
| F1 | §7.1, §8.6 | No wrong root or abusable run found | None |
| F2 | §8.6 | "a `W`" omits the body commitment | Low-Medium |
| F3 | §7.1, §8.5 | Frame boundaries: text gaps, order-dependent quota, `TxAdmitted` cost | Low |
| F4 | §7.1 | Frame cost unpriced, no direct test | Low-Medium |
| D1 | Denied row, §13 | `hold_budget` refusal, and hold backoff, not covered | Medium |
| D2 | Denied row | "ran that shape" overstates | Low |
| R1 | §1.5 item 13 | "doesn't touch `W`, a root or a run", "into `U`", "doesn't restore freezing" too broad | Medium |
| R2 | §1.5 item 13 | The class rule is narrower than its purpose | Medium |
| R3 | §1.5 item 13 | 30 s per hop isn't stated | Low-Medium |
| R4 | §1.5 item 13 | "changes nothing else", timer, and once-only | Low |
| C1 | §0, §13 | Omitted N1 context | Low |
| C2 | §13 | K=7 is derived and not marked | Low |
| V9 | §8.5 | `contested_min_time` lengthens the bound below about 67 ms, with no price stated | Low-Medium |
| V8 | §8.2 | Silently dropped rows, and counts with no denominator | Low |
| V8b | T27 notes | Tests' notes lag the v5.8 C rule; the case appears to exist | Low |

## 1. The frame rule (§7.1, §8.6)

### F1. A surviving run, or a wrong root: no break found. Severity: none

By hand, and from reading the node's `discover_all` at `712c768921` (`node_recovery.cpp:66`).

**Why a surviving run can't vote for a wrong root.** Rounds open only on `TimerFired`. A frame runs whole inside one message's handling. §8.7 step 1 runs no peel. §6.4 sends the poll's reply at step 6 from the state before the frame, and applies effects at step 7. So no root is captured or served mid-frame, and a vote counted across a frame is a vote for the same `W` under the same root.

**The surviving case, constructed.** `W={A}`, and one frame discloses `[B conflicting A with a lower key, stored OUT; C conflicting B with a lower key and its parent out]`. C blocks B in the conflict step, closure removes C, and `W={A}`, so the run stands. C shielding A from B through a body closure removes is an existing quirk, and any later change clears the run. Split across two frames, the first clears it, as it should.

**Abuse.** An attacker gets no extra run from this. A run that survives needed a `W` that didn't change at frame end, and it continues on votes for that `W`. A frame can only spare a run from a clear that was never a real change of root. It can't make one longer than honest votes do.

**The idle claim holds by reading.** Row 1 is tested first, so contested bodies stay OUT, and an idle frame stays idle. The node matches: `discover()` reads `is_idle()` per ID, and `W` doesn't change until the single recompute at the end.

**"Later IDs" and the cut.** A frame ending with `W` empty makes a cut due under §5.4, as it should. Active stored-OUT bodies then sit in `X` until the cut, about a round. That's a small exception to D9's no-OUT-while-idle, and with `auto_cut` off it's longer, which the text states. No finding.

### One frame, by source: well defined

| Source | Frame | Result |
|---|---|---|
| Inbound poll | One peel's committed positives (§6.4 step 7) | Well defined. A historical responder has no effects |
| REPLY | One peel per attempt (§6.1, §6.7) | Well defined. Each retained-reply retry is its own frame, and the text says later changes wait for a later retry |
| REPLY_DIFF | Its `missing` | Well defined. Reply kinds are exclusive, so one reply gives one frame |
| `TxAdmitted`, `MempoolResync`, §6.12 repair | Not frames | They still recompute per event, so Q32's cost remains on those paths (F3) |

### F2. §8.6 says "a `W`" where the sentence before says "`W` or its body commitment". Severity: Low-Medium

The preceding sentence clears on "any change to `W` or its body commitment". The new one says "a `W` that it changes and restores hasn't changed". A frame that swaps a bucket twin's contributing body, with the same IDs, must clear, and read loosely the new sentence could spare it. A clear here is what keeps a vote from counting for a different commitment. **Change to:** "so a `W` and body commitment that it changes and restores haven't changed." The comparison a node makes is of `ρ` at the frame's two ends.

I didn't trace the node for this twin case. It recomputes once and compares, which I'd expect to be right, but that's reading and not a test.

### F3. Smaller frame gaps. Severity: Low

- §8.5's "When blocking is read" lists "a reply's disclosure" and "an inbound POLL" as membership events. It should say each takes effect at its frame's end.
- §7.1 rows 3 and 6's quotas and suspension still depend on order within a frame, because positives come in arbitrary order. v5.10 says order stops mattering only for idle. The planned case "the same frame as `[y,x]` gives the same classes" can fail at a quota. Either process a frame in ascending ID order, which also gives the oracle one answer, or limit that case to frames under quota.
- `TxAdmitted`, `MempoolResync` and repair aren't frames. Q32's own "L4" notes a single recompute is still O(bodies), 2.6 ms at 10,000, so a burst of admissions still pays per event. That's outside this rule, but the text shouldn't be read as closing the cost.

### F4. Frame cost and evidence. Severity: Low-Medium

An attacker can split disclosures into small frames, so the worst case is O(frames × bodies), bounded only by the poll budget. Those unit prices aren't measured, and a recompute isn't priced. Q32's 46.6 s to 0.034 s is the honest case, not this one.

`V2-TEST-RETIREMENT.md` at `7831999694` says none of the new cases exist, and the tests tree `91f9196e48` follows v5.9. Q32 reports 4 of 3,000 seeds differing and 60 kept seeds not reaching the difference. I didn't recheck those seeds. So this rule's whole evidence is Q32's differential runs and reasoning, and "[Provisional]" is the right label. The planned "run survives" case is the one to require before freeze, with the bucket-twin case from F2 as its opposite.

## 2. The Denied row

### D1. N1's refusal was `hold_budget`, which the row doesn't cover. Severity: Medium

The new sentence, "nodes denied different subsets can each be apart from every other, with no majority root to rejoin", is correct. The trouble is the branches above it: "If `H` was the limit and the refusal set a denial bit", "If it was refused with two tracked spenders", and "If the outpoint's count was the limit".

`daemon-review.md` line 491 has N1's refusals as `hold_budget`, with `hold_budgets` at about 1,500 to 1,900. Under §7.3 that sets no mark and no denial bit. With one tracked body there's no clock, so §8.5's bound can't release it either. Hold backoff stops discovery fetches until `HoldSpaceAvailable` or the tip.

That's in tension with §1.5 item 11, whose per-donor limit "draws hold_budget, since another donor may deliver it": after the backoff, no other donor is asked. The review says "no room appears until the tip because held bodies stay". So a node in this state holds a root missing a body that holders have, with no bit, no clock and no route back, and **that's the case N1 stopped in.**

**The row should add a fourth branch, and §13 should name the mechanism.** The owner is being asked about a stop, and the row as written points at refusals that N1 mostly didn't have.

A rough ceiling from this, by hand only: `D×64` is 448 at D=7, between the clean 250 pairs and the stuck 500, which suggests the threshold scales with D (2,368 at D=37). That's weak, since held counts were 78 to 289. It's worth one run at a larger D, because K=37 is the settled setting and N1 didn't run it.

### D2. "N1 of the daemon re-review ran that shape". Severity: Low

"Different subsets" fits N1's differing `held` counts, but the review says its causal chain is reasoning and not a trace. "Ran a stop consistent with that shape, not traced" would be accurate.

## 3. §1.5 item 13

Severities are by hand, and nothing here has run, as the item says. **Relay and denial, as asked:** the attacker gets only ordinary relay per body. A body it could send to a peer directly is all this adds, so I found no amplification. A conflicting body gets `txn-mempool-conflict` at the receiver, with no RBF path in `validation.cpp`, so no denial bit lifts that way.

### R1. "Into `U`", "doesn't touch `W`, a root or a run", "doesn't restore freezing". Severity: Medium

By §7.4, `TxAdmitted` with a live target and nonempty `W` makes the body active, with its item state transferred, and does not put it in `U`. Likewise an idle peer's `U` goes into its next cut. So:

1. **A relayed body can change `W`, change a root and clear a run** at the receiver. The sentence holds at the sender only.
2. §7.3 keeps `local_rejected` until "tip reset or independent admission". Relay delivers an independent admission, so sequence B's refused chain bodies could recover through it. So "doesn't restore freezing" may be false, and in the good direction.

That second effect could be what the owner wants, and the item shouldn't deny it without a test. **Change to:** "The relay itself casts no vote. A receiver treats the body as any admission (§7.4), which can activate it and change that receiver's `W`. Whether this restores freezing hasn't been tested."

### R2. The class rule is narrower than its purpose. Severity: Medium

"A mempool body the core has left open" excludes active and retired bodies. N1's sequence B trace has node 0 with 1,919 active and up to 2,226 retired, refused at peers. Those are stuck at the sender, and the "must" doesn't reach them. A hostile peer that knows an ID can also move an open body to active by disclosing it (row 2), which ends the rule for that body.

**So the allowance doesn't weaken the item. It's the better rule.** Make it the rule: **a mempool body not frozen and not held, older than `stalled_relay_after`, isn't suppressed.** The "may" then has nothing left to allow, and the daemon's `CONTRACT` note that age is the simplest test agrees. An active body's disclosure doesn't replace this, as the N1 refusals show.

### R3. The delay is per hop. Severity: Low-Medium

The timer runs per node from local admission. So the worst case is 30 s per hop while every hop is stuck, and "reaches mempools and miners" takes minutes on a real network. Either forward a stall-relayed body at once, or say so. It's what the owner should weigh, as this is the path by which a block resets the stop.

### R4. Details. Severity: Low

- "Changes nothing else" also means relaying contested, retired and pending-drop bodies, and healthy bodies that are just slow. A lagging peer can then take a loser first. An attacker could already cause that, so there's no new power, but it can now happen with no attacker.
- The timer isn't defined across the return step, a tip reset or restart.
- The bandwidth adds to the stuck mesh's 23 MB/s per node.
- Daemon relay is an event at admission: `node/snowstorm_host.cpp:2373, 2489` call `RelayTransaction` only if not exclusive, and `net_processing.cpp:4550` skips per peer. So item 13 needs a scheduled re-relay, which isn't built, and it should say once per body. I found no receiver-side gate on INV.
- "Above most of the daemon's freeze times for a burst" is consistent with the logs: 5,000 and 7,000 bursts frozen by t=10 (`rel-burst-124252`, `-130248`), on a coarse sample.

## 4. N1 citations, against `daemon-review.md` lines 452-536

All by reading, with logs where stated.

| Claim | Result |
|---|---|
| 4 clean runs at about 500 pairs: 1, 1, 2 slow | Correct |
| 100 and 250 pairs, one run each, clean | Correct |
| Donor limit raised to `H`: 0 stuck in 4 | Correct |
| Sequence B: 200 chains, 5,000 and 7,000 clean | Correct |
| 8,500 stuck: 4 at 5,700, others 7,614. 10,000 stuck | Correct |
| Deadline and 4,096 cap not separated | Correct |
| Hold budget not involved in sequence B | Correct |
| 11 of 11 unrelated on one node, in one run | Correct, with the C1 note |
| Two still split at 40 s | Correct |
| `8ba132375c`, one loaded machine | Correct |
| Q32: 1 anchor, 8 peers, 240 rounds, 1,920 polls, `cuts_performed` 1 | Matches the question file |

### C1. Omissions. Severity: Low

- Half the runs had a partition first. The 11 of 11 run did, though the no-partition trace also has honest bodies only on node 7.
- State is measured 60 s after a block.
- 10,000 independent transactions ran clean, and the conflict flood cleared within two blocks. A 30 s timeout refused 0 and 5,977. Those bound what N1 means.
- **N1 ran against core contract v5.7,** so it predates v5.8 to v5.10's rules. In particular, it doesn't test the minimum time or the frame rule, so it should be said that N1 hasn't rerun.

### C2. K=7 is correct, derived, and not marked. Severity: Low

K=7 appears nowhere in `daemon-review.md`, and N1's logs print no `k=` or `peers=` (`rel-floodstall-121323`, `-123648`, `-120944`, `rel-burst-123401`, `-130453`). The only `k=7` lines are in `rel-hostile-1.out` and `-2.out`, which aren't N1.

**The derivation holds.** 8 nodes give D≤7, the review says "over 7 peers", and the test waits for `peers>=7`. Rounds need D≥7. `review_snowstorm.py` passes no `-snowstormsamplesize` (lines 59-63), so `sample_size` takes its default. So K=min(D, sample size)=7 in any round. With a partition K can't go lower, since no round opens at D<7.

**The one exception:** a duplicate link giving D>7 isn't excluded by the logs, which only makes K higher on that node. The text should read "K=7, derived from 8 nodes and no sample-size flag; not logged".

**The cell matters more than the wording.** K=7 tolerates no hostile peer, one crash turns rounds off (line 679), and it's not the settled K=37. §13's "**Not established.** Thresholds on a real network, K=37" covers this, and it should be the first thing the owner reads with N1.

## 5. Digest and constants

| Check | How | Result |
|---|---|---|
| Span hash | Ran it, with trailing newline | `346239bb...` OK. v5.9 `6ff971bc...`, v5.8 `edffdec5...`, v5.7 `6d694b09...` OK |
| Diff hunks v5.9 to v5.10 | Ran `diff`, then a byte compare per section | Only title, intro, §0, item 13, Denied row, §7.1, §8.6, §13 and versions change. §§6.1-6.3, 8.1, 8.2, 8.3 and 12 are byte-identical |
| Code | `git diff` | `src/` and `include/` at `7831999694` against its parent: a comment in `evidence.h`. From `ce631e53dd~3`, only `evidence.h` and `node.h`, the Config floor additions |
| Digest | The span has no hex value, only the definition | Pinned in `test/v2/acceptance/evidence_tests.cpp:274`, at `712c768921` and at tests `HEAD`, as `6efe908b...82595b2`. My fresh second-generator table from the v5.6 review, `scratch/review-v56/table-3-64.bin`, hashes to that value. `run_table.cpp` last changed at `2c46982d6f`, before v5.8 |
| Built-in table | Ran `builtin_table_check_values` under memguard | No errors |
| `stalled_relay_after` | Reading | A host value, not in `Config`, so no constant changes |

**Not run:** `T13_built_in_table_digest_agrees_with_second_generator` itself. It isn't in the binaries on disk, and I didn't build the acceptance suite. `7831999694` holds no `run_table.cpp` and no pin, so the digest claim rests on the later commits above. That's strong but not a live recompute on this revision. Note also that nothing pins the digest in the contract. A hash in §8.1 would remove the question at freeze. (Low, and the comment at the test already says "the one to compare at the freeze step".)

## 6. v5.9: `contested_min_time`

This takes the proposal from my v5.7 review, as a floor, with the instrumented run I asked for. The text is careful. The arithmetic checks by hand: 2 s ÷ 30 is 67 ms, and K=10 at 73 rounds is 27 ms. "No attacker can extend it" is right, since it reads a local clock. Restart not moving the time, and the lift cap of "60 rounds or `contested_min_time`", agree with §8.5's item 2. I checked the evidence figures against the contract's own text only, not the logs.

### V9. The floor is a longer bound, and the text doesn't give the price. Severity: Low-Medium

Line 905 says it "acts as a longer bound on a fast network, and this table is why it stays small". The table's rows convert to round times at the 2 s floor, K=37:

| Effective bound | Round time | N=60 floor 30, least hostile | N=38 floor 30 |
|---:|---:|---:|---:|
| 30 | 67 ms or more | 4 | 7 |
| 45 | 44 ms | 2 | 7 |
| 60 | 33 ms | 2 | 7 |
| 100 | 20 ms | 0 | 7 |
| 300 | 6.7 ms | 0 | 3 |

So on a regional mesh with rounds of 30 to 45 ms, the model's cost at N=60 halves, and a datacentre mesh could reach 0. **Two things limit this.** The model is lock-step, and it's the one §8.2 finds more favourable to the attacker at K<D. And a delaying attacker itself slows rounds towards the deadline, which reduces the effect. So I rate this as an unpriced direction, not a demonstrated cost. §13 does state that the attacker with minimum time is untested. **Add the column to the table, and a cell that runs that attacker with the floor on.** I still think the floor is right: without it, 5 of 24 failed at K=8 with no attacker, which is an owner's-bar failure.

## 7. v5.8

v5.8 applies my v5.7 delta. Item by item:

| My v5.7 item | v5.8 |
|---|---|
| K<D rows replaced, "no floor restores" qualified | Done. My own head-start error is correctly recorded |
| Simulator has run the attacker | Done, in §8.2 and §13 |
| Bound limits the sequential attack | Done, and the table matches my `t10.py` figures in all 20 cells |
| Once per pair, ruling on C | Done, and C is out while the FINAL-ins live |
| Sparse-mesh stall in §13 | Done, and marked open |
| N=100, h=5 trace; closure on and off; attacker on a node | Each stated as not done, which is honest |

**The C rule, by hand: sound.** "Conflicts with no other live FINAL-in body" blocks C with B not kept, and D conflicting C alone can still be kept, so it doesn't cascade. The cost is bounded by the tip and arises only in the anomaly. Node commit `91cb8e4246` and test commit `4f6eff3127` follow it. I didn't read either in detail.

**Result files, by running a compare.** All of these match:

- **§13's silent-peer table, all 20 cells of frozen share and stalls,** against `an_fa6.txt`.
- `sample_mix` 1.000, .999 to 1.000, half mix .19 to .77, and "stays at .09 to .56", against `an_fa7.txt`.
- **§8.2's attacker table,** simulator rows: N=38, 60, 100, 200, and s=2, 4, 6 at N=38, s=6 at N=60, s=10 at N=100, against `an_seq1.txt` and `an_seq2.txt`.
- Sight, stale, link, spread and traffic rows, against `an_seq2.txt` and `an_sq5.txt`, including all of 6, 14, 24, 60, and stale rises of 10, 10, 16, 30, then 7, 4, 8, 10, then 9, 10, 16, 30.
- Dead zone: 4.1% at 9 silent, 1.0% at 5, 0.2% at N=45, and all stuck at 10 silent, against `an_seq1.txt`.
- 3,240 paired runs: 247, 255, 279, with p=.0574 (3 and 11 discordant), p<.0001 (7 and 39), and p=.0001 (6 and 30), and FC2's 2,160 runs with 9 off-chain, against `an_fc.txt`.

`an_fa3.txt`'s first trace also matches: at 10% silent, 1 of 30 stalled in each D=37 cell, frozen .97 to .99, and no stall in the 5% D=37 cells I read. It omits that one D=64 cell also stalled 1 of 30, which is too small to matter. Not checked: "the root's run there is longer than the bound" at 10 silent, where I confirmed the stuck result but not the reason.

### V8. Reporting gaps. Severity: Low

- v5.7's rows for N=45, and for N=60 s=12 and N=100 s=20, are gone with no note. The simulator reached no half-seed result at those two silent cells, which is itself a result worth a line.
- "Runs with any two-sided freeze at spread 5" gives counts with no denominator. "Floor 30 tracks no fallback" fits N=60 and N=100, but at N=38 it's 27 against 18.

### V8b. Tests' notes lag the C rule. Severity: Low

The tests tree's `CONTRACT-QUESTIONS.md` line 141 still says "T27 expects it in W" for C, and `V2-TEST-RETIREMENT.md` line 362 says "neither freezes" without C, where v5.8 requires "none of A, B and C freezes, with C gaining no IN run". The coverage itself looks present: `vote_rule_tests.cpp:889` has a v5.8 comment on the third member, though I read only that comment and didn't run the test. Only the notes need updating.

## What I'd change before an owner read of v5.10

1. **Denied row and §13: add the `hold_budget` branch and hold backoff** (D1), and reconcile with item 11's "another donor may deliver it".
2. **Item 13: make the age rule the rule, and correct the receiver claims** (R2, R1). State per-hop delay (R3).
3. §8.6: add the body commitment (F2).
4. §13: mark K=7 as derived, add N1's omitted context, and say N1 predates v5.8 to v5.10 (C1, C2).
5. §8.5: add the effective-bound column (V9).

**For the owner:** whether to accept N1 or the sparse-mesh stall isn't for this text to settle. Neither has a fix in the contract, and item 13 keeps a block reachable, which isn't the same as freezing resuming.

## What was run, and what wasn't

**Run:** span hashes. The v5.9-to-v5.10 diff and section compare. `builtin_table_check_values`. Hash of the table file and the grep for the pin. Compare of the table cells listed in section 7 against result files.

**Read only:** `node_recovery.cpp`'s `discover_all`, the daemon relay sites, `review_snowstorm.py`'s arguments, N1's logs for `k=` and `peers=`, and Q32.

**By hand:** F1's construction, every item 13 finding, the `D×64` ceiling, and V9's conversion.

**Not run:** any frame-rule test (none exist), Q32's seeds, the node at v5.10 on anything, item 13 (not built), the digest test itself, `an_*` reruns, the acceptance suite, any model of frames, any attacker on a real node.

---

# Delta review of contract v5.11

Daemon `2dbea83b64`, parent `9d360b604c`, span `f0f74eb6c6f67cc3c9eff4e7365b9de89c3940575b4e266d8c546029591c60d6`, against v5.10, span `346239bb...`.

## Verdict

**No blockers. Every text finding from my last review is applied, and most are really fixed. Three aren't.**

- **D1 is documented, not fixed.** The text is now accurate, and the stop remains. Writing it out also shows something neither of us said: **one hostile peer can probably keep a chosen body from a chosen node, for as long as it wins a race** (N1).
- **The F4 figure of about 2.7 s rests on an incomplete reading of the node.** The arithmetic is right. The node also recomputes for any open body with a parent in the tip, so the count isn't about `H` (N2). At 10,000 chained bodies it's about 26 s per cut, by hand.
- **"Once" has a hole, and it's my own suggestion.** A relay spent during a partition, or on the wrong peers, isn't repeated (N3).

**The ascending order holds, with a small mistake in its reason and a small bias** (N5, N6). **The author's derived figures are right:** the denominators are exact and N=45 hasn't run the attacker, both checked on the raw runs. **Keeping the 2 s floor is defensible, but one premise in its argument is wrong and another compares different K** (N7).

| # | Where | Finding | Severity |
|---|---|---|---|
| N1 | §1.5 item 11, §7.3, Denied row | One peer as first donor can back off a chosen winner, and "no route back" needs qualifying | Medium |
| N2 | §7.1 | F4's "about `H` recomputes" misses `has_tracked_parent` | Low-Medium |
| N3 | §1.5 item 13 | "Once" can be spent during a partition, or on non-Snowstorm peers | Low-Medium |
| N4 | §1.5 item 13, §13 | "Isn't frozen" excludes the bodies sequence B's stuck nodes lack | Low-Medium |
| N5 | §7.1 | Ascending order's reason names the wrong limits | Low |
| N6 | §7.1 | Ascending order lets ground low IDs take a donor's claims first | Low |
| N7 | §8.5 | The 2 s argument: "not known" is too strong, and K is mixed | Low-Medium |
| N8 | §13 | D2's overstatement returns in §13 | Low |
| N9 | §8.2 | The s=12 and s=20 sentence doesn't give the search limits, or note a model difference | Low |

## Each finding: fixed, or reworded

| Finding | Status | Note |
|---|---|---|
| **D1** | **Documented, not fixed** | Row, §7.3 and §13 are accurate. Item 11's contradiction is resolved by withdrawing the promise, as DECISIONS says. The state remains, and its route back is narrower than a fix. See N1 |
| D2 | Fixed in the row, returns in §13 | N8 |
| **R1** | **Fixed** | Receiver effects are stated, and sender and receiver are separated. §0 and §13 agree. No stale "doesn't restore freezing" remains |
| **R2** | **Fixed** | It's now an age rule on any class, and mandatory. See N4 for what "isn't frozen" leaves out |
| **R3** | Stated, not changed | That's what I offered as the alternative. Forwarding at once is left as an option. The owner should still weigh it |
| **R4** | **Fixed, with a new gap** | "Changes nothing else" is gone, costs are listed, and timer and once are defined. "Once" is N3 |
| F2 | **Fixed** | §7.1 now says `ρ` at the frame's two ends, and §8.6 matches. The bucket-twin test is planned |
| **F3** | **Fixed** | Frame-end wording is in §8.5, and "what isn't a frame" is stated. Ascending order closes the order dependence. N5 and N6 are its caveats |
| F4 | Recorded, with a wrong premise | N2. No direct test yet, which the text says |
| C1, C2 | **Fixed** | In both §0 and §13, including the partition, the 60 s, v5.7, and K=7 as derived |
| V8 | **Fixed** | Checked below |
| V9 | Column added, and arithmetic correct | N7 for the decision |
| V8b | Recorded as notes to change | Not yet changed in the tests tree, as stated |

**Also new in v5.11, checked by hand, no finding:** §6.4 step 7's abstain after a peel commits nothing, and "two frames in one `apply`" clears as it should, so a run the first frame clears stays cleared. DECISIONS says the node already does both at `02b16de939`. I didn't verify that.

## Findings

### N1. One hostile peer can back off a chosen winner at a chosen node. Severity: Medium

By hand, from §1.5 item 11, §7.1 row 4 and §7.3. Not run.

The per-donor limit counts bodies per **first donor**, but the backoff is on the **ID**. So:

1. The attacker makes `max(4, H/16)` held bodies at the target with itself as first donor: 64 at the default `H`, which takes that many cheap conflict pairs.
2. Honest winner X conflicts with the target's mempool. The attacker knows X from normal traffic. It discloses X to the target first, by an inbound poll, and serves the body when the target fetches it.
3. The body draws `hold_budget`. X enters hold backoff, so **row 4 now stops the honest donors too.**
4. `HoldSpaceAvailable` for this limit comes only when that donor's own held bodies leave, and the attacker controls that. They stay.

**One limit on this.** Any `HoldSpaceAvailable` clears every backoff at the node (§7.3), including one sent for another limit, such as the time-refilled script budget. `daemon-review.md` line 637 counted 21 in about 140 s. After a clear, a later disclosure refetches, and an honest donor with room can deliver X. So the attacker must win the race again after each clear, and it can't see the clear. It can keep polling, and at one event per second at most it has good odds, but I haven't measured them. So "for the tip" is the attacker's best case, and a sustained delay is the likely one.

The target then has no mark, no bit and no clock for X, and stays apart while this lasts. It needs no filled `H`, yet the row still says of a similar outcome that "reaching this needs a filled `H` and an attacker's second body". Repeated over bodies and nodes, this reaches N1's many-subset shape on purpose. It's liveness only, it needs the target to hold the loser, and it needs winning the race to disclose. A connection is limited by claims and quotas, but nothing here is charged, since the refusal is nonpunitive.

**Item 11 calls this limit a bound on a donor. In effect it lets a donor spend everyone else's access to that body.** The same clear also qualifies the row's "no route back in this contract": a route exists after any clear, if some donor has room. In N1, at 7 peers × 64, that route would close once every donor is full, which fits the `D×64` ceiling and is a better statement of it than the row's. The script-budget text gives `hold_budget`'s reason as "a transient limit mustn't remove a pair for the tip", and a held count isn't transient.

**Fix to test first, and a likely N1 fix too:** a refusal by a per-donor limit should back off that (donor, ID) and not the ID, so the next discloser can deliver. DECISIONS names a nearby option and says it changes what a flood can make a node fetch. That's true, though each fetch is still limited by that donor's claims. N1's control, with the limit at `H`, cleared all 4 runs, so this is the first thing I'd run.

### N2. "About `H` recomputes per cut, or 2.7 s". Severity: Low-Medium

`1024 × 2.6 ms = 2.66 s`, so the arithmetic is right. "Per cut" is right as well, since the return step puts bodies back. The premise isn't complete. §7.1 says activation "recomputes only if it conflicts, or its item is IN or already has active bodies". The node at `712c768921`, `node_recovery.cpp:122`, has:

```
conflicting = conflicting || conflicts_tracked(body) || has_tracked_parent(body);
```

`has_tracked_parent` (`node_sets.cpp:175`) is true if any input's txid has a body in `bodies_`, of any class. So **every open body with a parent in the tip recomputes,** and a chain needs no conflict at all. Sequence B's own shape, 200 chains of depth 50, is nearly all such bodies. Split into one-ID frames, a chained mempool of 10,000 gives about 10,000 × 2.6 ms, or **26 s per cut, an order of magnitude more.** This assumes the poll budget allows that many frames, which isn't priced. Conflicts aren't bounded by `H` either: one held body with several inputs conflicts with several open bodies, up to `max_inputs_per_body` each.

The 2.6 ms is Q32's figure at 10,000 bodies, which the sentence doesn't say, and it's linear in bodies.

**Change to:** "recomputes if it conflicts, has a parent in the tip, or its item is IN or already has active bodies, so up to the open bodies per cut, 26 s at 10,000 and 2.6 ms each, limited only by the poll budget." Honest frames aren't affected, since they batch. A run with one-ID frames against a chained mempool would measure it. It's a cheap test, and the node could also narrow the trigger to a parent that's active.

### N3. "Once" can be spent where it does no good. Severity: Low-Medium

I suggested once-per-body in R4, without this in mind. §1.5 item 13 says once per admission, and "a relay at admission counts". Two sequences break the purpose:

- **Partition.** A body reaches 30 s during a partition, and the once goes to the peers on its side. Each of them does the same. After the heal, nothing relays it across. N1 had a partition first in half its runs, and in a stuck mesh reconciliation won't deliver it either. So a body can stay on one side until a restart, a block or eviction. A peer that connects after the relay is the same case.
- **A relay at admission that skipped these peers.** Skipping is per peer in the daemon (`net_processing.cpp:4550`). If a host relays at admission to non-Snowstorm peers and skips Snowstorm ones, the once is spent and the suppressed peers never get it. The planned daemon case, "a relay at admission uses the once", pins this.

**Change to:** once per peer connection, and only a relay that wasn't suppressed for that peer counts. The inventory-known filter already stops repeats, and a peer that has the body costs one INV at most. The added cost is an INV pass at each new connection.

### N4. "Isn't frozen" excludes the bodies stuck nodes lack. Severity: Low-Medium

§1.5 item 13 and §13 say admission "may also end `local_rejected` marks", so it "could help sequence B's freezing". Sequence B stuck 4 nodes at 5,700 while others reached 7,614. The bodies between are **frozen on the nodes that have them,** so by this rule they're never relayed. The body-less nodes hold no copy to age. So the recovery can only come indirectly: an unfrozen child reaches a stuck node, and the orphan path asks for parents, which I haven't traced through a mark.

The text says this is untested, so it isn't wrong. **The planned `rel-burst` rerun should record this split,** and the sentence should say that frozen bodies aren't relayed, so only their unfrozen descendants can reach a stuck node.

### N5. Ascending order's reason names the wrong limits. Severity: Low

"Rows 3 and 6 read quotas and suspension, which fill as the frame goes." In the node, row 3's `over_quota` does fill within a frame, through `claims >= max_donor_claims`. Row 6's `suspended_` doesn't, since it comes from marks, which are charged on outcomes and not during a frame. And **row 8's `create_record` has a limit the sentence doesn't name:** `records_.size() >= max_pending` refuses a record, and that fills as the frame goes, so it's order-dependent too.

The rule itself covers all of this, since it orders the whole frame. Only the reason needs correcting, and the test should add a frame crossing `max_pending`. ID order itself is clear: `missing` is already "strictly ascending" (§6.1), and §6.2 uses ascending numeric order. REPLY_DIFF needs no sort. The peel's cost allows it, because §12's peel work already sorts claims. The node doesn't do it yet, as DECISIONS says.

### N6. Ascending order gives low IDs priority at a quota. Severity: Low

Before, a frame over its donor's quota refused an arbitrary share. Now it always refuses the highest IDs. Short IDs are keyed by tip, but a sender can grind after the tip, and a small grind buys a low ID. So in a flood through an honest donor, hostile bodies take that donor's `max(16, max_pending/8)` claims first, and honest high IDs are refused. Those are refused and not marked, so a later disclosure gets them once claims free. So it's delay, and only at a quota. I'd accept it for the oracle's single answer. Record it, and look at refused counts in the flood runs.

### N7. The 2 s floor: the decision is defensible, the argument less so. Severity: Low-Medium

The table's row is right: 67, 44, 33, 20 and 6.7 ms by division. **I don't ask for 2 s to move on this evidence.** But the paragraph should change in three ways:

1. **"It's not known what lower value would keep that result" is too strong.** §8.5's own figures: with the bound unbounded, the slowest try took about 110 ms. With the floor, all resolved within 175 ms. So on that shape, a floor far below 2 s, such as 500 ms, would keep the result, by these numbers. A real network's join is slower, so that isn't a recommendation for 500 ms. But the price falls quickly: at 500 ms the bound is 30 rounds down to about 17 ms, against 67 ms at 2 s, and that covers the regional meshes whose cost halves. **One run at 0.5 s is cheap and answers it.**
2. **"Trade a measured failure for a modelled one" compares K=7 and 8 with K=37.** The measured failure is K=7 and 8, in a link-at-a-time regtest shape, where a parallel join had none. The modelled cost is K=37, the settled value. At K=37 the floor has no measured benefit: on 38 nodes "the minimum was never reached", and the 198 of 200 misses aren't helped.
3. **It leaves out half that source line.** `daemon-progress.md` line 241 reads: "floor 2 s 198/200 ... Rounds at least 100 ms, no floor 200/200". That's paced rounds and not a free comparison, but it's the K=37 no-floor result, and it should be next to the other.

Against changing it: the floor's reason also applies at K=37 by reasoning, since on a fast mesh 30 rounds can pass before voters hold both bodies. So **add a K=37 run with floor 0 on fast rounds and the link-at-a-time join, beside the owed attacker cell.** If it's clean, a floor scaled to K is an option for the owner.

### N8. §13 restates what the row now hedges. Severity: Low

The Denied row now says "a stop consistent with" and "not traced". §13 says ""this is the state N1 stopped in". `daemon-review.md` lines 492 to 496 give the chain from that state to the stop as reasoning from counters and code, "not a trace through the core". **Change to:** "by the review's reasoning, not a trace". §13's "`HoldSpaceAvailable` didn't rescue it" is the review's own (line 637), so that stands, and it should add the 21 events, since they show backoffs did clear.

### N9. The dropped-row sentence. Severity: Low

"No half-seed result ... up to the hostile counts it searched" is correct, but it doesn't say what they were: **24 at N=60 s=12, and 39 at N=100 s=20,** by 10 seeds, in steps of 2 and 3. v5.7's model reached floor `a` at 20 and 30 in those cells, inside what the simulator searched, so here too the two sources differ. The model had the head start, which may explain it. One clause covers it.

## The author's derived figures

| Claim | How | Result |
|---|---|---|
| Spread 5 denominators: about 360, 270, 240 per floor | Counted from `sq5` raw runs with `an5.load` | **Exact,** at all three floors: 12, 9 and 8 hostile counts × 30 seeds. Includes h=0 and other counts that can't freeze, which is worth knowing when reading 18 of 360. "About" can go |
| N=45 hasn't run the attacker | Searched every `results/*.jsonl` for N=45 | **Correct.** Only `dz` has it, 1,440 runs, none with an attacker. `an_sr2`'s "45" is a hostile count |
| v5.7's N=45 model row | Read v5.7's table | Correct: 9 and 18, 1 and 13, 6 and 15 |
| s=12 and s=20: no half-seed result | `an_seq2.txt`, grids from `sq3` | Correct. N9 |
| 2.7 s | Arithmetic and node | Arithmetic right, premise not. N2 |
| Round-time row | Division | Correct |
| "198 of 200, the floor held only in its two misses" | `daemon-progress.md:241` | Correct. N7 |
| N=38 "holds at 7 until 300" | Table | Correct, in the model |
| §13's added N1 facts: `hold_budgets`, partition, 30 s timeout, two blocks | `daemon-review.md` | Correct, apart from N8 |

**Unchanged, by running:** span hash with trailing newline, `f0f74eb6...`. The word diff touches no threshold, table, constant or wire text. §8.2 gains notes and §8.5 a table row and paragraph. In code, `src/` and `include/` change only a comment in `evidence.h`.

## What I'd do next

1. **Run the (donor, ID) backoff against N1 Sequence A** (N1). This is the one with most promise for the open stop, and it also closes a targeted denial.
2. Correct item 13's once (N3) and F4's figure (N2), and fix the reasons in N5 and N8.
3. Add K=37 floor-0 and 0.5 s runs to the owed attacker cell (N7).

## What was run, and what wasn't

**Run:** the span hash, the word diff, the count of denominators, the search for N=45 and hostile grids over raw results.

**Read only:** `discover`, `discover_all`, `create_record`, `over_quota` and `has_tracked_parent` at `712c768921`, `daemon-progress.md`, `daemon-review.md`, and DECISIONS and the retirement map at `2dbea83b64`.

**By hand:** N1's sequence, N2's 26 s, N3, N4, N6, and the 500 ms arithmetic in N7.

**Not run:** N1's attack, one-ID frames, item 13 (not built), any node at v5.11, the acceptance suite, the 2 s or 0.5 s floor at K=37, and §6.4 step 7's and the two-frame claims against the node.

---

# Delta review of contract v5.12

Parent `33ae5a29ca`, daemon `7e7f3a3c4c`, span `d5903eb949cda2f21346b21b69ac20a7f20986faecdc4e871a96b05c0fa0297c`, against v5.11, span `f0f74eb6...`, archived and verified.

## Verdict

**No blockers. The cut rule and per (donor, ID) backoff hold up. I couldn't make the cut rule force cuts or starve a first selection beyond what the default of 0 already allows. Per (donor, ID) backoff fixes my v5.11 N1 without reopening per-donor amplification.**

**The weak point is the transient wait answer.** Its stated bound is true, but it limits only refetches of the same ID, and a flood uses fresh IDs. With the refusal mark gone, **one connection can probably keep the daemon's whole waiting set full for as long as it likes, at no cost** (M1). The same backoff, applied to node-wide refusals, costs honest bandwidth up to once per donor under a node-wide shortage (M2).

**Two evidence statements overstate.** "Cleared both of N1's sequences" doesn't say that stock sequence A didn't stall at those loads either (M3). And "one-ID frames haven't been measured since" is wrong, since Q34 measured them (M4). Otherwise the text doesn't claim rates.

My v5.11 findings N2 to N9 are all applied, and my v5.11 N1 is fixed by the backoff change.

| # | Where | Finding | Severity |
|---|---|---|---|
| M1 | §1.5 item 5 | Fabricated orphans can fill the waiting set indefinitely from one connection. The stated bound doesn't limit fresh IDs | Medium |
| M2 | §1.5 items 5 and 11, §7.3 | Per (donor, ID) for node-wide refusals: each discloser refetches at once, with no space event | Low-Medium |
| M3 | §0, §13, §5.4 | Evidence framing: stock sequence A didn't stall at those loads, partition not rerun, a miss and a stuck test omitted, "8 runs" against "of 7" | Low-Medium |
| M4 | §7.1 | "One-ID frames haven't been measured since": Q34 has 10.1 s to 1.9 s | Low |
| M5 | §1.5 item 13 | Once per connection: each new connection costs a mempool rescan and an INV pass | Low |
| M6 | §7.3 | "1.5 to 1.7 times" is 1.5 and 1.8 against per (donor, ID) | Low |

## The new rules

### §5.4: the interval delays only a cut that returns no body. No break found

By hand, from §5.4, §7.1 row 2 and the daemon defaults.

**Forcing fast cuts.** At a nonzero interval, a peer can still force a cut every round: while idle it discloses a contested ID, which row 2 activates, plus any other open ID, which makes a cut due. That cut returns the active body, so it ignores the interval. That's §7.1's per-round empty cut, and the text says so: "costs as it does at 0". The window rule still caps it at one per round. The daemon's default is `DEFAULT_MIN_CUT_MS{0}`, so this only matters on a configured node. So the attacker gains nothing over the default.

**Starving first selections.** I couldn't find a route. A forced cut also selects every eligible `U` body, so it brings first selections forward. A cut that returns nothing waits at most the interval after the last performed cut, whoever caused that cut. Keeping the node non-idle, so that no automatic cut runs, is the existing §13 defect and isn't new.

**What the rule gives up.** After ordinary freezing, retired and stored-OUT active bodies usually remain. So under load most cuts return a body, and the interval rarely batches anything. The text says ordinary load with this rule hasn't run. Re-vote churn from refusers, at `K-t_in+1`, is now once per round at any interval, the same as at 0. Neither is a defect, but a nonzero interval now buys little, which supports DECISIONS' note that the harness's 1000 should go to 0.

### §7.3: backoff per (donor, ID) for `hold_budget`. Sound, with M2

This closes my v5.11 N1. One donor's limit now holds back only its own deliveries, and `hold_limit` stays per ID.

**Sybils, as asked.** A sybil at its own per-donor limit stops only itself. To be at its limit, each needs `max(4, H/16)` held bodies of its own, so at most `H / (H/16) = 16` donors can be at their count at once. Bodies they fetch are delivered by them, so they pay the upload. Fetches stay one in flight per ID (§7.3, one record per ID), and each donor is bounded by its claims. **So per-donor limits gain no amplification.** The node-wide limits are different, as follows.

### M2. Node-wide refusals now refetch once per donor. Severity: Low-Medium

`hold_budget` also covers the node-wide script bucket, and now the waiting set's cap, item 5. Neither depends on the donor. Per (donor, ID), after a node-wide refusal every other disclosing donor fetches the same body "at once", with no space event between. Each gets the same refusal while the node-wide limit is empty.

Item 11 makes a donor's rate at most 1/8 of the node-wide rate, so 8 sybil connections can drain the node-wide bucket. After that, every honest body is fetched up to once per disclosing donor, up to 8 per record and more across records, and refused each time, until refill. Per ID, that was one fetch per space event.

**Change to:** per (donor, ID) only for the per-donor count and per-donor bucket. Per ID, like `hold_limit`, for the node-wide bucket and the waiting cap. For the waiting deadline, a fetch from another donor is in effect a longer wait, which the sequence B runs suggest helps, so per (donor, ID) is defensible there.

### §1.5 item 5: the transient wait answer

### M1. The flood bound holds as stated, but doesn't limit the flood. Severity: Medium

By hand, from the daemon at `d1afab3ad4` (`node/snowstorm_host.cpp:1589-1630`) and the core's `limits.cpp`. Not run.

The daemon has one waiting set, `MAX_WAITING_FOR_PARENT{4096}`, with no per-donor share. A waiting child holds its fetch, and so its claim, for the 5 s deadline. With defaults (`M=65536`):

- **Claims per donor:** `max_donor_claims = max_pending/8 = 16,388`, more than the whole set.
- **Fault and refusal marks per donor:** `max_donor_failure_marks = 8,194`.

**Sequence.** A peer discloses fresh IDs of its own orphan transactions. They spend outputs that don't exist, which nobody can tell apart from a missing parent, and need no fee or valid signature to be fetched. The node fetches each from it, and the child waits. At the deadline, or with the set full, it gets `hold_budget`, with no charge and a backoff on that (peer, ID) only. The peer then discloses more fresh IDs.

- **Before v5.12:** each refusal charged a refusal mark, so a connection was over quota after about 8,194, about 10 s of a full set, until the tip. Connection churn could get round that, as §13 says.
- **Now:** one connection keeps all 4,096 places full indefinitely, at no cost to it.

Honest waiting children are then refused as transient. They come back on space events, at most once per second, and race the attacker's refill. That is sequence B's stall, made on purpose, and it falls on the honest chained traffic the change was meant to rescue.

**"Each (donor, ID) refetches at most once per space event" is true, but a flood doesn't refetch: it uses new IDs.** "Costs its senders nothing beyond claims" is accurate, and that's the problem, since claims exceed the set.

**Fix:**
1. A per-donor share of the waiting set, such as 1/8, matching the script budget's ratio.
2. Charge the donor, not the ID, when its child times out with no parent known anywhere. That is a count against `Q` with no `local_rejected` mark, so honest children stay transient and a flooder runs out.

Test it with one hostile peer sending fresh orphans beside sequence B. This is the shape an attacker against these changes would take, which §13 lists as not established.

### §1.5 item 13: once per connection

This fixes my v5.11 N3. A healed partition or a new peer gets the relay, and a skipped relay doesn't count.

### M5. Each connection costs a rescan. Severity: Low

The daemon, at `d8c752ce99`, sets `m_stalled_rescan` on any new relay connection. So each connection costs a pass over the stalled mempool and an INV of every aged body to the new peer. The text calls this "an INV pass at each new connection", which is right but leaves out who controls the rate. A peer that reconnects repeatedly causes a rescan each time.

A getdata for an old mempool body was already served, since ABC serves a transaction older than its unconditional relay delay. So the uploads aren't new, but the rescan and the INV volume are. State that it depends on the host's connection-rate limits, or rescan per connection no more than once per interval.

### Smaller rules: no break found

- **§8.5 "eligible".** The rule is consistent, and it isn't circular as now written. "A ground twin" would need a short-ID collision with a chosen honest body. With 8-byte IDs keyed per tip (§6.2), that's about 2^64 work, and about 2^32 signed transactions within one tip for a birthday pair of one's own. So the stated cost is reachable only by accident, and "ground" overstates it.
- **§7.1 row 2, joining a live Pending item.** It matches §6.12 step 5. A mismatched body that joins a FINAL-in Pending item shares FINAL-in, but the record and its veto stay, and `final_in_wait_limit` limits the veto. A mismatch needs a short-ID collision, as above. The planned test covers it.
- **Refuser-vote framing.** It's balanced: "may not need", "pending K=37", and the policy-refusal defect is kept open. Its evidence caveats are M3.

## M3. Evidence framing. Severity: Low-Medium

I checked against `daemon-progress.md` lines 260 to 345. Per cell, the text gives counts, not rates, and §13 now lists rates as not established.

**"Host changes cleared both of N1's sequences at 8 nodes" (§0, §13) leaves out what makes it weaker:**
- **Sequence A** ran at loads 4 to 14, with no partition, two runs each. The progress note says "No run stalled at this load. The base cells stalled earlier only at loads 15-125." So stock per ID didn't stall either. It left 37 and 50 pairs after the block, against none with per (donor, ID). **That's an improvement on runs where the original stall didn't appear,** not a stall cleared.
- **At loads 15 to 125**, before the reboot: "No cell finishes the burst" for sequence B, and "the backoff cells on A didn't finish".
- **The only built test of item 13**, at 5 s, logged a burst whose frozen count "stayed at 166" while the unrelated transaction arrived. The text cites that test's reach and not this.

**Change to:** "On runs at loads 4 to 14, where stock sequence A didn't stall, with no partition. Not yet run at the loads where N1 stalled."

**§5.4's evidence:**
- "8 runs per cell" doesn't match the source's "of 7" in every cell.
- The table's unforced 200 tries had one miss with this rule, 199 of 200 against stock's 197, and the text omits it.
- "Settled within 0.20 s" at interval 0 is right, but the source says most of those tries landed uneven, 38-0 at the first look, with 47 of 200 near even. So they're mostly not real contests.
- The ordinary-load figures match their table, as single runs.

**Item 5's** "4,128 to 5,335", "all 10,004" and "8 of 8" match. "The deadline drives this" is the lane's own reading of one run per cell, and the text says "a direction only", which is enough.

## M4. F4's status line. Severity: Low

"One-ID frames haven't been measured since" (§7.1). Q34 at `dcfe14b910`, the commit the sentence cites, has one ID per poll for 1 simulated second, 6,387 frames, going from 10.1 s to 1.9 s. So use that figure: what's left is the peel and encoding, which the budget charges. Q34 also notes that a cone fetched children first now walks about once per admission, through `has_active_child`. That's already covered by "an active child still walks".

## M6. Fetch ratio. Severity: Low

"No backoff ... 1.5 to 1.7 times the fetches". Against per (donor, ID): 1,009/658 = 1.53 and 1,314/714 = 1.84. Against per ID: 1.37 and 1.67. Say "1.5 and 1.8".

## v5.11 findings

| v5.11 | Status |
|---|---|
| N1 (hostile first donor) | **Fixed** by per (donor, ID). Item 11, §7.3, the Denied row and row 4 agree |
| N2 (F4's premise) | **Fixed.** The text says v5.11 was wrong and gives Q33's measurement, with the driver caveat. M4 is a stale status line |
| N3 (once) | **Fixed.** M5 is its cost |
| N4 (frozen not relayed) | **Fixed** in item 13 |
| N5 (order's reason) | **Fixed.** Rows 3 and 8, and row 6 named as not changing |
| N6 (low-ID priority) | **Recorded** as a cost |
| N7 (2 s floor) | **Fixed.** Arithmetic checked: 500 ms gives 17 ms. It now cites the newer 200-try runs (`contested_min_time` 0: 198, 0.5 s and 2 s: 200), which supersede the earlier 198 at 2 s and agree with the source |
| N8 (§13 overstatement) | **Fixed** ("by the review's reasoning, not a trace", and the 21 events) |
| N9 (search limits) | **Fixed** (24 and 39, 10 seeds, and the model difference) |

**Unchanged, by running:** the span hash, and v5.11's archive hash. The word diff touches no threshold, table value or wire text. In code, `src/` and `include/` change only comments in `node.h` and `evidence.h`.

## What I'd do next

1. **M1: a per-donor share of the waiting set, and a per-donor charge on timeouts,** and a run with one orphan-flooding peer beside sequence B.
2. M2: node-wide refusals back to per ID.
3. Rerun N1 at the loads where it stalled, with a partition (M3).

## What was run, and what wasn't

**Run:** span and archive hashes, and the word diff. Greps of the daemon (`d1afab3ad4`) and core limits for defaults. The Q34 history check.

**Read only:** `daemon-progress.md` lines 260 to 345, Q33 and Q34, and DECISIONS and CONTRACT at `7e7f3a3c4c`.

**By hand:** M1's sequence and numbers, M2, the cut-rule analysis, and the collision estimates.

**Not run:** any flood or attacker, the cut rule under load, any node at v5.12, the acceptance suite.

---

# Delta review of contract v5.13

Parent `d73a99bbaf`, daemon `1e1f5b39e1`, span `28a967ae644813e0948b3869110864153ddcb996adc785f7e74b0285637a02a1`, against v5.12, span `d5903eb9...`, archived and verified.

## Verdict

**No blockers. M1 to M6 are fixed. I couldn't break `hold_scope`.** The host sets the scope from the limit that refused, so a donor can't claim one. The waiting share holds near its stated cost.

**Two things matter for the owner.**

1. **The K=37 sequence A evidence in §0 and §13 leaves out the send fix** (P1). The two unloaded runs that stalled ran before the owner-thread fix of item 14. The two unloaded runs after it both recovered. So "the evidence no longer suggests host changes alone remove it" is right only under CPU starvation, where it's 3 of 8.
2. **The stall cut is described clearly, but it's missing three conditions an owner needs** (P2):
   - It wouldn't have fired in the stalled run's pre-block phase.
   - It lets the rest freeze only while short nodes are under about 38% of a sample.
   - It doesn't touch the budget refusals behind the stall, so it can cycle.

| # | Where | Finding | Severity |
|---|---|---|---|
| P1 | §0, §13, §1.5 item 5 | K=37 runs "with no load added" predate the send fix. After it, 2 of 2 unloaded runs recovered | Medium |
| P2 | §13, the stall cut | Missing for the owner: when it wouldn't fire, the short-node condition, and the cycling cause | Medium |
| P3 | §1.5 item 5 | Under pressure, one donor takes the empty half, 2,048, before the share binds. "At least 8 donors" is the steady state | Low |
| P4 | §5.4 | "Stock in the same cells": two of the four stock cells were different cells | Low |
| P5 | §13 | "In runs that recovered, the missing bodies were losers never fetched": one recovered run had 8 budget refusals | Low |

## Your three questions

### Can a donor claim `node` scope, or misuse `donor` scope? No break found

**Claiming `node`.** It's a host field on the outcome (`events.h`, `std::optional<HoldScope>`), set from the limit that refused. "Required with hold_budget and illegal otherwise." A donor has no input to it. The only way a donor causes `node` scope is to exhaust a node-wide limit:
- **The node-wide bucket.** A donor's rate is at most 1/8 of it, so that takes about 8 donors.
- **A full waiting set.** That takes 8 donors in steady state (P3).

Then every body refused meanwhile backs off per ID until the next space event. For the bucket, that comes by time, at most once a second. That's a node-wide delay, not a chosen body, and it's the cost DECISIONS chose over per-discloser refetches, which v5.12's M2 showed. No targeted denial like my v5.11 N1 returns, since a per-donor limit is `donor` scope.

**Misusing `donor`.** A donor that's refused can't refetch that ID until a space event. Other donors can, once each. So S sybils disclosing one ID cost S fetches per space event, each served by the sybil at its own upload, and each bounded by its claims. That's the price of fabricated-ID fetches §13 already gives. The waiting deadline is `donor` because "another donor's fetch is in effect a longer wait". A sybil's orphan gets the same treatment, inside its share.

### Are 8 uncharged donors the true cost of filling the set? Nearly, as a steady state (P3)

### Is the stall-cut text accurate enough for an owner decision? Accurate as far as it goes. It needs P2's three conditions

## P1. K=37 sequence A: the send fix is left out. Severity: Medium

`daemon-progress.md` in order:

1. **"K=37 on core v5.12"**, at tip `32d9572392`, with the old send path. Sequence A at 500 and 2,368 pairs, no hogs: nothing froze for 60 s after the block. These are §0's "both runs with no load added".
2. **"Owner not answering"**, at tip `c96c6d25ec`. Under CPU load the owner thread encoded and wrote 90 kB frames itself and fell behind. Item 14's fix queues frames for the socket handler instead. **The traced sequence A table then has two unloaded runs:**
   - "tip, new send", load 17: 498 frozen in the flood, "each honest tx froze everywhere", 6 of 6.
   - "old send", load 9: 499 frozen, same.

   **Both recovered.** The stall came back in 1 of 2 runs under 12 hogs.
3. **"Repeats"**: six more runs under 12 hogs, 2 stalled. With the run above, that's 3 of 8.

So the sentences "sequence A stopped after the block in 3 of 8 CPU-starved runs and in both runs with no load added" (§0) and "nothing froze for 60 s at 500 and 2,368 pairs with no load added" (§13) cite the pre-fix pair and leave out the post-fix pair.

Two caveats matter here:
- The "old send" control in item 2 is the `-snowstormoptimisticsend` path on the post-fix tip, and it recovered too. So the fix isn't shown to be the cause.
- The pre-fix runs' load isn't recorded, and sequence B in that section ran at loads of 25 to 32.

**The accurate summary for the owner:** on today's host, at K=37, sequence A stalled after the block in 3 of 8 runs under 12 CPU hogs and in 0 of 2 without. Two earlier unloaded runs on the previous host stalled, at unrecorded load. Item 5's "At K=37 the transient answer finished sequence B before the block in 1 run of 4" also ran on `32d9572392`, before the fix, with an owner that stopped answering in the same section. So "neither form helps there" can't separate the share from owner starvation. Rerun those four on `c96c6d25ec`.

## P2. The stall cut: three things the owner needs. Severity: Medium

The text is accurate in what it says: the trigger, what it discards, what it costs, that it changes FINAL's meaning within an epoch, and that it can't give a denied node its peers' root. It's missing three things.

**1. It wouldn't have fired before the block, where the stalled run already lagged.** In the traced stalled run, before the block, "more than 100 rounds in each 5 s reached 23", and root runs reached 17 to 20 without qualifying. Only 156 of 500 froze, against 480 to 499 in runs that recovered. The text calls that "a slow epoch that would converge", and gives it as the reason for requiring no round at `a`. **In this run it didn't converge:** the block came first, and the stall followed. That may be the right trigger, but say that the cut addresses only the post-block state, where matches were 0, and not the pre-block failure to qualify.

**2. "No longer stop the rest" needs fewer short or divergent nodes than about `K-a`.** A node with every body still needs `a`=23 of 37 replies matching its whole root. Nodes short of bodies, or holding different FINAL-in, never match it. So if more than about 14 of a node's 37 sampled peers, about 38%, are short or divergent, the rest can't freeze either, and the cut fires again at each `stall_cut_after`. In the dumps, 2 of the 4 dumped nodes were short: nodes 0 and 18, with `hold_budget` refusals still rising, 374 to 430 and 608 to 832. Across 38 nodes the share isn't measured. **Add:** "the rest freeze only while short or divergent peers are fewer than `K-a` of a sample".

**3. It doesn't touch the cause, so the cycle is likely, not just possible.** The short nodes were short because of repeated `hold_budget` refusals, which continued after the block. A cut discards item state but not backoff, held bodies or budget. After it, the same nodes lack the same bodies, so roots differ again. "Under starvation a fresh vote may diverge again" understates this. Two alternatives worth naming:
- A cut that also clears hold backoff.
- Holding the cut until the short node holds every body of the pair.

**And "no safety loss" is by hand.** It discards live FINAL-in, which §8.5 uses to block conflicting bodies within an epoch. Nothing has modelled whether a periodic reset under an attacker withholding matches stays safe against §8.2's sequential attack. Since §8.2's attack is the threat model for the bound, say "not modelled".

Two figures to correct:
- **"FINAL-in items keep `W` nonempty":** true. The trace had 203 to 229 FINAL-in after the block.
- **"Rounds reached 23 more than 100 times in each 5 s":** true, but before the block. After it, matches were 0 in every round, with 28 to 30 voting.

## P3. The waiting share's flood cost. Severity: Low

"With the share it stops at 512 once the set is half full, so filling the set takes at least 8 donors, still uncharged." The default is "under pressure": the 1/8 binds only once the set is at least half full. The unit case `a_pressure_share_lets_one_donor_use_the_empty_half` shows that **one donor fills the empty half, 2,048 places, first.** So filling the set takes 1 + 4 donors at the start. To keep it full as children time out, each donor stays at or under 512 while it's at least half full, which takes 8.

Either way it's a handful of connections, uncharged, with no fee needed for orphans that can't be validated. **§13 lists an attacker against the share as not established.** The victim's fetch path needs a peer that speaks the core protocol: "a plain peer can't make a node fetch", 8 of 1,203. That's a real bar for a harness, not for an attacker. Charge-donor was rejected on evidence: honest sequence B stalled with 2,237 and 4,197 charges. I agree.

## P4. §5.4's stock comparison. Severity: Low

"Stock in the same cells: 3, 0, 1 and 0 of 7." The new cells are a 1 s interval unpaced, and a 3 s interval with 50 ms rounds. The stock cells were a 1 s interval with round pacing 0 or 3 s, on the v5.9 lineage. Two of the four aren't the same cells. Either say "in the earlier comparable cells", or rerun stock on the new ones. The 7, 7, 6, 7 and the uneven first try match the source.

## P5. "Losers never fetched". Severity: Low

The recovered run "old 3" had 322 never fetched and 8 refused for budget. "Mostly" fixes it.

## The other new text: checked, no finding

- **§1.5 item 14:** 90 kB to 37 peers, passes 2.6 to 44 s, inbox 7,455 to 17,186, and after the fix no pass over 2 s with all 10,004 frozen on 38. All match "Owner not answering", one run. "It didn't remove sequence A's stall" matches. The 20.5 s core call is unexplained in the source, and the item doesn't claim otherwise. I'd add that line.
- **§13 K=37 bullet:**
  - "0 in 8,264 traced rounds" matches.
  - "refused `hold_budget` 2 to 4 times" matches new 2's "2 to 4" and old 2's "2 or 3".
  - About 1,051 in and 1,059 out over 60 s matches.
  - "In 3 and 8 pairs" matches.
  - Retired pairs 37 and 53 match.
  - "No in-epoch recovery" follows by reading: catch-up needs prefix-mismatch abstentions (`node_round.cpp:254-279`), §6.12 needs the same IDs, a cut needs idle, and FINAL is terminal. **I agree with it.** "Holds until the next tip" is by reasoning. The runs watched 60 s.
- **§13 N1 bullet:**
  - "Under 18 CPU hogs at 8 nodes the stall came back on older and newer hosts alike" matches. Those runs had a partition.
  - Sequence B at K=37 is "207,000 to 344,000" and matches, with P1's caveat.
- **§7.3 and the Denied row:** scope text and evidence match the source, including the partition reversal (1.0 to 1.1 thousand, 2.3 to 2.7 thousand, 54 to 61 thousand).
- **§8.5:** the collision cost is fixed as I suggested.
- **§7.5:** a row 2 twin doesn't end the record. Fine.
- **Header:** `HoldScope` in `events.h` is host API, not wire. No threshold, table value or wire text changes, by word diff.

## v5.12 findings

| v5.12 | Status |
|---|---|
| M1 (orphan flood) | **Fixed as far as a share can fix it.** Share under pressure is the default, and the cost is stated. Charge-donor was tried and rejected on evidence. P3 refines the count |
| M2 (node-wide scope) | **Fixed** by `hold_scope` |
| M3 (evidence framing) | **Fixed** for 8 nodes: an improvement, not a stall cleared, with CPU contention, the 166, "of 7", the miss and the uneven tries. P1 is a new instance at K=37 |
| M4 (one-ID frames) | **Fixed:** 10.1 s to 1.9 s |
| M5 (rescan per connection) | **Fixed:** a peer-controlled rate, bounded by the host |
| M6 (ratio) | **Fixed:** 1.5 and 1.8 |

## What was run, and what wasn't

**Run:** the span and archive hashes, the word diff, and the header diff at `1e1f5b39e1`.

**Read:** `daemon-progress.md` lines 321 to 497, including "Owner not answering" and "Sequence A at K=37: repeats, per-pair state, catch-up". I checked every figure above against them.

**By hand:** the scope analysis, P2's threshold, and P3's counts.

**Not run:** any attacker, the stall cut (not built), any node at v5.13, the K=37 reruns on `c96c6d25ec` suggested in P1.

# Delta review of contract v5.14

Parent `53cc2db6af`, daemon `b7c8f8d22e` (parent `1e1f5b39e1`), span `b8694d1ef8d0a8cdc3933a0c0a7b6da1a2c3a9c86165460b98ad8fa4e4c336b4`, against v5.13 at `d73a99bbaf`.

## Verification

- **Span hash:** matches the pin.
- **v5.13 archive:** `archive/snowstorm-core-v5.13-span.md` hashes to `28a967ae...` and is byte-exact against the span at `d73a99bbaf`.
- **Headers:** from `1e1f5b39e1` to `b7c8f8d22e`, the only header change is the version comment in `include/.../evidence.h`. The rest of the commit is docs: CONTRACT.md, DECISIONS.md, V2-TEST-RETIREMENT.md and V2-FREEZE-PROCEDURE.md.
- **Word diff:** touches only the status line, §0, §1.5 item 11, §5.4 (retired pairs), §7.1 (row 2 join), §7.3 (the note and the proposals) and §13. No threshold, table value or wire text changes.

## Verdict

**No blockers. The stall counts are right, the stall cut is correctly left unadopted, and the retired-pair claim holds.** The row 2 rescue paths are real.

**One thing matters for the owner (Q1).** The 59 to 60 repeats came from a daemon that doesn't do what §1.5 item 11 requires. The daemon sends `HoldSpaceAvailable` every second while any `hold_budget` refusal is outstanding. Item 11 says only "when the refusing limit has room again". So the evidence for the proposed scoped clearing, and the per-ID against per-(donor, ID) comparison, both come from a host the contract would call wrong. A conforming host gives a different picture. It wouldn't repeat, but a donor whose bucket stays empty would get no event at all, so the body would wait for the tip.

| # | Where | Finding | Severity |
|---|---|---|---|
| Q1 | §0, §7.3 note, §13; daemon `snowstorm_host.cpp:1166` | The 1 s repeats come from an HSA timer that ignores item 11's "refusing limit has room". The evidence for scoped clearing, and for "per (donor, ID) alone ended the repeats", is from a nonconforming host | Medium |
| Q2 | §13 (the stall cut paragraph) | "Each missing body was refused 59 or 60 times": 55 of 91 were, and 36 were refused 2 to 5 times. "From the same donor" isn't in the evidence | Low-Medium |
| Q3 | §1.5 item 11 against §7.3 | The ancestor walk "needs no space event": under per-ID backoff a walk-refused body stays backed off until an unrelated HSA or the tip | Low-Medium |
| Q4 | §1.5 item 11, §7.3 | A full outpoint table is `node` `hold_budget`, a "transient" outcome, yet it never frees within a tip | Low-Medium |
| Q5 | §1.5 item 11 | Three host limits still have no outcome or scope: the depth limit, the input count, and a conflict found in the walk | Low |
| Q6 | status line, §0, §13 | "This evidence weakens the case" for the stall cut: 4 of 12 against 0 of 5 is Fisher one-sided p ≈ 0.21 | Low |
| Q7 | §7.3, scoped clearing | Five details needed to implement it | Low |
| Q8 | V2-TEST-RETIREMENT.md | Duplicate oracle row; missing host conformance and walk tests | Low |

## Q1. The stall counts, and the host behind them (Medium)

**The counts match.** I checked them against `scratch/daemon/n14` to `n21` summaries and logs and against `daemon-progress.md` lines 498 to 560.

- **Per-ID core, CPU-starved:** 4 of 12 runs stalled (n14: 2 runs, n15: 6, n16: 4). That's 3 of 8 on the new send path and 1 of 4 on the old.
- **Per-ID core, unloaded:** 1 of 6 stalled in part (n14 ×2, n17 a500-1 and a2368-1, n18 ×2). It was a2368-1, with a load of 47 to 56 and 2 of 38 nodes freezing nothing.
- **v5.13 core, CPU-starved:** 0 of 5 (n19-hog1 to hog4 and n21-hog4b, load medians 26 to 83). n19-hog4 started idle and was rerun as n21-hog4b; the text counts both, as 5, and the ledger says so.
- **v5.13 core, unloaded:** 0 of 2 at 2,368 pairs (n20).
- **Other figures:** sequence B was 4 of 4 with 0 refusals (n17). "No body was refused more than twice" matches the ledger's "Most refusals of one body" column (1 or 2). No core call took over 1 s in the 7 runs, and the item 14 figure of 20.5 s matches.
- **Scope of the claims:** §0 and §13 say "none of 7 runs has stalled since" and "5 clean runs don't prove it gone" (ledger). That stays within 5+2 runs. The status line's "until the core backed off per (donor, ID)" reads as cause, but §13 qualifies it.

**The repeats came from the host, not the core.** In `snowstorm_host.cpp` at `9f53949426`, line 1166:

```
// A budget refills with time, so there is no event to wait for. It's one
// refetch per body per second, and a further refusal restarts this.
if ((m_hold_space_due || m_hold_budget_outstanding) && m_have_tip &&
    now >= m_last_hold_space + HOLD_SPACE_INTERVAL_US) { ... Apply(ss::HoldSpaceAvailable{}); }
```

This came in `b05528d411` and was already in `c96c6d25ec`, the n16 host. It sends HSA every second while any budget refusal is outstanding, whether or not the refusing limit has room. §1.5 item 11 says HSA is sent "while a `hold_budget` refusal is outstanding, when the refusing limit has room again". The 59 to 60 refusals at about one a second over the roughly 60 s before the block is that timer's cadence. Here's the sequence under the per-ID core:

1. Donor P's bucket is empty. Body x is refused `hold_budget`, and x is backed off per ID.
2. A second later the timer sends HSA, which clears every backoff. x is refetched, from P again, since P is its discloser.
3. P's bucket is still empty, so x is refused again. Repeat 59 times.

**What a conforming host would do.** It sends no HSA while P's bucket is empty. x stays backed off. When the bucket later refills, item 11 needs an event, but the daemon's comment says a refill has no event to wait for. So:

- **Item 11 doesn't say what "has room again" means for a bucket that refills with time.** The daemon's author read it as "no event to wait for" and sent HSA every second. Either the contract should say a refill counts as room, at most once a second, or the host should be changed. As written, a conforming host can leave a body backed off until the tip. That's a stall with no adversary, if only P offers x.
- **The scoped-clearing proposal's evidence is from the nonconforming host.** "On this evidence it only saves fetches" (§7.3 note, line 638 of the span) compares refetch storms that a conforming host wouldn't produce.
- **"Per (donor, ID) backoff alone ended the 59 to 60 repeats, since another donor delivers the body"** is an association, not a measurement. Delivery by another donor isn't recorded anywhere I found. After the block, the bodies still missing in the v5.13 runs (10 to 75 per run) had never been fetched, not refused. What's measured is that the repeats stopped. Why isn't.
- **The 59 to 60 loop isn't common to the stalls.** It appears only in n16-new1. In the n15 stalls, bodies were refused 2 to 4 times. Held sizes also differed: 402 to 489 in n16 against about 20 in n19. So "the loop caused the stalls" is a hypothesis the ledger states fairly ("consistent with"), and the contract should keep it at that.

**Suggested fix.** Either amend item 11 to define "room" for a refilling bucket (for example, "a donor bucket has room once it has refilled one token; the host sends at most one event a second"), or record the daemon timer as a deviation and say the per-ID evidence was gathered under it.

## Q2. "Each missing body", and "the same donor" (Low-Medium)

In `n16-new1.dump` at +58 s I counted 91 missing bodies (by running code over the dump and `n16-new1.pairs.txt`). 55 were refused 59 or 60 times, and 36 were refused 2 to 5 times. §0 and the §7.3 note say "up to 59 or 60", which is right. **§13's stall-cut paragraph says "In the latest stall each missing body was refused 59 or 60 times"**, which isn't.

"From the same donor about once a second" (§0, §13) isn't in the evidence. The dumps give only verdict counts per body, and the traces are round lines, with no donor field. The cadence matches the timer above, and the per-ID core would refetch from the discloser, so it's plausible. Either cite where it was seen, or say "about once a second".

## Q3. The ancestor walk needs a space event under per-ID backoff (Low-Medium)

§1.5 item 11 (span line 104) makes the walk refusal `node` scope, so the core backs the body off per ID, and says "Its room returns when ancestors leave, at a freeze's drop, a block or the tip, so it needs no space event of its own".

A block and the tip clear backoffs anyway. A freeze's drop doesn't. §7.3 clears a per-ID backoff only on HSA or the tip. Here's the sequence on a conforming host:

1. x has 1,025 unconfirmed ancestors. The walk refuses `hold_budget`, scope `node`. x is backed off per ID.
2. An item freezes and its losers drop; x's ancestors fall to 600.
3. No limit that item 11 lists gained room, so no HSA is sent. x stays backed off until an unrelated limit frees or the tip.

On the daemon this is hidden by the 1 s timer (Q1). Either the drop should count as room for the walk, or the text should say the body waits for the next HSA or tip. In the v5.13 runs `hold_budgets_node` was 0 on every traced node, so neither the walk nor the table was exercised.

## Q4. The outpoint table is not a transient limit (Low-Medium)

Item 11 makes a host's full table of counted outpoints `node` scope, and says it "doesn't free within a tip". In the daemon `OutpointCountHasRoom` is `m_seen.size() + vin <= max_outpoints` (`1<<18`), line 2492. But `hold_budget` is the outcome for transient limits: it sets no mark, starts no clock, and is refetched at every HSA (item 11, §7.3). A limit that can't free until the tip is the lasting kind, which is `hold_limit` with outpoints, or `REFUSED_CONTEXT` until the tip. As specified, on a conforming host each unrelated HSA refetches every such body, and each is refused again. Choose one outcome and say so: either `hold_limit` (one mark, until the tip) or a stated refusal with no refetch until the tip.

## Q5. Limits with no defined scope (Low)

The question asked whether any limit is left without a defined scope. Three are, all in the daemon's admission check (lines 2394 to 2515), none named in the contract:

- **Depth:** a body more than `max_depth` (3) under a held parent. The daemon returns `REFUSED_CONTEXT`, which lasts until the tip (line 2402).
- **Input count:** over `m_max_body_inputs`, `REFUSED_RESOURCE` (line 2401).
- **A conflict found in the walk:** `REFUSED_CONTEXT`.

The depth limit matters most: a chain of 5 honest bodies is refused for the tip on any node that receives them out of order. Item 11 should list these, with their outcome, or say they're host policy outside it.

## Q6. "Weakens the case" is too strong (Low)

The status line, §0 and §13 say the evidence weakens the case for the stall cut. 4 stalls in 12 runs against 0 in 5 gives a one-sided Fisher exact p of about 0.21 (computed). Add Q1: the 12 ran on a host that refetched every second. "Doesn't strengthen the case" or "no stall has been seen since" is what 5+2 runs support.

## Q7. Scoped clearing: what an implementer would still need (Low)

The proposal (§7.3 note) is otherwise clear: HSA carries a scope and a `PeerId`, P's backoffs clear when P has room, disconnects, at the tip, or after `hold_backoff_limit`. Missing:

1. **When `hold_backoff_limit` starts:** at the refusal, or at the last refusal of that (donor, ID).
2. **Per-ID `node` backoffs have no timeout.** The walk case of Q3 isn't covered.
3. **Which scope a `hold_limit` event carries.** `hold_limit` is per ID with outpoints, not per donor.
4. **The total event rate.** "At most once a second" per donor means up to D events a second.
5. **`hold_backoff_limit` must be a validated Config entry, and the event change touches a header.** Say both, so adoption isn't mistaken for a host-only change.

**The stall cut** is correctly left unadopted, with v5.13's P2 gaps now stated under "What it wouldn't do".

## The other questions: no finding

- **Row 2 join, no donor after the join (§7.1).** The rescue paths are real:
  - **§6.12 repair**, when the twin contributes to W. At least 5 peers report `same_ids_different_root`; the node fetches by hash with a repair-bound record; admission ends the §7.5 veto.
  - **Retries to the kept donors**, up to `max_final_in_retries`.
  - **Relay**, but only if the expected body doesn't conflict with the twin. Otherwise the host refuses it. The text could say so.
  - If the twin doesn't contribute, the ID isn't in W, so there's no repair, and the record ends by `final_in_wait_limit` or by retries. That's correct and stated.
  - Reaching any of this needs a collision.
- **Retired both-FINAL-out pairs (§5.4).** They're outside `A`, `W` and `U` until rollover or an idle cut (§5.1, span line 176). The working root is `ρ(O_{k-1} ∪ W)`, so they're outside the root. Correct. Two caveats, neither a defect: only 4 of 38 nodes were dumped, and a pair that's both-out on one node but FINAL-in elsewhere does diverge (n16 has 68 and 17 such). The text limits the claim to "every dumped node".
- **Item 14:** 20.5 s, 7 runs since, no slow call. Matches.

## V2-TEST-RETIREMENT.md (part of Q8)

**Implied by the text, and present:**

- the row 2 case: T27 shows 0 donors, with `max_final_in_retries` raised, and a repair case ending the record by admission;
- the walk and the table as `node`;
- no tests for the proposals;
- the owed runs.

**Not needed:** the "oracle backoff by `hold_scope`" row repeats v5.13's map (lines 452 and 453).

**Missing:**

- a host conformance test that HSA is sent only when the refusing limit has room (Q1). The current daemon would fail it;
- a test that a walk-refused body is refetched after its ancestors leave (Q3);
- whatever item 11 decides for depth, input count and walk conflict (Q5).

## What was run, and what wasn't

**Run:**

- the span and archive hashes;
- the word diff and the header diff from `1e1f5b39e1` to `b7c8f8d22e`;
- a count of refusals per missing body in `n16-new1.dump` at +58 s;
- the Fisher exact test.

**Read:**

- `daemon-progress.md` lines 498 to 560;
- the n14 to n21 summaries;
- the daemon at `9f53949426` (`snowstorm_host.cpp` lines 1160 to 1180, 1500 to 1530, 1740 to 1750 and 2390 to 2520);
- `git log` for the timer (`b05528d411`, in `c96c6d25ec`).

**By hand:** the backoff sequences in Q1 and Q3, the scope analysis, the row 2 rescue paths, and the retired-pair argument.

**Not checked:** any run on a host that follows item 11, any donor field in the traces (there isn't one), the 34 undumped nodes, and the proposals, which aren't built.

# Delta review of contract v5.15

Parent `fb7c20b2cf` (its parent is v5.14 at `53cc2db6af`), daemon `9376875634` (its parent is `b7c8f8d22e`), span `400261568fd55ad3a457141cc596428cd166d0dec862994d2ab33559ff737427`.

## Verification

- **Span hash:** matches the pin (marker-inclusive, with the trailing newline, as before).
- **v5.14 archive:** `archive/snowstorm-core-v5.14-span.md` at `fb7c20b2cf` hashes to `b8694d1e...` and is byte-exact against the v5.14 span.
- **Headers:** from `b7c8f8d22e` to `9376875634` the only header change is the version comment in `evidence.h`. The rest is CONTRACT.md, DECISIONS.md, V2-FREEZE-PROCEDURE.md and V2-TEST-RETIREMENT.md. The parent commit also changes `protocol-alignment.md`, only the version and hash.
- **Word diff:** touches the status line, §0, §1.5 item 11 ("Other host limits" and "Room again, per limit"), §7.1 row 2 (the relay caveat), §7.3 (evidence and scoped clearing) and §13. No threshold, table value or wire text changes.

## Verdict

**No blockers. Q1 to Q8 are resolved in the text.** The daemon change list mostly matches it.

**One thing matters for the owner (R1).** For two node-scope limits, depth and the ancestor walk, the only room events within a tip follow a freeze. On the losing side of a double spend, that freeze can need the very body the limit refused. One double spend with a chain of 5 bodies leaves that side's root without the fifth body until the tip. The body is never refetched, and a large enough losing side stops the freeze everywhere. This isn't new: v5.14's daemon refused the body until the tip anyway. But v5.15 now says depth "is room again" when a held body leaves holding, and that event can't come.

| # | Where | Finding | Severity |
|---|---|---|---|
| R1 | §1.5 item 11, "Other host limits", depth and walk; §8.7 | The only room events within a tip follow a freeze that can need the refused body. One double spend plus a chain of 5 leaves the losing side's root short until the tip | Medium |
| R2 | §1.5 item 11, script budget; daemon `snowstorm_holding.cpp` | "Refilled to the charge it refused" never happens if the charge exceeds the bucket's size. In the daemon a donor bucket holds 1,000, and a body at the fee floor costs one per input | Low-Medium |
| R3 | CONTRACT.md change list, full outpoint table | "Return `hold_limit`" leaves out item 11's Order rule. The daemon checks the table before validation (line 2492 against `ValidateForHolding`), so the change as listed would let a bad-signature body mark an outpoint | Low-Medium |
| R4 | §1.5 item 11, "Room again" | "Outstanding" isn't defined. A waiting deadline's room, "the waiting set has room", is nearly always true, so in effect it's a clock, and the §7.3 proposal uses "a parent becomes tracked" instead | Low |
| R5 | §1.5 item 11, "Each limit ... has one outcome" | The daemon has three more refusal paths not listed: a conflict with a finalized body, a coin spent twice within held ancestry, and "nothing in the way" (a race, `context` with the donor charged) | Low |
| R6 | §7.3 `hold_budget` row; `events.h` `HoldScope` comment | The `node` list names only the node-wide bucket and a full waiting set, not the walk and depth. §7.3's "doesn't run ... when the refusal was the outpoint's count" leaves out the full table | Low |

## Q1 to Q8: resolved

| v5.14 | Status |
|---|---|
| Q1 (timer host) | **Resolved.** Item 11 defines room per limit, "a clock alone isn't room", and states a bucket's refill rule and why. §0, §7.3 and §13 say every K=37 run used the timer host, and keep per (donor, ID) as a hypothesis. CONTRACT.md says to remove the timer. R2 and R4 refine it |
| Q2 (each / same donor) | **Resolved.** §13 now says 55 of 91, with 36 at 2 to 5, and "the traces don't record which donor". §0 says "most" |
| Q3 (walk event) | **Resolved as worded:** a dropping job sends an event. R1 shows when that event can't come |
| Q4 (table transient) | **Resolved:** `hold_limit` with outpoints, as for a full `H`. R3 and R6 are what's left |
| Q5 (unscoped limits) | **Resolved:** depth is `hold_budget` `node`, inputs are `resource` until the tip, and self-displacement is `context` until the tip. R5 lists the daemon paths still missing |
| Q6 (weakens) | **Resolved:** "doesn't strengthen", with p ≈ 0.21 and the host caveat |
| Q7 (scoped clearing) | **Resolved:** timer start, per-ID coverage, `hold_limit` carries `node`, 1 + D a second, and Config and header changes. "What it would gain isn't known" is the right claim |
| Q8 (test map) | **Resolved:** the duplicate is removed, and conformance, walk, depth, table, inputs and self-displacement rows are added. Pinning the walk, depth, table and rates is forbidden, which is right. See below for what's still missing |

The §7.1 row 2 relay caveat from my v5.14 notes is in too.

## R1. Room by freeze, on the side that needs the body to freeze (Medium)

§1.5 item 11 gives depth room "when a held body leaves holding, by admission, displacement or eviction", and gives the walk room "when ancestors leave the mempool: at a block or the tip, ... or when a dropping job (item 12) removes mempool bodies". Within a tip, a held body is admitted only after its conflict leaves the mempool, which is a block or a drop (item 11's "ordinary admission of a held key", item 12 "After"). A drop follows only a `Frozen` (item 12 "When"). §8.7 freezes only when the root run qualifies, and the root is `ρ(O_{k-1} ∪ W)`.

Here's the sequence, at the default depth of 3:

1. An attacker publishes C1, then a chain C1→C2→C3→C4→C5, and a conflicting C1' to part of the network.
2. Node n has C1' in its mempool. It fetches C1 and holds it at depth 0, then holds C2 to C4 at depths 1 to 3. C5 would be at depth 4, so it's refused `hold_budget` `node`, and its ID is backed off.
3. Voting moves n to C1, as Snowball should. n's `W` has C1 to C4. Nodes with C1 in their mempool have C1 to C5. Their roots differ, so n's replies don't match theirs.
4. C5 is refetched only after an event. Depth's event needs a held body to leave holding. That needs C1' to leave n's mempool, which needs a drop, which needs n to freeze, which needs n's root to match, which needs C5. Nothing breaks the cycle before the tip. Displacement and eviction need other bodies.
5. If the losing side is large enough, the other nodes' samples miss `success_threshold(37)` too. The header's comment gives 31, so more than 6 mismatched replies out of 37 already fails. **Then no node freezes until the block,** although every node's preference has moved to C1.

The walk works the same way. A body with more than 1,024 mempool ancestors that conflicts with n's mempool gets room only from a drop or a block. Its ancestors are ordinary mempool bodies, so the chain costs floor fees.

**What this means against the owner's bars.** It needs a double spend, so there's an adversary, but a cheap one. One double spend plus four children delays every freeze to the block. That's the "seriously wrong" case of the first bar, not an ordinary one. **It isn't new:** v5.14's daemon refused C5 as `context` until the tip. But v5.15's rationale ("a lasting refusal would refuse an honest chain received out of order for the tip") claims depth's room is now real, and here it isn't. §6.12 doesn't apply, because the IDs differ. Item 13 doesn't help, because n can't put C5 in its mempool while C4 is only held.

**Options for the author, not decided here:**

- State it in §13 as an attack with its cost: a double spend plus a chain of `max_depth + 2`, or a chain of 1,025 for the walk.
- Or let the depth and walk limits mark, as `hold_limit` does, so that the stated denial path of §8.5 applies, with its stated cost.
- Or bound the cone some other way that doesn't depend on a freeze.

Either way, item 11 shouldn't call these "room again" without saying the event can depend on a freeze.

## R2. A charge over the bucket's size never refills (Low-Medium)

Item 11 gives a script bucket room "when it has refilled to the charge it refused". In the daemon (`snowstorm_holding.cpp`, `Refill` and `ChargeScripts`):

- A bucket holds one second's worth: the node bucket holds 8,000 and a donor bucket holds 8,000/8 = 1,000.
- A body costs `inputs / multiple`, where `multiple` is its fee rate over the floor, clamped to between 1 and 8.

A body with more than 1,000 inputs at the floor fee, or more than 8,000 at eight times the floor, can never be charged to a donor bucket. `max_inputs_per_body` defaults to `max_indexed_inputs/16`, which is 1M. So no refill ever reaches the charge, no event comes, and the body waits for the tip, whichever donor offers it. Holding needs a conflict, so this also needs a double spend, but an honest consolidation is the victim. Either cap the charge at the bucket's size, or make a charge over the size a lasting `resource` refusal, and say which.

## R3. The outpoint table's new outcome has to move after validation (Low-Medium)

Item 11's Order rule says limits that draw `hold_limit` apply only after consensus and policy validation, "otherwise a bad-signature body spending a stranger's outpoint could mark that outpoint at no cost". In `TryHold` at `9f53949426`, `OutpointCountHasRoom` (line 2492) runs before `ValidateForHolding`. CONTRACT.md's row says only "Return `hold_limit` with `conflict_outpoints` as for a full `H`". Done as listed, a full table would let an unvalidated body mark outpoints. The contract is right. The change list needs "after validation" added, and the map's table row should test a bad-signature body.

## R4. "Outstanding", and the waiting deadline's room (Low)

- **"Outstanding" isn't defined.** Item 11 sends the event "while a `hold_budget` refusal is outstanding, when the refusing limit has room again". If a refusal stays outstanding until its ID is refetched, then a limit that has room sends an event every second until the tip, for an ID nobody discloses again: a non-FINAL record ends at the refusal (§7.3). The daemon clears its flag when it sends (`snowstorm_host.cpp:1170`). The text should say so, for example: "an event answers the refusals outstanding when it's sent".
- **A waiting deadline's room is "when the waiting set has room".** That's nearly always true at the deadline, so the event comes within a second and the child is refetched and waits again, in effect a clock with the deadline's period. That's harmless, since the parent may come, but it's at odds with "a clock alone isn't room". The §7.3 proposal uses "a parent that P's refused child waited for becomes tracked". Pick one, and make the conformance row in the map match.

## R5. Daemon refusal paths item 11 doesn't list (Low)

"Each limit a host applies to holding has one outcome" is read as complete. `TryHold` has three more refusals, all `REFUSED_CONTEXT`, so all lasting with a refusal mark (§7.3's last row):

- **A conflict that is finalized before consensus** (`isAvalancheFinalizedPreConsensus`). This may not apply to Lotus. Say so if it doesn't.
- **A coin spent twice within the body and its held ancestors** (`spends_again`). It's invalid in every state, like the listed self-displacement, and should be listed beside it.
- **"Nothing in the way any more"**: no conflict and no held parent. This is a race in which the conflict left the mempool between the ordinary refusal and `TryHold`. The body is admissible, yet the donor is charged and the body is locally rejected until the tip or an independent admission. Relay by age is the only way back. It should go to ordinary admission, or be answered without a charge.

## R6. Stale scope lists (Low)

- **The §7.3 `hold_budget` row** says `node` is "for the node-wide bucket or a full waiting set". Item 11 now also makes the walk and depth `node`. The `HoldScope` comment in `events.h` says the same as §7.3. A header comment isn't contract text, but it's the header a host author reads.
- **§7.3's "This path doesn't run while a slot doesn't free, or at all when the refusal was the outpoint's count, which doesn't free within a tip"** should name the full table too.

## Consistency of the new outcomes with §7.3 and §8.5

- **Depth and walk, `hold_budget` `node`.** These fit §7.3's row: no mark, a per-ID backoff, and "the node's root lacks a body holders have". §8.5's bound needs two tracked spenders, so it doesn't reach them. R1 is about their room, not their outcome.
- **Full table, `hold_limit`.** This fits §7.3: the per-ID backoff, a nonempty list, and the two-spender test. With the mempool's spender tracked and the refused body not, the outpoint has one tracked spender, so it gets a denial bit (§8.5), which is the full-`H` behaviour. Holding needs a mempool conflict, so the list is nonempty unless that spender is untracked, and then item 11's "the host reports another reason" applies, without saying which. That gap is minor.
- **Inputs, `resource`; self-displacement, `context`.** These fit §7.3's last row: locally rejected, a refusal mark, and FINAL-in waits. Self-displacement is invalid in every state, so charging the donor is right. An honest body over 1M inputs can't exist under block limits.

## CONTRACT.md change list against the text

| Row | Matches? |
|---|---|
| Space events, remove the timer | **Yes.** It also has to add the events the timer stood in for: a donor's held body leaving, a waiting place freeing, a bucket's refill time. Today `m_hold_space_due` is set only while a `hold_limit` is outstanding (lines 2080, 2233). "Send the event when that limit has room" covers it, and an implementer should know it's new code, not a deletion |
| Walk, event after a dropping job | Yes |
| Depth, `hold_budget` `node` with an event | Yes, with R1 |
| Full table, `hold_limit` | **Incomplete:** R3 |
| Inputs, conflict in the walk: no change | Yes, `REFUSED_RESOURCE` and the `conflicts.count(next)` → `REFUSED_CONTEXT` in the walk |
| Proposals, no change | Yes |
| "No threshold, wire byte or header changes. The core is unchanged" | Yes |

**Missing from the list:** R2 (bucket size), R5 (three paths) and R4 (when "outstanding" ends; the daemon already clears on send).

## V2-TEST-RETIREMENT.md

The v5.15 rows are implied by the text. To add:

- a full-table refusal of a bad-signature body marks nothing (R3);
- a body whose charge exceeds a bucket's size (R2);
- whatever R1 and R4 settle;
- the "nothing in the way" race (R5).

## What was run, and what wasn't

**Run:**

- the span and archive hashes;
- the word diff of the two spans;
- the header and doc diff from `b7c8f8d22e` to `9376875634`.

**Read:**

- the new text of §1.5 items 5, 11 and 12, §7.3, §8.5 to §8.7 and §13;
- the daemon at `9f53949426`: `TryHold` (`snowstorm_host.cpp` lines 2390 to 2530), the event flags (lines 1166 to 1170, 1528, 2080 and 2233), and `snowstorm_holding.cpp` (`Refill`, `ChargeScripts`, `OutpointCountHasRoom`).

**By hand:** R1's cycle, R2's bucket arithmetic and the §7.3 and §8.5 consistency.

**Not run:** R1's attack on any network or simulator, a conforming host, any of the owed K=37 runs, and the proposals.

# Delta review of contract v5.16

Parent `c2833e458a` (its parent is v5.15 at `fb7c20b2cf`), daemon `3fabfad0d2` (its parent is `9376875634`), span `1e23f73adccec33dcb47f0b6ba1d0975a186fb766fd747c7c723b9e9cacb31e9`.

## Verification

- **Span hash:** matches the pin.
- **v5.15 archive:** `archive/snowstorm-core-v5.15-span.md` at `c2833e458a` hashes to `40026156...` and is byte-exact against the v5.15 span.
- **Headers:** comment-only. In `events.h`, the `HoldScope` comment now lists the walk and depth under `node`. In `evidence.h`, the version comment changed. No declaration changed.
- **Word diff:** touches the status line, §1.5 item 5 (a deadline's event), item 11 (the bucket cap, "Other host limits", the new proposal and "outstanding"), the §7.3 `node` list and the "doesn't run" sentence, and a new §13 bullet. No threshold, table or wire change.

## Verdict

**No blockers. R2 to R6 are resolved, the threshold correction is right, and §13 states the attack correctly.** The daemon list matches the text.

**What matters for the owner's choice.** Proposals (a) and (b) are sound as far as they go:

- **(b) is exact,** and opens no new path to mark an outpoint or admit an invalid body. Its cost is larger than stated (S2).
- **(a) doesn't remove the attack (S1).** It moves the threshold from a chain of 5 to a chain one longer than holding can take: `H` + 1 = 1,025 at the default, or about 64 per donor + 1 on a node with few peers. That's the same order of cost as the walk attack (b) removes. The end of such a chain has no defined outcome. The remaining exposure is that this host's mempool has no descendant limit, so the winner's cone that a losing node must hold is unbounded. An option the text doesn't weigh is a descendant limit that every node applies alike.

| # | Where | Finding | Severity |
|---|---|---|---|
| S1 | §1.5 item 11, proposal (a); §13 | Without depth, a chain longer than `H`, or longer than the per-donor counts on a low-degree node, rebuilds the cycle. The tail has no defined outcome ("the host reports another reason"). (a) raises the cost of the attack but doesn't remove it | Medium |
| S2 | proposal (b) | Exact. But the descendant set is up to M per conflict, recomputed after any mempool change, under `cs_main` and `mempool.cs`, before any budget is charged. "The drop computes it anyway" doesn't apply, since the drop runs after a freeze. That's up to 64 times the walk's 1,024 cap, unpaid | Low-Medium |
| S3 | proposal (a); DECISIONS.md | "Paid through the budgets" is wrong. The script charge is `inputs/multiple` and doesn't depend on depth. The visits are bounded, at about `H` per body and `3·H²/2` per chain in today's `TryHold`, under both locks. Bounded, but not paid | Low |
| S4 | §1.5 item 11, "No conflict any more" | "Reports that result, charging no donor": if ordinary admission now refuses for `policy`, `resource` or `context`, §7.3's last row charges the donor. The host can't choose otherwise | Low |
| S5 | §1.5 item 11, the bucket cap | The cap undercharges a large body's script work, by up to about 2.4 times at the 100 kB standard size limit (about 2,400 inputs at the minimum input size against a 1,000 cap). Acceptable, but say it | Low |

## 1. The threshold correction and §13

**My v5.15 R1 was wrong on the figure.** By §8.3, `a = success_threshold(37) = min{y : Pr[Bin(37, 3/5) ≥ y] < 1/2} = 23` (computed exactly with Fractions), and `g(37) = max(23, ceil(185/6)) = 31`. A root success needs `a` matches against full K, so a round fails when more than `K - a = 14` replies don't match. The DECISIONS correction and §13's "more than `K-a`, 14 of 37" are right. The attack stands, at a higher losing-side share than I said.

If a fraction f of the sampled nodes mismatch, a round succeeds with probability about 0.997 at f = 0.2, 0.89 at 0.3, 0.56 at 0.38, 0.46 at 0.4 and 0.09 at 0.5 (binomial approximation, computed). A run needs consecutive successes, so "fewer still slow every run" is right. "No round succeeds anywhere" is per sample, and "may" in "no node may freeze" carries that.

The rest of the §13 bullet checks out against §§1.5 items 11 and 12, 6.12, 8.6 and 8.7: the chain, depth 3, the cycle through a drop and a freeze, the walk's 1,025, "it isn't new", §6.12 not applying, and relay by age not applying.

## 2. The proposals

### (a) Drop the depth limit (S1, S3)

**What bounds a held chain then:**

- **`H`.** It frees without a freeze in two ways: displacement by a body with a higher fee rate, or bodies named in `HeldEvictable`, which come from FINAL-out. At the losing node the held chain is the winner, so it's never evictable, and the attacker pays the floor fee, so only a body paying strictly more than the floor can displace it.
- **The per-donor count, `max(4, H/16)` = 64.** It's per first donor and frees when that donor's held bodies leave holding, which within a tip needs a freeze.
- **The script budgets.** These refill with time, so they never stop a chain. They only slow it.

**The variant.** The attacker publishes C1 with a floor-fee chain of `H` descendants (1,025 bodies), and C1' to part of the network.

1. A node with C1' in its mempool holds C1 to C1024 and fills `H`.
2. C1025 can't displace anything at an equal fee rate.
3. C1025 spends only C1024's output, which no tracked body spends. So it shares no outpoint with a tracked body, can't draw `hold_limit` (§7.3 needs a nonempty list), and item 11 says only that "the host reports another reason".
4. Whatever that reason is, nothing frees `H` before the freeze. The node's root lacks C1025, and the cycle of §13 is back.

On a node with D peers disclosing, the per-donor counts bind first if 64·D < `H`. With 8 peers that's 512 bodies, and then every donor's held bodies wait for the freeze. Exhausting honest donors' counts also blocks their other conflict bodies at that node.

**So (a) raises the cost from 5 bodies to about `min(H, 64·D) + 1`, the same order as the walk attack, but doesn't remove it.** The claim "which free without a freeze or leave another donor room" holds only for chains shorter than that.

**What would remove it.** The cone the losing side must hold is bounded only by the mempool's chain length, and item 12 says "This host has no ancestor or descendant limit". **A descendant limit, applied alike by every node and no larger than what holding can take,** would bound the winner's cone at its source. Holders would refuse the same over-limit descendant, so roots agree. The text doesn't weigh this option, and it's a policy change with its own cost, since honest long chains get refused. **At least, define the tail's outcome when `H` is full and it shares no outpoint,** and state the variant in §13 if (a) is adopted.

**Cost (S3).** In today's `TryHold`, `HeldAncestors` runs three times (`collect`, `spends_again`, `walk_from`), each up to `H` set inserts, under `cs_main` and `mempool.cs`. `ChargeScripts` charges `max(inputs, 1)/multiple`, which doesn't depend on depth. So the visits aren't paid through the budgets. They are bounded by `H` per body, about 1.6 million set operations for a chain of 1,024. That's not an unbounded hold, but the text should say it's paid in lock time, not budget.

### (b) A direct-parent check instead of the walk (S2)

**Exact.** Let D be the conflicts (the mempool spenders of the inputs of x and its held ancestors, plus a TxId variant) and all their mempool descendants. x is invalid in every state if and only if some mempool ancestor of x is in the conflicts. Suppose a mempool ancestor a of x is a conflict. The path from x to a starts at a direct mempool parent p of x or of a held ancestor, and p descends from a or is a, so p is in D. Conversely, p in D means p is a conflict or descends from one, so x depends on a body it would displace. There's no false accept if D is complete and fresh ("kept until the mempool changes" makes it fresh), and no false refuse.

**No new marking or admission path.** The check only refuses, as `context`. It never produces `hold_limit`, so it lists no outpoints. A body that passes still goes through `ValidateForHolding` and the Order rule.

**Cost.** D is up to M bodies per conflict, and this host has no descendant limit. A cache "until the mempool changes" is invalidated by every admission, so under traffic it's recomputed per candidate. It runs before the budget is charged, under both locks. The walk it replaces was capped at 1,024 for this reason, so this is up to M/1,024 = 64 times that at the default M, unpaid. "The drop computes it anyway" is true only after a freeze. Either charge it, cache it by journal sequence with incremental updates, or bound it and state the outcome when it's over the bound. A bound that frees only by freeze would bring back the cycle.

**Does it remove the walk attack?** Yes. There's no limit left to refuse a body with many mempool ancestors.

### The rejected options

All four are rightly rejected:

- **Room when the held set changes:** nothing in holding changes before the freeze.
- **Depth only through ancestors IN in `W`:** the losing node's chain is IN once it moves.
- **Marking as `hold_limit`:** C5 shares no tracked outpoint, and C1/C1' has two tracked spenders, which §7.3 doesn't mark. This was my v5.15 option, and the rejection is correct.
- **A FINAL-in exemption:** it needs a new core action, and it's also under-specified, since each child is its own item.

## 3. R2 to R6

| v5.15 | Status |
|---|---|
| R1 | **Stated** in §13 as an attack, with proposals (a) and (b) for the owner. See S1 to S3 |
| R2 (bucket) | **Resolved:** the charge is capped at the bucket's size, and the body waits for a full bucket. See S5 |
| R3 (Order) | **Resolved:** "checked after validation as any `hold_limit` is", in the text and in CONTRACT.md |
| R4 (outstanding, deadline) | **Resolved:** outstanding runs to the next event sent. A deadline's room is the parent becoming tracked, in item 5, item 11 and the test map, matching the §7.3 proposal |
| R5 (three paths) | **Resolved**, with S4. A coin spent twice in held ancestry is `context`, which is consistent with §7.3's last row (refusal mark, locally rejected, FINAL-in waits) and sets no §8.5 mark. Avalanche finality is `context`, stated unreachable. The race goes back to ordinary admission |
| R6 (scope lists) | **Resolved:** §7.3's `node` list, the `HoldScope` comment, and "doesn't run ... or a full outpoint table" |

## 4. Daemon change list against the text

The list replaces v5.15's, and every row matches the text:

- **Events:** listed per limit, with a capped bucket's refill time, and "clear outstanding on send".
- **Bucket cap, the table after validation, depth with its event, the walk with its event:** all listed, with (a) and (b) conditional on the owner.
- **The race, coin spent twice, inputs, and the walk conflict:** all listed.
- **Avalanche:** "confirm off or state the interaction".

What's missing follows from S1 and S2: the tail's outcome at a full `H`, and a cost bound for (b)'s set.

**The test map** matches the text. Its R1 regression run should also cover the (a) variant, a chain of `H` + 1, if (a) is adopted.

## What was run, and what wasn't

**Run:**

- the span and archive hashes;
- the word diff;
- the header diff;
- `a`, `g` and the binomial success probabilities at K=37.

**Read:**

- §§1.5 items 5, 11 and 12, 7.3, 8.3, 8.5 to 8.7, and 13;
- CONTRACT.md, DECISIONS.md and V2-TEST-RETIREMENT.md at `3fabfad0d2`;
- the daemon at `9f53949426`: `TryHold`, `ChargeScripts`, `Refill` and the holding limits; `MAX_STANDARD_TX_SIZE` is 100,000.

**By hand:** the exactness of (b), the variant chain for (a), and the lock-cost counts.

**Not run:** any attack or regression run, (a) and (b), which aren't built, and a descendant-limit option.

# Delta review of contract v5.17

Parent `d653997ef7` (its parent is v5.16 at `c2833e458a`), daemon `fb55885b7f` (its parent is `3fabfad0d2`), span `a3353292a30eb978da8d6df47c5d05e01dfb201c15a3daf62dd38d3e5b82405d`. The conflict map is the owner's decision. This reviews whether its specification is correct, complete and safe.

## Verification

- **Span hash:** matches the pin.
- **v5.16 archive:** `archive/snowstorm-core-v5.16-span.md` at `d653997ef7` hashes to `1e23f73a...` and is byte-exact against the v5.16 span.
- **Headers:** comment-only. In `events.h`, the `HoldScope` comment now says `node` covers "a full pool for a body sharing no tracked outpoint". In `evidence.h`, the version comment changed.
- **Word diff:** §1.5 item 11 is rewritten (the map, entry, ancestry, incremental structure, memory, the proposal, per donor, budget, one-shot, other outcomes, events), plus item 12's "Which bodies lose", the §7.3 scope list, the §12 table row and the §13 attack bullet. No threshold or wire change.

## Verdict

**No blockers to the decision. The ancestry test is exact, and the map does remove the depth and walk attacks.** Three things need fixing before the text can be called safe, and the owner should see them alongside the proposal.

1. **Held bodies now evict honest mempool bodies at fee rates they never pay (T1).** A held loser never pays a fee (§13 says so). Under the map it can carry a held cone of any size at any bid, and that bid now evicts mempool bodies, which relay and mining read. Before, held bodies only displaced each other inside `H`.
2. **The merge bound isn't honest yet (T2).** Mempool ancestry sets built for a multi-parent DAG cost O(n²), not "about n log n". A merge's cost is per member input, not per member. With the bucket cap, a merge is undercharged by up to n/1,000, not 2.4 times.
3. **There's no reserved room for holding any more (T3).** At a congested node, honest floor-fee load alone keeps the winner out. The full-pool form of §13 then needs no attacker spend, and a direct conflict at a full pool draws a denial mark.

| # | Where | Finding | Severity |
|---|---|---|---|
| T1 | §1.5 item 11 "Memory"; §13 "Filling `H`", "Spam through holding" | A never-paying held cone evicts mempool bodies at any bid. The §13 cost paragraphs still describe `H`, `H/2` outpoints and 32 MiB | Medium |
| T2 | item 11 "Incremental structure", "Script budget" | Lazy mempool sets over a DAG cost O(n²) per tip. A merge costs per member input. The cap leaves a merge undercharged by up to n/1,000. When the charge is taken isn't stated, and set memory isn't counted | Medium |
| T3 | item 11 "Memory"; §13 | No reserved room: under honest congestion the winner can't evict equal or higher fee rates, or is refused `policy` below the mempool's minimum fee. §13's full-pool cost is overstated, and denial marks become reachable under load | Medium |
| T4 | item 11 "The map", "Ancestry"; item 12 | TxId variants: parent links by TxId are ambiguous. A child of a tracked variant pair gets both variants in its ancestry, and they share outpoints, so an honest child is refused `context`. Item 12's "children valid under the winner may stay" conflicts with removal through child links | Low-Medium |
| T5 | items 4 and 11 | Mempool entries untracked for capacity: if the map holds only core-tracked bodies, conflict detection and validation miss them. Say the map covers every mempool entry | Low-Medium |
| T6 | item 12 "Which bodies lose", "How" | Removal is step-bounded, but finding the cone through child links isn't. Children admitted to a loser between steps aren't mentioned | Low-Medium |
| T7 | item 11, the proposal | Needed and safe. The stated cost should add that the body's descendants that aren't FINAL-out go too | Low |
| T8 | item 11 "Entry" | A holding candidate with an input that resolves nowhere (a missing parent) has no stated outcome. It should go to item 5's waiting path | Low |

## 1. Ancestry consistency

**Exact.** Ancestry(x) is {x} ∪ the union of Anc(p) over x's tracked parents. Each held parent's ancestry was tested when it entered. A mempool parent's ancestry lies in the mempool part, which is conflict-free. The ancestry is fixed once a body enters: ancestors leave only with their descendants (eviction, a drop) or at the tip, when the sets are dropped. So a conflict in Ancestry(x) is one of three kinds:

1. **x against an ancestor.** That ancestor is another spender of one of x's inputs. The per-input lookup finds it, at most 3 spenders, each tested for membership in the parents' sets.
2. **Within one parent's ancestry.** Excluded inductively.
3. **Across two parents' ancestries.** Found by the merge, which checks each member of the smaller set against the map and the larger set.

That covers self-displacement (the displaced body is in the ancestry and shares an outpoint with x or with a held member) and a coin spent twice within the ancestry. Stale members can't produce a false refuse, since the other spenders come from the live map. **An honest body is never refused,** with one exception: T4's variants.

**One parent: O(inputs × log n), whatever the depth.** That's right. The parent's set plus x is one persistent insert, and each input is at most 3 membership tests. It holds once the parent's set exists.

**Several parents: the stated bound is low (T2).**

- Checking a member of the smaller set means looking up each of *its* inputs' other spenders. So the cost is the sum of those members' input counts × 3 × log n, not "the smaller sets' sizes times log n".
- **"A mempool ancestry is visited at most once in a tip, about n log n over the tip in all" holds for chains and trees, not for DAGs.** Take a floor-fee mempool sequence where each tx_i spends outputs of tx_{i-1} and tx_{i-2}. Anc(tx_{i-2}) is a subset of Anc(tx_{i-1}), but a merge built from two persistent sets has no structural reason to see that, so building Anc(tx_i) visits about i - 2 members. Building the sets lazily for one held child of tx_n then costs about n²/2 visits, under the pool's lock, in one call. That's about 50 million for n = 10,000. Which body pays for building those mempool sets isn't stated.
- **Charged before or under the lock?** Item 11 says the charge "includes the members it merges", and that budgets are "charged before script checks". It doesn't say the merge is sized and charged *before* it runs. Persistent sets can carry sizes, so that's possible, and the text should require it.
- **The cap (R2) now covers merges.** A charge is capped at the bucket's size: 1,000 for a donor and 8,000 node-wide in the daemon. So a body joining two branches of 100,000 members does about 100,000 checks for one bucket. The stated "up to about 2.4 times" undercharge is true only for inputs. With merges it's up to n/1,000.
- **Memory.** A merge allocates about (smaller size) × log n new tree nodes. Ancestry sets aren't said to be charged to the memory budget.

**Suggested repair.** Only held members and x can create a conflict, because the mempool part is conflict-free. So only their inputs need looking up, and a mempool member is only ever a membership target. A merge can test whether one parent's set already contains the other parent (O(log n)) and skip the union, which removes the ladder case. Bound or charge the rest before running it. Count set nodes in memory.

## 2. One pool, shared memory, fee-rate eviction

**Can an attacker evict honest mempool bodies cheaply? Yes (T1).**

1. The attacker spends its own outpoint o twice: C1 to the mempool side, C1' fetched and held at a target.
2. Under C1' it publishes a held cone: children spending C1' outputs, then their children, with no depth limit. Every member spends a fresh outpoint (a held output), so the one-shot count doesn't bound the cone. The cone is limited only by the per-donor share (1/8 of the pool's memory per first donor, so 8 donors fill it) and the script budget.
3. Every member bids a high fee rate, which also lowers its script charge (by up to 8 times). §13: "a held loser never pays a fee ... its held side can bid any rate".
4. "When the pool is full, a new body evicts ... the lowest fee rate among bodies that aren't frozen and are below its own, each counted with its descendants, held or in the mempool part". So each member evicts honest mempool bodies, and their descendants. The test map confirms this is intended: "a held body with a higher fee rate evicts a mempool body".
5. C1 wins. The cone drops, unpaid. The attacker paid only C1's fee, and it can reuse its outputs next tip if unmined.

**Before v5.17, held bodies displaced only other held bodies inside `H`.** Now the honest mempool is the victim: lost relay, lost miner fees, and refetches. The §13 paragraphs "Filling `H` is also cheap" and "Spam through holding is bounded" still describe a separate `H`, `H/2` outpoints, the 32 MiB limit and a scale of "outpoints the attacker controls". None of that holds under the map.

**Options, not decided here:**

- A held body evicts only held bodies, and the mempool part gives way only to bodies admitted to it. That needs a reserved share for holding, which also answers T3.
- Or a held body's fee rate counts only once it's in the mempool part.

**Does relay or mining ever see a held body?** No, by the text. The mempool part is what relay and mining read. Item 9 mines a held body only when frozen, from its retained handle. Item 13 excludes held bodies. A held winner enters the mempool part only through item 12's "After". Nothing in the mempool part can descend from a held body, because the entry rule needs every tracked parent in the mempool part. That holds.

**Does the tail outcome close S1? As a definition, yes.** A full pool refuses `hold_limit` for a direct conflict and `hold_budget` `node` for a body that shares none, and room is a body leaving or becoming evictable. As a liveness fix, only with the proposal, as §13 says. Plus T3.

## 3. Applying a freeze through child links (T6)

**The loser set is correct.** For each input of a frozen member, every other spender in the map loses, and so do all its descendants through child links, held or in the mempool part. A body with a winner parent and a loser parent is a loser descendant and goes. Held winners move to the mempool part only once nothing there conflicts, which keeps the mempool part conflict-free.

**Bounded per step?** *Removal* is bounded at `loser_step_limit` per step, but *finding* the cone isn't. "Leaves first" needs the cone's leaves. If each step searches from the loser, that's O(cone) per step and O(cone²/64) in all. If it's computed once, that's O(cone), up to M, under one lock hold, which item 12 forbids for removal for the same reason. Between steps the locks are released, and ordinary admission can add a child to a loser that's still in the mempool part. Item 12's selection rule skips such a child for mining, but the drop must also pick it up.

Specify an incremental traversal: a stack kept across steps and revalidated against the tip and the incarnation. A child admitted during the job is found as a new leaf of a cone member. Each step's work is bounded by a constant times `loser_step_limit`.

**Variants.** "For a variant, children valid under the winner may stay" conflicts with "every other spender loses, with its descendants through child links" if links are by TxId (T4).

## 4. The proposal: a FINAL-out mempool body becomes evictable (T7)

**Needed:** yes. Without it, a losing side that fills the pool (T3 makes this free under congestion) gets room only from a block, eviction by higher bids, or expiry.

**Safe:** yes, as far as I can see.

- FINAL-out is terminal at this node.
- The body is effectively OUT in `W` already, and mining it before a freeze was allowed only because item 12 doesn't change the mempool.
- §8.7 already returns `HeldEvictable` for it, so there's no core change.
- If FINAL-out was wrong at this node, the node has a FINAL conflict with the network, which is a §8.8 safety failure whatever the mempool holds. "Fetched again" understates that, but it isn't a new risk.

**Cost:** two additions for the stated cost.

- Eviction is "counted with its descendants", so the body's mempool descendants go too, including ones that aren't FINAL-out themselves. They'd be dropped at the freeze anyway, as loser descendants, but now go earlier, and come back only by refetch or relay.
- `HeldEvictable` bodies are evicted first, whatever their fee rate, so a high-fee FINAL-out body leaves before low-fee honest ones. That's intended, and it should say so.

## 5. The one-shot limit stays

**The justification is right.** Memory eviction bounds what's resident, not how many distinct bodies pass through one outpoint in a tip. Each new variant becomes a member of that outpoint's conflict set at the core (§8.5), with votes and disclosures. So without the count, one output could stream variants, each evicted and replaced. Keeping the count in the map's entries, persisting after the last spender leaves and charged to memory, is consistent. It doesn't bound held cones, since their members spend fresh outpoints (T1).

## 6. Safety for §7.3 and §8.5, and "no core or wire change"

- **The outcomes keep their kinds and the Order rule:**
  - `hold_limit` with a nonempty list only for a direct conflict at a full pool, or for the one-shot count;
  - `hold_budget` `node` for a full pool when the body shares no outpoint;
  - `context` for an ancestry conflict, charged, lasting;
  - `resource` for inputs over the bound.
- **The core is unchanged.** It sees the same `TxAdmitted` and `TxRemoved` for the same tracked bodies, and evictions are journaled.
- **The wire is unchanged.** Body requests are the host's wire.
- **No core or header declaration changes.** That's confirmed by the diff.
- **But §8.5's denial path is now reachable without an attacker's fill (T3).** A direct conflict at a full pool draws `hold_limit`, and the outpoint has one tracked spender, so the core sets a denial bit. Before, `H` was host memory separate from the mempool's budget, so a full mempool didn't by itself deny holding. The rules are unchanged; when they fire isn't.

## 7. §13: complete, and is there a new stall without an attacker? (T3)

**The text's own forms are complete for what they cover:** the full pool with and without the proposal, chains past the per-donor shares with fewer than 8 donors, and two-branch merges.

**What's missing is congestion.**

- Holding now competes with the mempool on fee rate, and validation applies "the current mempool minimum fee".
- At a node whose mempool is full of honest floor-fee bodies, the winner of a double spend at the floor can't evict, because only bodies strictly below its own rate go. A conflicting winner draws `hold_limit` and a denial bit. A non-conflicting child of the held winner draws `hold_budget` `node`.
- If the node's minimum fee has risen above the winner's rate, the winner is refused `policy`: lasting, with the donor charged.
- Either way, the losing node's root lacks the winner's side, which is §13's cycle.
- So the double spend is the only adversarial act. **The fill comes from honest load,** and §13's cost, "the pool's memory budget in bytes at a fee rate above the winner's", is an upper bound that congestion lowers to about zero.

State it, or reserve a minimum share of memory for held bodies that the mempool part can't take, which also answers T1.

## T4. TxId variants

The map indexes spent outpoints, and children name parents by TxId. Two tracked variants (same TxId, different hash) spend the same outpoints and have the same outputs. A child spending T:0 then has two candidate parents. If the parent links take both, the child's ancestry contains both variants. They share every input, so the child is refused `context`, lasting and charged, although it's valid under either. If the links take one, the text must say which, and item 12's "children valid under the winner may stay" must follow those links. The v5.16 daemon handled this with `FindByTxId` and a variant entry in its conflicts. The map's text doesn't mention variants.

## T5. Untracked mempool entries

Item 4 keeps "an admission beyond M ... is not tracked". Item 11's map indexes "every tracked body", and validation resolves inputs only to "a chain coin or a tracked parent's output". If an untracked mempool entry isn't in the map:

- a body conflicting only with it looks conflict-free and becomes an ordinary admission, so the mempool part is no longer conflict-free;
- a body spending its output can't be validated.

Say the map covers every mempool entry, whatever the core tracks, and use "tracked" only for the core.

## T8. A missing parent

"Each input must resolve to a chain coin or a tracked parent's output". For a holding candidate (it has a conflict) with one input from a parent that hasn't arrived, the outcome isn't given. It should be item 5's waiting path, `hold_budget` at the deadline, and not a lasting refusal.

## S1 to S5

| v5.16 | Status |
|---|---|
| S1 | **Resolved** by the decision: no depth limit, so the variant chain is held whole, and the tail outcome is defined. The full-pool form remains and is stated (T3 adds congestion) |
| S2 | **Resolved:** no descendant set |
| S3 | **Resolved for chains.** T2 for DAGs and merges |
| S4 | **Resolved:** one decision under the lock, no race and no retry |
| S5 | **Stated,** but the 2.4 times is only for inputs. With merges it's up to n/1,000 (T2) |

## 8. Daemon change list against the text

Every row matches the text: the pool, the map, entry, validation, ancestry, depth, memory, per donor, script budget, one-shot, freeze, events, Avalanche and the proposal. It's missing what T1 to T6 add:

- a decision on held-versus-mempool eviction, or a reserved share;
- the merge charge taken before the merge runs, the subset shortcut, and set memory;
- variant parent links;
- map coverage of untracked entries;
- an incremental drop traversal.

**The test map** matches the text. Two rows show the concerns directly:

- "a held body with a higher fee rate evicts a mempool body" is T1's behaviour, written as a requirement;
- "Daemon, cost" tests only the one-parent case.

To add:

- the ladder DAG;
- a child of a variant pair;
- the losing side under honest congestion;
- a child added to a loser mid-drop.

## What was run, and what wasn't

**Run:** the span and archive hashes, the word diff, and the header diff.

**Read:**

- the new §1.5 items 4, 5 and 9 to 13, §§7.3, 8.5 and 8.7, §12's table, and §13's denial and spam paragraphs;
- CONTRACT.md, DECISIONS.md and V2-TEST-RETIREMENT.md at `fb55885b7f`.

**By hand:** the exactness argument, the ladder cost, the eviction sequence, the congestion case and the traversal bound.

**Not run:** nothing of the map is built. No cost was measured, and the ladder figure (about n²/2) is arithmetic, not a measurement.

# Delta review of contract v5.18

Parent `c995485352` (its parent is v5.17 at `d653997ef7`), daemon `08b17f5b30` (its parent is `fb55885b7f`), span `0c17805893f2fa5897ca5a72df10462aef2aeee693581087325405c9172e9ddf`. The owner's decisions (FINAL-out eviction with all descendants, and item 15) are reviewed for whether they are specified correctly and safely, not for whether to adopt them.

## Verification

- **Span hash:** matches the pin.
- **v5.17 archive:** `archive/snowstorm-core-v5.17-span.md` at `c995485352` hashes to `a3353292...` and is byte-exact against the v5.17 span.
- **Headers:** comment-only. In `events.h`, `HoldScope` says "full holding room for a body sharing no outpoint in the pool". In `evidence.h`, the version comment changed.
- **Word diff:** item 11 is rewritten; item 12 gets variants, finding the cone in steps, and the minimum fee in "After"; item 15 is new; and the §7.3 scope sentence, §12's table row and §13's attack, fill and spam paragraphs change. No threshold or wire change.

## Verdict

**No blockers. T1, T3, T5, T6 and T8 are resolved as specified.** Holding's reserved room and its static fee floor do what they claim: a held body never evicts a mempool body, and congestion can't refuse a winner. Item 15 is safe.

**Two things matter.**

1. **The new lookup rule breaks the ancestry test's exactness (U1).** "Only [held members' and the body's] inputs are looked up" misses a held member of the base set that conflicts with a mempool member added by the walk or by a merge. An attacker can get a body held that is invalid in every state, for one double spend. The core's dependency closure (§8.5) keeps it out of `W`, so it can't freeze. But the claim "no body accepted whose branch double-spends" fails, and the body wastes room and fetches. The fix fits inside the stated bound.
2. **The decided FINAL-out eviction no longer does what its rationale says (U2).** Holding's room is now reserved, so evicting a FINAL-out *mempool* body frees mempool-part room, which held bodies can't use. §13's "a chain longer than holding's room ... waits for a held body to leave, which FINAL-out eviction can provide by votes" is wrong at the losing node: its held bodies are the winner's chain, which never goes FINAL-out. The S1 cycle remains at about M/8 bodies. A one-line fix restores the intent: let a held body evict mempool bodies named by `HeldEvictable`, and only those.

| # | Where | Finding | Severity |
|---|---|---|---|
| U1 | item 11 "Ancestry consistency", "Incremental structure" | Looking up only held members' and the body's inputs misses held-base against walk-added (or merge-added) mempool conflicts. A body invalid in every state is held | Medium |
| U2 | item 11 "FINAL-out ... evicted first", "Holding's room"; §13 | Mempool-part evictions don't give room to held bodies. A winner chain longer than holding's room (about 8,192 at M = 65,536) still stalls the losing side until the block, and §13 says FINAL-out eviction relieves it | Medium |
| U3 | item 11 "Entry", "Charging" | Steps release the locks, so "decided once under the pool's lock, so no race" no longer holds. Revalidation covers only the tip, not an ancestor evicted, expired or dropped, a held parent evicted, or the conflict leaving. The outcome when a bucket runs dry mid-walk, and how long progress is kept, aren't stated | Low-Medium |
| U4 | item 11 "Incremental structure"; §13 | The mempool walk isn't shared between held siblings. An honest held winner with a deep mempool ancestry pays a full walk at a donor's 1,000 a second, from seconds to about a minute per body. That's a delay with no attacker, not stated | Low-Medium |
| U5 | item 11 "Variants"; item 12 | Relinking a loser variant's children to the winner doesn't update their persistent ancestry sets, or their held descendants'. Stale sets hold the loser and lack the winner, so later lookups miss | Low-Medium |
| U6 | §13 | "A braid ... charged, so they delay that donor's bodies": steps are charged to the node-wide bucket too, so a braid by 8 first donors delays every held admission | Low |
| U7 | items 9, 12 and 15 | A frozen winner left held is mined only by a miner using the overlay. Item 15 cites item 9's template-time fallback for a parking event after mining | Low |
| U8 | item 11, item 12 | The reserved eighth isn't usable by the mempool part even with no conflicts, which also pushes more entries untracked at M. Popping a body with fan-out F pushes F children in one step | Low |

## 1. T1 and T3: holding's room, the static floor, the frozen winner

- **Held bodies never evict mempool bodies:** yes, by the text. "A held body never evicts a mempool body"; held bodies evict only held ones, `HeldEvictable` first, then lower fee rates among unfrozen held bodies. The mempool part can't use the room. §13's fill and spam paragraphs now say "never mempool bodies" and "a held cone, whose members spend fresh outputs". They match.
- **Can congestion still keep a winner out?** Not by itself. The room is reserved, and holding's fee floor is the static minimum relay fee. What's left is filling the room (§13 prices that) and U2's long winner chain. That chain needs only floor fees, paid if mined, so it's an attacker's act, not congestion's.
- **A frozen winner refused on the mempool minimum fee:** it stays held, is counted, and per item 9 is "mined from its retained handle". **Only by a miner that mines the overlay (U7).** Ordinary selection reads the mempool part and skips anything spending a frozen member's input, and a held body isn't relayed. So a miner that falls back to ordinary selection, or a node that never froze, won't include it until another node's mempool has it. That's safe, since a block always decides. The text should say "may be mined", not imply it will be.

## 2. T2 and the author's deviation: an uncapped, charged walk

**What changed.** Mempool bodies keep no sets. A held body's set is built from its held parents' sets, with merges skipped when parents nest. Its mempool ancestry is found by a visited-set walk that stops at members already in the set, has no cap and never refuses. All of it is in charged steps.

**U1: exactness lost.** The text says: "Since the mempool part is conflict-free, a conflict needs a held member or the body itself, so only their inputs are looked up, and a mempool member is only ever a membership target." That's true of *which pairs* can conflict, but finding a held–mempool pair by looking up only the held member's inputs works only if the held member's lookup runs *after* the mempool member joins the set. Here's the sequence:

1. The attacker owns outpoint o. c spends o and is in the mempool part. h spends o, is fetched and held (it conflicts with c).
2. x spends `h:0` and `c:0`. Its one held parent is h, so x's set is Anc(h) plus x, with no merge. The walk from x's mempool parent c adds c.
3. The lookups are x's inputs `h:0` and `c:0`, which have no other spenders. h's inputs aren't looked up again: "each held member merged in" covers merges, and h is the base, already checked against Anc(h), which doesn't contain c.
4. The conflict between h and c on o is missed. x validates, since each input resolves to an ancestor's output, and x is held. x is invalid in every state.

A merge has the same gap: a held member of the larger set conflicting with a mempool member of the smaller set is found only by looking up the *mempool* member's inputs, which the rule forbids. **Consequence:** §8.5's dependency closure (`O_{k-1} ∪ W` is dependency-closed) keeps x OUT, because h and c can't both be in `W`, so x can't freeze. But it occupies holding's room, it's disclosed, and other conforming nodes fetch and hold it too. The cost is one double spend.

**Fix, within the stated bound:** look up the inputs of every member *newly added* to a set, meaning walk-added mempool members and every member of the smaller set in a merge, and test their other spenders for membership. The walk and merge already visit those members, so the cost is the visits times their inputs, which the step charges can include. The rule "a mempool member is only ever a membership target" should go.

**Bounded and safe?**

- **Per body, linear in the mempool:** yes. A held body whose parents are in the mempool part walks all of their new ancestry, up to the whole mempool part. **It isn't shared (U4).** Mempool bodies keep no sets, so each held sibling of the same mempool parent walks it again.
- **Cheap for an attacker?** One chain of length L in honest mempools (floor fees, paid if mined, reusable all tip), plus two held bodies per owned outpoint (the one-shot count), lets each held body spend L tokens. That's the same route as §13's "the budget route": it drains the node-wide bucket, which 8 first donors can do. It isn't cheaper in tokens than that route, because the walk is charged. It just takes fewer messages.
- **Honest cost (U4):** a winner whose mempool ancestry is 10,000 bodies pays 10,000 tokens at a donor's 1,000 a second, about 10 s. The whole mempool at M = 65,536 is about a minute. Each held sibling pays it again. That's a delay with no attacker that §13 doesn't state. **Suggestion:** cache, for each mempool parent of a held body, the set its walk built (a linear walk, not built from parents' sets, so no braid quadratic). Keep it while that body lives, reuse it for siblings, and count it against holding's room.

**Step charging is coherent if steps are fixed-size chunks** charged before they run. A merge is sized from set counts, and a walk chunk is fixed because its total isn't known ahead. "No step larger than a bucket" and "none capped" hold together then.

**What's missing (U3):**

- When the bucket can't pay, does the body wait with its progress kept, or draw `hold_budget`? If progress is discarded, a body whose walk exceeds what one donor's bucket refills between refetches never completes.
- How long progress is kept, and how this squares with exactly one `BodyOutcome` per token (§1.5 item 2).

**Releasing locks between steps (U3).** "Revalidated against the tip" catches blocks. It doesn't catch the following, between steps:

- a walked mempool ancestor evicted by the mempool part's trim, or expired;
- an ancestor dropped by a freeze, which changes no tip;
- a held parent evicted from holding's room;
- x's conflict leaving the mempool part, so x is now an ordinary admission;
- a parent that was missing arriving.

The commit must recheck, under one lock hold:

- every parent's presence and incarnation;
- x's own lookups;
- whether x is still a holding candidate;
- and either rerun the lookups for members whose incarnation changed or restart.

The Entry sentence "decided once, under the pool's lock, so no race ... exists" is no longer true and should say so.

**The stated bound.** "O(inputs × log n) with one held parent or none, plus new mempool ancestors, plus for a merge the smaller sets' members and their held members' inputs, times log n" holds as a cost of what the text specifies. With U1's fix, "their held members' inputs" becomes all newly added members' inputs. The held-braid quadratic, "up to the square of holding's room over its life", is honest. At M = 65,536, holding's room is 8,192 bodies, so a braid could ask for about 67 million member visits. At the node rate of 8,000 a second that's about 8,400 s, more than a tip, so a braid can't finish. It just keeps the node bucket busy (U6).

## 3. T4, T5, T6 and T8

- **T4, variant linking (resolved, with U5).** The rule is: the variant already in the ancestry, else the mempool part's, else the earliest held. It's deterministic, and a child never links both. A child whose two other inputs bring *different* variants into its ancestry would hold both, but by this rule both of those parents linked the same variant when they entered. They differ only if the mempool part's variant changed in between, and that only happens through a drop, which relinks. **Relinking (U5)** changes the child's link, but its persistent set, and those of its held descendants built from it, still contain the loser variant and not the winner. A later descendant w that double-spends one of the variants' shared inputs looks up the other spender (the winner), tests membership in a set that holds the loser instead, and misses. Variants share their inputs and so their parents, so the fix is to replace the loser with the winner in the affected sets as part of the relink, charged as a merge.
- **T5 (resolved).** The map covers every mempool entry, tracked or not, and "tracked" is the core's word. The test map has the case.
- **T6 (resolved, with U8).** The stack is kept across steps and revalidated per step against the tip and each incarnation. Children are read when a body is popped, so a child admitted mid-drop is found. For leaves first, a body is pushed back until its children are gone, which is post-order. "At most a constant times `loser_step_limit` visits per step" needs children pushed incrementally, keeping a child index per stacked body, since a body with fan-out F would otherwise push F in one step.
- **T8 (resolved).** An input that resolves nowhere sends the body to item 5's waiting path, which is consistent with item 5's `hold_budget` at the deadline.

## 4. The decided FINAL-out eviction (U2)

Is it specified safely? Yes. It's evicted first, whatever its fee rate, with all descendants. "If FINAL-out was wrong at this node, the node already has a FINAL conflict with the network (§8.8)" is the right statement of the risk. It makes no core change.

Is it specified *correctly*? No, against its own rationale. "So a losing side frees room by votes, without a freeze" assumed v5.17's shared pool. Under v5.18:

- **Mempool-part room isn't holding's room.** At the losing node, its own (losing) side sits in the mempool part. Evicting it when it goes FINAL-out frees mempool-part memory, which held bodies "can't use".
- **The long-chain form.** The winner's chain, held at the losing node, fills holding's room once it exceeds M/8 bodies, which is 8,192 at M = 65,536, at floor fees paid only if mined. Its tail draws `hold_budget` `node`, and room again needs a held body to leave or become evictable. The held bodies are the winner's chain, which goes FINAL-in, never FINAL-out, so nothing frees before a freeze. The freeze needs the tail, so that's §13's cycle at holding-room scale. §13 says this form "waits for a held body to leave, which FINAL-out eviction can provide by votes". That's wrong at the losing node.
- **Fix, keeping T1:** let a new held body evict mempool bodies named by `HeldEvictable`, and only those, taking their memory into holding's room. A FINAL-out body has been voted out, so this isn't the unpaid eviction of an honest undecided body that T1 was about. It restores the decided rule's purpose. Otherwise, state the long-chain form in §13 with its cost and remove the claim.

## 5. Item 15: Avalanche

- **"Finalized conflict unreachable":** right, given that pre-consensus is off whenever Snowstorm is on. That's a configuration rule, so the daemon must enforce it at startup, refusing or forcing `-avalanchepreconsensus` off with `-snowstorm=1`, not leave it to operators. CONTRACT.md says "turn pre-consensus off when `-snowstorm=1`", and the test map checks it. Good.
- **Post-consensus parking of a frozen-overlay block:** safe. Parking doesn't change the tip, so the freeze, the retained handles and the drop all stand. If another block at that height is preferred and becomes the tip, it's an ordinary tip change: §11.3 resets, and "a block containing either side clears the other". A freeze already applied to the mempool (losers dropped) is consistent with either outcome: if the preferred block holds the loser, ordinary conflict removal takes out the winner, which is still held or in the mempool part. Nothing in the core depends on the block being accepted. **Wording (U7):** "the host falls back as item 9 says" cites item 9's template-time fallback, which is about a member unusable when building, not about a mined block that peers park. Say instead that a parked block leaves the tip and the freeze unchanged until a tip change.
- **Staking rewards:** the host builds the coinbase, so an overlay block can pay them like any other. Nothing in the text conflicts.

## 6. Test map and daemon change list

**The daemon list matches the text,** every row: the pool and map, variants, entry, validation, ancestry, charging, holding's room, FINAL-out, per donor, budget, one-shot, freeze, after a freeze, Avalanche and events. It lacks what U1, U3 and U5 add:

- lookups for newly added members;
- a commit step that rechecks under one lock, and what happens when a bucket runs dry;
- relinking the ancestry sets.

**The test map matches the text.** To add:

- the U1 shape: a held h and a mempool c on one outpoint, and x spending both, refused `context`;
- the same across a merge;
- a mempool ancestor evicted mid-walk;
- after a relink, a descendant double-spending the variants' input, refused;
- a winner chain longer than holding's room, expected to stall until U2 is fixed;
- a held sibling's walk cost.

## What was run, and what wasn't

**Run:** the span and archive hashes, the word diff, and the header diff.

**Read:**

- item 11 in full, item 12, items 9, 13 and 15, §8.5's dependency closure, and §13's attack, fill and spam paragraphs;
- CONTRACT.md, DECISIONS.md and V2-TEST-RETIREMENT.md at `08b17f5b30`;
- `types.h` `AdmittedEntry`, which carries no parents, so the core's closure is by TxId from the body.

**By hand:** U1's sequence, U2's long chain, the walk costs, U5's stale set and the parking analysis.

**Not run:** nothing of this is built, and no cost is measured.

# Delta review of contract v5.19

Parent `a83bb06aff` (its parent is v5.18 at `c995485352`), daemon `b7669100f2` (its parent is `08b17f5b30`), span `870ad30ec24ce0762666706d684366c848ef43d7b01137e57e5bb7e042e7a910`.

## Verification

- **Span hash:** matches the pin.
- **v5.18 archive:** `archive/snowstorm-core-v5.18-span.md` at `a83bb06aff` hashes to `0c178058...` and is byte-exact against the v5.18 span.
- **Headers:** the only header change is the version comment in `evidence.h`, as the author says. `events.h` is unchanged.
- **Word diff:** items 9, 11 (header tag, entry, lookups, walk sets, steps and commit, holding's room, borrowing, budget), 12 (relink, child index, "may be mined"), 15 (parking), and §13's attack paragraph. No threshold or wire change.

## Verdict

**No blockers. U1, U4, U5, U6, U7 and U8 are resolved. U2 is resolved as far as the text claims, and its residual is stated.** Borrowing keeps T1's guarantee as argued. **One interaction needs a sentence (V1):** room taken from a `HeldEvictable` mempool body is said to "join holding's room", while borrowing says the mempool part "keeps at least 7/8". Both can't hold unless the transfer is stated. Read as a loan, congestion reclaims it and undoes U2's relief. Read as a transfer, the 7/8 sentence needs an exception.

| # | Where | Finding | Severity |
|---|---|---|---|
| V1 | item 11 "Holding's room", "Borrowing" | A FINAL-out mempool body's memory "joins holding's room", but "the mempool part keeps at least 7/8". If it's a loan, a congested mempool part reclaims it by evicting the floor-fee winner chain first, and U2's relief is gone. If it's a transfer, the 7/8 needs "less the room of FINAL-out bodies taken" | Low-Medium |
| V2 | item 11 "Lookups", the contested alternative | "Test each contested mempool body for membership in that set" must go on to test that body's *held* rivals for membership in the complete set. As worded it can be read as refusing on a contested member alone, which refuses honest descendants of a losing side | Low-Medium |
| V3 | item 11 "Steps, progress and commit" | The commit's recheck list leaves out: the tip context, a new conflict with a retained frozen batch (`frozen_conflict`), and the `hold_limit` limits (holding's room, the per-donor share, the one-shot count). "Kept until ... the body leaves this node" can be read as dropping progress at the deadline's `hold_budget`, against "a refetch resumes" | Low-Medium |
| V4 | item 11 "walk set"; item 12 relink | A relink must also update the walk sets of mempool bodies that are relinked children (a mempool child of a mempool variant that loses), and their mempool descendants' walk sets. Between drop steps, sets mid-relink are visible to commits | Low |
| V5 | item 11 "walk set", "progress" | What happens when a walk set or kept progress doesn't fit holding's room (refuse, wait or evict) isn't stated, nor whether progress is evictable | Low |
| V6 | §13 | "A held body never evicts an undecided mempool body": under borrowing, holding reclaims its eighth by evicting undecided mempool *borrowers*. That's correct and bounded, but the sentence is too absolute | Low |

## U1 to U8

| v5.18 | Status |
|---|---|
| U1 (exactness) | **Resolved.** Look up the inputs of the body and of every newly added member once the set is complete, and test each other spender against the complete set. The argument holds: a conflicting pair is either inside one parent's set, checked when it entered (inductively, under this rule), or within a mempool-only walk set, which is conflict-free, or has a new member whose lookup finds the other. The test map has the walk and merge shapes. The contested alternative is exact only as V2 reads it |
| U2 (long chain) | **Resolved as claimed.** A held body may take the room of `HeldEvictable` bodies in either part, so the losing side's C1' and its cone give their room as they go FINAL-out (their descendants go with them). Borrowing adds free mempool room. **Residual, stated:** at a congested node with a small losing side, a winner chain longer than holding's room, about 8,192 floor-fee bodies paid when mined, still waits for a block. See V1 |
| U3 (commit) | **Mostly resolved.** One commit under one lock hold; a dry bucket waits on item 5's path with progress kept; the deadline answers `hold_budget` with the bucket's scope; a refetch resumes. See V3 for what the recheck list lacks |
| U4 (sharing) | **Resolved.** One walk set per mempool parent, shared by held siblings and counted. **Invalidation is sound:** every way a mempool ancestor leaves takes its descendants, and so the parent, with it (eviction and expiry with descendants, a drop's cone), or changes the tip, which drops all sets. So a walk set is valid exactly while its parent lives, except for a relink (V4) |
| U5 (relink) | **Resolved for held sets.** Variants share inputs and so parents, so swapping loser for winner is the only change, O(log n) per affected set, in the drop's steps. Any member that conflicts with the winner also conflicted with the loser, so no new conflict appears. See V4 for mempool walk sets |
| U6 | **Resolved:** a braid drains the node-wide bucket, "every held admission at that node" |
| U7 | **Resolved:** "may be mined ... by a miner using the overlay" in items 9, 11 and 12. Item 15 now says a parked block leaves the tip, the freeze, the handles and the drop unchanged until an ordinary tip change |
| U8 | **Resolved:** a child index per stacked body, children pushed one at a time, leaves first. On the untracked count: borrowing lets the mempool part use idle holding room |

## U2's residual, and "needs a core FINAL-in report"

The arithmetic is right. Room at the losing node is holding's 1/8 (8,192 at M = 65,536), plus free mempool room (none when congested), plus the room of `HeldEvictable` bodies (the losing side, one body plus its cone). A floor-fee chain longer than that sum leaves its tail waiting for a block, which is the cycle.

**"Closing it would need the core to report FINAL-in" is one sufficient way, not the only one.** A held FINAL-in body's fee will be paid, so letting it evict undecided mempool bodies by fee rate wouldn't be T1's unpaid eviction. Only the core knows FINAL-in, so in that sense it's right. The alternatives that avoid a core change are policies the owner has rejected (a mempool descendant limit, depth or walk caps). The DECISIONS wording, "would close it", is accurate.

## V1. Taken room: a loan or a transfer?

"A held body evicts no mempool body except one named by `HeldEvictable`, whose memory then joins holding's room." Borrowing says: "the mempool part keeps at least 7/8 of the pool ... The part that owns the room reclaims it ... by evicting the other part's borrowing bodies, lowest fee rate first". Two readings, and the sequence under each:

1. **A loan.** At a congested losing node, held bodies take C1' and its cone's room for the winner's chain. Ordinary arrivals then need room. The mempool part reclaims "its" 7/8 by evicting held borrowers, lowest fee rate first. The floor-fee winner chain goes first. The tail is refused again, and U2's relief is undone at exactly the congested node it was meant for.
2. **A transfer.** The mempool part's guarantee is then 7/8 less the room of FINAL-out bodies taken, so "never has less than it would without borrowing" needs that exception, which is a fair cost, since those bodies were voted out.

Say which. The second matches U2's intent. Return the room at the drop or the tip.

## V2. The contested alternative

For members newly added from a mempool-only set, "the host may instead test each contested mempool body, one sharing an outpoint with a held body, found through the map, for membership in that set". Finding a contested m in the added set shows a conflict only if one of m's held rivals is also in the *complete* set. Here's an honest case it would get wrong:

1. At a losing node, C1' is in the mempool part and C1 is held, so C1' is contested.
2. x spends an output of a mempool descendant of C1' and conflicts elsewhere, so it's held. x's ancestry contains C1' but not C1. x is valid.

Refusing on "contested m ∈ set" would refuse x. The text's "A mempool member conflicting with a held member is contested by definition, so this is exact too" covers completeness (no miss), not soundness (no false refusal). Add: "and, for each found, test its held rivals in the map for membership in the complete set". The cost is still at most 3 per outpoint.

## V3. The commit's recheck list, and the dry-bucket wait

**The list** is: parents present with the same incarnation, held parents still held, changed members redone, the body's lookups and conflict still standing, no parent missing, and conversion to ordinary admission if the conflict left. Add:

- **The tip context.** v5.18's "revalidated against the tip" was removed, so the commit must check the tip, as the fetch token is tip-bound.
- **`frozen_conflict`.** A freeze between chunks can retain a batch that x now conflicts with.
- **The `hold_limit` and `hold_budget` limits:** holding's room (with evictions), the per-donor share, and the one-shot count, which another variant may have reached mid-walk. The Order rule puts them after validation, so they belong at the commit.
- **When it becomes an ordinary admission:** the mempool part's own minimum fee applies there, not holding's static floor, and its result is reported as for any ordinary admission.

**The dry-bucket wait and item 5.** It uses item 5's waiting path, so it takes a waiting place and counts toward the per-donor waiting share. The deadline's answer is `hold_budget` "with the bucket's scope", so its space event is the bucket's refill (item 11's "Room again" for a script bucket), not item 5's "parent becomes tracked". That's consistent if the refusal is attributed to the bucket, and the text does that. **Progress lifetime:** "kept until the tip or until the body leaves this node". After the deadline's answer, the body isn't tracked or waiting any more, so a reader can take that as "left". Say progress survives the deadline answer until the tip, or until the body is refused for a lasting reason, so that "a refetch resumes from the kept progress" holds.

## V4. Relinks and mempool walk sets

A loser variant V1 in the mempool part can have mempool children linked only by its TxId. Item 12 relinks them to V2 and they stay, and V2 moves to the mempool part. Their walk sets (if a held body used them), and those of their mempool descendants, still contain V1. The relink text covers "the ancestry sets of the relinked children and their held descendants". Add the walk sets of relinked mempool children and their mempool descendants, or drop those walk sets and let them rebuild. **Between drop steps** the locks are released, so a commit can see sets that are only partly relinked. Either finish a body's relink inside one step, or have commits recheck members with a relink pending. U5's "O(log n) per set" holds.

## V5. Room for walk sets and progress

Walk sets, set nodes and kept progress count against holding's room. With that room full of held bodies, the text doesn't say whether a new walk set or chunk evicts (whom?), waits, or is refused (`hold_budget` `node`?). And is kept progress evictable, and before or after held bodies? An attacker's charged chunks could otherwise sit in holding's room. The tokens bound the rate, but nothing bounds the residence until the tip.

## Borrowing and T1

Borrowing holds as argued, under the transfer reading of V1:

- A held body evicts a mempool body only from room the mempool part borrowed beyond its 7/8, or a `HeldEvictable` one.
- The mempool part's evictions of held bodies come only from holding's borrowed room.
- So neither part has less than without borrowing.

**Can a held body evict undecided mempool bodies? Yes, borrowers,** to reclaim holding's eighth. That's bounded to the eighth and correct, and §13's "never evicts an undecided mempool body" should say "except bodies borrowing holding's room" (V6). **Thrash:** at a congested node with an attacker filling holding, each held arrival evicts mempool borrowers, which come back if the eighth frees. That's bounded by the same rates and not a new risk.

## The correction: holding's own room is Provisional

Applied consistently in the span:

- Item 11's tag reads "[Decided by the owner: the map and FINAL-out eviction. Provisional: holding's own room and borrowing, every value, and the cost rules marked so.]"
- The paragraph is tagged "[Provisional.]"
- §13 doesn't call it decided.

DECISIONS.md carries the correction. CONTRACT.md's rows don't mark decided against provisional. They didn't before either, and that's fine.

## Test map and daemon change list

**The daemon list** adds or replaces rows, and every row matches the text: lookups, walk sets, steps and progress, commit, holding's room, borrowing, relink, drop and Avalanche (now enforced at startup). It lacks what V1, V3, V4 and V5 add.

**The test map** matches. Two rows to check:

- **"Eviction mid-walk ... the commit finds it, redoes the affected work".** An evicted mempool ancestor takes its descendants, including x's parent, so the commit should find a missing parent and send x to the waiting path, not redo. Adjust the expected result.
- **"U2, long chain ... once the losing side's cone goes FINAL-out and its room is taken".** Add a congested variant in which ordinary arrivals follow (V1).

To add:

- V2's honest case (a held child of a losing side's descendant, accepted);
- a new frozen batch and a one-shot fill between chunks (V3);
- a relinked mempool child's walk set (V4).

## What was run, and what wasn't

**Run:** the span and archive hashes, the word diff, and the header diff.

**Read:** item 11 as changed, items 9, 12 and 15, §13's attack paragraph, and CONTRACT.md, DECISIONS.md and V2-TEST-RETIREMENT.md at `b7669100f2`.

**By hand:** U1's exactness argument, V1's two readings, V2's honest case, and U4's invalidation.

**Not run:** nothing is built.

# Delta review of contract v5.20

Parent `c9dead6d08` (its parent is v5.19 at `a83bb06aff`), daemon `62a22c4ce4` (its parent is `b7669100f2`), span `ce3894e016445141f0422dc0d98f16a15f227009d2e0b4c20cefa477f0478aee`. The daemon lane is implementing the conflict map now, so anything that would change the host's design, rather than a detail of it, is marked High.

## Verification

- **Span hash:** matches the pin.
- **v5.19 archive:** `archive/snowstorm-core-v5.19-span.md` at `c9dead6d08` hashes to `870ad30e...` and is byte-exact against the v5.19 span.
- **Headers:** the only header change is the version comment in `evidence.h`.
- **Word diff:** item 11 (lookups, the wait, progress lifetime, commit, conversion, "when they don't fit", transfer, borrowing's floor), item 12 (relink and pending sets), and §13's attack paragraph. No threshold or wire change.

## Verdict

**No blockers to the contract. V2, V3 and V6 are resolved. V1, V4 and V5 are resolved in their wording, but each leaves a gap, and two of those gaps (W1, W2) affect the host's design.**

- **W1 (High): the transfer happens only when a held body evicts the FINAL-out body, and nothing tells a waiting held body that it can.** A mempool body becoming `HeldEvictable` isn't a holding room event. Ordinary arrivals at a congested node may evict FINAL-out bodies first by the decided rule, and that room then stays with the mempool part. So the congested long-chain case isn't closed. **Design:** move the room at FINAL-out, and make that a room event.
- **W2 (High): the pending-set wait couples the admission commit to the drop worker.** If it's built as written, a commit waits for a drop step, which needs the same locks, for a job that may sit behind a large cone removal. A simpler design needs no wait: since a relink changes only loser to winner, membership tests can read a pending set with that substitution.
- **W3 (Medium): kept progress is evicted ahead of every held body, whatever the fee rate.** An attacker's floor-fee held cone then evicts an honest high-fee winner's progress again and again, and the winner is recharged each time.

| # | Where | Finding | Severity |
|---|---|---|---|
| W1 | item 11 "Holding's room", "Space events"; §13 | Room moves only when a held body is the evictor. A mempool `HeldEvictable` body isn't a room event for holding. Ordinary arrivals can evict it first and keep its room. The congested long-chain case stays open | High (design) |
| W2 | item 12 relink | A commit waiting for the drop's next step: either it waits under the lock (deadlock), or it needs a new suspend-and-resume path keyed to drop progress (delay behind the cone). Marking sets "pending" one by one leaves stale sets unmarked meanwhile | High (design) |
| W3 | item 11 "When they don't fit" | Progress is evicted "ahead of every held body", so any new held body, at any fee rate, evicts it. A stream of cheap held cone children keeps an honest winner's walk from ever finishing, recharged each time | Medium |
| W4 | item 11 transfer | "Returns when that conflict's freeze drops its losers": a drop job lost to a full queue is rebuilt only at the next `Frozen`, so the room returns at the tip. That's bounded and acceptable. It needs per-conflict accounting, so say so | Low |

## V1 to V6

| v5.19 | Status |
|---|---|
| V1 (loan or transfer) | **Resolved in wording:** a transfer, not reclaimed. The 7/8 floor is less the room moved, which returns at that conflict's drop or the tip, and bodies in it aren't borrowers. T1 holds: only voted-out bodies' room moves, and an undecided mempool body is evicted by a held body only when it's borrowing holding's eighth. **The congested case isn't closed (W1)** |
| V2 (contested test) | **Resolved:** test each found body's held rivals (at most 3 per outpoint) for membership in the complete set, and refuse only on a rival in it. It's sound and complete as argued, and the test map has the honest descendant |
| V3 (commit list) | **Resolved:** the token's tip, retained frozen batches, holding's room with evictions, the per-donor share, the one-shot count, a missing parent going to waiting, and conversion meeting the mempool part's minimum fee. Progress survives the deadline answer. **Dropping progress on a tip mismatch is right:** sets are dropped at the tip, so progress refers to state that no longer exists, and the token is stale. A tip changes only with a block or a reorg, so an attacker can't make this repeat cheaply |
| V4 (relink in walk sets) | **Resolved in scope,** since mempool walk sets are now covered. The pending mechanism is W2 |
| V5 (room for sets and progress) | **Resolved in what it says:** progress first, then as a held body does; sets in use go with their last user; otherwise wait and answer `hold_budget` `node` at the deadline. The ordering is W3 |
| V6 (§13) | **Resolved:** "except bodies borrowing holding's room, which is bounded to that eighth" |

## W1. When does room move to holding?

Here's what the text says:

- **Item 11:** "A held body evicts no mempool body except one named by `HeldEvictable` ... whose memory then **moves to holding**."
- **The decided rule:** "A mempool body named by `HeldEvictable` ... is evictable ahead of anything else", by any arrival.
- **Room again for holding:** "when a held body leaves or becomes evictable".

The sequence at a congested losing node:

1. The winner chain fills holding's eighth. Its tail is refused `hold_budget` `node` and waits for an event.
2. C1' and its cone go FINAL-out and are named `HeldEvictable`. That's a *mempool* body becoming evictable, which isn't one of holding's room events. No event, and the tail isn't refetched.
3. Ordinary arrivals need room. By the decided rule they evict C1' and its cone first. The evictor is the mempool part, so the room doesn't move, and it's used by the arrivals.
4. Nothing frees for the tail before the freeze, which needs the tail. The cycle remains, at the congested node it was meant to fix. The test map's congested row assumes the held chain takes the room first.

**Fix (design):** move a mempool body's room to holding when the core names it `HeldEvictable`, whoever later evicts the body. A mempool arrival may still evict it but doesn't get its room. Make "a mempool body named `HeldEvictable`" a room event for holding. The accounting is per conflict: room moved, returned at that conflict's drop or the tip (W4). This changes the room accounting the lane is building, so it's High.

## W2. The pending-set wait

"Between steps, a set that still holds the loser is marked pending until its swap. A commit that meets a pending set waits for the drop's next step to swap it, then redoes that set's members as changed members."

- **The commit runs under one hold of the lock.** The drop step needs the chain and mempool locks. A commit that waits *in place* deadlocks. So the body has to leave the commit and resume when the swap happens. That's a new suspend-and-resume edge keyed to drop progress, not to a bucket or a parent, and the text gives it no space event and no deadline interaction.
- **Starvation.** Swaps are "done in the drop's steps", which also remove the loser cone, leaves first, `loser_step_limit` at a time with a pause. If swaps are queued behind removal, a commit waits out up to about M/64 steps.
- **A lost or discarded job.** A job is discarded only on a tip change, which drops every set and so every pending mark, so that's safe. A job lost to a full queue is lost before it runs, so it has set no marks. **But the marks themselves are set incrementally:** a set the job hasn't yet reached is stale and *unmarked*, and a commit reading it decides on the loser.
- **Simpler and exact:** register the relink once, atomically, as a (loser key → winner key) entry when the job starts. Have every membership test and lookup read any set through that substitution. That's correct because variants share inputs and parents, so nothing else differs. Swaps then become a cleanup that can run in any step, and no commit waits. This removes a cross-thread wait from the lane's design, so it's High.

## W3. Progress eviction order

"Kept progress is evictable, ahead of every held body, the lowest fee rate's progress first." And: "A walk set, set nodes or a chunk's progress that would overfill holding's room first evicts kept progress". So any new held body evicts kept progress before any held body, whatever the two fee rates. Here's the sequence:

1. An honest winner w (high fee) has a deep mempool ancestry, so its walk needs several chunks across bucket refills. Its progress is kept in holding's room.
2. The attacker has one double spend held at the target and streams held cone children at the floor fee, spending fresh held outputs. The one-shot count doesn't apply, and only the per-donor share and the budget limit them.
3. Each child that would overfill holding's room evicts w's progress first. w is recharged on refetch, its walk is evicted again, and it never completes.

That's cheaper than filling holding's room, because the attacker never needs the room full of *its own bodies*, only full. "So an attacker's charged chunks ... never keep out a held body" is true. The converse, that held bodies keep out honest progress, isn't addressed.

**Fix (detail):** order progress with held bodies by its body's fee rate, so progress is evicted only by a body with a higher rate. Or protect each donor's oldest progress up to a share.

## Test map and daemon change table

**The daemon table matches the text,** row by row: transfer, contested lookup, commit rechecks, progress lifetime, relink and pending, and room for sets and progress.

**The test map matches,** including the corrected "eviction mid-walk" row, which now waits and doesn't recharge. Rows to change or add:

- **The congested long-chain row:** let ordinary arrivals evict the FINAL-out cone *before* any held body tries (W1). Under v5.20 that stalls.
- **A commit during a relink** should not wait, under W2's substitution, or should state its bound and its resume event.
- **W3's progress-eviction attack:** a floor-fee held stream against a high-fee winner's multi-chunk walk.

## What was run, and what wasn't

**Run:** the span and archive hashes, the word diff, and the header diff.

**Read:** item 11 and item 12 as changed, §13's attack paragraph, and CONTRACT.md, DECISIONS.md and V2-TEST-RETIREMENT.md at `62a22c4ce4`.

**By hand:** W1's sequence, the W2 lock analysis, and W3's eviction order.

**Not run:** nothing is built.

# Delta review of contract v5.21

Parent `372247310b` (its parent is v5.20 at `c9dead6d08`), daemon `dcf061f62d` (its parent is `62a22c4ce4`), span `a61b477ff54887047c13b6af4a3234d9d64aecb3324591a6202f79dc90cad9b3`. Anything that would change the host's design is marked High, since the daemon lane is building it.

## Verification

- **Span hash:** matches the pin.
- **v5.20 archive:** `archive/snowstorm-core-v5.20-span.md` at `372247310b` hashes to `ce3894e0...` and is byte-exact against the v5.20 span.
- **Headers:** the only header change is the version comment in `evidence.h`.
- **Word diff:** item 11 ("when they don't fit", room at naming, per-conflict record, space events), item 12 (substitution), and §13's attack paragraph. No threshold or wire change.

## Verdict

**No High findings. W1 and W2 are resolved in design, and W4 in substance. W3's worked attack is the wrong attacker.**

- **W1 (resolved).** Moving room at the naming, with mempool descendants, plus the naming as a room event, closes the congested long-chain case when the losing cone covers the chain's excess, as stated. T1 holds. Room moves only on a real FINAL-out, which only votes produce.
- **W2 (resolved).** The substitution entry is exact for this codebase. A V7 TxId commits to the header, every input's outpoint and core fields, and the outputs root. A legacy TxId is the whole serialization, so it has no variants. One reader isn't listed: **descendant traversal by eviction and expiry** (X2).
- **W3 (not resolved as claimed).** Fee-rate ordering stops a *floor-fee* stream, but a held loser's bid is never paid (§13), so the attacker bids above the winner and evicts its progress as before (X1). That's the stated fill of holding's room. The text should say so, not claim the attack fails.
- **W4 (resolved),** with two loose definitions (X3).

| # | Where | Finding | Severity |
|---|---|---|---|
| X1 | item 11 "When they don't fit", the cone attack | The worked attack uses floor-fee children. An attacker bids above the winner for free, since held losers never pay, and so evicts the winner's progress again and again. Fee order protects nothing against that, and "never evicts the winner's progress" is wrong | Medium |
| X2 | item 12 substitution | Eviction and expiry follow child links "with descendants". If a FINAL-out loser variant is evicted mid-relink (it's `HeldEvictable`, so evicted first), raw child links take the relinked children too. Child-link traversal has to read through the entry, or skip children relinked to the winner | Low-Medium |
| X3 | item 11 per-conflict record | "Keyed by its contested outpoints": a conflict can span several outpoints and grow, so how the record merges, and what part returns on a partial freeze, isn't stated. Keying by named body (return at that body's drop, or the tip) avoids defining a conflict. Also, "that conflict's next `Frozen`" differs from item 12's "the next `Frozen`" | Low |
| X4 | item 11 room at naming | Moving "its mempool descendants" visits the cone under the lock at naming, up to M bodies (an attacker's floor-fee cone). It needs the drop's step bound, or kept descendant sizes | Low-Medium |

## W1. Room at naming

**It closes the case.** Here's the sequence at a congested losing node:

1. The chain fills holding's room, and its tail is refused `hold_budget` `node`.
2. C1' and its cone go FINAL-out. The core names them. Their room, with their mempool descendants, moves to holding at once, and the naming sends `HoldSpaceAvailable`.
3. The tail is refetched. It evicts named bodies first ("`HeldEvictable` bodies, held or in the mempool part").
4. Arrivals that evict the cone free holding's room, not their own.

The node freezes before the block when the cone is at least the chain's excess, as §13 states. The test row matches.

**T1 holds.** Room moves only for bodies the core names `HeldEvictable`. §8.7 emits that only for an item reaching FINAL-out at this node, and FINAL-out needs votes. An attacker can make its *own* losing side FINAL-out by double-spending. That moves the room its unpaid mempool cone already occupied, so the mempool part loses nothing it had before the naming. Honest third-party children of that cone would be dropped at the freeze anyway.

**X4.** Summing the cone's room at the naming means visiting it, and the text doesn't bound that per step. Do it in the drop's step style, or keep descendant sizes per body.

## W2. The substitution entry

**Is it exact? Yes.** Checked against `src/primitives/transaction.cpp` and `src/lotus_v2/transaction.cpp` in the daemon worktree:

- **Version 7:** `ComputeTransactionIdentities` sets `txid = TransactionId(chain_id, header, inputs_root, outputs_root)` and `txhash = TransactionHash(chain_id, header, full_inputs_root, outputs_root)`. `inputs_root` is built from each input's *core* wire: `prev_txid`, `prev_index`, `sequence`, flags, path index and the witness core. So one TxId fixes every outpoint and the outputs root, hence every output. Variants differ only in the non-core witness parts behind `full_inputs_root`.
- **Legacy (versions 1 and 2):** TxId and TxHash are both the SHA256d of the serialization, so they have no variants.

The claim that variants "share one TxId, every input and every output, and so every parent and every outpoint in the map" holds, barring a hash collision.

**Atomic and removed correctly?**

- It's registered under the pool's lock when the relink starts.
- It's removed when the last swap is done or at the tip, which drops every set.
- A job lost to a full queue never registered an entry, and its loser is still present, so its sets are correct.
- Chains (V1→V3, V2→V3 under the one-shot count of 3) are separate entries to one winner, which is fine.

**Does any reader bypass it (X2)?** The list is "every membership test, lookup, walk and incarnation check". **Child-link traversals aren't on it:**

- **Eviction, "each with its descendants".** The loser is FINAL-out, so `HeldEvictable`, so holding room pressure evicts it *first*. That can happen between drop steps, before its children's links are swapped. Following raw child links, it evicts the relinked children, which item 12 says "stay".
- **Expiry**, the same way.
- **The drop's own cone search**, which must know which children are relinked. Item 12 says they stay, so the drop handles it.

Add "and every child-link traversal". This is a reader, not a redesign.

## W3. Fee-rate ordering of progress (X1)

The rule is: after `HeldEvictable`, a new held body or chunk evicts held bodies (not frozen) and progress whose body's fee rate is below its own, lowest first, with progress before an equal-rate held body. That protects the winner's progress only from bodies bidding no more than the winner. **But §13 says a held loser never pays a fee, so its held side can bid any rate.** Here's the sequence:

1. The honest winner w bids rate r and needs several chunks. Its progress is kept in holding's room.
2. The attacker holds one double spend and streams held cone children at rate R > r. They're never paid, and a higher rate also lowers their script charge.
3. Each child that needs room evicts w's progress. w is recharged on refetch and evicted again.

The text's worked attack ("floor-fee children ... never evicts the winner's progress") holds only for a floor-fee attacker. **With a high bid, this is the stated fill of holding's room**, which "evicts honest held bodies" too. So the honest statement is that progress is as exposed as a held body. A real protection needs an ordering the attacker can't forge cheaply, for example tokens already charged, which are real spent budget, or a per-donor protected share of progress. Correct the text either way. It's a detail, not a design change.

## W4. The per-conflict record (X3)

"For each conflict, keyed by its contested outpoints, the room moved to holding ... returned ... when that conflict's freeze drops its losers, or at the tip." Two loose points:

- **Which conflict.** A conflict can span outpoints (A–B on o1, B–C on o2) and grow after the record starts. How the record merges isn't stated, nor what returns when a freeze resolves o1 while o2 stays open.
- **The lost job.** "That conflict's next `Frozen`" doesn't match item 12, which rebuilds a lost job "from the retained batch at the next `Frozen`", meaning any later `Frozen`. Use item 12's wording.

**Simpler:** keep the moved room per named body, and return it when that body is dropped by a drop, or at the tip. Every named body is a loser that a drop will remove, so no conflict needs defining. Either is bounded by the tip, as stated.

## Test map and daemon table

**The daemon table** replaces five rows (room, room event, per-conflict accounting, relink, room for sets and progress), and each matches the text. "Remove the pending mark and its resume path" is the right instruction for a lane built from v5.20.

**The test map** matches. Rows to change or add:

- **"W3, progress eviction attack"** asserts the floor-fee case. Add a high-bid attacker, and expect the fill's behaviour, not "never evicted".
- **X2:** a FINAL-out loser variant evicted mid-relink keeps its relinked children.
- **X4:** a naming over a large mempool cone completes in bounded steps.

## What was run, and what wasn't

**Run:** the span and archive hashes, the word diff, and the header diff.

**Read:**

- `primitives/transaction.cpp` (`ComputeTxIdentities`, legacy and V7) and `lotus_v2/transaction.cpp` (`ComputeTransactionIdentities`, `InputWire`) in `/Users/shammah/repos/lotus-snowstorm-wt/daemon`;
- item 11 and item 12 as changed, and §13;
- CONTRACT.md and V2-TEST-RETIREMENT.md at `dcf061f62d`.

**By hand:** W1's sequence, the substitution's exactness, X1's high-bid attack, and X2's eviction path.

**Not run:** nothing is built.

# Delta review of contract v5.22

Parent `7ec7fc09b9` (its parent is v5.21 at `372247310b`), daemon `e2716b02ea` (its parent is `dcf061f62d`), span `fa7ce36c71423d27526bed9e1a3e2bb37a79268fe09ac4b28dc24796df01e185`.

## Verification

- **Span hash:** matches the pin.
- **v5.21 archive:** `archive/snowstorm-core-v5.21-span.md` at `7ec7fc09b9` hashes to `a61b477f...` and is byte-exact against the v5.21 span.
- **Headers:** the only header change is the version comment in `evidence.h`.
- **Word diff:** item 11 (progress by charged work, the stepwise descendant visit, the per-body record, the room event per step), item 12 (child-link traversals through the entry). No threshold or wire change.

## Verdict

**No blockers and no design changes. X2 is resolved. X1, X3 and X4 are resolved in structure, with one Medium gap in X1's rule.**

**Y1 (Medium):** the comparison uses an evictor's *cumulative* charged tokens. Once one attacker body has been charged more than an honest walk's progress, every later chunk of that body evicts such progress, for the cost of one chunk. So "each eviction costs the attacker more spent budget than the honest recharge" doesn't hold. The fix is a rule detail: spend the evictor's credit on each eviction.

**Is items 11 and 12 stable enough to implement against? Yes, for structure:** the map, the pool, holding's room and borrowing, transfer at naming, steps and commit, walk sets, substitution and the stepwise visit. Y1 and Y2 change only the eviction-priority arithmetic and the return timing, so those two code paths should wait for the fix. Nothing else found would change the host's design.

| # | Where | Finding | Severity |
|---|---|---|---|
| Y1 | item 11, progress eviction | Cumulative tokens: one heavily charged attacker body evicts progress on every chunk at chunk cost. Attrition holds only per evicting body, not per eviction | Medium |
| Y2 | item 11, per-body return | Room returns when a drop removes the named ID, which can come before the held winners move to the mempool part, so holding is over its room. A return must not evict held bodies. The mempool part should regain the room as holding's use falls | Low-Medium |
| Y3 | item 11, per-body return | "Every named body is a loser some drop will remove" is false for a FINAL-out body whose conflict never freezes at this node, and for a lone FINAL-out body. Their room returns only at the tip. That's bounded, but the claim should go | Low |
| Y4 | item 11, the descendant visit | The visit doesn't state revalidation (tip, incarnation) as the drop does. A descendant evicted by an arrival before it's visited gives its room to the mempool part. A body under two namings is recorded under the first, and returns at the first's drop | Low |
| Y5 | item 11, space events | Progress ending (completion, refusal or eviction) frees holding's room but isn't a room event, so a body waiting for room after losing to bigger progress waits for some held body to leave | Low |

## X1. Progress protected by charged tokens (Y1)

**Unforgeable:** yes, as a quantity. Tokens are budget taken from the donor's and node-wide buckets. They don't depend on identity or a bid, and fee-rate discounts apply only to input charges, not to walk or merge chunks.

**Attrition: per body, not per eviction.** The rule is that an evictor "may evict kept progress only when the tokens already charged for its own body, this chunk included, exceed that progress's". Here's the sequence:

1. The attacker builds a deep mempool chain under its own losing double spend (unpaid) and makes one held body A whose walk crosses it. A's progress builds up charged tokens T_A, more than any honest walk's T_w. That's paid once.
2. A's walk continues chunk by chunk. Each chunk that needs room has "tokens already charged ... this chunk included" of T_A + c, which is more than T_w, so it evicts honest progress, least charged first.
3. Each such eviction costs the attacker one chunk, c tokens, at most a bucket. Each costs the honest body T_w again.

So after one large payment, the attacker evicts at chunk cost, and A's walk can be as long as the attacker's chain. The text's statement that "each eviction costs the attacker more spent budget than the honest recharge it causes" holds only for a fresh evictor's first eviction.

**Fix (rule detail):** treat charged tokens as a credit that an eviction spends. An evictor may evict progress p only with unspent credit greater than p's tokens, and the eviction subtracts p's tokens from it. Alternatively, compare only the tokens charged since the evictor's last eviction. Then every eviction costs the attacker more new budget than the recharge it causes, and the stated attrition holds.

**Is the residual complete?** With the fix, yes: an attacker spending at its donors' share can keep evicting a walk that needs more than that between evictions. Draining the node-wide bucket delays every held admission (§13), and held bodies stay exposed to a high bid. Two additions:

- The node-wide bucket is shared, so the honest recharge also competes with the attacker's spending there.
- Y5's missing event.

**Can honest bodies block each other forever? No.** The progress with the most tokens is never evicted by a smaller honest one, so it completes as its buckets refill. A body that was evicted restarts from zero, can't evict the larger one, and continues after it. By induction every honest walk completes, given room, at some cost in repeated work. Y1's fix keeps this, since the largest walk's credit isn't spent by being evicted.

## X2. Child-link traversals through the entry

**Resolved.** Eviction, expiry and the drop's cone search read child links through the entry, so the loser has no children, and evicting it mid-relink takes it alone. That's correct for this codebase:

- Every child of a variant links by TxId.
- A child that also spends one of the winner's inputs conflicts with the winner directly, so it's a loser of that outpoint in its own right, not a descendant through the loser.
- The winner is frozen, so it's present or retained when the entry exists.

The entry is removed "when the last swap is done". Read "swap" as including the child links in the map, or the entry goes before the links match.

## X3. The per-body return (Y2, Y3)

**Keyed by (ID, hash), returned when a drop removes that ID as a loser, present or not, or at the tip.** That handles a conflict spanning several outpoints, and a body already evicted. Two issues:

- **Not every named body is dropped (Y3).**
  - A FINAL-out body whose conflict this node never freezes, because its own root can't qualify or both sides are OUT.
  - A body FINAL-out at this node that the network froze the other way. That's a §8.8 failure, and this node then refuses `frozen_conflict`.
  - A lone body that reaches FINAL-out with no rival.

  None of these is removed by a drop, so its room returns only at the tip. That's bounded and harmless, but "every named body is a loser some drop will remove" should be replaced with "or at the tip, for a named body no drop removes".
- **Return timing (Y2).** A drop removes losers in steps, and held winners move to the mempool part "once nothing there conflicts", after their losers are gone. So a loser's room can return while the winner chain it was lent to is still held. Holding is then over its room. Item 11 doesn't say whether that evicts held bodies, which here would be the winners about to move. **It must not.** Say that a return only lowers holding's room for new bodies, and the mempool part regains it as held bodies leave or move.

## X4. The stepwise descendant visit (Y4)

**Structure is right:** the body's own room moves under the lock at the naming; descendants follow in steps with a stack and a child index, and a bounded count per step; each step is a room event; and there are no descendant sizes, with the reason stated. **Moves at most once** holds with a per-body flag, if the flag is per incarnation. A body that leaves and returns is a new incarnation, and its room is unrelated.

**Interactions:**

- **A tip change:** every record ends at the tip, so the visit must be discarded then. Say so, as item 12 does for the drop.
- **A concurrent drop or eviction:** bodies on the visit's stack may be removed between steps. Revalidate each popped body's incarnation, as the drop does, and skip a body that's gone. Its room went with it: to holding if it was already moved, or to the mempool part if not, because an arrival evicted it before the visit reached it. That last case is W1's leak at a smaller scale, bounded by the visit's speed. It's acceptable and should be stated.
- **Children admitted mid-visit** to a named body are found if their parent hasn't been finished yet, and missed otherwise. Missing them is the conservative side, as stated.
- **Two namings over one descendant:** it's moved once, under the first naming's record, and returns at that body's drop, possibly before the second named body's drop. That's slightly early. Record it under each naming, or return at the later one.

## Test map and daemon table

**The daemon table** replaces five rows (room for sets and progress, room from FINAL-out bodies, room event, moved-room accounting, relink), and each matches the text.

**The test map** matches, including "don't assert never evicted". Rows to change or add:

- **Y1:** one long attacker walk whose chunks evict honest progress. Expect each eviction to spend the evictor's credit, so the honest body completes.
- **Y2:** a return during a drop doesn't evict held winners.
- **Y3:** a named body whose conflict never freezes returns at the tip.
- **Y4:** a tip change mid-visit discards it, and a body evicted before it's visited is skipped.

## What was run, and what wasn't

**Run:** the span and archive hashes, the word diff, and the header diff.

**Read:** item 11 and item 12 as changed, and CONTRACT.md and V2-TEST-RETIREMENT.md at `e2716b02ea`.

**By hand:** Y1's sequence, honest progress against honest progress, the drop cases for Y3, and the visit's interactions.

**Not run:** nothing is built.

# Delta review of contract v5.23

Parent `63e5769dea` (its parent is v5.22 at `7ec7fc09b9`), daemon `dd099fb91a` (its parent is `e2716b02ea`), span `23f3d870dd4ebdc850df63e6b0d444e0fd5e359051d8f568cd8962f1cc3839c0`.

## Verification

- **Span hash:** matches the pin.
- **v5.22 archive:** `archive/snowstorm-core-v5.22-span.md` at `63e5769dea` hashes to `fa7ce36c...` and is byte-exact against the v5.22 span.
- **Headers:** the only header change is the version comment in `evidence.h`.
- **Word diff:** item 11 (eviction credit, the attack restatement, honest induction, the visit's tip discard and revalidation, the per-incarnation flag, double naming, tip-only returns, non-evicting returns, room events) and item 12 (when the entry is removed). No threshold or wire change.

## Verdict

**Y2 to Y5, the double-naming return and the X2 follow-up are resolved. Y1 is resolved against the attacker, but the honest-against-honest argument fails under the rule as written (Z1, Low-Medium).** "Being evicted spends nothing" keeps the credit a body earned for work it has lost, so two honest walks contending for full room can evict each other's restarted progress in turn, one chunk at a time, and neither completes. One definition fixes it: count credit only from the body's *current* progress.

**That's the only finding above Low.** With Z1's one-line fix, I'd **freeze the item 11 and 12 text for implementation.** Z2 is wording. Nothing here changes the host's design.

| # | Where | Finding | Severity |
|---|---|---|---|
| Z1 | item 11 eviction credit; the "honest bodies can't block each other" induction | Credit outlives its own progress ("being evicted spends nothing", "credit ends with the body"). A body evicted after a large walk keeps that credit and evicts the evictor's progress at once. The two then alternate, each evicting the other's one-chunk restart for the price of one chunk, with credit roughly constant. The claim that "the progress with the most tokens is never evicted by a smaller one" also fails, because credit includes the input charge, which progress doesn't | Low-Medium |
| Z2 | item 11, the attack restatement | "Each eviction costs the attacker more new spent budget than the honest recharge": it spends exactly the evicted tokens, which equals the recharge. "At least the honest recharge" is accurate | Low |

## Y1. The credit rule

**Against the attacker: sound.** Credit is the tokens charged for the body, this chunk included, less what earlier evictions spent. Evicting progress p needs unspent credit greater than p's tokens and spends them. So:

- One large attacker body A evicts honest progress worth at most what it was charged in total.
- Each eviction spends credit equal to the victim's tokens, which is the victim's recharge.
- A's later chunks add only their own charge.

Attrition holds per eviction, from real budget. The residual is complete: the shared node-wide bucket, the fill, and held bodies' exposure to a high bid.

**Honest against honest: not as written (Z1).** Take two honest walks, M and X, contending for a full holding room. Room is full only under the fill or heavy honest conflict.

1. M has progress and credit T_M. X has progress p_X < T_M, but credit p_X + its input charge > T_M, since credit includes the inputs (capped at a bucket) and progress doesn't. X's chunk evicts M and spends T_M.
2. M's progress restarts at zero, but "being evicted spends nothing", so M's credit is still about T_M. M's next chunk has credit > p_X, so it evicts X and spends p_X.
3. X restarts at zero progress, with credit about its earlier charge less T_M, plus new chunks. M's progress is now one chunk, so X's next chunk can evict it, spending about one chunk.
4. From here each evicts the other's one-chunk progress, spending about one chunk of credit and earning one. Credit stays roughly level, no progress grows, and both burn budget until room frees or the tip.

So "the progress with the most tokens is never evicted by a smaller one, since no smaller body has the credit" is false on two counts: credit includes the inputs, and credit survives its own eviction. The test row "honest against honest ... both complete" would fail on an implementation that follows the text.

**Fix:** a body's credit counts only tokens charged for its *current* progress, from its last restart, this chunk included, and not its input charge, less what its evictions spent. Being evicted then forfeits that credit along with the progress. Every evictor's credit is at most its own current progress, so the body with the most progress is never evicted, the maximum progress never falls, and the largest walk completes. The others follow by induction, as the text argues. The attacker case is unaffected, since A's credit is still real budget spent on A's current walk.

## Y2 to Y5, double naming and the X2 follow-up

| Item | Status |
|---|---|
| Y2 (return timing) | **Resolved.** "A return never evicts a held body. It lowers holding's room for new bodies only", and the mempool part regains room as held bodies leave or move |
| Y3 (tip-only returns) | **Resolved.** The three cases (never frozen here, frozen the other way, lone FINAL-out) return at the tip, and the claim that every named body is dropped is gone |
| Y4 (the visit) | **Resolved.** The visit is discarded at a tip change, each popped incarnation is revalidated, a gone body is skipped, the leak to the mempool part is stated and accepted, and children found mid-visit are handled conservatively. The moved flag is per incarnation |
| Y5 (room events) | **Resolved.** Kept progress ending (completion, refusal or eviction), and a walk set or set node being freed, are room events in item 11 and in the space-event list |
| Double naming | **Resolved.** Moved once, recorded under each naming, returned at the later drop or the tip. "The later" also covers a naming no drop removes, which falls to the tip |
| X2 follow-up | **Resolved.** The entry is removed only after the sets and the map's child links are all swapped, or at the tip |

## Test map and daemon table

**The daemon table** has six rows, and each matches the text. Its "Progress eviction" row repeats "being evicted spends nothing", which Z1 changes.

**The test map** matches, and its Y1 rows are the right shape. Under Z1's fix, "honest against honest" passes. Under the text as written, it can fail by livelock. Add a case where the smaller walk's input charge takes its credit past the larger walk's progress.

## Should items 11 and 12 be frozen for implementation?

**Yes, once Z1's definition is in.** It's one sentence, it touches only the credit arithmetic, and no other finding in this round is above Low. The structure has been stable since v5.21:

- the map and pool;
- holding's room, borrowing and transfer at naming;
- steps, progress and commit;
- walk sets;
- substitution;
- the stepwise visit and drop.

Rounds since v5.21 have only refined rules inside it.

## What was run, and what wasn't

**Run:** the span and archive hashes, the word diff, and the header diff.

**Read:** item 11 and item 12 as changed, and CONTRACT.md and V2-TEST-RETIREMENT.md at `dd099fb91a`.

**By hand:** the attacker attrition, Z1's alternation, and the fixed rule's induction.

**Not run:** nothing is built.

# Confirmation review of contract v5.24

Parent `795f2db505` (its parent is v5.23 at `63e5769dea`), daemon `1a084dcc1b` (its parent is `dd099fb91a`), span `456f606e259091fd71c6fe7ea567aaeb52f68350ae3a3ee95d757af28d5d495a`.

## Verification

- **Span hash:** matches the pin.
- **v5.23 archive:** `archive/snowstorm-core-v5.23-span.md` at `795f2db505` hashes to `23f3d870...` and is byte-exact against the v5.23 span.
- **Headers:** the only header change is the version comment in `evidence.h`.
- **Word diff:** besides the version lines, it touches three places. All are in items 11 and 12:
  - the freeze marker after item 11's tag;
  - the eviction-credit paragraph (Z1 and Z2);
  - the freeze marker at the head of item 12.

  **Nothing else in items 11 or 12 changed, and nothing outside them.**

## Z1: the credit definition and the induction

The definition is right: credit is the tokens charged for the body's *current* progress since its last restart, this chunk included and input charge excluded, less what its evictions spent since then. Being evicted forfeits it.

- **Credit is at most the body's own current progress** (counting the charged chunk in both). An eviction needs credit greater than the victim's tokens, so it goes only from larger current progress to smaller, as stated.
- **v5.23's alternation is gone.** A victim restarts with zero credit and can evict its evictor only after overtaking it.
- **The input-charge case is gone** too, since inputs aren't credit.
- **The induction holds as worded, "given room".** At every moment the walk with the largest current progress can't be evicted. A walk can lose that place only by being overtaken through work, not through eviction, so the maximum progress never falls while walks remain. Tokens are integers and walks are finite, so the evictions between two completions are finite, and each completion removes a walk.
- **"Given room" covers the remaining waits.** A walk whose credit is spent waits for room and isn't evicted. Two walks at exactly equal progress can't evict each other, because the comparison is strict. In both cases the wait ends at Y5's room events or the tip. That's not a block forever.

The attacker case is unchanged: A's credit is still budget spent on its current walk, and it's spent per eviction.

## Z2

"Each eviction costs the attacker at least the honest recharge it causes, in new spent budget" is accurate.

## Daemon table and test map

**The daemon table** has one row, which replaces "Progress eviction" and matches the text. Its header states the freeze for items 11 and 12.

**The test map** adds two Z1 rows, input charge and forfeit, and both match.

## Does the freeze stand?

**Yes. The freeze of §1.5 items 11 and 12 at v5.24 stands.** No finding above Low is open against them, and their structure hasn't changed since v5.21.

## What was run, and what wasn't

**Run:** the hashes, the word diff and the header diff.

**By hand:** the credit bound and the induction.

**Not run:** nothing is built.
