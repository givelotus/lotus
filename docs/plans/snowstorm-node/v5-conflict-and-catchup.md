# Snowstorm v5 draft: conflict flip, catch-up and collision repair

Status: **design draft for review. Not normative and not accepted.** It is based on contract v4.3, span SHA256 `91ad2e58cd09bb13ededeabe3cbb877d91b1769d0ac02933fbe3295f6ac11c95`. The span, headers and test map are unchanged by this file. D6, D15 and D16 stand as provisional until a reviewed design replaces them.

**Section references.** "Part 1.5" means a section of this file. "§1.5" means a section of contract v4.3.

Evidence: everything here is hand reasoning, plus binomial arithmetic labelled as calculation. Nothing was built, run or simulated for this draft. A simulation lane is testing designs 1 and 2, and no result from it is used here.

## What the owner asked for

Only these words are the owner's. The designs below are drafts written in response to them, and the owner has not approved any of them.

> "a double spend shouldn't stall things. Snowstorm should flip everything to one side or the other like snowball unless something is whack."

On a node that froze a losing prefix:

> "That shouldn't happen... if we see in the next epoch that everyone is trying to vote on an epoch that we don't have -- we should remediate it."

## Summary

| Design | Replaces | Core change | Wire change | Depends on |
|---|---|---|---|---|
| 1. Conflict flip | D6 | One outcome, one action, and refusal reasons. §8.2 and §8.5 are unchanged | None in Snowstorm's protocol | Nothing |
| 2. Catch-up | D15 | A cumulative poll mode and a trigger | POLL `mode=2` | Design 1 for a conflict that is still unfrozen |
| 3. Collision repair | D16 | A repair exchange after one narrow trigger | Two new kinds, and exact-hash body requests on the host's wire | Design 1 for a conflicting bucket |

The findings a reviewer should look at first:

1. **Votes can kill both sides.** Preference is per item, so with enough peers holding neither body, both sides can lose their majorities. The result does not stall, but it isn't "one side or the other" (part 1.5).
2. **Per-peer quotas bound only the first hop.** Once one node holds a conflicting body, its cells disclose that body to honest peers, who then become its donors. The global bound does the real work (part 1.8).
3. **A near-even split under an adaptive attacker is the open liveness question.** The flip removes the ceiling on support, but it doesn't prove a bound on the time to leave an even state (part 1.5).
4. **§7.6 says no vote can cause a host to admit anything.** Replacing a mempool entry after a freeze makes a vote-derived result change the mempool. This needs an explicit ruling (part 1.14).
5. **Appending cannot resolve a real conflict frozen on both sides.** The node stays apart until the next tip (part 2.5).
6. **H3's "votes resolve it" doesn't hold for a conflicting bucket.** Both bodies share one item state, so a tiebreak decides, not the votes. A minority can end up apart while the majority freezes (part 3.4).

---

# 1. Conflict flip (replaces D6)

## Part 1.1 The problem in v4.3

Each host refuses the other side's body. A node can't hold both, so its root can match only peers on its own side, and support for any root is capped at that side's share. §13 gives expected rounds to freeze at K=37 of about 1.7 million at 65%, 292 at 70%, 18 at 75% and 7.4 at 80%. These are calculations assuming independent support. A roughly even split stops everyone for the tip.

## Part 1.2 The design

The mempool still keeps one body per spend, and the host still does all validation. A separate **holding set** is added:

- It is small, bounded and owned by the host.
- It sits beside `mapTx`, is guarded by `mempool.cs`, and is never used for ordinary relay.
- A body enters only if all of these hold:
  1. It arrived on a live Snowstorm `FetchBody` token and matched its short ID and hash.
  2. Its only ordinary refusal was a conflict with what the mempool holds, including a variant TxId.
  3. It passes consensus and policy validation against the state without that conflict, and meets the current mempool minimum fee.
  4. It fits the bounds in part 1.7.
- A held body is reported to the core as an ordinary tracked body. `R`, the core's live set, becomes mempool ∪ holding. The core can't tell where a body resides, and doesn't need to.

Ordinary relay of a conflicting transaction is refused exactly as today. Only a body disclosed through reconciliation can be held.

## Part 1.3 Normal flow

Take two sides `a` and `b`, with a node first seeing `a`:

1. The node cuts `a` into `W`, with stored preference IN. Reconciliation discloses `b`.
2. §7.1 row 8 creates a record starting OUT [D1], and the core emits `FetchBody`.
3. The host refuses `b` for conflict alone, validates it without `a`, and holds it. It journals `TxAdmitted` and reports the new outcome `held`.
4. §7.4 makes `b` active under the live record. Its item state transfers once. `a` and `b` are both in `A`, `b` is in `X`, and `W` and the root don't change.
5. Polls vote on both. In a full reply each peer's `Ŵ` holds one of them, so one side's YES count is the other's NO count.
6. §8.2 moves the counters, and §8.5 picks the winner for `W` under its existing order. If `b` wins, `W` swaps it in, the root run clears and the node's root follows its preference.

Nodes now have the same raw `A`, and each one's candidates differ only by which side it prefers. Every flip adds to the winner's share, so support for the winning root is no longer capped. The flip happens at majority preference, not at FINAL, which review note V6 said it must. The mempool doesn't change at the flip.

