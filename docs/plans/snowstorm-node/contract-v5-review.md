# Contract v5 adversarial review

Reviewed: daemon `35de4f007f` on `snowstorm/node`, parent `87eaf550e5`, span SHA256 `66ac5626e59ae0df…`, compared with the v4.5 archive. Also read: `node-review.md`, `v5-draft-review.md`, and the raw results in `scratchpad/idle-sim/results/` (`q10`, `q10b`, `v5`, `v5a`, `v5b`, `h2h`, `band`, `conflict37`, `q7_k37.txt`).

The owner's only decisions here are the two quotes in `overnight-2026-11-01.md`. Every fix below is a proposal for the owner or the author. None has run on a node. This file doesn't restate the unfixed audit findings of `daemon-boundaries.md` Section 15.

## Verdict

**Neither lane can implement all of v5 yet.** Most of it is ready. The double-spend denial path and catch-up aren't, and three smaller rules need a sentence first.

**Can't be implemented or tested as written:**

| Rule | Why | Finding |
|---|---|---|
| §§7.3, 8.5, 5.5: lifetime of a `hold_limit` mark. §1.5 item 11 "Denial fails safe". T38's "clearing at rollover" | The mark clears at rollover and the refused body is gone, so the pair is no longer a conflict at that node. Model: dual freeze, stalls | B1 |
| §6.11 Poller and Responder: `catchup_serve_interval` against round length, and the probe slot at small K | A catching-up node can't build a run at ordinary round lengths. At K=3 it can't reach `a` at all. T43 and T45 can't pass | B2 |
| §6.11 "Froze the loser" row, and T45's "other items appended" | That node's cumulative root can't match anyone, so it can't freeze | H2 |
| §6.11 "Contested, or denied" row. §13 "a stall for that pair, not for `W`" | A denied minority's root lacks the winner, so it stops freezing everything | H2 |
| §7.3: `conflicting_body` that the core doesn't track, and no tracked body to name. Budget exhaustion and `HoldSpaceAvailable` | Undefined, or leaves a backoff with no event to clear it. T39 needs an answer | B1, M2 |
| §8.1: K lowered at `D<t_in(K)` | Implementable, but the rule is wrong: one silent peer at D=24 sheds all of `W`. Don't pin it in a test until it changes | H1 |

**Can be implemented now:** §8.2's three rules and caps, the coin, the FINAL-in gate and §8.4, the table with its digest, §5.4's selection and cut rate, §8.5's preferred member and bucket rule, §6.9's late record, §12's peel form, §1.5 item 12's drop steps, §6.12's exchange, and the wire and event additions, subject to M2 and H3's retry budget.

**Answers to your eight questions, in short:**

1. **Hysteresis.** No stable oscillation at any honest split. The formula has one oddity at K=6 and no fault tolerance at K=4 to 6. The K-lowering threshold is wrong (H1). The 14-silent statement is true only when `n=K`.
2. **Safety.** The gate preserves the run table, the digest is unchanged, and the removed sentence leaves no hole. Two honest nodes can freeze conflicting bodies: the model did it with no attacker (B1). A different-prefix split is detected only by the smaller side (M1).
3. **Double spends.** Honest flips work in the model at 50/50 and 65/35, and repeated independent splitting is fixed there. Denial isn't safe (B1). A node that froze the loser doesn't go on freezing (H2). Eviction costs little, but only the attacker's own chain and those building on it (M3).
4. **Catch-up.** Blocked by the serve interval and the probe (B2). The trigger misses the larger side of a split (M1). The 75-80% minority's path holds in the model when it can hold a body, which v5a shows.
5. **Coin.** Clears T7 and T9 shapes at zero jitter in my toy. Hand-argued safe. Not needed and not active at D>K.
6. **Late record.** Sound. A peer can only raise its own estimate, and no old reply votes.
7. **Peel.** Bounded per call, not per time (H3).
8. **§13.** Accurate when written, mostly, and now out of date. Changes are listed in M6.

## Method and its limits

- **`toy/hy.cpp`:** my toy of §8.2, §8.3 and §8.6-8.7 on real `e'` and `T_r` tables: N nodes, full mesh, a latched K, the coin, silent and always-NO peers, per-slot loss, lock-step or random order. It has no conflict sets, no cuts, and FINAL-out is terminal.
- **Copy of `sim.cpp`:** copied read-only (`d24de5ead9e480f6`) to my scratchpad and built there. The running simulator wasn't touched. My two patches, in the copy only: `simd` dumps per-node pair state, and `siml` applies the contract's rule that a lone body isn't a conflict item. These reruns use 10 seeds per cell and are model evidence only. Base-rule reruns reproduced the lane's figures (.627 and .111).
- **Hand trace and arithmetic** are labelled as such. No finding here ran on a node.

All paths are under `/private/tmp/claude-501/-Users-shammah-repos-lotus/61cd8ffd-454d-4c5b-854d-57df1fc8f9b2/scratchpad/v50/`.

---

## Blockers

### B1. Hold denial doesn't fail safe: the mark clears and the conflict disappears

**The sim's mechanism is right, by the text.** Trace of a denied node holding `a` that's offered `b`:

1. §7.3 `hold_limit`: `b`'s record ends and its ID enters hold backoff, which stops fetches until `HoldSpaceAvailable` or tip reset. `a`'s set is marked contested.
2. §8.5: `a` is out of `W`, and §5.4 condition 3 keeps it out of cuts. So far this is safe.
3. §5.5 item 4 releases contested marks and clocks at rollover.
4. `b` is untracked and backoff blocks a refetch, so no new `hold_limit` outcome can re-mark. §8.5's clock needs two tracked members. So `a` is an ordinary lone body, selected stored IN, and it re-enters `W`.
5. Its peers now hold or froze the other side. This is the no-holding stall §13 describes.

**Reproduced on my copy, then with a tip-long mark** (K=37, N=200, λ=10, 10 seeds per cell, denial to end of run):

| Denied | Split | v5: frozen (worst seed) | v5: off-chain runs, sets>1, dual | Mark to tip: frozen (worst) | Mark to tip: off-chain, sets>1, dual |
|---:|---:|---|---|---|---|
| 10% | 50 | not run | | .905 (.866) | 0, 10, 0 |
| 30% | 50 | .627 (.098) | 4, 10, **1** | .873 (.098) | 5, 6, 0 |
| 30% | 65 | .658 (.098) | 4, 10, 0 | .873 (.098) | 5, 6, 0 |
| 30% | 80 | .831 (.098) | 5, 10, 0 | .890 (.098) | 5, 6, 0 |
| 50%, 70% | 50, 65 | not run | | 1.000 (1.000), pair frozen nowhere | 0, 0, 0 |
| 100% | 50, 65 | .111 (.104) | 0, ≤2, 0 | **1.000 (1.000)**, pair frozen nowhere | 0, 0, 0 |
| 100% | 80 | .811 (.761) | 0, 10, 0 | **1.000 (1.000)** | 0, 0, 0 |
| 0% | 50, 65 | clean (v5a) | 0, 0, 0 | 1.000 (1.000) | 0, 0, 0 |

With a tip-long mark, no attacker cell got worse: at 10% and 20%, echo MATCH, echo DIFF, contrarian and random guess match the v5 figures (20 runs per attacker and share), with dual 0. So the sim's suggestion closes the all-denied case and removed the one dual freeze, in a small sample.

**Why partial denial stays bad, under either mark.** A denied node's root lacks the pair, while the holders' roots contain the winner. Only §8.6 exact-root matches score, so the denied node matches only other denied nodes. That's H2. At 10% denied, those nodes stop (`frozen_all` .10, frozen .905 is the other 90%). Around 30%, holders' support for their root falls to about 70%, which §13's own table prices at 292 rounds, so some seeds stall everyone (.098). At 50% and up, nobody reaches `a` with the pair in the root, the 30-round bound marks everyone, and all go on without the pair. So **denial hurts most between about 10% and 40%**, and a tip-long mark doesn't fix that band.

**The dual freeze (seed 8: 1 node on one body, 28 on the other).** It violates no argued guarantee. §13's argued claim is per node, and that still holds: a node never holds conflicting bodies in `O ∪ W`. §8.8 says outright that nothing bounds two honest nodes freezing different sets. No invalid block can result, as §13 says. It does falsify §1.5 item 11's "Denial fails safe", it ends the "No run of 7,068" evidence as an unconditional claim, and the 28 nodes then sit in §6.11's "froze the loser" row until the tip. It also runs against the owner's quote, since this is an honest network with no attacker staying split. Call it a **coordination-safety failure, not consensus safety**. I didn't trace seed 8's order of events. The text explains how `b` returns to `W`, and that's enough to need the fix.

**How cheaply an attacker fills H.** Hand reasoning from §1.5 item 11. Nothing is measured.

- **It needs no sybils.** The per-donor cap is by first donor, and §13 says cells disclose a held body to neighbours, who fetch from honest donors. Seeding one node fills others. So denial tends toward uniform, which is the 100% row, the one a tip-long mark fixes.
- **Bodies needed.** `H=max(16,M/64)`: 32 at M=2048, 1024 at M=65536. The limit of 3 per outpoint, including the mempool's, allows 2 held per outpoint, so `H/2` outpoints: 16 or 512. The 32 MiB limit can be filled sooner, since a held loser can be large.
- **Fees.** A held loser never pays, so **fee-rate priority costs nothing**: set the mempool side at floor and the held side as high as you like. Only the mempool side pays, and only when mined, about 3 to 100 kB of floor-fee transactions per fill. Fee-rate displacement therefore can't protect a real pair.
- **Duration.** It only has to be full when the target pair arrives, so one burst per attack. Held losers free up as they reach FINAL-out, in about 60 rounds in v5a, so holding it full costs that much per minute.
- **Budget route, with no coins.** The script budget is "charged before script checks", node-wide and per donor, and "exhaustion draws `hold_limit`". A body spending any public outpoint with a bad signature has a mempool conflict as its only refusal so far and costs script work. A sender loses only its donor marks. The node-wide rate against the per-donor rate is unspecified. **Worse, a budget refusal has no matching event:** `HoldSpaceAvailable` means "a slot frees", so if H isn't full, nothing clears that backoff until tip.

