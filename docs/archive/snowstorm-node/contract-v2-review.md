# Snowstorm contract v2: independent review

Reviewed 2026-11-01 at daemon `4335fa4953`, parent `4dbb2a5422`, span SHA256 `ba7c0de3…a930`. Nothing was edited except this file. No implementation exists, so every "confirmed" below means a hand trace of the text or a calculation. Nothing ran against a node.

## Verdict

**Ready after the listed fixes, and not before. Do not start Stage B test authoring until B1 to B7 are resolved.**

The wire layouts, thresholds, test vectors, worked case and v1 provenance hold up. The state machine does not yet deliver the owner's requirements in three ways:

- **Idle epochs (B1).** At low or moderate load, or whenever an item's arrival is spread by about two rounds or more, disclosure turns a peer's open transaction into an OUT item before the peer can cut it. Nothing freezes until the next tip. One peer can cause this deliberately.
- **Undefined or unbuildable rules (B2, B3).** The exact run rule cannot be computed at the default K for long runs, and several recovery transitions have no defined result.
- **One peer can stop progress (B4, B5).** It can suspend recovery for a whole tip with about nine messages, and can stop freezing indefinitely when `D <= 32`.

The B1 fix below is a semantic change. It has been checked only in a one-transaction toy model, so it needs a real multi-node simulation before freeze.

## Severity and evidence labels

| Label | Meaning |
|---|---|
| **Blocker** | Must be fixed before tests are written against the contract |
| **High** | Real failure mode. Fix or explicitly accept before freeze |
| **Medium** | Ambiguity or contradiction that two implementers could resolve differently |
| **Low** | Cleanup |
| **Confirmed by trace / calculation** | I walked the normative text or computed the value |
| **Confirmed by toy model** | A simplified model of the cited rules agrees. It is not the node |
| **Suspected** | Reasoned, not demonstrated |

## Blockers

### B1. Disclosure to an idle node defeats the cut

**Rules involved:** §6.4 step 8, §7.1 rows 2 and 7, §7.4 row 1, §5.4, §5.5, §8.2. **Confirmed by trace and toy model.**

**Trace.** All nodes are idle (`W` empty) in epoch k. Transaction x reaches N1 first.

1. N1 cuts x: active, stored IN. It polls.
2. Peer N2 holds x in `U`. The poll peels to `+x`, so §6.4 step 8 applies §7.1 row 2: x becomes active with stored **OUT**, and is no longer open. If N2 lacks x, row 7 creates a Pending OUT record, and on admission §7.4 row 1 makes it active OUT.
3. N2's next cut selects only open bodies, so it can never select x as IN.
4. Every peer's `W` lacks x, so N1 gets NO from everyone. Its counters go 0 to 1 and x flips OUT at round end.
5. Every node now votes NO. At K=32 a unanimous run reaches FINAL-out in 3 rounds. The bodies are retired "until rollover".
6. Rollover needs a freeze, and freeze needs a nonempty `W` with a root run. No `W` exists, so retired and active-OUT bodies stay stranded until the next tip.

The rollover cut escapes this only because it is atomic and gated by `behind_epoch`. The idle-cut path, and a first cut after a reorg whose survivors arrive late (H8), are exposed.

**Toy model.** One transaction, 200 nodes, K=32, relay arrival uniform over the stated spread, `min_cut_interval=0`, fetch one round, idle polling every five rounds. Mean frozen nodes after 120 rounds, over 20 trials:

| Arrival spread (rounds) | 0 | 0.5 | 1 | 2 | 5 | 10 | 50 |
|---|---:|---:|---:|---:|---:|---:|---:|
| Contract as written | 200 | 150 | 60 | **0** | **0** | **0** | **0** |
| With the fix below | 200 | 200 | 200 | 200 | 200 | 200 | 200 |

A normal round is at most 4 × the 20th-smallest RTT, and ends earlier if everyone answers. A spread of two rounds is therefore well inside normal global relay. A larger `min_cut_interval` makes it worse. If x has only one holder and no host relay, freezing never happens at all (see B7).

**One peer can do this on purpose.** A peer that sees x early polls others with cells containing x. This answers the brief's question directly: yes, one peer can effectively block cuts on an idle node, because the cut then has nothing to select. Row 7 also pre-empts arrival, because a later relay admission lands as active OUT instead of in `U`.

**Requirement affected.** "An explicit cut captures the complete eligible … open membership." Disclosure removes membership from `U` before capture.

**Suggested correction, in two parts:**

1. While `W` is empty, discovery does not classify OUT. An open body stays in `U`. A recovered body goes to `U` on admission. In either case, schedule the idle cut immediately, so items start IN at every node that holds them. D1's OUT rule applies only when `W` is nonempty, which is the only time there is a root run to protect.
2. When `W` is empty and the idle cut runs, return active-OUT and retired bodies to `U` first and discard their item state, with no epoch advance. This removes the stranding. `min_cut_interval` limits the re-voting rate.

Part 1 lets a peer trigger early idle cuts. That costs only batch size, since there is no run to lose. Simulate it with real load before adopting it.

### B2. The exact run rule cannot be computed at the default K

**Rules involved:** §8.3, §12, DECISIONS "Open risks". **Confirmed by calculation.**

`S_r >= t` compares products of tail probabilities. Distinct multisets of supports generally give distinct products, so exact `T_r` has no small dynamic-programming state. It has to reason over multisets.

| K | Support values | Multisets at r=20 | r=72 | r=243 |
|---:|---:|---:|---:|---:|
| 32 | 13 | 2.3e8 | 1.1e14 | 1.2e20 |
| 64 | 26 | 3.2e12 | 1.0e23 | 1.0e35 |
| 128 | 51 | 1.6e17 | 5.3e34 | 8.6e56 |

Runs this long are reachable. At K=32, an item at 23/32 support (about 70%) needs 72 rounds, and a root run at the gate of 20/32 needs 244. So the concern is at the default K, not only at K of 128 or more, as DECISIONS says.