If the node is idle when disclosure arrives, §7.1's idle column applies: the body reaches `U`, and the cut's conflict rule selects one and defers the other. A later disclosure of the deferred body takes row 2 and reclassifies it OUT, with no second admission.

## Part 1.4 Why it should flip, by calculation

The table gives the chance that one round moves a counter, for independent `Bin(37,f)` support, along with the chance of reaching the root gate. An odd K has no exact tie when every sampled peer votes.

| Share `f` of the sample on one side | 35% | 45% | 50% | 55% | 60% | 65% | 70% | 80% |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Strict majority (19 of 37 or more) | 0.03 | 0.27 | 0.50 | 0.73 | 0.89 | 0.97 | 0.995 | >0.9999 |
| Root gate (`a=23` or more) | 0.0007 | 0.03 | 0.09 | 0.24 | 0.46 | 0.71 | 0.89 | 0.997 |

At 65/35, a young node on the 35% side should change preference within a round or two, and the share then moves toward all of the sample. Three things are not in this calculation:

- **Counter inertia.** §8.2's counters are cumulative, so a long stay near even gives each node a lead that later votes must overcome.
- **Correlated samples.** Real samples overlap and the network has a finite size.
- **A hostile sample.** See part 1.5.

## Part 1.5 What it does not settle

**Even splits.** At exactly 50% nothing pushes either way except sampling noise. That noise should break symmetry in an honest network, as in Snowball, but the time to do so depends on network size and counter inertia. It is unmeasured.

**An adaptive attacker.** A hostile share of the sample can vote for whichever side is behind, and can answer different pollers differently. Each swap clears the root run at the nodes that swap, and the whole of `W` waits, since one root covers everything. So a stall may survive in a weaker form: the attacker now has to keep working every round, where in v4.3 one transaction was enough. Whether cumulative counters defeat this at `beta_max` needs the simulation lane, with an attacker of this kind in it. This is the main risk to the owner's direction.

**Neither side wins.** The two counters mirror each other only when every sampled peer votes for one side. A peer holding neither body votes NO on both, and both can then lose their majorities. Feedback pulls the same way: at 45/45/10, each side has only a 0.27 chance of a majority per round. Both can reach FINAL-out and retire, the rest of `W` freezes, and rollover returns both to `U`. This doesn't stall, but the pair may then re-split in the next epoch. Open question 1 offers a rule to prevent it.

**Whack cases.** These are the cases the owner's "unless something is whack" could cover. Each keeps its current behaviour: nothing flips, and an anomaly is raised.
- Two conflicting bodies both FINAL-in: `conflict_double_final_in`, keeping neither (§8.5).
- A conflict with a frozen batch: the body can't enter `W` (§8.5). Part 2.5 covers what happens next.
- An invalid body under a FINAL-in item: `final_in_consensus_invalid`.

**Zero-confirmation.** First-seen no longer predicts which side a node ends up on before FINAL-in or a freeze. That follows from the direction, but anyone relying on first-seen should be told.

## Part 1.6 Outcomes: the `refused` row and the new type

`BodyStatus` gains `held`.

| Outcome | Effect |
|---|---|
| `held`/matched, with hash | Exactly the `admitted`/matched row: the record becomes `awaiting_admission`, keeping token, hash and reservation until the matching `TxAdmitted`. Counted as `held_bodies`. Either arrival order gives the same state (§7.4) |
| `refused`/matched, reason `hold_limit` | Nonpunitive. No locally rejected mark, since a slot can free up. The record enters the waiting state with bounded retries at round end. It uses the `final_in_waiting` machinery, but only a FINAL-in item vetoes freeze. Counted |
| `refused`/matched, reason `frozen_conflict` | The body conflicts with a batch this host has retained. Handled by the existing `refused` row. Also feeds part 2.5's anomaly |
| `refused`/matched, any other reason | Unchanged |

`RefusalReason::conflict` narrows in meaning: the host chose not to hold, for a reason other than a limit, for example too many conflicting mempool entries.

The core gains one action, `HeldEvictable{key,incarnation}`, emitted when a body's item reaches FINAL-out. It tells the host that this body may be evicted under pressure. A retired body stays where it is until then, so there's no refetch loop while it's retired, and rollover can still return it to `U`.

## Part 1.7 Bounds

Starting values are placeholders, and none is measured.

| Bound | Starting value | Effect at the limit |
|---|---|---|
| Bodies per spent outpoint, including the mempool's | 3 | `hold_limit` |
| Distinct mempool entries one held body may conflict with | 8 | Refused as `conflict`. This limits how much one body can evict |
| Whole holding set, count and bytes | `H=max(16, M/64)`, inside M | Evict evictable bodies first, then `hold_limit` |
| Bodies held per first donor | `max(4, H/16)` | `hold_limit`. Only bounds the first hop (part 1.8) |
| Chain depth of a held child under a held parent | The mempool ancestor limit | Refused as `conflict` |
| Validation of hold candidates | A per-tip script-check budget, per donor and whole node | `hold_limit`, charged before script checks |

Held bodies count against M (§1.5 item 4, §12), so §12's capacities and proofs don't change.

