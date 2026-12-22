# Snowstorm v5 draft: independent review

Reviewed 2026-11-01. Draft: `v5-conflict-and-catchup.md` (uncommitted). Contract v4.3 at parent `57eec17d91`, with the span recomputed from the commit (SHA256 `91ad2e58…c95`, matches). Core defaults read at daemon `53fc0da18f`. Host code read at `daemon/lotusd` `666033be0e`, an earlier pin than the draft's daemon, so host line numbers are from there. Nothing here is approved by the owner, and only the quoted direction is the owner's.

Severity labels are as in `contract-v2-review.md`. Evidence is one of:

- **Confirmed by trace:** followed through the contract text or host code.
- **Calculation:** exact binomial arithmetic.
- **Toy model:** my own small model of one conflict pair (described below). It is not the node, and it is not the simulation lane, whose results I have not seen or used.
- **Suspected:** reasoned but not traced to a conclusion.

## Verdict

**The direction is sound. The draft should not be adopted as written.**

| Design | Result |
|---|---|
| 1. Conflict flip | Does what the owner asked in an honest network: one side wins in about 8 rounds from 50/50 (toy). **It doesn't meet "shouldn't stall" against an attacker.** A hostile 20% of the sample, which is the contract's own `beta_max`, can hold an even split, the stall outlasts the attacker, and filling the holding set for free restores the v4.3 stall (B1). It also needs less than the draft builds: mempool replacement can go, and the §7.6 ruling goes with it (section 7) |
| 2. Catch-up | The idea is right, and I found no simpler one. **As written it doesn't work:** the exit rule ends every cumulative round after one round, so a run can't form and the node never freezes (B2). The trigger also fires on healthy nodes (H1). Both are small fixes |
| 3. Collision repair | The exchange is sound and bounded. Its resolution rule leaves more nodes apart than the draft says, and one of its two outcomes can't converge at all (H5). A small rule change fixes most of that |

What the draft gets right, by trace: frozen batches stay immutable in all three designs, roots are path independent by §1.6, the lock order holds, and the owner thread never blocks. No toy run of any scenario produced a split freeze.

## The toy model

One pair `a`,`b` among 1000 nodes, K=37, synchronous rounds, 20 trials (12 for the attacker-stops rows), up to 600 rounds (3000 for those rows). It implements §8.2's counters, §8.3's real gates and K=37 `T_r` tables, §8.5's conflict order and §8.6's root run. Default assumption: other items in `W` agree, so `W` never empties. "Low load" means the pair is alone, so §5.4's return step runs. Fetch lag is applied uniformly. The hostile share knows global state, which is generous.

Source and outputs: `/private/tmp/claude-501/-Users-shammah-repos-lotus/61cd8ffd-454d-4c5b-854d-57df1fc8f9b2/scratchpad/v5toy/toy.cpp` and `out.txt`, `out2.txt`, `out3.txt` in the same folder. The scratchpad isn't durable. The tables below are the record.

## 1. Does the flip deliver what the owner asked?

**Honest traces, all nodes able to hold both bodies.** Confirmed by trace, with toy timing. Rounds to 90% frozen, including the root run:

| Start | Rounds to 90% frozen (median, worst) | Outcome |
|---|---|---|
| 80/20 | 4, 4 | Majority side, every trial |
| 65/35 | 4, 4 | Majority side, every trial |
| 50/50 | 8, 16 | One side, either one, every trial |

With every sampled peer voting and nobody holding neither, one side's YES is the other's NO, so the counters mirror (draft part 1.3 is right). Near even, §8.2's strict majority of 37 has no dead zone, so noise breaks symmetry. Part 1.4's table matches my calculation.

**Where it fails:**