§8.3 allows digest-pinned tables, but a table still has to be produced by the exact definition. "Certified bounds with an exact fallback" is unsafe, because a path whose bracket is ambiguous needs the fallback. My lattice bracket was ambiguous at K=16, y=12, r=45 at a width of 1/256 nat, and at K=33, y=24, r=40. Remote support patterns choose which paths occur.

There are three more problems:

- The retirement map's T13 says "equal to exact arithmetic **or fail typed**". §8.7 has no behaviour for a typed failure at round end, and §1.4 validates Config without checking feasibility.
- `run_qualifies` is `noexcept` but needs big-number allocation.
- An exact running score is a product with denominator `5^(K·r)`: 18 kbit at K=32, r=243. A histogram of supports needs `K-a+1` counters, which is about 410 at K=1024. That cannot fit the "records are at most 128 bytes" rule for large K.

**Suggested correction.** Make the score normative on a fixed lattice: `e'_K(y) = floor(2^s · -log2 Pr[Bin(K,p0) >= y])`, computed exactly once, with `s` fixed in the contract. Define `T_r` over the integer sum.

- The statistical argument is unaffected, because the tail bound is calculated for the new statistic itself.
- The dynamic program is polynomial. A bracketing lattice run for 11 K values, up to r=1000, took 32 seconds here in unoptimized code.
- Portability is exact, an item needs only one integer score and a length, and floats stay out.

Then cap `sample_size` where the table is feasible. K=1024 has `R=5692` and may not be worth supporting. If a bigger K is kept, make infeasible configurations fail at construction.

### B3. Undefined recovery transitions

**Rules involved:** §§7.2 to 7.5, 8.4, 8.7, 11.6. **Confirmed by trace.**

| Case | Trace | What the text says | Suggested rule |
|---|---|---|---|
| **a. FINAL-out on a Pending item** | A recovered x, still in flight, receives unanimous NO. That reaches FINAL-out in 3 rounds at K=32, which is the normal case for a new or fabricated ID | §8.4 moves "the item's bodies" to retired, and there are none. §7.4 row 1 then makes the later body **active** with "item state unchanged", yet FINAL-out items are not in `A`. No text says whether the record ends | End the item and record at FINAL-out, and keep any token only to swallow the outcome. A later body goes to `U` |
| **b. Disconnect with no alternate** | One donor, in flight. It disconnects | §§7.4 and 11.6 cancel the token and "retry a known usable alternate". The no-alternate case is missing, unlike §7.3. The record could hold a P slot and a `Ref` entry to tip reset with nothing in flight | Same as `not_found` with no alternate, minus the unavailable mark and probation |
| **c. FINAL-in with no alternate after `not_found`** | §7.3: "With no alternate **and no FINAL-in decision**, the record ends." | The FINAL-in case has no state. `final_in_waiting` is defined only for `resource` or `context` refusals, and §7.5's timer applies only there. "The veto therefore always has an exit" is false here | Route to `final_in_waiting` |
| **d. Veto with `policy_override` off** | §7.5: with the flag off, "this section has no effect". §8.7's predicate and §7.3's FINAL-in exception are unconditional, and T27 tests veto exits "both off and on" | Either the veto has no exits, or it does not exist | State that the veto and its exits are independent of the flag, and move them out of §7.5 |
| **e. Awaiting record whose admission is lost** | `admitted`, then journal overflow loses `TxAdmitted`, and the body is evicted. Resync omits it | §7.3 keeps the record "until the matching `TxAdmitted` or tip reset". If FINAL-in, this is another veto with no exit | §11.2 resync ends any `awaiting_admission` record whose body is absent from `entries` and whose seq is at or below S |

### B4. One peer can suspend recovery for the whole tip

**Rules involved:** §§7.1, 7.3, 12. **Confirmed by trace and calculation.**

A peer sends a POLL whose cells encode `set_size = M` fabricated IDs. Each positive creates a record and a fetch with that peer as donor. The peer answers `not_found` at once. Each ID then adds one probation mark and one `(peer, ID)` unavailable mark. With `F = 8M+128`, about **nine polls** exhaust the table, within the per-peer budget (burst `8(M+64)`) over a short period. At very large M the 74892-cell cap limits each poll to fewer IDs, so it takes more polls (I estimate about 40 at maximum M), and each sampled REPLY_DIFF can carry `missing` lists without cells. §12 then sets a node-wide suspended flag "for the rest of the tip", and no one can recover anything unadmitted.

The existing test `T12_height_failure_tables_exhaust_without_eviction_or_refetch` reaches this with a single peer, and the map keeps it, so this is expected behaviour rather than an accident. A host fetch rate limit slows the attack, but the contract does not require one. The worked case then fails unless C also arrives by relay.

**Suggested correction.** Charge failure marks to the donor. Give each peer a quota of `F/8`, say. On exhaustion, stop accepting claims from that donor and report `PeerMisbehaved`, leaving everyone else unaffected. Keep a global ceiling as a backstop, but make it reachable only through many distinct peers.

### B5. One peer can stop freezing when `D <= 32`

**Rules involved:** §8.1, §8.3. **Confirmed by trace.**

`K = min(D, sample_size)` and "a change of K clears a nonterminal run". With `D <= 32`, a peer that connects or disconnects between rounds changes K, which clears the root run and every item run. A reconnect has a new PeerId, so this needs no special standing. The shortest possible run is 3 rounds, and most sample sizes need much longer, so one toggle every two rounds prevents freezing and FINAL forever. Honest churn has a milder version of the same effect.

The owner asked whether one peer can force resets. D1 protects against disclosure resets, but this path is open.

**Suggested correction.** Latch K for the epoch. If `D` falls, sample `min(D, K)` and still score against the latched K. Missing peers then behave like abstentions, which are conservative and do not reduce K. Raise K only at rollover. Re-latch downward only when `D < success_threshold(K)`, because success has become impossible. Peer churn then cannot clear a run while success remains reachable.

### B6. The round duration has no ceiling

**Rules involved:** §6.9. **Confirmed by trace and calculation.**

The duration "never shrinks within a tip" and doubles (saturating) whenever `Y + U' >= threshold` with no root success. The only ceiling is `INT64_MAX` microseconds. A round with one silent peer lasts its full duration.

