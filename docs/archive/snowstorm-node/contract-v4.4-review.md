# Snowstorm contract v4.4: independent review

Reviewed 2026-11-01. Contract v4.4 at parent `e4bf61787b` and daemon `166dc8b405`, compared with v4.3 at `53fc0da18f`. I recomputed the span hash from the commit (`2d7f4935…c5e5`, matches) and the archived v4.3 span (`91ad2e58…`, matches). Questions read from `CONTRACT-QUESTIONS.md` at `78b6974c1b`. Host identity code read at `666033be0e`.

Labels are as in `contract-v2-review.md`, plus **toy model**: my own small models, written from the contract text. They aren't the node and they aren't the simulation lane. I didn't run the node. Nothing here has an owner's approval.

## Verdict

**Q8's sit-out must not stay. Q7, Q10, Q13 and the nine standing readings are sound.**

In my toy model, the sit-out stops honest networks freezing at all, whenever a transaction takes two rounds or more to reach everyone. Without it, the same runs freeze in a few rounds. The rule it fixes also can't occur on a v4.4 host.

**Can the test lane change oracles and tests to match v4.4? Partly:**

- **Yes** for Q7, Q10, Q13 and the nine standing readings. The review requirement in `overnight-2026-11-01.md` is met for these.
- **No** for Q8. `cut_model`, T18 and T29 must not encode the sit-out, and `T29_return_step_removes_stranding_at_most_once_per_interval` stays as it is. The cleanest route is a v4.5 that removes the sit-out, so oracles cite a span hash that holds only rules which passed review. The hash is the coordinator's call, but the oracle changes for Q7 and Q10 don't depend on that edit.

| Question | Result |
|---|---|
| Q7 parent by TxId | Sound. No failing membership or closure scenario. One sentence needs fixing (M1) |
| Q8 sit-out | **Blocker.** Remove it (B1, H1) |
| Q10 FINAL-in sets IN | Sound. Nothing relies on the old behaviour, and §8.2 still holds |
| Q13 §13 figures | **All reproduced exactly.** One wrong phrase (L1), and the even-split sentence next to them is still too strong (M2) |
| Nine standing readings | Consistent, with one stale sentence (L2) |

## Blocker

### B1. The sit-out stops honest low-load freezing

**Toy model, with the mechanism confirmed by trace.**

**Failing scenario.** No conflict and no attacker. One valid transaction `a`, `W` otherwise empty, `min_cut_interval=0`, and nodes receive `a` over 2 rounds:

1. Early nodes select `a` (§5.4). Most sampled peers don't have it yet, or have it only in `U`, and so vote NO (§6.6). 19 of 37 NO gives `count_out=1`, stored OUT (§8.2).
2. `W` empties, so an idle cut runs. The return step gives `a` down count 1, and it sits out 2 rounds. Later nodes select `a` in those rounds, and are voted down by the nodes now sitting out.
3. Each selection stays in `W` for one round, then waits `2^n`. Fewer and fewer nodes hold `a` in `W` at once, so a majority never forms, so every selection is voted down again, so `n` keeps rising.

Nothing ends this but the tip. Rollover clears down counts but needs a freeze, and a freeze never comes. New transactions fall into the same pattern.

The cause is structural. A sitting-out node votes NO on the body it holds, so **sit-out turns "not yet" into a self-sustaining NO**. In v4.3 a voted-down body is back in the next round, so its time in `W` is near 100% and a majority forms as soon as the transaction has spread.

**Results** (one transaction, 1000 nodes, K=37, real gates and `T_r`, 20 trials, 3000 rounds; `S` is the arrival spread in rounds):

| Spread `S` | v4.3, rounds to all frozen | v4.4 sit-out, frozen at 3000 rounds |
|---|---|---|
| 0 | 2 | 100%, in 2 rounds |
| 1 | 3 | 100%, in 5 rounds |
| 2 | 4 | **0%** |
| 3 | 5 | 90%, with some trials never (see note) |
| 5 | 7 | **0%** |
| 10 | 12 | **0%** |
| 20 | 22 | **0%** |
| 50 | 52 | **0%** |