| Condition | Toy result | Meaning |
|---|---|---|
| 50/50, fetch lag 2 rounds | Both die in 55% of trials | A node whose side loses before the other body arrives holds neither and votes NO on both. Feedback does the rest |
| 50/50, lag 3; 55/45, lag 3 | Both die in 100%; 90% | Same. The rest of `W` freezes, in about 6 rounds |
| 65/35, lag 3 | Flip, every trial | Unaffected |
| 45/45/10 neither | Both die in every trial | The draft's own case. Not rare, and not a corner |
| 50/50, 20% silent | Flip, 17 rounds | Abstention slows it |
| 50/50, 35% silent; 65/35, 35% silent | Preference converges, then nothing freezes | Not caused by the conflict: 65% response is the same `a=23` barrier as §13 |
| 50/50, β=0.15 echo | Flip in 90% of trials | |
| 50/50, β=0.2 echo | **70% of trials still unfrozen at 600 rounds** | See B1 |
| 50/50, β=0.2 adaptive | 55% unfrozen at 600 rounds | Echo near even, otherwise votes for the minority |
| 60/40, β=0.2 adaptive | 40% unfrozen at 600 rounds | Adapting widens the window beyond even |
| 50/50, every node denied a slot | Pair dies at load | See next paragraph |
| 65/35, every node denied a slot | **99.6% unfrozen** | The v4.3 stall, unchanged |
| 50/50 or 65/35, every node denied, low load | **100% and 99.6% unfrozen**, with a return-step reset about every 7 rounds at each node | D10 loop (section 6) |

Both-die is a real departure from "one side or the other", and the draft understates it by calling it a matter of "enough peers holding neither". Fetch lag produces it with no such peers. Round durations come from reply times, so a fetch and validation taking 2 or 3 rounds is plausible. That duration is **Suspected**, as nothing is measured.

### B1. A hostile 20% stalls the whole tip, and the stall outlasts it

**Blocker for the owner's first sentence. Calculation and toy model.**

The attack needs no balancing act. A hostile peer **echoes** each poller's own preference and root. Each side then sees its own share as `0.8s+0.2`. At s=0.5 that is 60%, so each node keeps its side with probability 0.89 per round. Root support stays at 60%, which is the contract's own null `p0`, where a freeze is designed to be improbable. So nothing freezes, and because one root covers all of `W`, every other transaction waits.

Three things make this worse than part 1.5 suggests:

- **The attacker needs no per-round cleverness.** The rule is stateless and works per poller.
- **Inertia keeps the stall going after the attacker leaves.** Counters are cumulative. If the echo stops at round 50, the median time to freeze is 200 rounds. If it stops at round 200, it is 855, with a worst case of 2582. Honest support is then 50/50, so there is no drift to overcome the leads.
- **The draft has no way out.** It has no bound on the contested state, and part 1.5 says so.

Compared with v4.3, the attacker now needs a hostile 15–20% of the sample rather than just one transaction, which is real progress. But the contract says the population is connections with no Sybil resistance (§13), and 20% is the configured design assumption, so this can't be called out of scope.

**Why raising the threshold doesn't help:** a strict majority of K is what keeps honest splits live. A higher bar creates a dead zone at even.

**Required fix: a bounded contested state** (section 7). If a conflict set has no FINAL-in member within a bounded time, all its members become effectively OUT at that node until rollover. This is local, sticky and unaffected by votes, so the attacker can't prevent it, and the rest of `W` freezes. Toy results for the other changes:

| Change | 50/50 lag 3 | 45/45/10 neither | β=0.2 echo | Echo stops at 200 (rounds to 90% frozen) |
|---|---|---|---|---|
| Draft | Both die | Both die | 70% stalled | 860 |
| Open question 1, preferred member | **Flip in 10 rounds** | **One side** (10% neither stay unfrozen) | 70% stalled | 860 |
| Counter difference capped at 8 | Both die | Both die | 55% stalled | **247** (47 after the stop) |
| Both | **Flip** | **One side** | 55% stalled | **247** |

So open questions 1 and 2 should both be adopted, subject to the simulation lane. Neither fixes the stall, which is why the bounded state is needed. I haven't modelled the bounded state. Its effect is by trace only, and it needs a simulation.

### H2. Nothing stops an unresolved pair re-splitting

**High. Confirmed by trace.**

After both die at load, rollover returns both to `U` and discards item evidence (§5.5). §5.4 selects by ascending incarnation, so each node picks its **first-seen** side again, which reproduces the original split with zero counters. Bodies are now held, so that epoch should flip (the lag-1 row above), but it costs an epoch. At each tip the holding set is also cleared, so the whole thing repeats (draft part 1.12). An attacker gets one split per tip for one transaction pair. That is bounded, but it should be stated in §13.