The per-outpoint limit leaves a case: an attacker can make many conflicting spends of one output, so nodes can hold different subsets. A node that lacks the majority's body takes `hold_limit`. The bodies it does hold then draw NO votes, go FINAL-out and become evictable, and the retry succeeds. That recovers without a mark, but only as fast as FINAL-out, so it is slower than the two-sided case.

## Part 1.8 Relay and free spam

Today a conflicting body is cheap to refuse, because `PreChecks` stops at `txn-mempool-conflict` before script checks. Holding removes that shortcut, on purpose, so spam needs an answer:

- **Reach.** A held body enters `A`, so cells disclose it to every polling neighbour, and they fetch it. One submission to one node can reach the whole network in a few rounds. **So a per-peer quota only bounds the first hop.** Every later hop is charged to an honest donor. Charging those donors could mute them, so a hold refusal adds no mark (part 1.6).
- **What really limits it.** The per-outpoint cap, the fee floor, `H`, and quick release: a body nobody prefers goes FINAL-out, then evictable. A loser therefore holds its slot only for as long as an item takes to reach FINAL-out.
- **Price.** A loser never pays a fee, so each outpoint gets up to two free network-wide relays per tip, and the holding set resets at the tip. Total free traffic per tip is at most about `H` bodies at each node, times body size.
- **Not relayed by inv.** Held bodies are served only by the body request path (§1.5 item 3).
- **Filled set.** An attacker who keeps `H` full turns a real double spend into `hold_limit`, which is the D6 stall for that pair until a slot frees. Evicting the lowest fee rate among bodies not yet evictable would make that cost money, and that's left as open question 3.

Exclusion lists grow by one entry per held OUT body, which reduces `reply_cell_room` slightly. At the limit these are at most `H` entries, within §12's `|X|<=M`.

## Part 1.9 Frozen winners and the host's mempool

After `Frozen`, each member resident only in holding must replace whatever conflicts with it in the mempool.

1. The owner publishes `FrozenView`, then posts a job carrying the tip context to a worker. The post never blocks. A full queue is counted, and the job is rebuilt from the retained batch at the next `Frozen`.
2. The worker takes `cs_main`, then `mempool.cs`, and discards the job if the tip changed.
3. It revalidates the winner against the state without the loser and the loser's descendants. On failure, nothing changes. The winner stays held, the failure is counted, and the batch is unaffected.
4. In one `mempool.cs` section, it journals in this order:
   - `TxRemoved` of the winner's held incarnation.
   - `TxRemoved(conflict)` for the loser and each descendant, using the `removeRecursive` path.
   - `TxAdmitted` of the winner with a new incarnation, from `addUnchecked`.

This uses existing core rules and needs no suppression of the journal. §5.3's frozen row marks the winner not live, and §5.2's archived-body rule marks it live again. It "stays frozen and enters no other set". The batch, the overlay and the retained handle don't change. This is the seam §7.6 already described.

The loser is by then active, retired or open, and §5.3 handles each. It can't be frozen unless the batch conflicts with itself, which §8.5 prevents within one prefix. A loser's descendant can't be frozen either, because dependency closure would need the loser in `O`.

Nothing depends on replacement finishing in time. A later fetch of the loser is refused as `frozen_conflict`, because the host checks `FrozenView` at hold time.

The shadow set on the owner is keyed by TxId today (`daemon-boundaries.md` §3). It must become keyed by `(TxId, tx_hash)`, since holding allows two variants of one TxId.

## Part 1.10 Mining

- **Before a freeze,** nothing changes. Ordinary selection reads the mempool, which holds that node's own side, and the resulting block is ordinary.
- **From a frozen overlay,** §1.5 item 9 already allows mining from a retained handle while its inputs remain valid. So a winner not yet promoted is minable.
- **After the overlay,** ordinary selection has to skip any body spending an overlay input until replacement finishes. Otherwise `TestBlockValidity` fails and the node falls back, which costs the overlay but not the block.
- **Held bodies** that aren't frozen are never mined.

## Part 1.11 Children under D8

- **Children of the loser.** They stay effectively OUT while the parent is outside `O_{k-1} ∪ W`. Peers list them in `X`, which counts as NO, so they can reach a real FINAL-out. D8 doesn't change, and that behaviour remains the [SIM] item M7. A flip and flip back can cost a child until rollover. Replacement removes the remaining children with reason `conflict`.
- **Children of a held body.** Without a rule, a node that flips to `b` couldn't accept `b`'s child, because its parent isn't in the mempool, and that would rebuild the stall one level down. So a matched child on a live token is validated against mempool ∪ holding, and held. Its parent is tracked, so §1.5 item 5 is satisfied. The depth limit is in part 1.7. Past that limit, it takes the `refused` row.
- **Promotion order.** A batch is promoted in topological order, as `O ∪ W` is dependency-closed.
- **Eviction.** Evicting a held parent also evicts its held descendants, journaling each.

## Part 1.12 Tips, resync and restart

- **Tip change.** The holding set is cleared in the same section as the bulk clear, before the settlement mark, and `surviving` is mempool only. Those removals are covered by the mark (§11.3), so the core sees one reset. Clearing goes first so a re-admitted transaction can't collide with a stale held body.
- **Consequence.** An unresolved split comes back at the next tip, each node with its own side, and has to be fetched again. Open question 4 asks whether to retain.
- **Resync.** A capture under `mempool.cs` includes holding, so `MempoolResync` still gives the complete live set.
- **Restart.** The holding set isn't persisted.