- **D=K=3.** The threshold is 3, so one silent peer gives `Y=2, U'=1`, which doubles every round and never succeeds. Twenty rounds from 200 ms is about 58 hours per round.
- **K=32 with silent peers.** P(doubling per round) is P[Bin(32, 1-s) < 20]:

| Silent fraction `s` | 0.2 | 0.25 | 0.3 | 0.35 | 0.4 | 0.5 |
|---|---:|---:|---:|---:|---:|---:|
| P(doubling per round) | 0.006 | 0.038 | 0.133 | 0.310 | 0.538 | 0.892 |

  `s = 0.2` is exactly the default `beta_max`, so this is inside the assumed adversary. It is a one-way ratchet: about six doublings per 1000 rounds, with nothing to undo them. Rates at `s` of 0.3 or more are reachable by inbound connections, which §13 says the core cannot prevent.
- **Transient outage.** All slots go unanswered for 60 seconds, and the duration ends near 60 seconds. Afterwards, any round containing one silent peer or one lost message waits the full 60 seconds for the rest of the tip. There are no retransmissions, so 10% loss hits nearly every round.

**Suggested correction.** Add a `max_round_duration` Config value. Let the duration decay toward the normal formula after a root-success round, or at each rollover. Add a T21 test for outage then recovery: the retirement of `T16_forced_lost_continuations_and_live_edit` removes the only test with this shape (B7).

### B7. The retirement map promises tests that cannot pass as adapted

**Confirmed by trace against the test code.**