Note: `S=3` lets some trials escape by accidental phase alignment, as these synchronous rounds are unrealistically regular. Adding random jitter to sit-outs makes it worse: `S` of 2, 3, 5 and 10 all give 0% in 12 of 12 trials, so the failure doesn't depend on lock-step.

A population of 60 behaves the same: 0–5% frozen at `S=2`, 40% at `S=3`, 0% at `S` of 5 and above.

**Load doesn't rescue it.** A stream of honest transactions across 200 nodes, 300 rounds, 4 trials, first freeze per node:

| Arrival rate per round | Spread | v4.3 median first freeze | v4.4 share frozen at least once |
|---|---|---|---|
| 0.02 | 2, 5 | Round 117, 70 | **0%** |
| 0.1 | 2, 5 | Round 7, 9 | **0%** |
| 0.5 | 2, 5 | Round 5, 10 | **0%** |
| 2 | 2, 5 | Round 6, 7 | **0%** |
| 10 | 2, 5 | Round 6, 9 | **0%** |

The stream model is rougher than the single-transaction one, and only measures a first freeze, but no run froze even once. **The rule's effect at load needs confirming on the node.**

**A smaller sit-out doesn't help.** Capped at `2^4`, 0% at `S=2` and at `S` of 5 and above. A constant wait of 4 rounds or 2 rounds, 0% at those spreads. A constant wait of 1 round works (`S=10`: 13 rounds). Time in `W` must stay above one half, so any wait of 2 rounds or more fails.

**Is two rounds of spread realistic?** A round is `4×t` on reply times, so ordinary relay taking 2 or more rounds looks normal. That's **Suspected**, since nothing is measured. `S=2` is near the low end of the range tested, and T29 is already written around "arrival spread over many rounds".

**Does it stop the repeat-cut loop at `min_cut_interval=0`?** Yes, mechanically. A voted-down body can only be re-selected on a doubling schedule, about 11 times in 3000 rounds in the toy. I traced the other paths back into the loop and found none (child blocked by D8: deferred with its parent; double FINAL-in: needs a fresh run). But it stops the loop by stopping the node.

**Decision: remove it now rather than wait for the vote rule.** The fix is to restore §5.4 and §13 to v4.3's wording on this point, leaving the per-round re-vote as a stated, bounded cost. Removal has these effects:

- **Node:** the implementer says the rule was "implemented as written" before the sit-out, so the v4.3 code path applies.
- **Stale text goes too:** §7.1's "the idle cut selects it IN at every node that holds it", §5.4's "Apart from a down count", the table's Q8 row, the T18 and T29 map additions, the `node.h` comment, §5.4's "when a body's sit-out ends" trigger and §7.1 row 2's exception. Q12's due rule stays.
- **Cost kept:** a voted-off node re-selects once per round until the tip. That's one cut per round, already pinned by T18's work bound. The loop never made a node unsafe.

If the coming vote rule needs a both-tracked host, the smaller answer is an ordering rule: **among conflicting bodies, selection prefers the lower down count, then ascending incarnation.** Non-conflicting bodies never wait. This gives Q8's intended outcome (the conflicting body gets a vote, per H1) with no delay. By trace only; not modelled.

## High

### H1. The case that motivated Q8 can't occur on a v4.4 host

**Confirmed by trace.**

The stated benefit is that "a node voted off its own body can select the conflicting body its peers hold". That needs both bodies tracked. §13 says in the same revision "a host never tracks both bodies", and §7.6 keeps the host from doing so.

**Scenario on a real host.** N holds `a`, peers hold `b`. `a` is voted down. N's fetch of `b` is refused, so `b` is locally rejected (§7.3). `b` is not open at N, so there is nothing to select. With the sit-out, N is idle with no candidate. Its root still can't match peers, so **N still never freezes**, which is the problem Q8 reports. The conflict in Q8's report, and so the rule's benefit, exists only where a harness admits both bodies directly. A frozen variant plus a live one can't help either: `p2` conflicts with `O` and can't be selected.

So in v4.4 the sit-out has no benefit on a real host, and B1 is its cost.

## Medium

### M1. §3.1's sentence can be read as "tracked is enough"

**Confirmed by reading.** §3.1: "for each such TxId, any one tracked body with that TxId satisfies it". §5.4 and §8.5 say the body must be in `O_{k-1}` or `W`.