## Part 1.13 Journal order and locks

Checked against `daemon-boundaries.md` §§3, 8 and 9 (`g_msgproc_mutex -> cs_main -> mempool.cs -> V2 handler m_mutex`, with journal and inbox mutexes as strict leaves).

| Rule | How this design keeps it |
|---|---|
| Owner never takes `cs_main` or `mempool.cs` | Hold validation and replacement run on workers. The owner only posts jobs |
| `TryPush` never waits, and nothing is acquired under a Snowstorm mutex | Journal pushes stay leaf calls under `mempool.cs` |
| Journal is in mempool commit order | Every holding insert or remove happens under `mempool.cs`, with its entry pushed in the same section |
| Parallel admission commits in Phase C under `LOCK(cs_main)` (`validation.cpp:3899`) | The hold insert is one more commit in Phase C. Script checks stay outside the lock, but limits are rechecked at commit |
| One token, one outcome (§1.5 item 2) | `held` is that outcome. A dead token is ignored, and the journal entry still delivers the admission |
| Tip settlement (§1.5 item 7) | Holding is cleared inside the transition's section |

`CCoinsViewMemPool` doesn't hide outputs spent in the mempool, so the hold path may be able to skip the conflict test and reuse `PreChecks`. That's from reading, and is unconfirmed. Children need an extra view layer over holding.

## Part 1.14 Check against the owner-confirmed admission rules

Rules are from `protocol-alignment.md` §1 and the contract.

| Rule | Result | Why |
|---|---|---|
| Host owns admission; Snowstorm is notified | Kept | The host alone validates and decides to hold. `TxAdmitted` now means "the host tracks this body", which is a wider meaning and should be stated |
| Ordinary admission enters `U` | Kept | Unchanged. A held body with no live target also enters `U` (§7.4 item 2) |
| Explicit epoch cut | Kept | Selection's conflict rule already handles two conflicting bodies in `U` |
| Recovery revises `W` | Kept | This is the mechanism of the flip |
| **Already-admitted recovery changes classification without double admission** | Kept | A body held in `U` takes §7.1 row 2. A held body is never fetched or admitted twice. Promotion's second `TxAdmitted` applies only to a frozen key, under §5.2's archived rule. It's a new incarnation and not a second logical admission, and it changes no class |
| Pending membership and origin | Kept | Ordinary admissions stay out, and nothing Pending enters a set before admission |
| Pending body outcomes | Changed | A conflict refusal becomes `held`. Other refusals are unchanged. `hold_limit` adds a waiting path without a mark |
| Pending suspension and caps; across epochs | Kept | A dormant record's body enters `U` under D5 |
| Abstentions cast no vote and don't shrink K | Kept | No change |
| **Frozen batches immutable** | Kept | Replacement changes the mempool and residency only. Batch, overlay and handle don't change, and §5.3 and §5.2 already allow not-live and live again |
| Later voting scoped to working epoch | Kept | No change |
| Root confidence resets on a root change | Kept | Each flip clears the run |
| Tip reset | Kept | The holding set is cleared, and `surviving` stays authoritative |
| §1.5 item 1: "A decoded ID or a root claim never causes an insertion" | Kept, narrowly | The decode only starts a fetch, and the host validates before holding. The holding set isn't the mempool |
| **§7.6: "no vote can cause a host to admit anything"** | **Conflict: needs a ruling** | Replacement moves a body into the mempool because a batch froze, which comes from votes. The host still validates, and could decline. This sentence would need rewriting: "no vote can make a host accept a body it hasn't validated" |
| No consensus rule added | Kept | Blocks are judged as before |

I couldn't find an owner-confirmed rule that holding breaks outright. The §7.6 sentence is contract text from a provisional decision, not an owner rule, but it's the one the owner's direction most directly touches.

## Part 1.15 Changes needed

**Sections.**
- §1.2, §1.3: `held` and `HeldEvictable`.
- §1.5 items 1, 3, 9, 10: holding, service from holding, mining with replacement. Item 10's sentence about a bounded pool is replaced.
- §5.1: `R` includes held bodies.
- §7.3: the rows in part 1.6. §7.5: waiting without a veto.
- §7.6: rewritten.
- §8.5: a note that nothing changes, and a [SIM] tag on flip dynamics.
- §10: counters.
- §11.3: holding cleared at settlement.
- §12: the bounds in part 1.7.
- §13: the variant and conflict limitation is rewritten, with the split table kept only as v4.3's history. Add the risks in parts 1.5 and 1.8.
- `RefusalReason`: adds `hold_limit` and `frozen_conflict`.

**Wire.** None in Snowstorm's messages. Body transfer is the host's wire and is unchanged by this design (design 3 changes it).