- **Tests that assert convergence v2 forbids.** `T12_fifty_heights_twenty_nodes_allocated_byte_soak` admits one distinct body per node after the tip and requires every node `frozen`. `T16_loss_and_rtt_jump_eventual_exact_reconciliation` does the same with four bodies per node. Under v2, each body has one holder and one YES vote, so it goes OUT everywhere and nothing freezes (B1's single-holder result). The map says "workload stands" and "stands". After the B1 fix they could pass, but until then the map hides a conflict.
- **Fixtures below `D=3`.** The map flags only `T9_three_node…` and T16's two-node run, but a node with `D<3` never polls. Unflagged cases I read directly:
  - `T7_static_reconciliation_7000_fresh_trials` (2 nodes, D=1)
  - `T16_terminal_status_correlation_and_no_immediate_reopen` (1 peer)
  - `T12_height_failure_tables…` (1 peer)
  - `T11_normal_response_order_identity_and_snapshot_binding` (D=2)
  - `T10_done_honest_donor_survives_false_not_found` (D=2)
  - `T8_same_peer_positive_after_negative_and_removed_readmitted_id` (D=2)

  A grep finds more than a dozen further pooling, session, T11 and T12 cases built on hosts with one to three nodes. Many add scripted peers, so each needs checking rather than the entry "Same".

**Suggested correction.** Reclassify these after B1. State the node count for each case, and do not let "Stands" cover a changed final assertion.

## High

### H1. Epochs are matched by number, so identical overlays cannot talk, and a split isolates a node

**Rules involved:** §6.4 steps 3-4, §5.7, §13. **Confirmed by trace.**

Node A froze `E1=AB, E2=C` and is at epoch 3 with prefix `ρ(ABC)`. Node B froze `E1=ABC` and is at epoch 2 with prefix `ρ(ABC)`. Both have the same cumulative set.

- A polls B: 3 is above 2, so `behind_epoch`.
- B polls A: 2 is below 3, so A selects its historical `E_2`, whose prefix is `ρ(AB)`, so `prefix_mismatch`.

They can never reconcile, although the commitment is path independent by §1.6. §13's "genuine prefix split" does not describe this, since nothing about the sets is split.

The worked case's own branch has a related gap. If N1 froze `AB` and peers froze `ABC`, §5.7 says C "joins a later cut, or a later working epoch if a fresh current-epoch decode establishes a new target". But every N1 poll draws `prefix_mismatch`, and "no peel or fetch follows", so no decode can occur. N1 gets only all-terminal rounds until the next tip, and nothing can leave `W` once it is nonempty. The frozen batch rule is right; the promised continuation is not.

**Suggested correction.** Select the responder's state by `prefix_root`, against the retained root records, and treat the epoch number as a hint. That fixes the first case outright. The second needs an owner decision (Q1).

### H2. Host-refused conflicts and variants stall the minority, by default

**Rules involved:** §§3.1, 7.3, 7.5, 8.5, 13. **Confirmed by trace; host facts from `daemon-boundaries.md`.**

`mapTx` is keyed by TxId, and the mempool holds one spend of an output. A variant has the same TxId but a different `tx_hash`, so it has a **different short ID**.

Say 65% of nodes hold v2 and 35% hold v1:

1. v1 holders decode `+s(v2)` and fetch. The host refuses. With `policy_override` off this means locally rejected, and the record ends.
2. v1 receives majority NO and goes OUT.
3. These nodes can never hold v2, so their root can never match. They do not freeze for the rest of the tip.
4. The majority freezes, then polls them in epoch k+1 and draws `behind_epoch`. With 35% abstaining, majority-side support is about 21/32, barely over the threshold of 20, so its runs are long too.

The attacker's cost is one self-signed transaction with two valid witnesses, or a double spend, split across the network. It can be repeated every block.

The cost is lost coordination, not an invalid block. But §8.5's conflict logic cannot act with `policy_override` off, because both bodies are never tracked. §13 does not mention this stall, although `daemon-boundaries.md` risk 10 does, and no T-group covers it.

**Suggested correction.** Either implement the replacement part of §7.5 in the base flow, or list this explicitly in §13 and add a test (Q2).

### H3. Ground short-ID collisions: no repair is the wrong trade at this cost

**Rules involved:** §3.2, §13, DECISIONS item 4. **Confirmed by trace; attack cost estimated.**

The attacker makes two conflicting bodies with one short ID under the current tip's key, and sends one to each half of the network. Both sides see zero sketch difference and different roots. Items agree, roots never match, and nothing freezes for that tip if neither side reaches the threshold. Birthday search takes about 2^32 hash-pair evaluations per tip, and body bytes are free to grind. I estimate minutes on a small machine (suspected, not measured).

This one attacker can then stop freezing across the network for every tip. §13 states the effect honestly, but says "a root run for that candidate", and the blast radius is the whole tip. An epidemic of `same_ids_different_root` is also directly detectable, which makes repair cheap to trigger.

**Suggested correction.** Add one narrow repair, triggered only by a verified zero difference with a different root: a nonce-keyed XOR over `(short_id, tx_hash)` by ID range, narrowed by binary search over a few polls, then bodies fetched by exact hash. If the bucket holds incompatible bodies, votes resolve it. At minimum, record the true cost and scope in §13 (Q3).

### H4. The responder budget does not bound the node

**Rules involved:** §12. **Confirmed by calculation.**

- **Per peer only.** At `M=262112` a peer may spend `64(M+64) = 1.68e7` units a second. Assuming about 20 ns per unit, a single-thread owner has about `5e7` units a second, so **about three peers saturate it**. `D=1024` allows `1.7e10`.
- **No fixed cost per poll.** The cost is `|raw| + m + cells`. A poll against empty `W` costs about 1 unit, so the budget allows 16.8 million such polls a second.
- **Charged before it is known.** "Cells to send" depends on the failed peel, which comes after the charge.
- **Reconnects reset it.** The initial balance is undefined. If it starts at burst, a reconnect gets eight free full polls.

**Suggested correction.** Add a node-wide bucket and a per-poll base cost, charge the fallback cost as an upper bound before the work, and start balances at zero or a small fraction. Honest load looks safe: at D=32 and 5 rounds a second, each peer asks 5 polls a second against the 64 allowed.

### H5. `apply` has no error channel

**Rules involved:** §§1.4, 1.5 item 4, 11.2, 11.3; `node.h`. **Confirmed by reading.**

The text says admissions and resyncs "return `capacity`", but `apply` returns only `Actions`, and no Action carries an error. `last_api_error` is reachable only through `stats()`, a full O(M) copy that is "never part of a hot path". A host cannot tell that an admission was refused, so it cannot obey the repair rules without a scan after every admission.

**Suggested correction.** Add `ApiError last_error() const noexcept`, or an `ApiFailure` Action.

### H6. `admission_authorization` conflicts with the threading model

**Rules involved:** §7.5; `daemon-boundaries.md` §§5-6. **Confirmed by trace, relevant when override ships.**

The query is "on the owner's thread, immediately before" a commit that must be "serialized with no intervening core event". The commit happens on a validation thread holding `cs_main` and `mempool.cs`. The boundary design forbids the owner from taking those locks and forbids blocking waits on a Snowstorm mutex. So the commit would have to block on the owner, or run on it, and either breaks a rule.

**Suggested correction.** Use a two-phase grant. The core emits a `grant{token, hash, generation}`, the host commits with revalidation, and the core handles a stale grant by reconciling through journal order. A race then costs at most one wrong-but-valid admission, which is a host decision anyway.

### H7. Journal overflow rules contradict and can stick

**Rules involved:** §§11.1, 11.2, 11.5. **Confirmed by trace.**

- **Overflow can be ignored.** §11.5 ignores `JournalOverflowed` when "seq is at or below last applied", but the event has no seq, only `last_good_seq`. The normal value equals the last applied seq, so if that is what the row means, the normal overflow is ignored, and cuts and freezes continue on stale membership.
- **A later entry can kill the resync.** Under the boundary design, a worker captures at S while newer entries continue. If entry S+1 reaches the owner before the worker's result, `MempoolResync{S}` is stale, and `resync_pending` stays set with no rule telling the host to retry.
- **A lost tip mark has no path.** If overflow drops a tip mark, the host's resync has a new context, which is stale, and the core stays on the old tip. The contract gives no route.
- **`last_good_seq` has no defined use.**

**Suggested correction.**
- Key overflow staleness on context only, and drop or define `last_good_seq`.
- Add a host obligation to hold entries above S until the resync is delivered.
- Require tip marks to be lossless, or say that overflow across a tip is repaired by `TipChanged`.
- Add `TipChanged` to the §11.5 table.

### H8. `surviving` cannot be complete during a reorg as the host works today

**Rules involved:** §11.3; `daemon-boundaries.md` §10. **Suspected: traced against that document, not the daemon.**

The reorg order is `importMempool`, `clear`, `ConnectBlockReset`, then re-admission. At the tip mark, the live set is empty or partial, and the boundary note says "reset first, then forward the re-adds". So the epoch-1 cut sees few survivors, and the rest reach `U` as ordinary admissions, staggered across nodes. That is exactly B1's exposed path.

**Suggested correction.** Defer the epoch-1 cut until a host `TipSettled` signal, or require the host to deliver `TipChanged` after re-admission completes. Then add a reorg case to T25.

## Medium

| # | Finding | Evidence | Suggested correction |
|---|---|---|---|
| M1 | **Correlation contradicts itself.** §6.5 says an arrival correlates only if its header echoes the context. §11.5 has a row "Correlates, but header context differs". Also, a malformed reply is terminal and counts for RTT, but `parse()` releases no partial message, so nothing defines how a malformed frame reaches a slot | Trace | Correlate on peer plus `poll_id` read from fixed offsets 74-81 of a frame of at least 82 bytes with version 3. Then apply §11.5. Expose this in `wire.h` |
| M2 | **§7.1 table has no stated precedence.** A rejected ID with an open body matches rows 2 and 5, and §5.2 implies row 2. A suspended node similarly matches rows 2 and 6 | Trace | State "first matching row", and add a T23 case |
| M3 | **Child of an untracked parent.** §3.1 cites "§1.5, item 4" for "must not forward a child while its in-mempool parent is untracked". Item 4 says no such thing. A child of an over-M parent is treated as having a confirmed parent, so `W` can be non-closed. Together with H5, the host cannot easily comply | Trace | Add the duty to §1.5 explicitly, and test it |
| M4 | **Capacity on resync.** The check is `entries > M`, but the limit is on `U ∪ active ∪ retired ∪ archive`. 8 entries with 6 not-live archive bodies at M=10 is undefined. Also, an over-capacity admission that matches a live record has no stated effect on the record | Trace | Check the union after the diff. An untracked admission ends a matching record |
| M5 | **Mislabelled check.** `root_vote == poll's root` is listed under "stateless" structural validity, which is impossible, since the poll's root is not in the reply. Its fault class is also unclear: §6.1 says inconsistent, and §6.10 does not list it | Trace | Move to §6.6, and state whether it is punitive |
| M6 | **`TerminalCause` is incomplete.** There is no value for over-limit or `basis_check`, so punitive and nonpunitive endings are conflated under `inconsistent_reply` | Reading | Add values |
| M7 | **D8 can induce FINAL-out on children.** A blocked child appears in peers' exclusions, which count as NO, so a parent's OUT period can drive a real FINAL-out on the child, despite "no fabricated FINAL-out". Counters also impose hysteresis proportional to the block's length. I expect convergence, at the cost of a batch of delay | Suspected | Simulate chains before freeze. See the D8 row below |
| M8 | **§8.8's "false freeze" is undefined.** ε bounds a run under support at most `p0`. A freeze at 61% support is not "false", yet a 39% side can freeze something else after support moves. The bound also scales with rounds: 3000 rounds per tip gives 3e-6 per item at ε=1e-9 | Calculation | State that ε is not a split-freeze probability, and that the bound is per item |
| M9 | **One non-resident member disables every later overlay.** §1.5 item 6 requires each frozen member to be resident. One evicted member invalidates that overlay and all later ones, since they are cumulative, while the core keeps building on them | Trace | Allow the host to mine from retained handles if inputs remain valid, or expose the highest usable overlay |
| M10 | **`D<3` timers.** "Schedules no timer" conflicts with idle cuts by timer, and with `final_in_wait_limit`. Nothing says `PeerConnected` restarts scheduling when `D` reaches 3 | Trace | State both |
| M11 | **The commitment function has no failure path.** `apply` is not `noexcept`, and nothing says what a throw or null means. The cost of `apply(empty, M bodies)` runs synchronously on the owner at each tip, about 4.7 million hash operations at maximum M (suspected impact). Views crossing threads to the miner are not declared thread-safe | Reading | Declare `noexcept` or define failure; declare view immutability; measure |
| M12 | **Small K is slow and fragile.** See the table in the mathematics section. Three peers need 24 unanimous rounds, and one silent peer blocks it | Calculation | Keep D7's `D<3` idle rule only for correctness; document 8 or more as the practical floor, or raise the idle bound |
| M13 | **Probation contradicts `Ref`.** Marks last to tip reset and `Ref` subtracts probation IDs, yet §7.3 implies admission restores membership. An admitted, advertised ID in probation stays outside `Ref` | Trace | Say `Ref = A ∪ (P \ probation)`, which also matches the paper's intent. Votes are unaffected |

## Low

- §5.4's condition "with a current `W` member" can never apply, since a cut runs only when `W` is empty.
- §6.5's "each ID's incarnation" does not cover a collision bucket; the item lifetime is what matters.
- `evidence.h` cites §6.3 for `draw_sample`, which should be §8.1.
- `BodyOutcome.expected_tx_hash` carries the actual hash, so the name misleads.
- `SizingPolicy` is an abstract class with no injection point in `Config`.
- `MempoolResync.entries` has no specified order. I see no order dependence, but say so.
- `PeerCaps.rtt <= 0` has no stated error.
- The explicit diagnostic that v1 required for "rejected but later admitted" has no v2 counter.
- `CONTRACT.md`'s obligation table lists T8 as "Adapted" with no retirement, although one T8 case is retired (the map's total of 13 is right).
- `parse()` is `noexcept` while allocating; 2 MiB is small, but state the out-of-memory policy.