**Failing scenario on the §3.1 reading.** `p` is open and sitting in `U`, and `c` is its child. "Tracked" holds, so `c` is selected without `p`, and `O ∪ W` isn't closed. A block from that batch is invalid, and falls back.

§5.4 and §8.5 are explicit and more specific, so this is text only. **Fix:** "...any one body with that TxId in `O_{k-1} ∪ W` satisfies it". `CONTRACT.md` row 7 repeats the phrase.

### M2. §13's even-split sentence, and T33 with it, look too strong

**Trace and toy.** I raised this against the v5 draft, and v4.4 didn't change it. §13 still says "a roughly even split … stops everyone", and the T33 map says "at an even split … no side freezes".

**Failing scenario.** Hosts refuse the other side's body, split 50/50, with other agreed items in `W`. On its own side, `a` gets a NO majority half the time, so it goes stored OUT. The node then votes NO on both, and the pair collapses. The other items then freeze. In the toy, the pair drops out at every node in 100% of trials at 200 and at 1000 peers, about 6 rounds to 50% frozen. At 60 peers, 90%. At 40 peers, 60%, though that toy samples with replacement, so small populations are approximate.

With only the pair in `W`, nothing freezes, since a freeze needs a nonempty `W`. So T33's expectation depends on whether its fixture has other items. It should state which, and §13 should say the stall band at load is more like 60–72%. The simulation lane should confirm this.

### M3. A nonzero `min_cut_interval` can cause the same failure

**Toy model.** A constant wait of 2 rounds or more between selections fails in B1's table. `min_cut_interval` is a host-set wait of that kind whenever it exceeds about two round durations. This was already true in v4.3.

**Failing scenario.** A host sets `min_cut_interval` to 2 seconds at sub-second rounds, for what looks like caution, and low-load freezing stops. §5.4 and `node.h` should warn about this until it's measured, and the simulation should sweep it.

## Low

- **L1. "A minority of at most `K-a` peers … cannot delay a freeze."** It can't **stop** a freeze, but it does delay one. The contract's own table goes from 3 rounds (minority up to 3) to 263. With 37 supporters: 3.4 rounds at minority 5, 9.7 at 10, 35 at 14. With 25 supporters and a minority of 14: exactly 263. Replace "delay" with "stop". All by calculation.
- **L2. §7.1's "a Pending `x` is in `Ref`".** Unqualified, while Q3 now has a probation-marked Pending ID outside `Ref`. Row 7 handles that case, so behaviour is unaffected. Add "unless it carries a probation mark".

## Q7: parent requirement by TxId

**Sound. I couldn't break it.**

**The premise holds at the host.** `ComputeTransactionIdentities` builds `txid` from `inputs_root` and `outputs_root`, and witnesses enter only `tx_hash` (`lotus_v2/transaction.cpp`, from line 458). So variants really do share spent inputs and outputs, and legacy transactions have no variants.

Scenarios tried:

| Scenario | Result |
|---|---|
| Node A tracks `p1`, node B tracks `p2`, both have child `c` | `c` is in both, and their roots differ only by `p`. This is the existing D6 split, not a new difference |
| Same-tip node tracks `p1` and `p2` | Conflict step keeps one, TxId satisfied, `c` unaffected. The literal v4.3-era reading would have blocked `c` (the difference DECISIONS removes) |
| `p1` frozen and evicted, `p2` admitted, `c` admitted under `p2` | `p2` conflicts with `O`, stays OUT. `c` is satisfied by `p1` in `O`, and can freeze. A block uses the retained `p1` handle (§1.5 item 9), and is valid |
| Kept variant swaps in one round | TxId stays satisfied. `W` changes through `p`, and the run clears as usual |
| Conflict step picks `p1`, then D8 could remove it | Variants have the same inputs, so the same in-tip parents. If D8 removes `p1` it would also have removed `p2`, so the conflict step can't strand a viable variant |
| Both variants FINAL-in | Neither kept, TxId unsatisfied, `c` OUT. Closure holds |
| Variants conflict with `O` | Same inputs, so both are OUT, and `c` OUT |
| Parent's only tracked body removed from the mempool | The host removes descendants too (`removeRecursive`), so `c` can't remain |