**New tests,** numbered after T36. None exists yet.
- **T37 flip.** Both sides of a split at 90/10, 65/35 and an even split, with an abstaining fraction and peers that hold neither. Asserts the node's `W` and root follow preference and that a flip clears the run. Bounds on rounds wait for the simulation.
- **T38 hold outcome.** `held` in both arrival orders, a dead token, §7.4's association, row 2 reclassification, no double admission.
- **T39 bounds.** Each bound in part 1.7 at the limit and past it. `hold_limit` leaves no mark. `HeldEvictable` on FINAL-out only. Eviction order.
- **T40 replacement.** Journal order, no change to batch or overlay, §5.2's rule, a failed revalidation, a replacement racing a tip change. Mining from an unpromoted handle.
- **T41 chains.** Held child of a held parent, depth limit, flip and flip back, promotion order.
- **Daemon boundary cases.** Lock order, no `cs_main` on the owner, parallel admission on and off, shadow set equal to `getrawmempool` plus holding.

**Map changes** (`V2-TEST-RETIREMENT.md`).
- T33 is replaced. It pins the stall, and now has to assert the flip.
- `T10_wrong_body_is_peer_local_and_policy_rejection_is_not_fraud` adds the new reasons and `held`.
- T27 adds both bodies held, and swaps.
- T31 notes conflict is no longer a refusal path for a FINAL-in item, except at `hold_limit` and `frozen_conflict`.
- T12 adds derived holding limits.
- `V3-OVERRIDE-DESIGN-NOTE.md` is superseded.

**Hostile peer: what it can do.**
- Disclose a valid conflict, which relays network-wide free of fees within the bounds.
- Fill `H` for a while, delaying real conflict handling until FINAL-out frees slots.
- Vote adaptively near an even split to delay a flip (unbounded in this draft).
- Spend script validation at each node, up to the budget.
- Force a miss on first-seen expectations.

It can't make a node hold an invalid body, change a frozen batch, or cause an unvalidated insertion.

**Open questions.**
1. **Should a conflict set always have a preferred member?** This would be closer to Snowball: while no member is FINAL-out, the member with the larger `count_in - count_out` stays effectively IN, even if both are stored OUT. It stops both sides dying, and it changes §8.5's "fabricates nothing" stance. The simulation should compare the two.
2. Should counters near a contested state be capped, to limit inertia? §8.2 keeps them uncapped.
3. Should eviction use fee rate, which adds a price to filling `H`?
4. Should a held body survive a tip, at the cost of revalidation, so a split needn't be rediscovered?
5. Are three-way conflicts worth more than the cap of 3?
6. Is the §7.6 rewrite acceptable to the owner?

---

# 2. Catch-up (replaces D15)

## Part 2.1 The problem in v4.3

A node with `AB` frozen has prefix `ρ(AB)`. Peers with `ABC` frozen retain no record of that root, so §6.4 gives REPLY_ABSTAIN(prefix_mismatch), with no peel, fetch or vote. The node is cut off until the next tip. It might append `C` by chance through D5, and if it did, ordinary polling would just resume, because prefix roots are path independent (§1.6). So the missing piece is narrow: **a way to learn what's different, and evidence to vote on it.**

## Part 2.2 The design

**Trigger.** More than `K/2` of a round's sampled peers reply `prefix_mismatch` or `behind_epoch`, for 2 consecutive rounds.
- Only sampled replies count. Inbound polls naming an unknown prefix are what the owner described seeing, but §6.4 is right that a node doesn't choose its inbound peers, so they could be Sybils. They are counted as a statistic and trigger nothing.
- A node merely behind doesn't trigger this, because peers retain its prefix and serve the historical state.

**Cumulative poll.** While triggered, every slot in the round uses POLL `mode=2`. Cells cover the poller's `IDs(O_{k-1}) ∪ A`, and `set_size` counts the same set. `root` is the poller's working root `ρ(O_{k-1} ∪ W)`.

**Responder.** In §6.4 step 3, `mode=2` skips prefix selection:
1. If `root` equals the responder's working root or a retained overlay root, reply REPLY_MATCH with the proof over that set's IDs, with no peel. Path independence makes this valid however each node got there.
2. Otherwise select the **cumulative state**: raw `IDs(O_{k-1}) ∪ A`, candidates `IDs(O_{k-1} ∪ W)`, root `ρ(O_{k-1} ∪ W)`, and exclusions `X`.
3. Peel and reply as usual, REPLY_DIFF or REPLY.
4. Apply §7.1 to poller-only IDs, as in the active state today.

**Poller.**
- `missing` IDs go through §7.1 like any other: fetch, then host validation.
- A later-epoch append is the only way in. A fetched body becomes active OUT in the working epoch if `W` is nonempty, or reaches `U` and the next cut if idle. It then earns `W` through votes. Cumulative replies count a peer's frozen members as present, so those votes are real evidence.
- Root runs score cumulative MATCH replies under §8.6, with no other change. A freeze produces `E_{k+1}`, and **no frozen batch is ever rewritten**.
- Once a round has no majority of mismatches, the node goes back to prefix polling.

**State.** There's no retained sketch. Cumulative cells are built on demand, exactly as §5.6's historical service does. Nothing is stored and nothing is sent unless the trigger fires, so a normal path pays only for a counter.

## Part 2.3 Subset case

N1 has `AB` frozen and peers have `ABC` frozen, or `ABC|D` in progress.