## Protocol walkthroughs

| Scenario | Result |
|---|---|
| **Worked case, E before C's admission** | Pass. `U=DE`, C Pending, then active, then IN by majority, then the run clears. `ABC\|DE`, fresh run |
| **Worked case, E after** | Pass, same result. E touches nothing |
| **C arrives by relay first, before the decode** | Pass, given a nonempty `W`. C stays in `U`, then row 2 reclassifies with no second admission |
| **C arrives by relay during the fetch** | Pass. §7.4 row 1 consumes the record; a later outcome finds a completed token |
| **Majority moves C IN before the body arrives** | Defined. Stored IN while Pending, and admission changes `W` then, clearing the run. The §5.7 table shows only the other order, but the end state is identical |
| **AB froze first** | `E_k` immutable, C dormant then in `U`: pass. Later reconciliation with an `ABC` network: **fails, H1** |
| **Removal and readmission** | Pass. New incarnation, new lifetime, the old capture gets no vote, and the run clears if `W` changed. Readmission while peers still hold it goes through row 2 |
| **Reorg during a revisable epoch** | Atomic reset is well defined, and stale tokens and replies are handled. Repeated context is covered by generation and poll IDs. **H8** for survivors' timing |
| **Variant with the same TxId** | Different short ID, so this is not a collision. Host refuses it. **H2** |
| **Short-ID collision** | Zero sketch difference, different roots. Item votes agree, root run does not. **H3** |
| **Disconnect mid-round** | Slot handling is good: observations kept, reply released, K unchanged. Recovery with no alternate is **undefined, B3b**. K change on the next round is **B5** |
| **Cancel, then validation completes later** | Pass. Dead token ignored, and the journal delivers an ordinary admission that associates if a target is live |
| **Journal overflow and resync** | The diff semantics are good. **H7** on staleness and ordering |
| **Honest nodes diverging permanently?** | Within a tip, yes: H1, H2, H3. All end at the tip reset, and ordinary validation is never bypassed |
| **Stalling forever?** | Within a tip, yes: B1, B5, B6, and B3 for the veto |
| **One peer forcing resets or blocking cuts?** | Yes: B1 (cuts), B5 (runs), B4 (recovery). The disclosure reset that D1 targets is closed |

## Mathematics

Scripts are in the scratchpad, written independently from the definitions, and they use only exact integers for thresholds: `/private/tmp/claude-501/-Users-shammah-repos-lotus/61cd8ffd-454d-4c5b-854d-57df1fc8f9b2/scratchpad/math1b.py`, `exact.py`, `misc.py`, `runlen.cpp`, `stomp.py`, `stomp2.py`.