## 2. Rule compatibility and host safety

**The draft's table is broadly right. "One exception" understates it, but I found no owner-confirmed rule broken other than the §7.6 sentence it flags.**

- **§7.6's "one seam" isn't what this design uses.** Medium, confirmed by trace. The seam says only the `refused` row changes and "§8.5, §11 and the wire would not change". The design adds `held`, `HeldEvictable`, a wider `R`, a §11.3 step and a §12 row. That's acceptable, but part 1.9's "this is the seam §7.6 already described" should go.
- **`TxAdmitted` changes meaning.** Medium. §1.5 item 1 says "actual logical admission". Held bodies aren't in the mempool. The draft notes this, but the replaced §1.5 item 10 sentence is the only text that allowed a host pool, and it said the core sees `TxAdmitted` **when admitted**. This is a contract change, not a clarification.
- **Dropping replacement removes the §7.6 conflict entirely** (section 7).

**Replacement at the host, if kept:**

| Question | Result | Evidence |
|---|---|---|
| Racing a new block or reorg | Safe. The job holds `cs_main`, checks the tip and discards. Holding clears inside the tip section | Trace, design-level |
| Fee and policy bypass | No validity bypass, since it revalidates. **But there is no fee comparison**: a floor-fee winner evicts a high-fee loser and all its descendants. Same shape as the Avalanche path at `net_processing.cpp:9484-9505` | Trace |
| Merklix overlay upkeep | Fine. `addUnchecked` and `removeUnchecked` already maintain `m_pending_overlay_*` (`txmempool.cpp:255,280`) | Trace |
| Journal order against §5.2/§5.3 | Correct. Frozen removal then archived readmission is allowed | Trace |
| Descendant eviction | **Unbounded, see H4** | Trace |
| Variant replacement | `removeRecursive` also evicts children of the loser, though they spend the same `(TxId,n)` and remain valid under the winner. Wasteful, and where a third party can malleate a witness, it lets them drop honest children. Medium. Suspected as to whether third-party malleation is possible on native transactions | Trace for eviction |

### H4. The eviction and chain bounds rest on a limit that isn't there

**High. Confirmed by search and trace at `666033be0e`.**

Part 1.7 says chain depth is "the mempool ancestor limit", and treats "8 conflicting entries" as limiting "how much one body can evict". I found no ancestor or descendant count limit in this host: searching all of `src` for `ANCESTOR_LIMIT`, `DESCENDANT_LIMIT`, `limitancestor`, `limitdescendant` and `too-long-mempool` finds nothing. `removeRecursive` (`txmempool.cpp:379`) evicts every descendant. So a frozen winner can evict an arbitrary chain, while holding `cs_main` and `mempool.cs`. Both bounds need their own numbers.

## 3. Holding set

**Validation path. The draft's unconfirmed reading is right, with more to do than it implies.** Confirmed by reading: `CCoinsViewMemPool::GetCoin` (`txmempool.cpp:1164`) returns a mempool parent's output or falls through to the base, and doesn't model spends, so a conflict doesn't hide an input. But conflict tests and `exists(txid)` checks occur at three sites (`validation.cpp:1462/1468`, `1582/1590`, `1762/1769`), so all need a hold path, and variants need the `exists` check bypassed too. "State without that conflict" must also exclude the loser's descendants at hold time, or a body spending a child of its own conflict is held and can never be promoted. That is Low, since revalidation catches it.

**An existing host pool isn't mentioned.** Medium. `TxConflicting` (`txconflicting.h`, `net_processing.cpp:6222-6232`) already stores `txn-mempool-conflict` bodies, capped at 100, with 20-minute expiry and random eviction. `AlreadyHaveTx` consults it (`:4000`). A fetched conflicting body appears to take that branch today (not traced through the short-TX path), so the hold path must decide which store owns the body, or a held body will also be counted as already known. Reuse or replace it deliberately. It differs from what's needed (no script check, not under `mempool.cs`, not journaled), so reuse isn't automatic.