1. The trigger fires. The reply lists `C` as `missing`.
2. N1 fetches `C`. It joins `W`, by vote or by idle cut.
3. N1's working root is `ρ(ABC)`. Peers with `ABC` frozen answer MATCH, whether that root is current or a retained overlay.
4. N1 freezes `E_{k+1}=C`, and its prefix is now `ρ(ABC)`, the same as its peers'. Epoch numbers can differ, and §6.4 ignores them for selection. Ordinary polling resumes.

Block lookup works from the same overlay root.

The reverse is also covered: if N1 froze `ABC` and peers froze `AB`, peers can serve N1 historically, and they can learn `C` from N1's cumulative poll.

## Part 2.4 Each has an extra

N1 has `ABX` frozen and peers `ABY`, with `X` and `Y` compatible.

1. N1 appends `Y`, reaching `ρ(ABXY)`. No peer has that root yet.
2. Peers learn `X` from N1's `wanted` list, through the responder's §7.1 step, and fetch it. If a peer's `W` is nonempty, it starts OUT, loses votes, retires, and returns to `U` at rollover. If it's idle, it reaches `U`. The next cut selects it IN at every node holding it, under D5 and D9.
3. Once peers freeze `X`, cumulative sets are equal and N1 gets MATCH.

This converges only if `X` spreads. If peers reject `X` or never select it, N1 stays a superset until the tip: it keeps appending and can't freeze against those peers. This costs that node coordination, not validity, and each epoch's cut gives `X` another chance. No rule here forces peers to take `X`, nor should it.

## Part 2.5 A real conflict frozen on both sides

N1 has `a` frozen and peers `b`. **Appending can't resolve this.** `O ∪ W` can never hold both, `a` can't leave a frozen batch, and roots can't become equal this tip. What's still possible:

- **Detection.** A `frozen_conflict` refusal on a body that a sampled majority reports gives the anomaly `frozen_conflict_with_network`. This is the owner's "whack" case. It needs a failure of the root budget or a hostile sample, and the rate under attack isn't known.
- **Keep the rest in sync.** N1 stays in cumulative mode and appends everything not in the conflict's cone, so that its set differs only by `a`, `b` and their descendants. It keeps serving bodies and answering polls. It can't reach a root match with those peers.
- **Stop adding risk.** N1 won't freeze unless it reaches the threshold through a group that shares `a`.
- **Mining.** N1 can still mine its overlay. The block is judged by ordinary validity, and the race is settled by the chain.
- **End.** The next tip resets everything. So the harm is bounded at one tip for one node or group.
- **Rebasing (not recommended).** A node could start a second lineage on the network's prefix while retaining the old batches for lookup. That leaves each batch untouched, but abandons a prefix, adds memory and cases, and needs owner approval.

## Part 2.6 Changes needed

**Sections.**
- §5.5, §5.6: cumulative service builds cells on demand and retains nothing.
- §5.7: replaces "No continuation with an `ABC` network is promised" with the case above.
- §6.1: `mode=2`.
- §6.2: `B_j` and `basis_check` run over the cumulative raw set. Positional encodings are unchanged.
- §6.4: step 3 branch, as above.
- §6.5: a round-level cumulative flag. `A_cap` stays the voted items, and the reference gains `IDs(O_{k-1})` for decode.
- §6.6: `wanted ⊆ IDs(O_{k-1}) ∪ A_cap`, and the `set_size` check uses the cumulative count.
- §6.8: sizing, see open question 3.
- §10: `catchup_rounds`, `frozen_conflict_with_network`. `prefix_isolated_rounds` stays.
- §12: a per-connection minimum interval for serving `mode=2`.
- §13: replaces the isolation limitation with parts 2.4 and 2.5.
- D15 is rewritten. State selection by prefix root stays for modes 0 and 1.

**Wire.** One new POLL mode value. Fields, kinds and reply layouts stay the same. The `prefix_root` field stays in the header and is echoed, but doesn't select in `mode=2`. New goldens are needed. Since nothing has been released, no negotiation or alias is needed, and wire version 3 could stay. A reviewer may still want a bump.

**Cost, by calculation.** The budget formula is unchanged with `|selected raw set| = |O ∪ A|`, up to M. A node answering all K of a round's cumulative polls at maximum M spends about `37 × 2^18 ≈ 9.7M` units per round, against the node-wide `2^24` per second. That's within the bucket at one round per second, but each peer's bucket and the unit-cost spread in §12 aren't in that figure. If the whole network is cumulative, responders abstain with `resource_limited`, which delays catch-up. Unmeasured.

**New tests.**
- **T42 trigger.** Not fired by a minority of mismatches, one round, inbound polls or a merely behind node. Exits correctly.
- **T43 subset.** Different epoch numbers, MATCH on a retained overlay, later freeze, prefix equal to peers', ordinary polling resumed, earlier batches byte-identical.
- **T44 each has an extra.** `X` spreads and roots converge. `X` is rejected and N1 stays a superset, with bounded polling.
- **T45 frozen conflict.** Anomaly, batch unchanged, non-conflicting items still appended, tip reset clears it.
- **T46 cost.** Budget charged before work, no state retained, per-connection interval, no extra bytes or allocation on a normal run.
- **Additions to T11 and T23.** Goldens and hostile `mode=2` frames.