**Rule that closes it.** Proposal, in order:

1. **Mark for the tip.** A `hold_limit` mark, and I'd say the bound's mark too, survives rollover and idle cuts, and clears only at tip reset or when the refused body is actually tracked. §5.5 item 4 drops "contested marks and clocks". Key the mark on the named body's spent outpoints, so a lone body keeps it. §8.5's last sentence about a new clock per rollover goes, and T38 changes. Model: above. It also removes §13's "one pair can cost 30 rounds per epoch" and "after a rollover each node's first-seen side starts again".
2. **An exit for a body the network has decided.** A tip-long mark must not stop a denied node that holds the winner. Let a marked member keep gaining item evidence, and let reaching FINAL-in at gate `g` lift the mark. §8.5 already gives a FINAL-in member immunity. It needs 31 of 37, which a hostile share can't supply alone. Not modelled.
3. **`HoldSpaceAvailable` also fires when a script budget refills after refusing,** or budget exhaustion gets its own refusal reason, one that makes no mark. The second is safer: a transient budget refusal shouldn't remove a pair for the tip. Otherwise the no-coin route buys a tip-long mark.
4. **State the residual band in §13.** Partial denial from about 10% to 40% remains. Closing it needs a denied node to vote on a body it can't hold, which §13 currently rules out, so that's an owner question.

### B2. Catch-up can't build a run at ordinary round lengths, and can't reach `a` at small K