**Locks and journal.** Consistent with `daemon-boundaries.md` §6. Inserts are leaf pushes under `mempool.cs`, and workers take `cs_main → mempool.cs`. The owner only posts jobs, and a full queue is counted, so **the owner thread can't block**. The fallback ("rebuilt at the next `Frozen`") means no promotion if no further freeze comes. That's harmless if mining uses the handle. `-parallelmempool=0` has its own path and needs the same treatment.

### H3. The spam bound in part 1.8 is wrong, and exhausting it is the stall

**High. Confirmed by trace.**

The draft says "each outpoint gets up to two free network-wide relays per tip" and "total free traffic per tip is at most about `H` bodies". Both are false under its own rules:

1. The per-outpoint cap of 3 is instantaneous. FINAL-out makes a body evictable, which frees the slot, so one UTXO can stream fresh variants one after another. Each is free, because a body that loses never pays.
2. Slots recycle in the time to FINAL-out, a matter of rounds. So free traffic per tip is about `H × tip duration / FINAL-out time`. At a few seconds to FINAL-out, that's tens of times `H`.
3. The only remaining stop is the "per-tip script-check budget, whole node". Spending it needs no fee. Once it's spent, every real conflict for the rest of the tip draws `hold_limit`.

So a free flood turns off the design for the tip. The result is v4.3's stall: 65/35 with all nodes denied gives 99.6% unfrozen in the toy. Partial denial is milder: at 65/35, with 30%, 50% and 70% of nodes denied, 10%, 18% and 25% stay unfrozen.

The bytes half of "count and bytes" has no value, against a 1 MB consensus transaction limit (`consensus.h:15`).

**Fix:**
- Make the per-outpoint limit one-shot for the tip, counting bodies ever held rather than held now.
- Evict by fee rate, and set a byte limit (open question 3 should become a requirement).
- Use a script budget by rate and fee rate, rather than a per-tip total.
- Make denial fail safe: a node that can't hold marks the set contested, as in B1's fix.

### M1. Refusal marks are charged to honest donors

**Medium. Confirmed by trace.**

`frozen_conflict` uses "the existing `refused` row". That row charges a refusal mark to the donor (§7.3, §12). After a freeze, peers who haven't frozen yet still disclose the loser, in good faith. Part 1.8 says hold refusals add no mark because "charging those donors could mute them", yet this one does, so an attacker with many pairs can use up honest peers' quota `Q` through the same reach. **Fix:** `frozen_conflict` gets a mark that isn't charged.

### M2. `hold_limit` has a refetch loop

**Medium. Confirmed by trace.**

No mark means row 8 applies again at the next disclosure, which comes every round from every peer holding the body. Retries are bounded per record, but when the record ends a new one starts. Each pass transfers the body, so a full set makes a node download the same bodies repeatedly. **Fix:** a non-quota backoff mark, cleared when a slot frees.

### M3. Same key in the mempool and in holding

**Medium. Confirmed by trace.**

If `a` is trimmed or expires while `b` is held, ordinary relay of `b` no longer conflicts. `addUnchecked` then journals `TxAdmitted` at a new incarnation for a key the core has live, which §5.2 calls a `host_contract_error`. The draft doesn't cover this. **Fix:** ordinary admission checks holding, and journals the held body's removal first.

### Can a body be held with no path to admission or mining?

**Yes, in these cases. All end at the tip, so this is Low except where noted.**

- Both sides lost (FINAL-out, evictable), with `a` removed from the mempool. `b` waits for eviction.
- Revalidation failed. It stays held, and ordinary selection skips overlay spenders.
- A held body that never freezes is never mined, even if `a` left. It can only be selected by a later cut, so a valid paid transaction may wait for a tip.

## 4. Catch-up

**Path independence: yes.** §1.6 requires it, and it follows that a node reaching the same set reaches the same root. **Dependency closure and conflict compatibility: yes.** D8 and §8.5 apply as usual, and §7.4 item 1 keeps a body conflicting with `O` out. **Frozen immutability and retained overlays: preserved,** since appending only creates `E_{k+1}`. I traced the subset case (part 2.3) through both the idle and nonempty columns of §7.1, and it reaches `ρ(ABC)` as claimed.

### B2. The exit rule stops a run from ever forming

**Blocker for the design as written; a small fix. Confirmed by trace.**