**A child in a batch with its parent absent or conflicting:** no case found. A non-live frozen parent is served from the retained handle, as §1.5 item 9 already provides. One requirement for implementers: topological order must treat every tracked body with that TxId as ordered before the child, so the conflict step has decided before the child is visited. "Topological order" over §3.1's in-tip parents already says this, and T18's new case should pin it.

## Q10: FINAL-in sets stored IN

**Sound. No failing scenario found.**

- **§8.2's invariant:** it's stated for "each nonfinal item", and FINAL takes no further updates (§8.4). So stored IN with `count_out` larger breaks nothing. A test or oracle asserting "preference follows the larger counter" must exempt FINAL items. The map's T13 and T27 entries should say so.
- **§8.5:** its order is FINAL-in first, so stale counters are never compared against a FINAL-in body. "Live FINAL-in winner" now always means what it says. The double-FINAL rule now applies to every FINAL-in pair, which needs at least 9 sampled peers asserting both bodies at K=37, so a hostile share above `beta_max`.
- **§8.7's ordering:** staged at step 2, then §8.5 at step 3, then step 4 clears the run on the `W` change. An item entering `W` this way resets the run, as it should.
- **Pending FINAL-in (§§7.4, 7.5):** stored IN has no effect until admission, and the item transfers unchanged. The veto doesn't read stored preference. Nothing relied on OUT.
- **FINAL-out:** the mirror state, stored IN at FINAL-out, needs no rule, since FINAL-out leaves `A`.
- **Blocked FINAL-in (existing, unchanged in kind):** a FINAL-in child removed by D8 still blocks a conflicting sibling, so both are out until rollover. Stored-OUT FINAL-in bodies now do this too. It's rare and bounded by the epoch.
- **Oracles:** `constraint_scenario.h` and `vote_model` share the old reading, and the table correctly says they must change. Seed 2730009 of T27 becomes a required case. I haven't rerun it.

## Q13: §13's small-population text

**Every figure reproduced by an independent calculation** over the exact K=37 `T_r` from my own generator, with hypergeometric support and `floor(0.65D)` supporters. "Expected rounds" is expected attempt length over qualification probability, with `T_263 = 263 × e'(23) = 4471`.