**Scenario A, the serve interval.** §6.11: "A connection polling `mode=2` within `catchup_serve_interval` of its last one, starting value 1 s, draws `resource_limited`." Nothing spaces a catching-up node's rounds, except the 10 s standing case. A round's normal duration is `4×t`, 200 ms at 50 ms RTT. An abstention measures nothing, and it isn't in `U'`, so the duration doesn't grow. §8.6: "A round without success also clears" the run, and a run needs at least 3 consecutive successes.

**Arithmetic** (`catch.py`; every peer honest and answering; K-1 slots after the probe; a peer can serve only if not polled in the previous second):

| D, K | Round 50 ms | 200 ms | 500 ms | 1 s |
|---:|---:|---:|---:|---:|
| 38, 37: P(root can succeed in a round) | 0 | 10^-136 | 10^-27 | 1 |
| 100, 37 | 10^-79 | 10^-10 | .53 | 1 |
| 200, 37 | 10^-30 | .013 | .997 | 1 |
| 500, 37 | 10^-7 | .93 | 1 | 1 |
| 1024, 37 | .06 | 1 | 1 | 1 |
| 20, 19 | 10^-293 | 10^-59 | 10^-12 | 1 |

These are probabilities per round, and a run needs consecutive rounds. At small D and fast links it never freezes, so by §6.11's Exit it never leaves. The 1 s column is a boundary, and jitter breaks it at K≈D. There's also an ambiguity: if "its last one" includes a refused poll, a poller at under 1 s spacing is never served at all.

**Scenario B, the probe.** "The first drawn slot sends an ordinary prefix poll as a probe." A probe at a mismatched prefix abstains, and every count stays against K, so the top `y` is K-1. At K=3, a=3 a catching-up node can never reach root success. So T43 and T45 can't pass on T7's topology. At K=4 to 7 it removes half or more of the slack.

**Fix.** (a) A catching-up node opens rounds no closer than `catchup_serve_interval`, and the responder allows a small margin. (b) Exclude the probe slot from the round's K, or draw the probe as an extra slot outside K, as repair does. (c) Say that a refused poll doesn't restart the interval. (d) Exit also needs thought: an idle node, or a superset whose extras nobody selects, can't freeze, so it stays in catch-up until the tip by design. State that this costs K-1 `mode=2` polls per round for a tip, and consider exiting on a probe alone when `W` is empty. No model tested these. The simulator's catch-up has no probe or interval, so it can't show this.

---

## High

### H1. K latched above D: one silent or dissenting peer sheds all of `W`

**Scenario.** K latched at 37 on a node with 40 peers. Churn takes D to 24. §8.1 lowers K only at `D<t_in(37)=24`, so K stays 37. Then `y<=24`. A stored-IN item counts IN only at `y>=24`, which means every one of the 24 peers. One silent peer gives `y=23`, so `y+n>=a` and it counts OUT. Three rounds of that take the item OUT. At D=25 it takes two, and so on. §8.1's stated reason, "a unanimous sample could no longer keep an item IN", is the wrong test: it should ask whether a normal sample can.

**Toy** (`hy`, K=37 latched, 8 items, 30 seeds, 800 rounds; frozen fraction):

| Case | K=37 latched | K=D (24) |
|---|---|---|
| D=24, one peer silent, or one always NO | **0.00, all items FINAL-out** | 1.00 in 2 rounds |
| D=25, 2 silent; 1 silent | **0.00**; 1.00 but 262 rounds | not run |
| D=24, 1% per-slot loss | **0.00**, 8.6 flips per node | 1.00 at 2% |
| D=25, 1% / 2% loss | .78 / **.00** | 1.00 at 2% (K=D=26) |
| D=27, 5% loss | .85 | 1.00 (K=D=28) |
| D=29, 32, 19% loss | **.00**, **.42** | 1.00 in 15 to 22 rounds (K=D from 24 to 30) |
| D=37, 19% loss | 1.00 in 11 rounds | |

19% per slot is what §13's "10% loss" is in the model. So K latched at 37 with up to 8 peers lost fails under the loss the model calls ordinary. This outcome isn't a stall in the sense of a split: it's `W` shedding, then re-voting after each idle cut, every round, until the tip or until K re-latches at the next performed cut. K does re-latch at a performed idle cut, so a node that sheds all of `W` and cuts recovers K quickly. That shortens the exposure, and I didn't model it. A node with a nonempty `W` that keeps a stored-IN remainder stays latched. D13's own reason for latching still holds, so don't remove it.

**Fix.** Lower K when `D - t_in(K) < floor(D·beta_max)`, below D=29 at K=37: a sample that could still lose a fifth of its answers and keep items. It clears runs in that band, which is D13's cost, and only when D falls that far. It doesn't cover 19% per-slot loss at D from 29 to 36. Alternatively count OUT only on actual NO evidence (`n > K-t_in`), which covers that and also removes the silence statement, but the model ran the other rule. Either needs a simulation at fixed D, which the model can't do yet because its K is fixed.

**The 14-silent sentence.** Acceptable for `n=K`, and it needs correcting otherwise: "exactly 14" counts unsampled places, so at D=K-j it's 14-j. At 45-60% silence on a large D, `y+n>=a` is rare but mostly `y=23`, so silence does net against IN there. By then root success has already stopped, so that costs nothing further.

### H2. A node apart from its peers doesn't freeze "the rest": three §6.11 rows and one §13 sentence

§8.6 scores only a MATCH on the captured root, and §6.11's responder gives MATCH only on a root equal to its working root or a retained `ρ(O_e)`. Roots cover the whole set. From that, by hand:

- **Froze the loser.** It has `a`, peers `b`. Its cumulative root always contains `a`, and theirs `b`. So no MATCH, no root success, no freeze, unless at least `a` peers also froze the loser. "The node stays in catch-up and appends what isn't in the conflict's cone" can't happen. **So this node freezes nothing further until the tip.** That's bounded and valid, since block validation is unaffected, and a miner there falls back. But the row, T45's "other items appended", and your question "goes on freezing unrelated traffic" all get the same answer: it doesn't.
- **Denied minority.** "Its contested set stays out, it may freeze the rest." Only while the holders' roots also lack the pair. Once a holder's `W` has the winner, the denied node's root differs from it. Model at 10% denied, tip-long mark: the denied 10% freeze nothing more (`frozen_all` .10). §13's "a stall for that pair, not for `W`" is false at that node.
- **Superset with an unselected extra.** The row says this already ("stays a superset"). Its effect is the same: no more freezes.
- **Unrelated traffic in these cases** reaches them by host relay, and they can still mine by ordinary selection.

**Fix.** Correct the rows and T45: "freezes nothing until the tip unless at least `a` peers share its root". If the owner wants a node to keep freezing after that, it needs a per-prefix-free item path, which is a design change. The owner's quote about remediating a losing prefix is met only for subset and compatible cases.

### H3. Reply peels are bounded per call, not per unit time

§12: "Reply peels draw on no budget, since a reply needs an open slot, so a peer gets at most one first peel per slot, and a round at most K, plus §6.7's retries." §6.7: "Touched replies are retried in poll order until none is dirty", with "work per call" bounded by retained replies times one plus `Ref` changes.

The per-call bound is correct, and the sort-and-merge form fixes the quadratic. But a retry is triggered by local admissions. A hostile slot retains an incomplete reply of `max_cells` until round end. Any `Ref` change that touches it, nearly any, since a 2 MB reply covers every ID's schedule, re-peels it on a transient copy, in the next `apply`. So:

`work/s ≈ retained hostile replies × admissions/s × cost of one peel attempt`

One attempt at M=65536 is 74,892 cells copied and up to 40,000 claims peeled. It is unmeasured in the fixed form. Assume 5 to 20 ms by comparison with the review's figures. At 20% hostile (7 slots) and 100 admissions/s, that's **3.5 to 14 core-seconds per second** on the single owner thread, and the attacker sends only one 2 MB reply per slot per round. First peels alone are 7 × 5-20 ms per 200 ms round, or 18 to 70%. These are estimates, not measurements. At M=2048 they're small, as the review found. §12 says budgets must be remeasured, but it says "The claim limit keeps this bounded in any case", which is the per-call bound.

**Fix.** Limit retries per retained reply per round: at most `1+log2(Ref changes)` attempts, or retry only at a timer tick, or draw retries from a per-peer budget. Rescue "adds no observation", so deferring it costs only fetch latency. This doesn't change consensus-relevant behaviour, though it does change which call starts a fetch, so it must be fixed in the text for determinism. Add T-numbers for a hostile retained reply under an admission stream, and measure it on the fixed form.

---

## Medium

### M1. Catch-up's trigger misses the larger side of a split

The trigger is `>K/2` mismatch, but root success dies at `>K-a`, which is 15 at K=37. The band between doesn't trigger. By calculation at K=37, with a compatible prefix split:

| Other-prefix share | P(y≥a) in a round | P(>K/2 mismatch) | Rounds to 2 in a row |
|---:|---:|---:|---:|
| .30 | .89 | .005 | 36,000 |
| .35 | .71 | .030 | 1,144 |
| .38 | .56 | .068 | 232 |
| .40 | .46 | .108 | 95 |

At .35, support for a run is in §13's "1.7 million rounds" territory, while the trigger takes over 1,000 rounds. The smaller side does trigger and appends, so a compatible split heals if it can complete catch-up (B2). A conflicting split doesn't, and the larger side gets no diagnostic at all: `prefix_isolated_rounds` also counts only `>K/2`. **Fix:** trigger and count at `> K-a` mismatches, sustained for the existing 2 rounds, or a longer window to avoid false entry. Check against the 60 s rule's wait.

### M2. `conflicting_body` isn't defined when the core doesn't track it

The field and the event fit §1's pattern, and `apply` stays deterministic: both are transcript input, and a stale `HoldSpaceAvailable{}` only clears backoff, which causes at most a refetch. But:

- **A named body not yet tracked.** The journal delivers `TxAdmitted` after the outcome, or the mempool member is untracked by capacity or parent closure. §7.3 says the outcome "names one tracked body", and nothing says what happens if it isn't. If this is `host_contract_error`, a race produces false errors, and `no mutation` loses the mark. Propose: an unknown key records the mark against the outpoints, or the host holds the outcome until the journal catches up, as item 6 does for resync.
- **No tracked conflict at all.** The host must then use another reason. Say so.
- **`hold_limit` with no name** is already illegal, but `conflicting_body` on another reason isn't stated as illegal. §7.3's "any other illegal combination" should list it.
- **A singleton's mark.** §8.5 defines a set's clock from two members, and the mark on one tracked body needs to apply to a one-member set. It's implied by "a later body joining the set takes it". Say so outright.

### M3. Eviction through hold and drop: cheap, but only over the attacker's own cone

The drop runs only after `Frozen` with a holding-only member, so a third party needs votes for a body that spends its target's input. Signing needs the key, so **a stranger's unrelated transaction can't be evicted** by hand reasoning, unless policy permits malleating its witness: a variant needs only the same TxId, and passes "consensus and policy". If any standard script is malleable, a third party can also make that transaction a conflict set for up to 30 rounds per epoch at no cost. I didn't examine script policy here, and it should be checked.

Over its own cone the attacker's cost is one floor-fee winner, and this is stated: "A floor-fee winner can displace a high-fee loser and its descendants". Anyone building on its unconfirmed output is exposed, as under any double spend. Two gaps:

- **Step pacing.** Each step takes the chain and mempool locks, and nothing spaces steps. A cone of M entries is M/64 lock pairs, 1024 at M=65536, as fast as the worker runs. State a yield or pacing rule. No measurement exists.
- **The one-shot count.** "A body that left doesn't free its count." Does re-entry of the same displaced body count again? If yes, an attacker outbidding (free, see B1) twice exhausts an outpoint's count, and the winner can never be held at that node for the tip. Say it counts distinct bodies.

### M4. Small K: the formula works, but 4 to 6 have no fault margin and K=6 is odd

For K in 3..64 (`form.py`, exact rationals): `t_in=K` at K=3 to 6, `t_out>=a` only at K=4, `t_in=t_out` nowhere, and `g<t_in` only at **K=6** (a=5, t_in=6, g=5), where an item can go FINAL-in on rounds that also count against it. That's harmless, since FINAL-in sets IN. K=7 and up keep at least 1 failure.

At K=4, 5 or 6 with `a<K`, **one silent peer sheds every item**, where v4.5 would have frozen: `y=K-1>=a` and `y<t_in`. Toy: frozen 0.00 at K=D=4, 5, 6 with one silent, and 1.00 in 2 rounds at K=7, 8. §8.1 says K of 8 or more is the floor for tolerating a silent peer, so it's in the letter of the text, but the text doesn't say a fault now sheds rather than merely blocks. State it, or use `t_in=min(K, a+1)` only when `K-a>=2` and otherwise `t_in=a`. Only K=37 is simulated, as §8.2 says.

### M5. Hostile peers can hold repair capacity

§6.12 stops one peer holding every slot, but not a share of them. `root_vote` is free, and at 20% hostile 7 of 37 slots beat the 5 reporter threshold each round. Reporter choice is `bounded` among reporters, so with few honest reporters, hostile ones take most of the 4 slots. Each repair lasts up to `log_16 M` steps at up to `max_round_duration`, about a minute at most per repair. Bounded, and no safety effect. A real collision can wait for many minutes. Add this to §13's repair note. T50 lists "a peer occupying repair capacity", and should cover a share. Hand reasoning only.

### M6. §13 must change

**Stands.** I checked these against raw results: the 10% and 15% rows, except as below; the contrarian and random-guess rows; `off_chain` at 26/23 (4 of 36) and 28/21 (1 of 54); 30% echo (4 runs); the Double-spend paragraph's 48+24 runs, one final prefix, and the bound-50 cell (.16, two sets); the losing-node table (0.254, 0.106, 0.91 to 1.00, t90 3 to 12, 0.89 to 0.98); the band and .156 claims; and the arithmetic of FINAL-in lengths 5, 4, 3 at `y=31`, 32, ≥33.

**Must change:**

| § 13 text | Evidence | Change |
|---|---|---|
| "The exact candidate … was never run" | v5a and v5b now run it | Replace, and state v5a's clean honest cells (frozen 1.00, dual 0, off-chain 0, splits 50-90%, repeated splits, loss to 10%) |
| 10% row | v5b: nine attackers, 1.000 in every seed, off-chain 0/720 | Claim holds in the model at v5's rules. Replace the 0.90 note, which was `frozen_all` on three seeds |
| 20% echo "1.00, latency to 38"; "cures echo at 20%" | That table is conflict-free. With a conflict, echo DIFF at 80%, λ=10 has seed 1 at .073; echo MATCH at λ=1 has worst .863 and 6/30 off-chain runs | "Mostly cured": state both |
| "never at 24/19 (90 runs)" | v5b: 22 of 720 runs off-chain at 20%, none at 10% | Remove. It was true of the conflict-free cells only |
| 20% "Others tested: Not listed here" | Raw at 24/19: NO to latency 179, silent to 121, frozen 1.00 without a conflict. With one: worst seeds .03 to .06 | List them, and see below |
| Bound: "So the rule pair needs both changes" | v5b: the mark fires 0 to .2 per node. The cited no-bound cells (`q10`) have cap 0 and no preferred member, not "the bound alone removed". I can't find a source for "0.45 to 0.87": 25/19 and 26/19 no-bound cells read .16 to 1.00 | Say what ran. The bound's need at 24/19 isn't shown. My B1 runs do show it matters under denial |
| "No run of 7,068 …" | Raw now has 7,108 flip runs across `q10` and `v5`. All print `dual_groups`, 0 of them dual. v5a adds one dual under denial | Keep the number with its scope, and add the denied cell |
| Replacement ("counterfactual") and no-holding rows | `dual_groups` wasn't printed there and defaulted to 0 (confirmed: `conflict37` and `band` have the field 0 times, and `h2h`'s replace rows 0 of 290) | I found no §13 sentence claiming no dual from those rows. The nearest is `q7_k37.txt`'s dual column, which must not be cited |
| "26/19 (1 of 660)" | I count 1 of 615 at 26/19, cap 2, gate 31, echo modes 0, 7, 9, flips included | Check pooling. Doesn't change the point |
| "Denial fails safe" (§1.5), "a stall for that pair, not for `W`", "If the contested pair was all of `W`…", "Each rollover starts a new clock" | B1, H2 | Rewrite with the rule chosen |
| Band and losing-node tables | Holders are assigned per node at random, so each row is the nominal split ±3 points at N=200. The model has no retry in a round, so "10% loss" per message is 19% per slot | State both |
| "up to ±30 points at 10 seeds" | Not clear what it means next to the above | Reword |

Placeholders are marked adequately: `catchup_*`, `repair_*`, `H`, the per-donor limit and `loser_step_limit` all say "unmeasured" or "starting value", and `contested_bound` says `[SIM]`.

**The 20% NO and silent stall you asked about: mostly a model difference, and the contract's text is better.** Same seed, every split, no conflict 1.00, and catch-up or a tip-long mark changes nothing. End state from `simd` at silent, seed 1 (160 honest nodes):

- 36 froze the batch of 151 and went ahead, with the pair in neither that batch nor their root.
- 59 behind, contested, `W` equal to that batch. They can match the ahead group's retained root. 95 nodes, 47.5% of all.
- 65 behind, not contested, `W` = batch + one body. These 65 never saw the other body, because its holders keep it in `U`, which isn't disclosed. So their clock, which needs two tracked members, never starts. Their root is a third root. 32.5%.

Neither root gets near 62%. The 65 stay because **the model treats a lone body as a conflict item**: `y` of about 12 and `n` of about 17.6 are both under `K/2`, so no counter moves, and it stays preferred. §8.2's "Differences from the model" says the contract differs: a lone body is under hysteresis, where `y+n>=a` and `y<t_out` count OUT and it leaves `W`. Patching only that (`siml`, 10 seeds, λ=10, 50%):

| 20% attacker | v5b | `siml` |
|---|---|---|
| Silent | .906 (worst .062) | **1.000 (1.000)** |
| NO | .835 (worst .033), 2 off-chain | **.998 (.988)**, 0 off-chain |
| Echo DIFF | .997 (.971) | .881 (.083, next .75), 0 off-chain |
| Honest | 1.000 | 1.000 |
| 30% denied | .627 | .760 (.098), still 1 dual |

So the simulation should adopt the contract's rule before anyone cites these stalls, and that's the sensible next rerun. Echo DIFF moved the wrong way: at 80% with the patch and a tip-long mark it reads .815 with two low seeds (.06, .09), against v5b's .907 with one. Two cells at 10 seeds can't separate that from noise, but don't assume the patch is free. With the patch and a tip-long mark, silent stays 1.000, and denial matches the tip-mark column of B1 (.905, .873, 1.000, 1.000). The underlying condition is real, however, in a smaller form under the contract: a body held only in `U` isn't disclosed, so nodes differ in whether they know of a conflict, and with 20% silent the margin to 62% is 18 points. Any lasting minority root below that stalls the rest. The separate `catchup=1` run at NO seed 4 went from .316 to .036, on the model's catch-up, which isn't §6.11. One run, so I note it only.

One route remains by reasoning, not observed: a FINAL-in member makes a set immune to the bound, so a pair can stay in `W` with no limit while the root can't reach `a`. It's worth one sim cell, since §8.5 claims a hostile share can't hold the rest of `W` back beyond the bound.

---

## Low

- **L1.** §6.9's late frame needs a length rule: "offsets 74-81" implies at least 82 bytes, and the text doesn't say that a shorter frame is ignored.
- **L2.** §8.3 keeps a table built for gate `a` and says so, which is fine. `T_r` for the FINAL-in side is conservative. No action.
- **L3.** `HoldSpaceAvailable{}` carries no tip context, so §11.5's stale rules don't apply and it can clear a new tip's backoff. Harmless, one refetch per ID at most. Say so.
- **L4.** A 2:2 conflict at K=3 relies on the coin or the 30-round bound. The coin text applies to "each item", so it covers conflict items, by hand. Not modelled.

---

## What I tried to break and couldn't

**Reversed hysteresis: no stable honest oscillation.** Mean field (`mf.py`) gives one unstable separatrix near 0.61 (0.65 to 0.70 at 26/19), with everything above going to all-IN and below to all-OUT. The toy agrees at N=38, 100, 200, lock-step and random order: splits resolve quickly (5 to 9 rounds to freeze where they freeze), flips at most about 2 per node, and shares at 0.60 to 0.65 go either way by seed. A body below about 61% support is shed network-wide and returns by the return step. N=38 at 65% resolves OUT deterministically, by the swap at D=37. The cap of 2 is what makes it quick. The toy has only one kind of noise. The model's echo and contrarian results stand as they are.

**Gate and table.** §8.3's induction covers paths with `Y_i>=a`. The gate removes paths, and monotonicity holds. Nothing in `M_r`, `T_r` or `e'` reads `t_in`, `t_out` or a counter, so the digest and bytes can't change. FINAL-in lengths recomputed from the table: 146×5=730≥721, 177×4=708≥660, 213×3=639≥595, correct. More clearing of runs means more run starts per tip, and the budget is per run start, but starts were already bounded by rounds. §8.8's 3000 figure is an illustration.