**Map changes.**
- T32 inverts where it pins isolation until the next tip. Its prefix-selection half stays.
- T11 adds `mode=2`.
- T23 adds hostile cumulative frames.
- T30 and T12 are unaffected, unless §12's new interval adds a derived limit.

**Hostile peer: what it can do.**
- Lie about a mismatch. That needs a majority of the sample for 2 rounds, and only costs extra polls.
- List fabricated `missing` IDs, which draws a fetch and a fault mark under existing quotas.
- Send cumulative polls for maximum work, bounded by the budget and interval.
- Learn the poller's full ID set from cumulative cells, which is mild but new at this size.
- Provide a real valid body, which still has to be validated and win votes.

It can't rewrite a batch or get a body into `W` without a sampled majority. A hostile majority of the sample is outside §8's assumption already.

**Open questions.**
1. Is 2 rounds right for the trigger, and should `behind_epoch` count equally with `prefix_mismatch`?
2. Should catch-up keep working items in the same epoch, or wait for N1's own rollover?
3. Should cumulative rounds use a separate sizing bank? A large first gap shouldn't disturb the normal one.
4. Should a superset node stop voting in ways that keep its own `X` alive, or is that its normal right?
5. Is a retained-overlay MATCH strong enough to count toward a freeze? This draft says yes, since a frozen peer's prior root is stronger evidence than a working one, but it's a new use.
6. Is rebasing in part 2.5 ever worth having?

---

# 3. Collision repair (revises D16)

## Part 3.1 The problem in v4.3

Two bodies under one short ID are invisible to sketches. Nodes holding different bodies reach equal IDs with different roots, so items agree, roots never match and nothing freezes. This costs an estimated `2^32` work per tip, which hasn't been measured. It's the analogue of a compact block failing to reconstruct, and the answer is the same: go and get the data. Review H3 suggested the mechanism.

## Part 3.2 Trigger

Round end, all of:
- `same_ids_different_root` (§6.6) incremented from at least `max(2, ceil(K/8))` distinct sampled peers in that round. That's 5 at K=37.
- The round wasn't a root success.
- No repair is in progress, and the repair budget has room.

§6.6 already computes that counter, so a normal round spends only that comparison. **No repair state exists, no bytes are sent and no allocation happens until the trigger fires.**

## Part 3.3 Exchange

The poller repairs against one sampled peer that reported the difference, moving to another if that peer fails.

1. **Keyed XOR by range.** `REPAIR_REQ` carries a fresh nonce and up to 16 ID ranges. The poller chooses boundaries by rank in its own candidate IDs, so the ranges are even regardless of how IDs are spread. `REPAIR_REPLY` gives, per range, the ID count and a 128-bit XOR of a nonce-keyed hash over `(short_id, tx_hash)` for its candidates. The fresh key means a crafted pair can't be prepared in advance to cancel.
2. **Narrow.** The poller compares with its own values and subdivides each range that differs. That takes about `log_16 M`, or 5 polls at maximum M.
3. **Hashes.** For a single-ID range, the reply lists that ID's `tx_hash` values, up to `repair_bucket_max`, with 4 as a starting value. Each must map to that short ID under the tip key. If not, the reply is terminal and attributable.
4. **Fetch by exact hash.** Unknown hashes go to `FetchBody{peer,short_id,fetch_id,expected_tx_hash}`, which already carries the hash.
5. **Admit.** The host validates as usual, and the journal delivers `TxAdmitted`. The body joins the live item's state as active.

A count that differs in a range ends the repair, because the zero-difference premise failed.

Repair must also run over the cumulative state, in case the collision is in a frozen batch, since that shows up as a prefix mismatch and a zero difference under design 2. A frozen batch is still never rewritten: a compatible other body is appended. A conflicting one is part 2.5's case.

## Part 3.4 Resolving the bucket

Item state and sketches are keyed by short ID (§3.2), and classification by body. So both bodies in a bucket share one set of counters.

- **Compatible bodies.** Both are in `W`. Every node holding both has the same root.
- **Conflicting bodies.** §8.5 orders by FINAL-in, then counters, then `TxKey`. Since the counters are shared, **the lower `TxKey` always wins**. H3 said "votes resolve it", but they can't, because a vote can't tell two bodies with one ID apart. This needs design 1 too: without a holding set, the second body is refused and the split stands.

There's a limit to it. The trigger may not fire on the majority side when the minority is below `K/8` of its sample. Then the majority freezes without the minority's body, and either:
- the minority adopted the majority's body and keeps a superset (compatible), which is part 2.4; or
- its own body has the lower `TxKey` (conflicting), and it stays apart until the tip.

This is still much better than v4.3, because **the blast radius shrinks from the whole tip to that minority**. Per-body votes would fix it, at the cost of a new vote type, and that's open question 1.

## Part 3.5 Changes needed