| Case | Author | Mine |
|---|---|---|
| D=37..40 | 263 | 263 at each, and first qualification is exactly 263 |
| D=41, s=26 | 1.19e19 | 1.188e19 |
| D=64, s=41 | 5.7e14 | 5.698e14 |
| D=100, s=65 | 2.75e9 | 2.754e9 |
| D=1000, s=650 | 2.81e6 | 2.805e6 |
| Binomial 65% | 1.734e6 | 1.734e6 |
| Binomial 70, 75, 80% | 292, 17.9, 7.44 | 292.1, 17.9, 7.441 |
| D=64, s=44 (§13's 70% case) | About 3250 | 3251 |

"From `D=41` upward it stops both sides" also holds: scanning D=41..1024, the smallest value is 2.78e6, at D=1020. Rounding moves it a lot at small D (D=42: 2.6e12; D=43: 1.1e35). "Every round succeeds" at D=37..40 is correct, since `P(y>=a)=1`.

Limits: the figures assume every peer answers on a stable root, as §13 says, and they don't include M2's collapse. A node's `D` excludes itself, so a majority node and a minority node see different `s`, and the fixture needs care. T33's revised map entry for D=39 is correct.

## The nine standing readings

I checked each against the v4.4 text and headers. **Consistent.**

| Q | Check |
|---|---|
| 1 | §6.5 now says kinds 1 to 4, and an unknown kind leaves the slot open and is counted. Agrees with `peek_correlation` as the question describes it |
| 2 | §§6.6 and 6.10 now both name this case. Terminal, no penalty |
| 3 | §5.1 and §7.2 agree. Row 5 and row 7 agree. REPLY decoding: a probation-marked item outside `Ref` gets YES only if a peer's list contains it, which is the right vote. L2 is text only |
| 4 | No `min(D,8)` remains in the span. The `limits.h` comment explains the derived value |
| 5 | §12 and `stats.h` agree. Descriptive only |
| 6 | §6.1 and §12 agree. It doesn't conflict with Q9: `set_size` is limited by the largest M so a larger peer keeps its fallback, while a probe index above the node's own M abstains. A larger peer loses one vote for that slot, and §6.8 keeps probing only with no prefix |
| 9 | §6.1 states the limit (262112). T23 covers it |
| 11 | §12, §6.6 and §6.4 agree: undecoded, and an inbound poll gets the fallback |
| 12 | §5.4's "by removal or otherwise" and §5.3 agree. An empty cut only re-latches K with no run present, so it's harmless |

Headers and documents otherwise match: the status text and freeze procedure cite the correct hashes, and the only header edits are comments. The T18 and T29 additions and the Q8 row are the only parts that need reverting.

## What to do next

1. Issue a small revision that removes the sit-out and applies M1, L1 and L2. Fix M2's wording, or mark it for the simulation lane.
2. The test lane changes oracles and tests for Q7, Q10, Q13 and the standing readings now. It doesn't touch Q8's items.
3. The simulation lane adds staggered arrival with idle cuts to its sweep, with a `min_cut_interval` sweep (M3). Confirm B1 on the node: the T29 multi-node case with arrival spread, with and without the sit-out, is a direct test.

The toy source and results are in `/private/tmp/claude-501/-Users-shammah-repos-lotus/61cd8ffd-454d-4c5b-854d-57df1fc8f9b2/scratchpad/v44/` (`sit.cpp`, `sit.out`, `stream.cpp`, `stream.out`, `q13.cpp`). The scratchpad isn't durable, so the tables above are the record.

---

# Contract v4.5: delta review

Reviewed 2026-11-01. Daemon `17b4fc1421`, parent `eeac80dfbb`, compared with v4.4. The span hash recomputes to `b5547770…0723` and the archived v4.4 span to `2d7f4935…`, both matching. Labels as above. The toy is a new asynchronous model, `scratchpad/v44/rate.cpp`, not the node and not the simulation lane.

## Result

**The test lane and the node can implement v4.5 now.** I found no stall, stranding or self-sustaining loop in the new rule, with or without the exception. **The exception may stay.** It isn't needed for liveness, and its recorded reason should be corrected. Two wording gaps below (N1, N2) don't block implementation, provided both lanes use the same reading. Everything stays provisional and [SIM].

## Checks on what was asked

| Item | Result |
|---|---|
| Sit-out gone | Yes. No sit-out or down-count text remains in the span. The "Selected bodies become active…" paragraph is byte-identical to v4.3 (same hash). The map, `node.h` and `CONTRACT.md` are clean of it too |
| M1 | Correct. §3.1 now names `O_{k-1} ∪ W`, or `O_{k-1}` or already selected during selection, matching §§5.4 and 8.5 |
| M2 | Correct. §13 separates the pair-only case from other items in `W`, and tags the band as toy, for the simulation. T33's map entry requires the fixture to say which |
| M3 | Correct, in §5.4 and `node.h`, labelled as toy and unmeasured |
| L1, L2 | Correct |

## Trying to break `Cut rate`

**Staggered arrival: no stranding. Toy model, with the mechanism by trace.** A voted-down body empties `W` at a round end. §8.7 runs the due cut in that same `TimerFired`, or in a timer at the same time if the round ended during another event. That cut is the first of the new interval, so the limit adds **no wait to re-selection**. This is why v4.3's behaviour survives: the body is out of `W` for no time at all. The limit can delay only a body's first selection, or a selection after a mid-interval removal, and a one-time delay behaves like extra arrival spread.

Nodes have their own round lengths (0.8 to 1.2 nominal rounds), and rounds start at random phases, so this isn't lock-step. Rounds to all frozen, 12 trials, median. Without the exception I assumed the worst case: an empty cut has always just run, so every first selection waits for the next round end, with idle rounds 5 nominal rounds apart.

| Arrival spread (rounds) | With exception | Without exception | Frozen at the limit of the run |
|---|---|---|---|
| 0 | 3.8 | 5.1 | 100%, both |
| 2 | 5.8 | 10.1 | 100%, both |
| 5 | 8.8 | 10.1 | 100%, both |
| 10 | 13.8 | 15.1 | 100%, both |
| 20 | 23.8 | 25.1 | 100%, both |
| 50 | 53.8 | 55.1 | 100%, both |

Results at 1000 and 60 nodes, and at idle spacing of 2.5 rounds, are the same in kind: 100% frozen in every run. Cuts per node stayed between 1 and about 6.

**Stall: none found. Confirmed by trace.**
- A waiting cut stays due, and rounds keep ending at `D>=3`, so it runs at the next round end. The longest wait is one idle spacing plus a round, at most `max_round_duration` for the round part.
- A cut declined during a pending resync didn't run, so it doesn't count.
- If `D` falls below 3, the limit lifts. If it rises again, `PeerConnected` schedules a timer and the next round end resets the count.

**Unbounded loop: none. Confirmed by trace.**
- An empty cut changes nothing, and the return step's moves don't count as `U` changing, so it can't make itself due.
- A nonempty selection makes `W` nonempty, because selection already applies §8.5's conflict and parent rules and item state was just discarded. So there is no further idle cut until a removal or a round end.
- Each extra cut under the exception needs an external `U` change.
- At `D<3` there are no votes, so nothing can empty `W` except a removal.

## The exception

**It may stay. Not required for liveness.**

- **Benefit:** the order "peer discloses, idle row 8 makes a cut due, an empty cut runs, then the fetched body is admitted" is ordinary recovery, so without the exception a recovered body often waits for the next round end. The cost of removing it is 1 to 4 nominal rounds of first-selection latency in the table above, or up to about one idle spacing. Nothing strands.
- **Cost:** it restores one cut per `U` change for a node whose selection stays empty, at `O(|U| log |U|)` outside the responder budget, which is what T18 pins. That needs a large `U` that is entirely deferred. On a real host a body is deferred only by conflict with `O` or through such a body's parent, which needs a frozen member evicted first. So this is **Low**, and it's reachable mainly in fixtures. T18 should pin it as one cut per `U` change.
- **Correct the reason in `DECISIONS.md`.** It says the exception is needed because "a wait of about two round durations between selections is what fails". That failure is a **repeating** wait on re-selection, which the limit never causes. A one-time wait before first selection doesn't fail. This is a non-normative correction and doesn't change the span.
- **Wording.** The rule says "a change to `U`", and its explanation says "a body arriving". A removal also changes `U`, and can unblock a deferred body, so the broader wording is fine, but tests should cover it. The node has to track why a cut is due: a later due cut from discovery still waits.

## Findings

No Blocker or High.

### N1. Medium: the limit's window is undefined before the first round end

**Confirmed by reading.** "Between two round ends" doesn't cover the time from a tip reset to the first round end, or a count left over from before `D` fell below 3.

**Scenario:** after a tip reset, the first cut (uncounted) leaves `W` empty. `a` arrives and is cut. It's removed, and `b` arrives before any round ends. Is `b`'s cut the second in the window, or outside any window? Neither stalls, but transcripts differ, so an oracle and a node reading it differently would disagree.

**Reading to use, in both lanes, until the next revision states it:** the count clears at every round end and at tip reset, and a cut while `D<3` doesn't count.

### N2. Low: "doesn't freeze in that time"

"A voted-off node re-selects at most once per round until the tip, and doesn't freeze in that time" is true only while peers keep voting it off. In staggered arrival, every early node is voted off and then freezes, which the table shows. A test must not pin this sentence as written. Add "while peers keep voting it off" at the next revision.

### N3. Low: the `D<3` exemption leaves work per message unbounded by the rule

**Confirmed by trace.** At `D<3` the limit is off, and §8.1's `D` counts only pollable peers, so a node can have many non-pollable inbound peers. Each idle disclosure makes a cut due, and each cut costs `O(|U| log |U|)`, limited only by the responder budget and how often timers fire. It was already so in v4.4, and it isn't self-sustaining, since each cut needs a message.

T18 should pin it. If it matters, a time spacing such as `idle_poll_interval` would bound it, since a node at `D<3` has no vote to wait for. I wouldn't hold anything for this.

## What each lane can do

- **Node:** implement v4.5, including the exception, with N1's reading.
- **Test lane:** change oracles and tests for v4.5. Pin N1's reading only as the stated interim reading, don't pin N2's sentence, and add the exception's cases, including a removal and a discovery-caused cut waiting.
- **Simulation lane:** the rule is still [SIM]. Staggered arrival with idle cuts remains the case to run, and T29's multi-node case is the direct check on the node.