**The removed sentence, "single threshold for every role".** §8.3 now names every role: FINAL-out, root, deadline, doubling and vote floor at `a`, and FINAL-in at `g`. §6.9 says `a` is the only count it uses, and I found no other use of "success" that needs a different one. No hole.

**The coin.** Toy, zero jitter, lock-step, `n=D`: without the coin K=3 (2:2), K=19 (10:10), and K=5, 7, 9, 15, 37 all lock, flipping every round for 3000 rounds. With it, every one of 30 to 200 seeds resolved, mostly in under 10 rounds, and unanimity OUT is usual: 74% to 83% of the time, after which the body returns through the return step. A deterministic scan shows the half split is the only swap cycle at K=D: `s` and `N-s` both in `[t_out,t_in]` with `N=K+1` needs `s=N/2`. **At D=K+1 and K+2** there's no lock with or without it, and no coin is drawn. Safety by hand: a skip equals a lost round, runs are read nowhere, and §8.3 reads no counter. I agree. It still hasn't run on a node.

**B2's late record.** Slots match first and poll IDs aren't reused, so a record can't vote or touch a slot. A peer only learns its own `poll_id`. A record is cleared on use, so replay does nothing. A peer can only raise its own estimate, and moving the a-th smallest takes `K-a+1`=15 of 37 peers, above any claimed share. The duration stays capped. Oldest-stands works for a reply slower than two rounds, and a dead record is replaced after `max_round_duration`. No fault found.

**Fetching a fabricated ID into `W`, double FINAL-in, a node holding conflicting bodies:** no path found. v5b: dual 0 and double FINAL-in 0 in 1440.

**Repeated independent splitting** is fixed in the model: v5a `conf_every=100`, fixed and independent, frozen 1.000 and pair resolved, in honest cells. The denial case is B1.

**Peel form.** `O(c log c + |Ref| + h)` matches the review's fix. H3 is about the rate, not the form.

## Provenance

Scripts, under `/private/tmp/claude-501/-Users-shammah-repos-lotus/61cd8ffd-454d-4c5b-854d-57df1fc8f9b2/scratchpad/v50/`: `toy/hy.cpp`, `toy/form.py`, `toy/mf.py`, `toy/c1.sh`, `toy/c2.sh`, `catch.py`, `raw2.py` to `raw8.py`, `simcopy/` (`den.py`, `r2`, `r3`, `r4`, `r5`, patches in `simd.cpp`, `siml.cpp`).

---

## v5.1 delta

Reviewed daemon `3b0d444998` on `snowstorm/node`, against the archived v5 span, with the extracted span's hash checked (`40a7943f...`). Line references are to sections of that text.

### Verdict

**Most of v5.1 is right and can be built. Two parts still don't do what they say.**

1. **Denial is now far cheaper than §13 prices it.** One outpoint and four signatures put chosen nodes under a mark until the tip, with no filling of `H`, and a freed slot doesn't recover them. At 20 to 25% of nodes, the whole network stalled in 2 to 5 of 10 model seeds.
2. **Catch-up's arithmetic is fixed, and it still doesn't finish under traffic.** A node in catch-up deadlocks on IDs it retired, and its rounds are too slow to hold a root steady while peers move. In the model, a 10% minority that froze a subset froze nothing more from about 2.5 tx/s.

The marks are a real improvement: with no denial nothing regressed, and up to 16% denied, where denied nodes hold both bodies, the FINAL-in lift brought every node back in the model. `K=min(K,D)`, the retry rate and the changed ready rules hold. H2's outcome is stated honestly and is unavoidable as stated, with one understated cost.

### Evidence, and how far it goes

- **Model.** My copy of the simulation lane's `sim.cpp`, taken during this review. Its `v51` option has the marks, lifts and row 2, and `catchup=3` has §6.11's trigger, probe, exit and pacing. I read those parts against the text and they agree, but nobody else has reviewed them, and §13 rightly says that no result for them is in the contract yet. It runs K=37, N=200, a full mesh and one tick per round.
- **My patches**, each a line or two: `fourth` (below), `cu_nofo` (no FINAL-out during catch-up), `cu_noidle` (no exit on `W` empty) and `cu_thr` (another trigger count). Copies are in `v51/sc` under the session scratchpad. The lane's files weren't changed.
- **Tick mapping.** `cu_pace=5` means 1 s catch-up rounds against 200 ms normal rounds, the example §12 uses. Normal round length is unmeasured, so this ratio is an assumption.
- **Scale.** 4 to 10 seeds per cell. No node ran any of this. Items marked "by reasoning" weren't run.

### New findings

#### N1 (blocker). A fourth body marks chosen nodes for four signatures, and they can't recover

§1.5 item 11 says "A body over this limit draws `hold_limit`", and §7.3 then marks each listed outpoint until the tip. The one-shot limit is 3 distinct bodies per outpoint.

**Attack.** The attacker spends its own outpoint four ways. It discloses bodies 1 to 3 to everyone, or lets cells spread them, and discloses body 4 only to the nodes it picks. Those nodes refuse body 4 and mark the outpoint. A refused body isn't active anywhere, so no honest node discloses it, and the rest of the network never sees it. That gives exact control over who is denied.

**Why they can't recover.**

- The lift at §8.5 needs a `TxAdmitted` that *gives* the outpoint two tracked spenders, and it already has them.
- `HoldSpaceAvailable` doesn't help: the count doesn't free when a slot does, so body 4 is refused again and "the mark stands". §6.11's denied row and §13's "A denied node recovers when a slot frees" are false on this route.
- Only FINAL-in lifts it, which needs 31 of 37.

**Result in the model.** `fourth=1` keeps both bodies at a denied node and sets the denial bit. Rate 10, 10 seeds per cell:

| Nodes denied | Mean frozen, starts of 50% / 65% | Seeds where everyone stopped (about .11) | What happens |
|---:|---:|---:|---|
| 10%, 16% | 1.000 / 1.000 | 0 of 10 | FINAL-in lifts every denied node. **This is exit 1 working** |
| 20% | .738 / .823 | 2 of 10, plus .31 and .84 at 50% | Holders rarely reach `g`, so some hit the bound while others gain FINAL-in |
| 25% | .624 / .543 | 4 of 10, plus one at .16 at 65% | Same, with `off_chain` nonzero |
| 30% | .980 / .963 | 0 of 10, worst .84 | Bound marks most nodes, and all-nodes frozen is .56 |
| 35% | 1.000 / 1.000 | 0 of 10 | Bound marks everyone, and the pair freezes nowhere |

The stall at 20 to 25% is §8.5's "exception reached by reasoning and not observed": a FINAL-in member makes a set immune to the bound. It's now observed, and it stops unrelated traffic everywhere. The model has no tip, and its horizon ends 650 ticks after the pair, so the stall lasts at least that long.

The standard denied cell, where a denied node holds only its first body, gives a similar shape: .90 to .96 per seed at 16%, since a node holding only the loser can't lift, with 2 of 6 seeds stopped at 20%, and 2 to 4 of 6 at 25%.

**Cost.** §13 prices a fill of `H` at 16 to 512 outpoints. This costs one outpoint per pair, reusable next tip if not mined, plus a connection to each target. §13's "Treat denial as reachable by a modestly funded attacker" undersells it.

**Candidate fix, for the author.** The mark exists because a node can't vote on a body it can't hold while its own side stays in `W`. With two or more tracked spenders that isn't the case: the node votes on a real conflict set, and the bound covers it. So list only outpoints with fewer than two tracked spenders, and treat a refusal with an empty list as a nonpunitive refusal with no mark. Cost: `conflict_outpoints` "nonempty" changes, and a fourth body the network favours stays out of reach at nodes that refused it. Only the attacker can make such a body. A denial by a full `H` against a lone body is unchanged, so this removes the cheap route and not the §13 band. Reasoned, not simulated beyond the fact that everyone then holds both.