### Thresholds at beta 1/5, epsilon 1e-9

`a` is `success_threshold(K)`. `q = Pr[Bin(K,0.6) >= a]`. `R` is the §8.3 saturation length. "Block" is the number of silent peers that prevent success when `D=K`. The right three columns are first qualifying lengths for constant support, using the root budget.

| K | a | a/K | Pr[>=a-1] | q | Block | R root | R item | Unanimous | 80% | 70% |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 3 | 3 | 1.000 | 0.648 | 0.216 | 1 | 24 | 24 | 24 | 24 | 24 |
| 4 | 3 | 0.750 | 0.821 | 0.475 | 2 | 381 | 394 | 15 | 15 | 381 |
| 5 | 4 | 0.800 | 0.683 | 0.337 | 2 | 49 | 51 | 11 | 49 | 49 |
| 8 | 6 | 0.750 | 0.594 | 0.315 | 3 | 42 | 44 | 6 | 25 | 42 |
| 16 | 11 | 0.688 | 0.527 | 0.329 | 6 | 47 | 48 | 3 | 21 | 44 |
| 29 | 18 | 0.621 | - | 0.490 | 12 | 962 | 996 | 3 | 8 | 82 |
| 31 | 20 | 0.645 | 0.520 | 0.375 | 12 | 68 | 70 | 3 | 9 | 56-57 |
| **32** | **20** | 0.625 | 0.604 | **0.4618** | 13 | **244** | **253** | **3** | **8** | **69** |
| 33 | 21 | 0.636 | 0.547 | 0.406 | 13 | 94 | 97 | 3 | 7 | 40-41 |
| 64 | 39 | 0.609 | 0.594 | 0.493 | 26 | 1423 | 1474 | 3 | 4 | 31 |
| 128 | 78 | 0.609 | 0.524 | 0.452 | 51 | 193 | 200 | 3 | 3 | 10 |
| 1024 | 615 | 0.601 | 0.524 | 0.498 | 410 | 5692 | 5896 | - | - | - |

**Checks that passed:**

- `a > K/2` and `a <= K` for every K in 3..1024. One derived threshold is well defined, and `q < 1/2` holds, so the §8.3 saturation claim is correct: every all-success path qualifies at all `r >= R`.
- Exact tie handling: at beta 0, K=3 has `Pr[>=2] = 1/2` exactly, so `a=3`. Thresholds at beta 0 for K of 3, 4, 8, 16, 32 are 3, 3, 5, 9, 17.
- Multiset enumeration with exact fractions agrees with the lattice at K=3, 4, 8, and at K=32 for r up to 5. The item-budget lengths match the paper's table at P-conf L102 (394/15/15, 44/26/6, 72/9/3, 33/4/3, 10/3/3); at K=16, 70%, my bracket has 45-46 and the paper has 45.
- The budget sums correctly: `Σ_{r>=3} 2^-(r-2) = 1`, so each run start spends at most `b`.

**Is the claim honest?** Mostly.

- §8.8 correctly says it is a conditional, local statement. It avoids claiming finality.
- Its "without replacement is an open obligation" is more cautious than needed for a single round. Across D up to 3K, 10K and 1024, K up to 64, and `n = floor(0.6·D)` supporters, the hypergeometric tail never exceeded the binomial at any `y >= a`. At `K=D` with support at most `p0`, success is impossible.
- What remains open is correlated, nonstationary preference, as §8.8 says. See M8 for "false".

**Floating point.** Placement is clean in the contract: Config and decisions are rational, and `SizingModel` returns rationals. The issue is B2's computability, not floats.

**K=32 is a poor local choice** (calculation only, owner-relevant). `q` is close to 1/2 at K=32, so weak support takes far longer than at neighbours: 70% support needs 69 rounds against 56-57 at K=31 and 40-41 at K=33. `R` is 244 against 68 and 94. K=33 is the better default unless a measurement says otherwise.

## Wire

**Layouts recomputed by hand and all correct:**

- Header: 82 bytes at offsets 0, 1, 2, 34, 42, 74.
- Fixed-part maximums: POLL 82+16+32+8+1+8+9 = 156; REPLY 82+32+8+9+9 = 140; REPLY_DIFF 82+32+8+8+9+9+1+9+9 = 167.
- Exact sizes: MATCH 98, ABSTAIN 83.
- Caps: 74892 cells, 262123 IDs, M at most 262112. `reply_cell_room(262112) = floor(116/28) = 4`.
- Goldens: the abstain vector is 83 bytes and the poll vector is 176 bytes, both parsing field by field.
- Test vectors: SipHash checked against the known answer, then proof `eaedab5597f7fe77ebe808c0694d2469`, `basis_check` `0b50b5d3b656b416` and `{1}` proof `5f474d7e4bb14a7549d5902a5f42bb00` all reproduce.
- `bounded(3)` rejection: correct.
- Headers: each v2 header compiles alone under C++20.

**Exclusions at maximum M.** A raw list of 262112 IDs fits in both REPLY (with 4 cells) and REPLY_DIFF. The bitmap is 32764 bytes. `B_j` is immutable, depends only on capture and lists, and `set_size = |A_cap| + |missing| - |wanted|` forces `set_size = |B_j|`, so the positional encodings are sound.

**`basis_check` and `tip_mismatch`.** `basis_check` does what it says and can only affect that peer's vote. It costs O(|B_j|) per DIFF, so a round costs about K·M hashes at maximum M, plus the same for expected proofs; compute proofs lazily. `tip_mismatch` is correct, and these rounds are properly neither faults nor doubling triggers.

**Hostile cases to add to T23.** All are rejected by the text if arithmetic is checked as §12 requires, except where noted:

| Input | Trap |
|---|---|
| DIFF, bitmap, `set_size = 2^64-1`, `exclusion_bytes = 0`, `count = 0` | Naive `(s+7)/8` wraps to 0 and passes; `ceil` is really 2^61, which exceeds B |
| Rank payload: first rank 5, then gap `2^64-1` | Naive add wraps back to 5, a duplicate rank below `set_size` |
| Rank gap encoded `FD 01 00` | **Accepted as written.** §6.1 makes only "counts" canonical, so one list has many encodings. Require canonical rank CompactSize |
| `exclusion_count > exclusion_bytes` under rank | Should fail before any allocation, since each rank takes at least 1 byte |
| More than 262123 ranks in a rank payload | **Undefined.** The cap names "IDs" and a rank is not obviously one |
| POLL, `set_size = 2^31-1`, cell 0 count equal | Structurally valid, so must draw `resource_limited`, not a fault |
| Probe mode, `n != 0`, or `m` above the list length | Malformed |
| REPLY_DIFF for an honest poller whose ID set was ground to alias | Honest responder's `wanted` can be outside `A_cap`, which §6.10 calls attributable. Requires grinding SipHash output, so Low, but make it nonpunitive like `basis_check` |

Encoding malleability otherwise is limited: a receiver accepts any of the three valid encodings, which affects no state beyond that slot, and that is acceptable.

## Decisions

| Decision | Judgement |
|---|---|
| **Rejected IDs enter `U` when host-admitted** | Agree. The owner rule requires it. Needs M2's precedence |
| **Idle means effective `W` empty** | Agree over "no active bodies", for the stated reason. But idle has the wrong consequences as written: **B1** |
| **No repair for ground short-ID collisions** | Disagree at this cost and blast radius: **H3, Q3** |
| **Dynamic reply-cell bound** | Agree. Better than the static 4 cells. A node with a large `X` still has REPLY_DIFF |
| **`Frozen` carries `E_k` plus a view** | Agree. Avoids quadratic bytes. `prefix_root` lets the host detect a miss |
| **Responder work budget** | Keep, but as specified it does not bound the node: **H4**. The defaults are unmeasured, as stated |
| **D1 recovered items start OUT** | Agree when `W` is nonempty; closes the single-peer reset. Wrong when idle: **B1** |
| **D2 verified recovery** | Agree |
| **D3 binomial gate and v3 polls** | Agree. Keep the gate; change the score to a lattice: **B2** |
| **D4 cut at freeze and when idle** | Acceptable once B1 is fixed. `min_cut_interval` defaults to 0, with effectively per-transaction first cuts when idle; that default needs measurement |
| **D5 dormant records** | Agree. Note a dormant `policy_waiting` record has no expiry short of a tip, so a peer could fill `P` with valid low-fee bodies when override ships; add an expiry |
| **D6 override implemented later** | Disagree on ordering for the conflict part: **H2, Q2**. Also **B3d** and **H6** |
| **D7 K=min(D,32), `D<3` idles** | K=33 looks better on the numbers. Latch K: **B5**. Three peers are nearly useless: **M12** |
| **D8 dependency closure as a derived constraint** | Better than storing it. The result is unique, as claimed: conflict step, then greatest fixed point. Two caveats. A conflict winner later removed by closure leaves its rival out, so the result is not maximal. And **M7**. Chains need simulating before freeze, as §9 admits. If M7 shows a real problem, have a blocked child abstain in votes rather than count as NO |
| **DECISIONS item 16, untracked parent treated as confirmed** | Acceptable only with M3's host duty actually written down |

## Retirement map

The map's counts and names were verified by script: 22 + 69 + 13 = 104, matching `BOOST_AUTO_TEST_CASE` one for one.

### All 13 retired cases

| Case | Real conflict? | Note |
|---|---|---|
| `T12_own_churn_expires_bounded_reference…` | Yes | Expiry cannot occur. **Dropped sub-obligation:** state stays bounded through 256 admit/remove cycles. Add to T22 or T12 |
| `T12_session_symbol_budget_exact_and_duplicate_free` | Yes | One-shot polls have no budget. T26 keeps duplicate-free |
| `T12_minus_capacity_rejects_sixty_ninth_distinct_claim` | Yes | 68 does not exist. T23 boundary is the right replacement |
| `T10_matching_invalid_collision_rejects_late_valid_body_explicitly` | Yes | Owner rule. Add the v1 explicit diagnostic |
| `T8_same_session_negative_then_positive_reachability_trace` | Yes for session shape | The −x then +x hazard persists across attempts. T22 keeps it, with the required mutation proof |
| `T16_forced_lost_continuations_and_live_edit` | Partly | Continuations are gone. **Dropped obligation:** the test also proves full blackout then heal converges, which is the B6 scenario |
| `T16_open_retry_keeps_logical_identity_across_own_edit` | Yes | |
| `T13_voting_math_exact_thresholds_and_hand_vectors` | Yes | The reason text is copied across cases and misdescribes this one: it is a hypergeometric LLR, not a continuous tail. It cites "the brief" rather than only §8.3 |
| `T13_exhaustive_small_supports_and_unanimous_populations` | Yes | Same copied reason, though the test's point is exhaustiveness over D=1..12. The replacement keeps exhaustive small K |
| `T13_explicit_infinities_saturation_and_stable_epsilon` | Yes | The Config domain checks should carry to the T8 constructor case. **"Or fail typed"** in its replacement is B2 |
| `T13_predictable_prior_wave_estimator` | Yes | The replacement "T21: durations" is unrelated, but harmless, as there is nothing to replace |
| `T13_admission_after_completion_invalidates_captured_root_and_evidence` | Yes | The central conflict, correctly identified and well replaced |
| `T13_node_estimator_uses_only_completed_previous_wave` | Yes | Same as the estimator case |

**Conclusion:** no retirement drops an inconvenient test for convenience. Two lose a real sub-obligation, flagged above. Worse problems are in the adapted group.

### 15 adapted cases sampled