Part 2.2: "Once a round has no majority of mismatches, the node goes back to prefix polling." But `mode=2` skips prefix selection, so a cumulative round can't draw `prefix_mismatch` or `behind_epoch`. Every cumulative round therefore exits. The next two prefix rounds draw abstentions, trigger again, and clear the run (§8.6: "a round without success" clears it).

The cycle is one cumulative round and two prefix rounds. Maximum run length is 1, §8.3 requires at least 3, and so **N1 never freezes `E_{k+1}` and never rejoins**. T43 would catch this.

**Fix:** stay in cumulative mode until the node has frozen and one prefix probe succeeds, with one slot per round probing by prefix.

### H1. The trigger fires on healthy nodes

**High. Confirmed by trace.**

§6.4 returns `behind_epoch` when the **poll's** epoch is above the responder's, meaning the poller is ahead. So every node that freezes before most of its sample, by two rounds or more, fires catch-up. That is routine, and it contradicts both "a normal path pays only for a counter" and the draft's statement about being behind.

Effects: cumulative polls cost `|O ∪ A|` per slot, up to M, on healthy nodes after ordinary freezes. Responders also apply §7.1 row 2 to the leader's next-epoch IDs, so bodies in their `U` become active OUT, lose votes, and return at rollover.

Dropping `behind_epoch` altogether would miss a real case: an isolated node with more epochs than its peers. **Fix:** `prefix_mismatch` for 2 rounds as drafted, and `behind_epoch` only after a longer, time-based wait that exceeds normal freeze spread. To be measured.

### Reconcile cost

Part 2.6's `37 × 2^18 ≈ 9.7M` units per round is correct arithmetic and fits the node bucket. After H1 is fixed it's rare. Three additions:

- **Low.** Step 1's retained MATCH needs a proof over `O_e`, which means enumerating the union of `E_1..E_e`. It has to be inside the budget charge. As drafted it happens at step 3, before step 4 charges (§6.4: "before any proof").
- **Low.** A retained-overlay MATCH votes NO on the poller's later items, even though that peer has them in `W`. For example, N1 has `C` in `W` and `D` active OUT, and the peer has `ABC` frozen and `D` in `W`. The peer says NO on `D`, wrongly, and `D` returns at rollover. Open question 5 should note this.
- **Medium.** Catch-up fetches parents and children together. A child arriving first hits `TX_MISSING_INPUTS`, and the proposal in `daemon-boundaries.md` §3 ends in `local_rejected` at the deadline. Long chains could leave marks that block them until the tip or an independent admission. **Suspected** that this matters in practice.

### Can a hostile minority churn honest nodes?

**Not through the trigger.** It needs a majority of K for 2 rounds, and at β=0.2 that needs 19 of 37. It can add to honest transients until H1 is fixed.

**Unsolicited `mode=2` polls are a responder load** at any time. They are charged and interval-limited. `wanted` positives follow the same rules as ordinary polls, so nothing new enters `W`. Acceptable.

### Part 2.5, a real conflict frozen on both sides

The draft is honest that "remediate" isn't delivered here. It's rare: toy runs produced no split freeze, and §8.8's bound applies. "N1 won't freeze unless it reaches the threshold through a group that shares `a`" adds nothing, because that is already what a root containing `a` means. Remove it as a rule. Staying in cumulative mode until the tip is a standing cost, and it should have its own interval.

## 5. Collision repair

**Trigger soundness.** Sound for honest peers: equal prefix and equal IDs with a different root can only come from a bucket, barring a rare sketch alias.

**Bounded.** Yes, given the limits in part 3.5. The poller rate limit has no value yet.

**Free to trigger.** **Yes, at the design's β. Medium. Calculation.** `root_vote` is a free claim. The threshold of 5 of 37 is 13.5%, below `beta_max`. A hostile 20% reaches it in 89% of rounds, 10% in 31%. The cost is bounded polls, as the draft says, but the node runs "at most one repair at a time" with a limit on repairs per time. So a hostile peer can occupy repair capacity and delay a real one. **Fix:** per-peer limits, a random choice among reporters, and no global slot held by one peer.