**Sections.**
- §1.2, §1.3: repair requests and replies travel in `WireMessage` and `Send` as usual.
- §1.5 item 3: body service by exact hash.
- §3.2: repair is now a limit's remedy, and the stated limitation changes.
- §6.1: new kinds.
- §6.4: responder path for REPAIR_REQ: structure, tip, state selection, budget, reply.
- §6.6: trigger.
- §6.10: new attributable faults.
- §7.1: a repair-bound record for an ID already in `Ref`. §7.2: its form. §7.4: association with a live item, where the body joins under existing state.
- §8.5: an explicit statement on a conflict inside a bucket.
- §10: `repairs_started`, `repair_polls`, `repair_bodies`, `repair_aborted`.
- §12: new row and budget.
- §13: D16's limitation is rewritten, with the remaining cases.
- D16 is revised.

**Wire.**
- Kind 5 `REPAIR_REQ`: common header, then `nonce[16]`, `root[32]`, `scope:u8` (0 selected state, 1 cumulative), `range_count`, `(lo:u64, hi:u64)` per range. Up to 16 ranges.
- Kind 6 `REPAIR_REPLY`: common header, then `root_vote[32]`, `range_count`, and per range `count`, `xor[16]`, plus `hash_count` and `tx_hash[]` for a single-ID range.
- A reply uses the same `poll_id` correlation, against one dedicated repair slot. It supplies no vote. `REPLY_ABSTAIN` keeps its existing reasons.
- **Host wire:** the body request has to be able to name a `tx_hash`, since by-short-ID service can return the wrong body of a bucket. This is the one wire change outside the contract.

**Bounds, starting values, none measured.**
- At most one repair at a time per node.
- 16 ranges per request.
- `repair_bucket_max=4`.
- At most 8 differing IDs in flight, with more after those finish.
- A responder charge of `poll_base_units + |candidates| + ranges`, to both §12 buckets, with a per-connection interval.
- A poller limit on started repairs per time, not per tip. A hard per-tip cap would let a few ground collisions restore the stall.

**New tests.**
- **T47 no cost.** Zero repair frames, no repair state and no allocation over ordinary runs, including equal-ID rounds below the trigger.
- **T48 narrowing.** One and several differing buckets, at small and maximum M, in the expected number of polls, against an independent model.
- **T49 buckets.** Compatible bodies reach one root. Conflicting bodies pick the lower `TxKey` on every node holding both. A minority below the trigger is pinned as stated in part 3.4.
- **T50 hostile repair.** Forged XOR, a hash not mapping to the ID, an oversized bucket, a differing count, a fake trigger below threshold, budget exhaustion.
- **T51 cumulative scope.** A collision in a frozen batch appends a compatible body and leaves the batch untouched.
- **Additions to T11 and T23.** Goldens and malformed frames, and §6.6's counter pins the trigger.

**Map changes.**
- T23 adds repair frames, and its grinding case now expects repair rather than a stated stall.
- T11 adds kinds 5 and 6.
- Any test pinning the short-ID body service adds exact-hash requests.
- D16's §13 limitation test changes with the text.

**Hostile peer: what it can do.**
- Fake `root_vote`s to trigger repair. That needs the threshold of distinct sampled peers, and costs only bounded polls.
- Forge XORs to send narrowing the wrong way, ending in a real hash that gets `not_found` and a fault mark, or a repair abort. A wasted repair per peer per interval.
- Grind real collisions at `2^32` each, by estimate, to cost repair work on every node. Since each needs its own grind, cost scales with what it causes.
- Grind `TxKey` as well, to choose which conflicting body wins a bucket. It can't use this to harm a block's validity.
- Request repair as a responder load, charged and rate-limited.

It can't get an invalid body admitted or an existing batch changed, and the exact-hash fetch can't be substituted with another body.

**Open questions.**
1. Should a repair reply count as a per-body vote, so a minority can follow the majority inside a bucket? That's a new vote type, against this design's aim of staying narrow.
2. Is `max(2, ceil(K/8))` the right threshold? Lower reaches the majority side more often, and higher resists fake triggers.
3. Should a minority holding a compatible extra drop it back to `U`, so it can match the majority sooner?
4. Should repair be a separate exchange, or part of POLL as a mode? Separate is cleaner for "normal paths cost nothing".
5. Does the responder need a sorted candidate index, or is a charged scan enough given how rarely this runs?

---

# 4. How the three fit together

- **Order of adoption.** Design 1 first, as it has the owner's first concern and the other two need it for conflicts. Design 2 next. Design 3 is mostly independent for compatible bodies.
- **Normal paths.** Designs 2 and 3 add one comparison per round and no bytes. Design 1 adds no bytes until a conflict, but it adds a code path in the host's admission and a set under `mempool.cs`.
- **Tests already written.** The implementation and test lanes are working on the current contract. Under this design, their T32 and T33 cases would invert.
- **Other documents to update if accepted.** `daemon-boundaries.md` (verdict mapping, shadow key, holding, replacement job), `porting-ledger.md`, `protocol-alignment.md` §9, and the archive and hash steps for the next contract version.

## What the simulation lane should answer before review closes

1. Rounds to freeze against starting split (50/50 to 90/10), at K=37 and K=32, with counter inertia, against network size.
2. The same, with an adaptive attacker up to `beta_max` voting for the trailing side and equivocating between pollers.
3. How often neither side wins, with some peers holding neither body, and whether open question 1 of part 1.15 fixes it without harm.
4. Convergence for catch-up: subset, each has an extra, and whether `X` actually spreads under D5 and D9.
5. Child behaviour under D8 during flips (M7).