| Case | Map's description honest? |
|---|---|
| `T12_fifty_heights…` | **No: B7** |
| `T16_loss_and_rtt_jump…` | **No: B7** |
| `T7_static_reconciliation_7000…` | Node count missing: **B7** |
| `T16_terminal_status…` | Node count missing: **B7** |
| `T11_normal_response_order…` | Node count missing: **B7** |
| `T12_height_failure_tables…` | Node count missing, and it pins **B4** as desired behaviour |
| `T10_done_honest_donor…` | Node count missing: **B7** |
| `T8_same_peer_positive…` | Node count missing: **B7**. Otherwise right |
| `T13_frozen_requires_both…` | Understated. Its last lines assert that an admission un-freezes and clears confidence, which v2 inverts. The map should say so |
| `T13_rootmatched_candidate_yes…` | Yes. Correctly flags line 377 |
| `T13_colliding_body…` | Yes. Correctly flags the inversion |
| `T7_honest_root_match_with_excluded_raw_extra` | Yes |
| `T9_three_node…` | Yes |
| `T9_full_mesh_5_20_100…` | Yes. Bodies precede connection and have about 2/3 holders, so majorities exist; should work under v2 |
| `T8_pending_depends_on…` | Yes |

### New groups against the requirements

Requirements that have a home: ordinary arrival (T17), cuts (T18), recovery (T19), frozen history (T20), abstention (T21), captures (T22), hostile input (T23), async validation (T24), transitions (T25), sizing (T26), constraints (T27), commitment (T28).

**Missing:**

- Multi-node staggered cuts and idle arrival (B1). T17 fixes order, not time.
- Peer churn during a run (B5).
- Outage then recovery (B6).
- FINAL-out or FINAL-in Pending with no donors (B3).
- Disconnect with no alternate (B3).
- Epoch-number mismatch and prefix split continuation (H1).
- Host-refused variant (H2).
- Aggregate budget (H4).
- Reorg with staggered re-admission (H8).
- Resync order and tip mark loss (H7).
- Failure-mark exhaustion by one peer as an attack, not a capability (B4).

### Oracle independence and process

- T13, T20 and T28 name an independent oracle. **T17, T18, T19, T21, T22, T25 and T27 do not.** Existing `test/oracle/` holds field, schedule and a cell or log model only. Cut selection, the §8.5 fixed point, `B_j` and exclusion decoding, and vote derivation each need one, or the harness will mirror the implementation.
- The procedure requires test authors to differ from the implementer but not from the contract author. Require this too, or amended semantics can leak into oracles.
- The provenance checks passed here:
  - v1 archive SHA matches `a8bf64af…`, and the current span SHA matches `ba7c0de3…`.
  - The `main` file named in the status text matches its stated 492 lines and SHA.
  - The v1 export verifies with 46 entries in a scratch copy.
  - The same check fails against this revision's span and against `main`'s markerless file, as the procedure says.
- §§2 and 4 are unchanged in substance from v1: §2 is identical, and §4 changes only "admitted" to "advertised" and "session" to "decode attempt". So "Kept" is justified for T1, T2, T3, T4 and T5.
- **Gaps in the freeze procedure:**
  - `DECISIONS.md`, the map and the procedure itself are outside the manifest's file classes as they stand, yet the normative span refers to `[D1]` to `[D8]` by tag. There is no step requiring the owner to resolve the provisional defaults before freezing. Add one, and strip "provisional" from what gets frozen.
  - `T6` remains a kept obligation for `SetStore`, although v2 has no such normative section.

## API

**Can a host implement it without hidden effects?** Largely yes. Everything enters through typed events, no callbacks run except the pure commitment, and each `apply` result is self-contained. The generation-checked worker model works for body validation (dead tokens), block work (`Frozen.tip_generation` mapped by the host), and resync with fixes. Exceptions are H5, H6, H7 and H8.

**Does it allow the journal described in `daemon-boundaries.md`?** Yes after H7 and H8. Its `PoolCleared` has no event; the host must expand it into removals or rely on the following tip reset, and the contract should say which.

**Ownership and stale handling, event by event:**

| Event | Owner / lifetime | Stale handling |
|---|---|---|
| `TxAdmitted`, `TxRemoved` | Journal; handle shared | Defined |
| `BodyOutcome` | Token registry | Defined, but state after cancel with no alternate is not (B3) |
| `PeerConnected` | Host | Repeat defined; invalid `rtt` not (Low) |
| `PeerDisconnected` | Host | Defined, except B3b |
| `WireMessage` | Span valid for call | Unknown peer defined. Malformed correlation: M1 |
| `TimerFired` | Host | Defined. Rules for `D<3`: M10 |
| `EpochCutRequest` | Host | Defined except before the first tip |
| `TipChanged` | Journal | Missing from §11.5; §11.1 covers it generically |
| `JournalOverflowed` | Host | Contradictory: H7 |
| `MempoolResync` | Worker result; owned vector | Can stick: H7 |
| `Frozen`, `Send`, `FetchBody`, others | Returned by value; host owns | Defined. View thread safety: M11 |
| `admission_authorization` | Const query | Threading conflict: H6 |

## Owner questions

- **Q1.** If a node froze `AB` while most of the network froze `ABC`, should it rejoin within the tip, for example by accepting a peer's overlay root when its own prefix is a subset of it, or stay isolated until the next tip as §13 now implies? The first is more text; the second means a losing node loses the rest of the tip.
- **Q2.** Does conflict and variant replacement ship in the base flow? Without it, a one-transaction attack leaves minority nodes out of the tip. Or is that accepted and written into §13?
- **Q3.** Should the contract add a narrow bucket repair for short-ID collisions, triggered only by zero difference with a different root? Or is losing coordination for a whole tip to about 2^32 work per block acceptable?
- **Q4.** Is an idle disclosure allowed to trigger a cut (B1 part 1)? It reverses "selection is independent of peer input" for timing, though not for content.
- **Q5.** Should a node be able to re-vote FINAL-out bodies when `W` empties without an epoch advance (B1 part 2)?
- **Q6.** Should the default K move from 32 to 33?

## Scope limits

- I reviewed sizing (§6.8) only for bounds and interface, since the contract says sizing evidence is under separate review.
- I did not check the paper's simulator.
- The toy models cover one transaction at a time and no load, so they support B1's direction, not any rate.
- During this review, uncommitted edits appeared in `daemon/lotusd` under `src/snowstorm/src/` and `CMakeLists.txt`, plus a new `docs/plans/snowstorm-node/porting-ledger.md`. They are not mine. Contract files stayed at the pinned commits.