#### N2 (blocker for §6.11's completion claim). A catch-up node deadlocks on an ID it retired

An ID that reaches FINAL-out at a node is retired "until rollover or an idle cut" (§5.1's table). §7.1 row 1 does nothing for a disclosure of a retired ID. A catch-up node with `W` nonempty gets neither rollover nor idle cut until it freezes, and it can't freeze because its root lacks that ID.

**How it retires them, by reasoning.** That they are retired is observed, the route isn't traced. The node learns `x` from one peer while most peers still have `x` in `U`, since arrivals wait for the next cut. Those peers vote NO. A normal node rolls over within a few rounds, before an OUT run qualifies, and gets `x` back. A catch-up node never rolls over, so every such ID has time to finish its run.

**Traced in the model.** At a 90% / 10% subset split, rate 10: the four stuck nodes I dumped each lacked 485 to 528 IDs a majority node had frozen, **all of them retired**, none open or pending, with no extras. The run looked the same 400 ticks after traffic stopped. With FINAL-out suppressed in catch-up, at catch-up rounds equal to normal rounds:

| Subset share, traffic per tick | As written, side frozen | No FINAL-out in catch-up |
|---|---:|---:|
| 10%, rate 1 | .396 | 1.000 |
| 10%, rate 10 | .000 | 1.000 |
| 5%, rate 10 | .075 | 1.000 |
| 20%, rate 10 | .994 | 1.000 |

I didn't trace why the 20% side escapes as written.

**Fix candidate:** during catch-up an OUT run moves stored preference and doesn't retire. FINAL-out decides nothing a root depends on, so this seems low in risk. Alternatively, row 1 could reactivate a retired ID that a `mode=2` reply lists.

#### N3 (high). Catch-up rounds can't hold a root while peers move

§6.11 spaces rounds 1 s apart and leaves §8.6 alone. A round where `W` changes clears the run (§8.7 step 4). A root run needs at least 3 rounds. So a catch-up node needs about 3 s in which nothing new enters its `W`. Peers keep freezing, and it keeps learning, fetching and voting those IDs in.

**Result in the model,** with `cu_nofo=1` so that N2 isn't the cause, and `cu_pace=5`:

- With the standing interval: 10%, 5% and 20% subset sides froze 0.00, 0.00 and .00 to .18 at rates of 1 and 10 per tick.
- With no standing slowdown, 10% side, rates .2 to 10: it reaches 1.00, but the last tick when roots differ is 602 to 635. Arrivals stop at 600. **So it converges only once traffic stops.** With the standing interval, the 100 ticks left aren't enough, since 3 rounds take 30 s.
- With N2 unpatched and the standing interval, at 10%: 1.00 at rate .05 per tick, .50 at .2 and 0.00 at .5. At the assumed 200 ms, that's 0.25, 1 and 2.5 tx/s.

**What this means.** "Fetches `C`, appends it, and reaches their root" holds in a quiet network and not at load. A fix probably has to give the node a fixed target: in catch-up, admit to `W` only IDs a responder reports as frozen, and leave working-set IDs until after a freeze, so that a retained overlay root can match three times. Untested. The owner's remediation requirement isn't met at load for the rows §6.11 says it covers.

#### N4 (high, one sentence). Nothing says `hold_limit` comes after validation

§1.5 lists Entry, the limits and the script budget without an order. The script budget is "charged before script checks", and §13 says that bodies "with a bad signature spend script budget". An implementer will naturally test a cheap count or `H` before running scripts.

**If so:** once `H` is full, a bad-signature body spending a victim's outpoint draws `hold_limit`, which marks that outpoint until the tip. That's a mark on a stranger's transaction, with no key and no cost, which is what §13 says `hold_budget` removed. §7.3 requires "a hash", and the core can't tell.

**Fix:** `hold_limit` only after the body has passed consensus and policy validation, and a body that can't be validated for lack of budget draws `hold_budget`. Add a host-level case.

#### N5 (medium). Exhausting `max_indexed_inputs` is a new denial route, but an expensive one

**What's new.** Marks and clocks share one table of 16M records, never evicted before the tip and with no donor quota (§12). A `hold_limit` "charges no donor".

**What exhaustion does.** New marks aren't recorded, so a denied node keeps a lone body in `W`, which is v5's B1 back again. §8.5 and §7.3 say only that "a new mark isn't recorded". §12's "refused and counted" covers clocks too, so a new conflict set gets **no clock and no bound**, and an unresolved pair can then hold `W` until the tip. The text doesn't state this.

**Price, by hand.** A record needs an outpoint spent by two tracked bodies, or listed in a refusal.

- A 32 MiB body holds about 300,000 inputs at about 100 bytes each, under the `max_inputs_per_body` default of 1M. So 16M records need about 53 such pairs per tip, about 1.7 GB of held bodies to each target and the same again on the mempool side.
- It needs 16M outpoints, once. They're reusable each tip if not mined, since a held body pays nothing. At 34 bytes an output that's about 544 MB of floor-fee block space.
- It needs 16M script checks per tip at the target, which the script budget limits. That budget has no stated value, so I can't say whether this is reachable. At a 10-minute tip it needs a sustained node-wide rate of about 27,000 per second.

If N4 isn't fixed, a single bad-signature body lists all of its inputs, and the script cost disappears.

**So:** a real route, not cheaper than filling `H` at default limits, and aimed at removing the bound and not at denial itself. **Fix candidates:** state the clock's behaviour at the limit; give the table a per-donor share; and at the limit stop admitting held bodies that would need a record, so that the failure is the refused side and not a pair with no bound.

Separately, `max_indexed_inputs` is called "derived", and the mark table inherits whatever a small M derives. Check that at small M.

#### N6 (medium). A recovered denial can be re-marked at once

§8.5 says a lifted set's "clock starts there, unless one is already running". Clocks last until the tip.

**Case:** `a` and `b` tracked at round 0, so the clock starts. `b` is displaced from `H`. Its refetch is refused and sets the denial bit. A slot frees at round 40 and `b` is admitted. The denial bit lifts, the clock is already past 30, and §8.7 step 3 sets the bound bit at the next round end, which admission can't lift.

So §6.11's "the mark lifts (§8.5) and it rejoins through the first row" is false whenever the pair was once tracked, unless FINAL-in follows. An attacker who can displace `b` can arrange this. Hand reasoning. Decide whether this is wanted, and then restart the clock on a lift or correct the row.

#### N7 (medium, model only). A 30% subset still stalls everyone at load

At a 70% / 30% subset split with no attacker, every side froze about .41 at rates of .2 to 1, and individual seeds .01 to .05. Lowering the trigger to more than 5 slots helped at rate .2 (.98) and less above it (.67, .83). Always polling cumulatively gave .98 and .86.

The cause: the majority gets `prefix_mismatch` from the minority's 11 of 37 slots until the minority freezes, which is below the `> K-a` trigger. So it runs at y≈26, which needs 97 rounds (below), and its traffic keeps clearing the run. §6.11's subset row doesn't describe this. How often real nodes reach a 30% subset is unknown, and the seed scenario constructs it directly. This is the M1 question from the other side. `> K-a` is the right test for "no success possible", and the wrong one for "success too slow to occur".

#### N8 (low). Smaller points

- §6.8 still says "Probe mode is used only with no prior prefix and no usable history for the epoch. Once a prefix exists, the epoch never returns to probing." §6.11's probe contradicts that, and a test built from §6.8 would assert the wrong thing. Limit the sentence to sizing.
- A probe and a `mode=2` poll go to one connection in one round. A new connection starts with budget `C`, "so a reconnect buys one poll", so the second draws `resource_limited`. It's harmless if the probe's abstention doesn't count as a real one. Say which goes first.
- §6.12 uses `catchup_serve_interval` as "a per-connection interval", while §6.11's interval runs from the "last `mode=2` poll served". Say whether repair and catch-up share a timer.
- `loser_step_pause` isn't in `node.h`, which is right as it's host-side. Its 1 ms is a starting value, and at 64 entries a step it makes a cone of 65,536 take at least about a second. Nothing depends on that.

### The questions asked

**Marks.** The per-outpoint design works: `conflict_outpoints` removes M2, a lone body keeps its mark, and the run isn't cleared. With no denial: frozen 1.000, no bound marks and no two-sided freeze (15 runs, 50, 65 and 80% starts). The clock across rollovers and exit 1 hold in the model. Exit 2 can't fire on N1's route and re-marks on N6's. Exhausting the limit is a new route (N5).

**Row 2.** An attacker can force nothing new into `A`. Row 2 only activates bodies the node already tracks and holds contested, and `W` and the root don't move. So forcing costs at most the tracked-body limit in cells and set size.

Churn is real and small, by reasoning. With `W` empty, a disclosure of any other open body (row 2) or a dormant one (row 5) makes a cut due, uncharged, and a deferred child of a contested parent stays open through every cut. So one peer can force an empty cut per round (§5.4's limit), each costing selection work and discarding the contested item's state. FINAL-in needs at least 3 rounds, so **while `W` is empty that peer can block exit 1 indefinitely, at no cost.**

It ends when other traffic makes `W` nonempty, since then no cut runs, and the evidence builds. So this delays a lift only at an otherwise idle node. Consider not making a cut due when `U` holds nothing eligible, or leaving contested items' state through an empty cut.

**Catch-up.**

- **Arithmetic: done.** With 1 s rounds and a 500 ms interval, every peer is available at every D, with 500 ms to spare for jitter, so `y` can reach K at D=38 and D=200. A refused poll doesn't restart the interval. Per-peer budget allows 16 polls per second. At 60 catch-up nodes of 200 and M=65536, each responder gets about 16 `mode=2` polls per second, about 3.4M of `2^24` node-wide units.
- **Rounds to freeze at fixed `y`,** K=37: 3 at y≥33, 4, 5, 7, 11, 18 and 36 at y=32 down to 27, 97 at 26, 259 at 25, 263 below that. y=a at other K: K=8 42, K=12 147, K=19 782, K=24 876. At y=K: K=3 24, K=8 6, K=12 4, K≥16 3.
- **Small K.** The probe outside K does let K=3 reach `y=3`, in 24 s, under the 60 s wait. A K=3 node with one hostile peer enters catch-up in 2 rounds and can't finish, which is no worse than §8.1's stated K=3.
- **The standing interval** is too blunt at low support. At y=26, 97 rounds become 60 s plus 370 s. At y≤25, over 2,000 s, which is likely past the tip.
- **False entry.** At 20% hostile, 15 of 37 twice in a row is about `1e-5` per round, so "above any share claimed" holds for one tip's rounds. At 25% it's 36% over 600 rounds and at 30% certain. That only slows a node for one epoch.
- **Exit on a probe alone with `W` empty.** Safe, and noisy. A probe answered by a fellow minority node or a hostile one exits too, and it re-enters 2 rounds later. Entries were 16 times higher with it (3,547 against 216 at the 30% cell) and frozen was the same (.413 against .414). It costs polls and nothing else. A hostile peer drawn for the probe can delay an exit by one round only, and it can't push out a node with `W` nonempty that hasn't frozen.
- **Finishing: no,** per N2, N3 and N7. The mechanics can be built. Completion can't yet be tested beyond a quiet network.

**H1.** `K=min(K,D)` is correct, and it removes the v5 failure. **"Once per value of K per epoch" is exactly true**, because K can't rise inside an epoch, so connect-disconnect cycles can't clear twice at one value.

Two qualifications:

- **"At the cost of that connection" understates it.** The attacker reconnects before the next latch, and K rises again at rollover, so it spends a reconnect per epoch, not a connection. Delay is bounded, and there is no starvation: an attacker holding `c` silent slots, dropping one each time a run is one round short, by calculation from the tables: `c`=3, 9 rounds against 3; `c`=7, 26 against 7; `c`=10, 101 against 36. It's reachable only if honest `D` is below K. At D≥37+c it clears nothing.
- **K falls and stays down after an outage.** A brief loss of most connections leaves K low until a rollover or an idle cut, whatever D returns to. Fixed K in the toy, 7 hostile of 44: K=20 1.00, K=12 .96, K=8 .01, K=7 .09 to .15, K=5 0. The likely recovery is that items go OUT, `W` empties and an idle cut relatches, which the toy can't show, so I rate this low. A simple safeguard would be to raise K at any round start with no nonterminal run, since that clears nothing.

**H3.** Closed. At most 8 attempts per second, driven by Time at the end of an `apply`, deterministic, with one cursor of state. A deferred retry costs only fetch latency, since consumed evidence stays final. First peels stay unbudgeted, with my 18 to 70% estimate quoted as an estimate. That still needs a measurement, which is node work.

**Changed ready rules.** All fine, apart from N1's "nonempty" and N4's order.

- `conflict_outpoints` is typed in `events.h` as `std::vector<OutPointKey>`, and the old field is gone everywhere.
- `hold_budget` is in the enum with its own row, and `hold_budget_refusals` is in `stats.h`.
- §5.4's wording is consistent: a contested body fails condition 3, so it can't be "only condition 1", and it stays open, which matches §8.5 and §7.1.
- `loser_step_pause` is fine (N8).
- Leftover check: no `conflicting_body`, no unsampled places, and no stale K/2 trigger. `K/2` remains only in §8.2's conflict rule, where it belongs.

**§13.** It now states what the evidence shows. I checked against raw results:

- The refused-body table, all six means and worst seeds.
- `v5b` at 10%: mean frozen at least .9995 in 720 runs, 0 off-chain, all-nodes .912 in one contrarian seed, 90th-percentile latency at most 23, and nine attackers.
- The NO and silent cells carry "a model error" in the table and the note, and the rerun is correctly excluded.

I didn't recheck the 7,108 and 5,040 run counts. Four sentences now need changing, because of this delta:

- "A denied node recovers when a slot frees": not on N1's route.
- The fill-`H` price as the price of denial: N1.
- "§6.11 brings back a node that froze a subset": not at load (N2, N3). It's labelled hand reasoning, but it's now contradicted.
- §8.5's "reached by reasoning and not observed": now observed in the model.

**H2's outcome.** Honestly stated: "Stays split", "It isn't met for these rows", and the question is left to the owner. It is unavoidable without one of the two named changes. A root covers the whole cumulative set, a batch is immutable, and `a` and `b` conflict, so no append can equal peers' root. Anything letting that node freeze further traffic must either produce a set without `a` (a second lineage) or score something other than the whole cumulative root (a freeze with no root match).

The cheapest form of the second is worth naming to the owner: a match over the working epoch's batch only, for traffic that doesn't touch the pair. I haven't examined it, and it changes §6.

**One understatement.** "The cost until then is lost coordination at that node" is true only for a small share. Those nodes draw `prefix_mismatch` from everyone else's polls, so at 30% the rest are at y≈26, which is N7's stall. Add that a large enough frozen-loser share stops the winners too.

### v5 findings: closed or not

| Finding | Status | Why |
|---|---|---|
| B1 mark clears, conflict disappears | **Mechanism closed, denial cost reopened** | Marks per outpoint to the tip, lone body keeps it, and `hold_budget` sets none. The 10 to 40% band is stated, but N1 makes it cheap and N4 could make it free |
| B2 catch-up can't build a run or reach `a` | **Arithmetic closed, completion open** | Pacing and probe work (above). N2 and N3 |
| H1 K above D | Closed | With the two qualifications above |
| H2 three rows and §13 | Closed | Stated honestly, with one understatement |
| H3 peels per unit time | Closed for retries | First peels are stated as a cost, unmeasured |
| M1 trigger misses the larger side | Closed as asked | `> K-a`. See N7 |
| M2 `conflicting_body` | Closed | N1 may change "nonempty" |
| M3 hold and drop | Closed | Distinct bodies, pause and malleability stated. Script policy is still unexamined, and it matters more with N1 |
| M4 small K | Closed | Stated in §8.1 |
| M5 repair capacity | Closed | §6.12's per-peer limits |
| M6 §13 | Closed | Four new edits above |
| L1 late frame | Closed | Length stated in §6.9 |
| L2 | No action was needed | |
| L3 space event's tip | Closed | Stated in §7.3 and `events.h` |
| L4 2:2 at K=3 | Unmodelled, as before | Hand reasoning only |

### What the test lane and node can implement now

**Build and pin now.** These won't move for anything above:

- §8.1: `K=min(K,D)`, drawing `n=K`, no clear at `D>=K`, at most one clear per value of K per epoch.
- §8.5's mark store, clock, bits, contested behaviour and exit 1. §5.4 condition 3. §7.1 row 2 in both columns. The clock's limit behaviour is unspecified: don't pin it (N5).
- §7.3: `hold_budget` row, backoff and `HoldSpaceAvailable`. `conflict_outpoints` ordering, uniqueness, size and illegal-elsewhere checks.
- §6.7 / §12 retry rate, counted by operations. §6.9's 82-byte late frame. §6.12's limits.
- §6.11's mechanics: trigger at `> K-a`, `prefix_isolated_rounds`, 1 s pacing, 500 ms responder interval, refusal not restarting it, probe frame and its reads, and the exit conditions. Also `frozen_conflict_with_network` and the frozen-loser row, which does stay split.
- §1.5 item 12, with `loser_step_pause`.

**Build, but don't pin until the contract answers:**

- **`conflict_outpoints` nonempty with two tracked spenders, and "every `hold_limit` marks".** Build it. Test the lone-body case now, and leave a pending case for over-limit refusals with two or more tracked spenders (N1).
- **Exit 2's clock and the "rejoins" sentence** (N6).
- **FINAL-out during catch-up.** Write the core so that the retire step can be switched for catch-up (N2).

**Host: don't write the refusal order until N4 is answered.** It's one sentence. Validate first is the likely answer, and it's safe to code that way now.

**Don't test as required behaviour:**

- Any test that a node in catch-up reaches its peers' root with traffic running, or with a retired ID. T43's honest run on 200 ms links is fine if it stays quiet. T45's "recovers after `HoldSpaceAvailable`" holds for a full `H` and not for N1's route.
- Any figure from the band table above, or §13's refused-body defect, which has no fix and could still change vote rules.

**Oracle changes.** None needed by this delta unless the author adopts a fix. If N1 or N2 changes the text, the oracle changes from the new text.

---

## v5.2 delta

Reviewed span `326e7de9...` (parent `0d791f873a`, daemon `12df99be79`), hash checked, against v5.1. N2, N3 and N7 are held aside as asked. My N2 and N3 runs came from a model that compared only a peer's working root, so they aren't evidence until `v6n2` reports, and the "traced" wording above should be read that way.

### Verdict

**N4, N5 and the retained-overlay definition are right and can be pinned. N1's rule doesn't fully close the fourth body, N6 strands recovered nodes above 16%, and §13 understates the race route.** I agree the race route is unfixed without evidence-gated entry, and no simpler fix holds. But the gate is a small change, and it worked in the one model I ran it in.

Evidence: the author's `sim52.cpp` with my patches, K=37, N=200, rate 10, 10 seeds per cell, no attacker votes, no node. The model's catch-up has the gap above, and the patches are mine and unreviewed. Files are in `/private/tmp/claude-501/-Users-shammah-repos-lotus/61cd8ffd-454d-4c5b-854d-57df1fc8f9b2/scratchpad/v52r/`.

### V1 (high). A two-input body reopens the fourth-body mark

The two-spender test closes the case I reported. With one outpoint, the targets hold 2 or more tracked spenders and no bit is set. But the test runs per listed outpoint, and the count refusal lists every shared outpoint.

**Attack.**

1. The attacker owns `o` and `p`. Everyone gets `b`, an ordinary lone body spending `p`.
2. Chosen nodes get `a`, `x` and `y` spending `o`, which fills the count on `o`.
3. They then get `z`, spending both `o` and `p`. It's valid, so N4 doesn't stop it, and it's over the limit on `o`.
4. The host lists `{o, p}`. `o` has two spenders and is skipped. `p` has one, so it's marked.

Now `b` is contested at those nodes only. `z` is never tracked, so exit 2 can't fire, and no other node ever sees `z`. Only FINAL-in lifts it. That's N1's outcome again for five signatures and two outpoints, with no `H` fill. By reasoning. I expect v5.1's fourth-body band (stops at 20 to 25%), but this exact form wasn't run.

**Fix:** a count refusal lists only the outpoints whose count is at the limit. A full `H` keeps today's list. The core's test and field checks don't change, so this is one host sentence plus a host case.

### The questions asked

**N1, second spender in the journal.** Correct in both orders: a spender already tracked sets no bit, and a later `TxAdmitted` lifts the bit. A bit can stay only where the second body never reaches the core (capacity or parent closure). That leaves a mark that no tracked body is affected by until one arrives, which is harmless.

One gap. A removal still in the journal can make the core count two spenders where the host has one. Then the lone body has no bit, and only the clock covers it. §8.5 says a clock exists "for each outpoint two tracked bodies spend", and doesn't say the bound still fires once one has left. It should, and the case relies on it. **Add a sentence, and pin it in T38.**

**N4.** Closed. The order is explicit, and a bad-signature body can no longer list anything. It costs script budget per attempt, which §13 states.

**N5.** Right. Fails toward the pair being out. It needs no new state, since the spent-input index shows two spenders with no record, and it's deterministic.

Two small points. If one spender leaves, the body is no longer in a conflict set, so an unrecorded pair returns to `W` as a lone body, and there's no clock to catch it. And a set with both a running clock and one unrecorded outpoint becomes contested at once. Both are acceptable at a limit this expensive, and worth a sentence each.

**N6: yes, it can strand a recovered node.** A recovered node past the bound needs FINAL-in at 31 of 37, and contested nodes vote against the body while they wait. So above about 16% denied they can't lift even with every body present. I modelled recovery at tick 150, 100 ticks after the pair, with the clock running from refusal:

| Targets on the losing side | As written: frozen, worst seed, nodes still marked | One restart: frozen, worst seed, nodes still marked |
|---:|---:|---:|
| 10% | .988, .884, 3 | 1.000, 1.000, 0 |
| 16% | 1.000, 1.000, 0 | 1.000, 1.000, 0 |
| 20% | **.582, .109, 33** | 1.000, 1.000, 0 |
| 25% | .855, .534, 115 | .933, .770, 105 |
| 30% | .977, .879, 195 | .977, .879, 195 |

The author's reason against a restart is sound for repeated restarts, since those would defeat the bound. **One restart per outpoint per tip keeps the point:** the pair can stay in `W` for at most 60 rounds rather than 30, once. It needs a third bit in the record. On this evidence I'd adopt it. It's a candidate, and the owner hasn't seen it. §6.11's row states the current cost honestly.

**Retained overlays.** Correct. Batches are nonempty and frozen bodies are at most M, so M records is a true bound, and §12 already lists it. The records are those §5.6 already keeps. A `mode=2` charge on the raw cumulative set covers the proof over any earlier overlay. An index on overlay root also serves prefix lookups, since epoch `e`'s overlay root is the prefix of `e+1`, leaving only the empty first prefix. Whether matching old roots makes catch-up finish is `v6n2`'s question.

One edit: §6.11 ends with a broken sentence, "**Costs and open points.** A retained-overlay MATCH". It was in v5.1 too, and I missed it.

**§13 on the race route.** The mechanism and price are stated fairly: chosen nodes, about one outpoint and a connection to each, no `H` fill, refused for the tip, no mark. **The table understates it, and its conclusion is wrong.**

The model picks denied nodes at random and each keeps the side it saw first, so a share of them already hold the winner. At a 50% start, the "20%" row has about 10% of nodes actually stranded. A real attacker chooses its targets and gives them only the losing side. Run that way (`deny_mode=2`):

| Targets, all on the losing side | Frozen, mean | Worst seed | Seeds stopping everyone | All-nodes frozen |
|---:|---:|---:|---:|---:|
| 10% | .894 | .848 | 0 | .102 |
| 16% | .850 | .790 | 0 | .102 |
| **20%** | **.501** | .109 | **4, and one at .37** | .105 |
| 25% | .816 | .532 | 0 | .200 |
| 30% | .977 | .879 | 0 | .646, pair almost nowhere |
| 35%, 40% | 1.000 | 1.000 | 0 | 1.000, pair nowhere |

So the worst point is 20%, not 35% and up, and it's worse than the marked row's .66 to .77. **"It stalls less than the marked row at 20 to 25%" doesn't survive, and neither does the note in `DECISIONS.md` proposing a clock at refusal for a lone body.** Replace the race column.

Two more edits. "Race" oversells the difficulty: the attacker owns every body and chooses when the winner appears, so no timing skill is needed. And say what the target loses: Snowstorm stops at that node until the tip, on all traffic, and it falls back on ordinary block relay. The cost repeats each tip, and the outpoint is reusable if not mined.

### Is the race route unfixed without evidence-gated entry?

**Yes, I agree.** Only three things could tell the winner from the attacker's other bodies. The attacker controls arrival order. It controls the content, since it writes all the bodies. Only peers' votes are outside its control. Each simpler fix I tried fails for that reason, by reasoning:

| Candidate | Why it fails |
|---|---|
| Higher count | Price rises linearly, a few more signatures, and network-wide spam rises with it |
| Count per first donor | Three connections per target instead of one |
| Keep the lowest-key bodies | The attacker grinds the winner's key high, and the mempool side can't be displaced. The rest still hold the winner, and targets don't |
| Count that frees over time | The attacker knows when, and refills first, each time. Spam grows with the tip |
| No count, only `H` | Back to an `H` fill, and one output can stream variants that cells spread network-wide |
| A mark or clock at refusal | Changes who stalls, not who is denied |

**But the gate is smaller than §13 suggests, and the bar should be `a`, not `g`.** I tested: keep a refused ID's record, count rounds where at least the bar's number of sampled peers have it in `W` or frozen, and after 3 in a row refetch it past the count. Same targeted cells:

| Targets on the losing side | No gate | Bar `a`=23 | Bar `g`=31 |
|---:|---:|---:|---:|
| 10%, 16% | .894, .850 | **1.000, 1.000** | 1.000, 1.000 |
| 20% | .501 (4 stopped) | **1.000** | .822 (2 stopped) |
| 25% | .816 | **1.000** | .926 |
| 30% | .977 | **1.000** | .977 |
| 35% | 1.000, pair nowhere | **1.000** | 1.000, pair nowhere |
| 40% | 1.000, pair nowhere | 1.000, pair in 70% of nodes | 1.000, pair nowhere |

No two-sided freeze in any of those cells. Each has 10 seeds and no attacker votes, so this says nothing yet about hostile peers.

**"At a lower bar it reaches further and is easier to forge" overweighs the forgery.** If the override is limited to one extra body per outpoint per tip, a forged pass buys one held body, and `a` of K needs most of the sample anyway. Two bodies can't both pass in a round, since `a>K/2`.

The pieces mostly exist: `final_in_waiting` already keeps a record with no body. What's new is a small counter per waiting item, a host path past the count, and a §7.3 row. It's a design change for the author and owner. It should next be run with hostile votes and on the `H` route.

### What the lanes can pin now

**Pin:**

- `hold_limit` only after validation, and the host case (N4).
- Core two-spender test, and second spender's lift in both orders (T38).
- N5's no-record contested state and the denied lone body counted at the limit.
- Retained overlays: every overlay of the tip, at most M, lookup by index with no scan (T46).
- Probe after the round's polls, separate `mode=2` and REPAIR_REQ timers, and §6.8's sizing sentence.
- The v5.1 build-and-pin list is otherwise unchanged.

**Build, don't pin yet:**

- **What the host lists on a count refusal** (V1). The core doesn't change.
- **"A lift leaves a running clock alone, and past the bound the bit follows"** (N6). Build as written. The record may gain a third bit.
- **"Over the count, the node stays apart until the tip"** (T45). True of this text, but it's exactly what a gate would change, so mark it provisional.
- **The bound on an outpoint down to one spender**, until the sentence is added.

**Don't test as required:** catch-up finishing under traffic, FINAL-out in catch-up (both held), any figure in §13's denial tables, and the refused-body defect.

**Oracle changes:** none from this delta unless the author adopts V1, a restart or a gate.

---

## v5.3 delta

Final overnight review. Span `a53ae4a8...` (parent `725a9f95be`, daemon `fcc9e36f09`), hash checked, against v5.2.

### Verdict

**No safety blockers. The contract can freeze.** Nothing here lets a node hold conflicting bodies in `O ∪ W`, build an invalid block, or rewrite a batch, and with `evidence_gate` off the gate does nothing. Two-sided freezes and off-chain runs remain, are stated, and are coordination failures under ordinary block validity.

Everything below is an open item, and none of it asks for another revision. The ones the owner should see:

1. **The restart doesn't deliver the result quoted for it.** The quoted .582 to 1.000 comes from a case with no lift, and that case stays stranded (R1).
2. **As written, §7.7 is defeated by a hostile donor,** and the evidence quoted for it tested a different rule (G1, G2). It should stay off.
3. **§13 calls an attacker "random guess" that is really YES on all** (T1).

Evidence: `v6n1`, `v6n2`, the lane's `driver.py` and `sim.cpp`, and one new set of my own (50 runs, in `/private/tmp/claude-501/-Users-shammah-repos-lotus/61cd8ffd-454d-4c5b-854d-57df1fc8f9b2/scratchpad/v53r/`). All model, no node.

### V1 and the bound at one spender

**The two-input body now fails.** `z` over the count on `o` lists only `{o}`. `o` has two tracked spenders, so no bit is set, and `b` on `p` stays unmarked. I tried filling the count on `p` too, which gives `p` two tracked spenders and no bit. Closed, by reasoning, and §13 says so.

One small gap: nothing says which list applies when a body is over the count and `H` is also full. A host testing `H` first lists every shared outpoint, and `p` is marked. That still needs a full `H`, so it's the stated price. T39 should fix the order as count first.

**The bound at one spender** is consistent across §8.5, T38 and the model.

### N6's restart

**Can an attacker holding a denial bit hold off the bound indefinitely? No.** A body with a denial bit is out of `W` already, so holding the bit doesn't keep a pair in `W`. The worst sequence is: lift with no clock (30 rounds), denial, lift with restart (30 more), denial, lift with the restart used. The clock is past the bound by then, so the bound bit follows at the next round end. That's 60 rounds, plus at most one round end, per outpoint per tip, as T38 says. A fresh outpoint gets a fresh clock under any rule, which §8.5 states.

**R1. It isn't the same as my patch elsewhere, and the quoted figure belongs to the other case.** There are three cases:

| Case | What happens under v5.3 | Result |
|---|---|---|
| **A.** Refused with two tracked spenders, for a full `H` | No denial bit, by the two-spender rule. The clock runs, the bound bit sets at 30, the winner is admitted later, and there's **no lift, so no restart** | As in my no-restart row: **.582, worst .109, at 20%** |
| **B.** Refused as a lone body | Denial bit, no clock. The lift starts a fresh clock, and uses no restart. **v5.2 already did this** | My new run: **1.000 at 10, 16 and 20%, .926 at 25%, .977 at 30%** |
| **C.** Two tracked, one displaced, then denied | The only case the restart serves. Not run | By reasoning, it should behave like B |

My patch restarted the clock and cleared the bound bit at any recovery, and its run was case A's model. So §8.5's sentence "frozen goes from .582 to 1.000 at 20%" doesn't describe the rule it follows. Case B's run gives nearly the same numbers with no restart at all. The author's "same effect in that scenario" doesn't hold.

So §6.11's "If `H` was the limit, then when a slot frees it refetches the winner and rejoins through the first row" is false for case A past the bound. Only FINAL-in brings that node back, which stops working above about 16%. Reaching case A needs a filled `H` plus an attacker's second body at the target. **Liveness at the targets until the tip, not safety.** Candidate for a later revision: a `TxAdmitted` that adds a spender to an outpoint with an unused restart bit, where a `hold_limit` listed that outpoint, clears the bound bit and restarts the clock. Test T45's "A recovered node isn't past the bound on its first lift" only for cases B and C.

**R2, low.** A restart acts on one outpoint's clock, but a set's clock is the earliest among its shared outpoints. If a set shares `o` (denied, then restarted) and `p` (older clock, no bit), then `p` fires the bound for the set anyway. This is rare, and it fails toward the pair being out.

### §7.7 with the flag off

**Identical.** `displace` and `gate_fetches` are local, so no frame changes. With the flag off, §7.3's row ends the record as before, and no gate state or bit exists. `FetchBody` always has the field, so T54's "a build without it" has to mean "the same outcomes as the flag-off oracle", not a literally different struct. That's the only wording point.

### §7.7 with the flag on: open, and it matters if the owner ever turns it on

- **G1, the serious one. A hostile donor burns the gate.** "One per outpoint per tip, whatever the fetch's result" means a `not_found` from the attacker's own connection uses it up. The attacker is usually the first donor, since it disclosed first. §7.3's retry to an alternate is an ordinary fetch with no `displace`, so it draws `hold_limit` and ends. **The route §7.7 exists for is defeated for one more message.** The fix is to set the gate bit when a matched body is held, and let `displace` follow alternates.
- **G2. The evidence tested a different rule.** The lane's `evict=1` fires when stored preference goes IN (`t_out`=19 counters), swaps at once with no fetch and no donor, can evict a `W` member, and has no one-per-outpoint limit. §7.7's "`y>=a` for 3 rounds" ran only in my v5.2 patch, which has no displacement and no donor failure. §7.7 attaches `v6n1`'s figures to the rule without saying so.
- **G3. It blocks §7.3's recovery.** A `gate_waiting` ID has a live record and is in `Ref`, so §7.1 row 1 applies. After `HoldSpaceAvailable`, a later disclosure no longer refetches. With the gate on, a node denied by a full `H` recovers only through the gate.
- **G4. Unspecified:** no usable donor at the third round, the gate bit when the record table is full, a K change during the count, `gate_waiting` missing from §7.2's list of states, and the state a dormant record returns to.
- **G5.** "A held body that isn't frozen" allows displacing a FINAL-in body, where the model excludes that.

**The wording misleads.** "Starting values, unmeasured" suggests values ready to tune. Suggested replacement:

> The values `a`, 3 rounds and one per outpoint per tip are this specification's, and no model has run them together. `v6n1`'s gate fires on a majority IN preference, swaps with no fetch and has no limit per outpoint; a review's patch ran `y>=a` for 3 rounds with no displacement. No run covers a donor that fails the fetch, and a hostile one uses up the gate as written. So the figures below show that votes can find the winner, not that this mechanism works.

**The evidence paragraph also omits a cell:** under 20% YES on all, the gate gave .889, .906 and .906 at 10, 20 and 30% denied, 1 seed of 10 stalled in each, with 18 of 30 off-chain. There's no no-gate baseline for attacker cells, so none of these can be charged to the gate.

**I recommend not building §7.7 before the owner decides.**

### §6.11, §13 and the tables

Checked line by line against the tables. **Every figure I compared matches:**

- `v6n2`: 1,440 runs and 5 seeds. No-loss subset side 1.000 apart from .923 (one seed .667) and .977, larger side at least .996. Loss row .809, .598, .203, .601, .001, .000. 10% share at λ=1, .800 with worst seed .002. Cells ran at the contract's pacing (`cu_pace=5`, 10 s standing, 60 s wait), and the figures are at the end of arrivals, so they do show convergence during traffic. **This supersedes my N3.**
- `v6n1`: 2,420 runs, 0 two-sided freezes, 338 off-chain. Per-route tallies 0, 32, 38, 6, 30, 44, 16, 42, and the attacker cells 1, 18, 9, all of the stated denominators. Race table all three rows at both starts. Mark and clock figures. Gate .976, .630 and .626, and echo DIFF .999, .901 and .980.

**Corrections:**

- **T1. "Random guess" is mislabelled.** §13's off-chain sentence says "10% random guess" and "20% random guess". Those cells are `adv_vote=10`, which `driver.py` documents as "YES on all" and `sim.cpp` implements that way. Random over `A` is vote 8, which wasn't run against the gate. YES on all is the natural attempt to forge the gate, so the right name matters.
- **T2. "Suppressing FINAL-out … changes nothing" is slightly too strong.** Both variants cure the one failing cell at a 5% share and λ=10 (.923, one seed .667, to 1.000). So my N2 mechanism may survive rarely: one seed, with one node left in catch-up on average per run. It stays open. No rule is needed on this evidence.
- **T3. The 338 includes 102 bar-`g` runs** that the sentence doesn't list. The listed tallies sum to 236. Harmless, but say so.
- **T4. "Stalls everyone" under loss is per seed.** At λ up to 1 it's some of 5 seeds, and at λ of 2 and 10 all of them. The means show this, the sentence doesn't.
- **T5. §7.7's ".976 or better"** is with the model's catch-up. Without it, the lowest is .958, with a worst seed of .838.
- **T6.** "From 30% … because the attacker's own body wins" is a reading of the table, not traced. The clock's ".769 to .812" is the 50% start only, and .884 and .785 at 65%.
- I didn't recheck the `vr` paragraph, as it wasn't asked for.

**Also fair:** the race-route text now says what it should: aimed at the losing side, no timing skill, about one outpoint and a connection per target, repeats each tip, target falls back to block relay. The table is the lane's, with a 50% start. It reads .69 at 20% where my v5.2 cell read .50, since mine moved the start with the target share. Both are model figures, so neither should be pinned.

### Loose ends in the text

Editorial, and safe to fix at freeze without a behaviour change:

- **"Held" leftovers contradict `CONTRACT.md`'s "settled".** §6.11's opening ("the question of completion below is held"), its subset row ("Under traffic this is held above") and its last paragraph ("subject to what's held").
- **§6.11's opening "No simulation result is used for these rules"** now conflicts with its own [SIM] paragraph, and so does §13's open-items list, where it still names §6.11's pacing and probe as having no simulation result.
- **§8.5's "Exit 2 is hand reasoning"** is out of date, as `v6n1` and my runs exercise it in the model.
- **`CONTRACT.md`'s v5.2 table** still has "a lift doesn't restart", though under a dated heading, and the v5.3 table says it reverses that. Not a contradiction. The T-map says the latest section wins.

No normative contradiction found beyond R1's §6.11 sentence.

### Definite list for the lanes

**Pin (test as required):**

- **Wire and sizing:** wire version 3, 82-byte late frame, §6.8's sizing sentence, retained overlays (all of the tip, at most M, lookup with no scan).
- **§8.1:** `K=min(K,D)`, latch points, at most one clear per K per epoch, none at `D>=K`.
- **§5.4 condition 3, §7.1 row 2** in both columns.
- **§8.5:** per-outpoint marks and clocks, contested behaviour, FINAL-in lift at `g`. Second-spender lift in both orders. Clock and bound at one spender. No bound bit under a denial bit. Restart once per outpoint per tip, with the 60-round cap on cases B and C. No-record contested state at the limit.
- **§7.3:** `hold_limit` and `hold_budget` rows, backoff, `HoldSpaceAvailable`, two-spender test in the core, `conflict_outpoints` checks including nonempty.
- **§1.5:** `hold_limit` only after validation. Count refusal lists only outpoints at the limit, checking the count first. Items 11 and 12's mechanics, including `loser_step_pause`.
- **§6.7 / §12:** retry rate by operation count.
- **§6.11 mechanics:** trigger at `> K-a`, pacing, 500 ms responder interval and refusal not restarting it, probe after the round's polls, exit conditions, standing interval, frozen-loser row, `frozen_conflict_with_network`. FINAL-out works as elsewhere.
- **§6.12:** limits and its own timer.
- **§7.7 flag off:** same outcomes as without the gate, `displace` false, `gate_fetches` 0.

**Build, test as evidence, don't require:**

- Catch-up converging under traffic or loss.
- A recovered node rejoining past the bound, including case A.
- Any figure in §13.

**Owner decisions, no rule to pin:**

- §7.7's gate, with G1 to G5 before it's turned on. Optional to build, and I recommend not yet.
- A refuser majority vote (the refused-body defect, open, no fix).
- A lone body's mark or clock at refusal.
- A second lineage or a batch-only match for a node that froze the loser.
- The provisional defaults `CONTRACT.md` lists, K=37 among them.

**Open items, no action before freeze:** R1, R2, T1 to T6, the count-versus-`H` order if T39 doesn't settle it, N5's price at small M, script policy and malleability, first-peel cost, and the unmeasured starting values throughout.

**Oracles:** no change from this delta. `constraint_model` follows the contract's own v5.3 entries.