**Lower `TxKey` decides.** Correct by §8.5 as a rule (shared counters tie, so `TxKey` decides) for nodes holding both. It isn't "majority decides", and an attacker can grind it. It needs design 1 for conflicting bodies, as the draft says.

### H5. The minority effect is larger than stated, and one outcome can't converge

**High. Confirmed by trace and calculation.**

- **The threshold is wrong.** Part 3.4 says the majority side may not fire below `K/8`. The trigger also requires "the round wasn't a root success". A 75% majority has a root success in 97% of rounds, and at 80% in 99.7%. So the majority effectively never repairs until the minority is about 30%, and it freezes quickly anyway. The minority that stays apart can be up to about 30%, not 13%.
- **The compatible case doesn't reduce to part 2.4.** That part spreads `X` by disclosure of its **ID**. Here both bodies have one ID, so the sketch shows nothing, the majority never learns of the other body, and no epoch's cut fixes it. The minority holds a superset, with a different root, until the tip. Open question 3 touches this but it's not optional.

**Fix, with no new vote type or wire:** the bucket contributes **one** body to `W`, compatible or not. Prefer the body whose inclusion reproduces a `root_vote` that reaches `a` in the round's replies, which a node can check by computing the alternative root. Otherwise use lower `TxKey`. `root_vote` is already on the wire, and forging it needs a sampled majority. That makes the minority follow the majority inside a bucket, which is what open question 1 wanted from a new vote type.

### M4. An ID-level mark can block a hash-level repair

**Medium. Confirmed by trace.**

§7.3 marks `x` rejected for the tip on `invalid`/matched, and §7.1 row 4 stops fetches. Whoever can grind a collision can serve an invalid twin under that ID, which then blocks the repair fetch of the real body. Part 3.5's "repair-bound record" must define this: marks on the repair path should key by hash.

## 6. Interactions

| Interaction | Finding | Severity, evidence |
|---|---|---|
| **D10 return step** | At low load, a pair alone with `W` empty after both go OUT. Every reset restores first-seen preference with zero counters. When both bodies can be held this helps: 50/50 lag 3 flips in 10 rounds, though each node resets often (about 0.7 resets per node per trial, toy). When bodies can't be held, it's an endless loop at `min_cut_interval=0`, with resets about every 7 rounds at each node, and nothing freezes. Load changes the result: both die at high load, flip at low load | **Medium.** Toy, trace |
| **D9 idle** | Sound. A deferred body stays in `U`, and later disclosure takes row 2 as part 1.3 says | Trace |
| **K latch** | Latched K with fewer peers acts like silence. At 35% missing, nothing freezes after a flip, for the existing `a=23` reason. With 24 of 37 peers sampled, a majority still needs 19, so a split near even moves in about 0.3% of rounds per side. Churn or a silent hostile share therefore lengthens the contested state | **Medium.** Calculation |
| **Round duration** | Doubling when `Y+U' >= a` with no root success. A silent hostile 20% plus one honest side share of 50% satisfies this in 46% of rounds, and at 60% in 83%. Rounds can reach 16 s (`max_round_duration`) during the contested phase. The 13–17 toy rounds for 50/50 with β=0.2 silent could then take minutes, about the length of a tip | **Medium.** Calculation; duration not simulated |
| **Donor quotas** | Per-first-donor and per-donor script limits are charged to honest relayers of hostile bodies (part 1.8 admits the reach). An honest donor that's over them gives `hold_limit` for a real conflict. See also M1 | **Medium.** Trace |
| **§13 as written** | The toy suggests §13's "a roughly even split stops everyone" is too strong at load. At 50/50 or 55/45 with no holding, `a` loses its majority half the time on its own side, so both go OUT and the rest of `W` freezes. The stall band at load is more like 60–72%. At low load it's a loop and everything stalls. By §8.2 that's what the rules say, but it needs the simulation lane to confirm. It doesn't remove the problem. It does narrow what D6 has to solve | **Medium.** Trace, toy |

## 7. Is a simpler design adequate?

**Yes for parts of design 1. No for design 2.**

### Drop replacement

**The largest simplification.** Part 1.9 itself says nothing depends on it finishing in time. Without it:

- The winner stays held until the tip.
- Miners use the retained handle (§1.5 item 9), and ordinary selection skips overlay spenders, which part 1.10 needs anyway.
- Bodies are served from the handle, and children validate against holding (part 1.11).
- A block with the winner clears the loser through `removeConflicts`. If no such block comes, the tip resets as it would anyway.

That removes the §7.6 ruling, the fee question, the eviction bound (H4), the worker job and the variant issue. What's lost: until the tip, the node's mempool, RPC and ordinary relay view shows the loser, and children of the winner arriving by ordinary relay stay orphans. The owner's direction concerns Snowstorm's flip, and doesn't obviously need the mempool to follow it.

### The smallest change that gives the owner's behaviour

1. Holding set and flip, with §8.2 and §8.5's order unchanged.
2. Preferred member (open question 1), so a set isn't left empty while unresolved.
3. Capped counter difference (open question 2).
4. **Bounded contested state:** with no FINAL-in member after a bounded time, or on `hold_limit`, the set is effectively OUT at that node until rollover. Sticky and local. Must be simulated.
5. The spam fixes in H3.

No replacement. This delivers "flip like Snowball", with "whack" meaning unresolved in bounded time: the double spend then waits for a block, and nothing else waits for it.

### The even smaller alternative

**Contested means both out, immediately, with no votes.** A body validated without its conflict makes the set effectively OUT at that node for the tip. Bodies are held only to disclose them (one per outpoint, one-shot), and there's no flip. Trace: it's monotone, every node gets there within the time to disclose plus fetch, the root over the rest takes 3 rounds, and no attacker votes matter.

This meets "shouldn't stall" more strongly than anything else here, with far less risk. It **doesn't** "flip to one side", so a double spend waits for a block. It also generalises what already happens at load at 50/50 (section 6). It's the owner's choice, and it can be a first stage, since item 4 above is the same mechanism.

A third option is a deterministic winner: lowest `TxKey` unless FINAL-in, with no votes. It defeats echo as well, and picks a side. It keeps the holding set, and it can be ground by the double spender, who then chooses the winner among their own two spends, which is harmless to others. Any late low-key body beats a long-seen one unless FINAL-in has happened, which takes a few rounds. Worth including in the simulation. I haven't modelled it.

### Designs 2 and 3

**Design 2:** no simpler rejoin exists without giving up immutability. Keep it with B2 and H1 fixed.

**Design 3:** keep the exchange and change the bucket rule (H5). The range narrowing is justified for rare use, and could be simplified only at the cost of bytes.

## 8. What must change before adoption

In this order:

1. **B1:** bounded contested state, plus open questions 1 and 2 adopted, confirmed by simulation under echo and fetch lag.
2. **H3:** corrected spam accounting, one-shot outpoint limit, fee-rate priority, byte limit, fail-safe denial.
3. **Decide on replacement.** Recommend dropping it. If kept, H4 and a fee rule.
4. **B2 and H1:** catch-up exit and trigger.
5. **H5:** one body per bucket in `W`, with `root_vote` adoption.
6. **H2, M1–M4 and section 6's items:** stated limits and small rule fixes.
7. Correct the draft's claims: part 1.8's bound, part 2.2's "merely behind" and "normal path" sentences, part 3.4's `K/8`, part 1.9's seam, and part 2.5's freeze rule.

## 9. Owner questions

Only these need the owner. Everything else above is engineering.

1. **What does "whack" cover?** May an unresolved double spend drop out of coordination after a bounded time and wait for a block? I think this has to be yes, or B1 has no answer. And is it acceptable to skip voting altogether (section 7's alternative), giving up "flip to one side" for a much simpler design?
2. **Must a frozen winner displace the loser in the mempool?** If no, §7.6 stands as written and replacement goes. If yes, §7.6 is rewritten, and a floor-fee winner may evict high-fee packages.
3. **A real conflict frozen on both sides (part 2.5).** "Remediate" isn't delivered. Accept isolation until the tip as a rare stated limit, or approve a second lineage that abandons a frozen prefix? I recommend accepting it.
4. **First-seen.** Once a flip can override it, is that acceptable for anyone relying on first-seen for zero-confirmation? It follows from the direction, but the owner should say so knowingly.
