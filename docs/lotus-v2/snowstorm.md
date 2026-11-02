# Snowstorm reconciliation core

Status: **contract v5.11, wire version 3. The vote, conflict, catch-up and repair rules are a provisional candidate for owner review. Their evidence is a simulation model and hand reasoning, not a node. Every decision is provisional, and no rule is frozen. A node and acceptance tests exist on the `snowstorm/node-impl` branch, written against earlier versions, and neither has been updated for this text. The only runs against it are scratch builds of that node with a rule patched or a value set through `Config` (§§8.1, 8.2, 8.5): evidence about those rules, not an implementation of this text.**

**Provisional defaults, for the owner to confirm or reverse.** The owner prefers a prime K and has given a direction on double spends, but hasn't decided these: K=37; an unresolved double spend may leave after bounded time and wait for a block; a node takes a double spend's winner through the holding set, and its host drops the loser from the mempool after a freeze, in bounded steps; a real conflict frozen on both sides stays split until the next tip; a flip may override first-seen. From v5 these have mechanisms (§§1.5, 6.11, 7.6, 8.5).

**Reversal, for the owner to see.** Earlier versions listed as a default that a frozen winner doesn't replace the loser in the mempool. That was the coordinator's recommendation and never the owner's. v5 reverses it, because the simulation goes against it as a standalone rule (§13).

**Also unconfirmed.** The vote thresholds of §8.2, the FINAL-in gate of §8.3, and the bounds of §1.5 items 11 and 12 and §12 are candidates. **The model supports liveness against about 10% hostile peers, not 20%** (§13).

**Open defect, for the owner to see.** In the model, a valid body that some honest nodes refuse stalls unrelated traffic with no attacker (§13). This conflicts with the owner's bar that an honest network doesn't stall. In the model, no threshold, gate or bound fixes it, and the one rule that does is an owner decision (§13). It isn't in this contract. **A second stall, also with no attacker:** in the model, silent peers stall a sparse network from about 12% silent, and at 20% silent every seed stalls at D=37 and D=64 at arrival rates of 1 or more. It's first in §13, and it's open against the same bar.

**Open, before the owner and undecided: freezing and relay stopping across a mesh.** N1 of the daemon re-review ran something like the open defect above on real nodes: about 500 conflict pairs, or an honest chained burst of 8,500 or more, stopped freezing on some or all of 8 nodes (§13). That's K=7, derived and not logged, on core contract v5.7. It hasn't run at K=37 or been rerun on this text. This contract neither adopts the refuser vote nor states this stop as an accepted limit.

**Owner decisions recorded here, none of them made.** Whether a refuser votes by majority on a body it refused (§13). Whether to turn on the evidence gate, off by default (§7.7). Whether a lone body refused a slot is marked at refusal, as written, or only starts a clock (§13). **Whether selective reply delay is in scope, which sets the floor of §8.2's fallback.** Whether to require a peer-selection rule (§13).

**Open limits, for the owner to see.** Two-sided freezes occurred in the model, one under hold denial and one at 20% hostile, so this version makes no two-sided-freeze claim at 20% or under denial (§13). A node denied a body stops freezing, and an attacker can deny chosen nodes for about one outpoint by delivering its own bodies to them first. Aimed at the losing side, that stalled the whole network in some model seeds at 20 and 25% of nodes. A node that froze the losing side freezes nothing more until the next tip. **Catch-up converges in the model with no loss at subset shares up to 30%, and at 19% per-slot loss a 30% subset stalls everyone** (§6.11). That is model only until a node runs it. The direction on remediating a losing prefix is met at most for subset and compatible cases (§§6.11, 13). **A double spend doesn't always land on one side:** §8.5 says where it doesn't. **A node with fewer than 7 eligible peers takes no part in its own rounds** (§8.1), so a full mesh of 8 goes off entirely after one crash, and an upgrade rollout has the same cliff. **§8.2's new conflict-rule fallback and §8.5's new bound haven't run on the simulator, and §13's simulator cells need a rerun** (§13).

The marked specification below takes precedence over historical Snowstorm descriptions in this documentation tree. Optional coordination does not replace ordinary transaction or block validation. Old performance and finality claims are preserved as historical material, not evidence for this core.

**Versions.** Contract v1, with marker-inclusive SHA256 `a8bf64af0022f6f840c56160d55755c7b6b974cb44445f3c097dd1001cc1a238`, is preserved byte-exactly in [the v1 archive](../plans/snowstorm-node/archive/snowstorm-core-v1-span.md). Contract v2, with marker-inclusive SHA256 `ba7c0de346a264dfcbd33a234c7d4f33143ec81a9317c599f60f848ed6f2a930`, is preserved byte-exactly in [the v2 archive](../plans/snowstorm-node/archive/snowstorm-core-v2-span.md). It was reviewed but never frozen or implemented. Contract v3, with marker-inclusive SHA256 `7173ef43815949b3bbb22a65c77b763be5fc61f24238ec3fbd2443c1a5274cd0`, is preserved byte-exactly in [the v3 archive](../plans/snowstorm-node/archive/snowstorm-core-v3-span.md), with the same status. Contract v4, with marker-inclusive SHA256 `e1435f34b3dfde29a92bd8e53c9fb0cdeaee1528c33dc79c268165b9fad69b80`, is preserved byte-exactly in [the v4 archive](../plans/snowstorm-node/archive/snowstorm-core-v4-span.md), also with the same status. Contract v4.1, with marker-inclusive SHA256 `442fd5031635f07d049dd0cc982c2722e18d227c6dd94ab79dc1728c16a43706`, is preserved in [the v4.1 archive](../plans/snowstorm-node/archive/snowstorm-core-v4.1-span.md) in the same way. Contract v4.2, with marker-inclusive SHA256 `fcf856bb476e3cfeb1014b86615d89ceca5b029b5c4be2933abfe11cb007713c`, is preserved in [the v4.2 archive](../plans/snowstorm-node/archive/snowstorm-core-v4.2-span.md) in the same way. Contract v4.3, with marker-inclusive SHA256 `91ad2e58cd09bb13ededeabe3cbb877d91b1769d0ac02933fbe3295f6ac11c95`, is preserved in [the v4.3 archive](../plans/snowstorm-node/archive/snowstorm-core-v4.3-span.md) in the same way. Contract v4.4, with marker-inclusive SHA256 `2d7f493503d38358adb4e3da94b163ba81b65803a54a1cc3359b5d487d31c5e5`, is preserved in [the v4.4 archive](../plans/snowstorm-node/archive/snowstorm-core-v4.4-span.md) in the same way. Contract v4.5, with marker-inclusive SHA256 `b5547770ad9ad033c85c4de0de28d4674cf48179f090f3e8b7ccc0513ef50723`, is preserved in [the v4.5 archive](../plans/snowstorm-node/archive/snowstorm-core-v4.5-span.md) in the same way. Contract v5, with marker-inclusive SHA256 `66ac5626e59ae0dfd1352bcfea8fa0c29f21e705b4b845f215eb31e5298bb651`, is preserved in [the v5 archive](../plans/snowstorm-node/archive/snowstorm-core-v5-span.md) in the same way. Contract v5.1, with marker-inclusive SHA256 `40a7943fd13d52455fe418a4e710053a6ae2cd143d2e3643d48597a8ed5f3bb1`, is preserved in [the v5.1 archive](../plans/snowstorm-node/archive/snowstorm-core-v5.1-span.md) in the same way. Contract v5.2, with marker-inclusive SHA256 `326e7de9e31a4f1ac60d281334d56270b2023c22e440f80076d9ef6134f44f46`, is preserved in [the v5.2 archive](../plans/snowstorm-node/archive/snowstorm-core-v5.2-span.md) in the same way. Contract v5.3, with marker-inclusive SHA256 `a53ae4a8a1c2e9cd1583b51628b634e1316fecb2b01f1231cf548dbc564e977b`, is preserved in [the v5.3 archive](../plans/snowstorm-node/archive/snowstorm-core-v5.3-span.md) in the same way. Contract v5.3.1, with marker-inclusive SHA256 `ff499b8808352ba717d53d6d873943098774c8bfc7799ca22df2bdc67be9fee5`, is preserved in [the v5.3.1 archive](../plans/snowstorm-node/archive/snowstorm-core-v5.3.1-span.md) in the same way. Contract v5.4, with marker-inclusive SHA256 `126f3cdc081df8a6a2b21176e1cb1207c1bf80fb777aa2db0995b01a07bc0cce`, is preserved in [the v5.4 archive](../plans/snowstorm-node/archive/snowstorm-core-v5.4-span.md) in the same way. Contract v5.5, with marker-inclusive SHA256 `f3993fc9a74cbe0c43b9a5b3bc610c513b12541b475c1739185576fdd19be63b`, is preserved in [the v5.5 archive](../plans/snowstorm-node/archive/snowstorm-core-v5.5-span.md) in the same way. Contract v5.6, with marker-inclusive SHA256 `7dbf146fc1f28b0a034ce5c4457e543b34bca3cfcdfd969b48098a3860625d9c`, is preserved in [the v5.6 archive](../plans/snowstorm-node/archive/snowstorm-core-v5.6-span.md) in the same way. Contract v5.6.1, with marker-inclusive SHA256 `684b42961c1f8fdf00f6477f65e5e61eb41d33e7913ccaf205ad0b0a11bc1752`, is preserved in [the v5.6.1 archive](../plans/snowstorm-node/archive/snowstorm-core-v5.6.1-span.md) in the same way. Contract v5.7, with marker-inclusive SHA256 `6d694b091aeeeea0d4fa8dbf5063fdba60c3f8245a1dd792e274634f4a4613fd`, is preserved in [the v5.7 archive](../plans/snowstorm-node/archive/snowstorm-core-v5.7-span.md) in the same way. Contract v5.8, with marker-inclusive SHA256 `edffdec555a2a4a67e4a808931fa542334ff5f774948ec6ee02a447dcf14d2f7`, is preserved in [the v5.8 archive](../plans/snowstorm-node/archive/snowstorm-core-v5.8-span.md) in the same way. Contract v5.9, with marker-inclusive SHA256 `6ff971bcb366aedd59f02a80150f1dbcede507ea2fe86b1e80e9964154d97adc`, is preserved in [the v5.9 archive](../plans/snowstorm-node/archive/snowstorm-core-v5.9-span.md) in the same way. Contract v5.10, with marker-inclusive SHA256 `346239bb7579335a42bdb0b70e3a2044330b97b278782fb75e47dcbf189a3341`, is preserved in [the v5.10 archive](../plans/snowstorm-node/archive/snowstorm-core-v5.10-span.md) in the same way. The frozen v1 evidence stays verifiable from its own commits, as [the freeze procedure](../../daemon/lotusd/src/snowstorm/docs/V2-FREEZE-PROCEDURE.md) shows. No manifest for any contract after v1 exists yet.

**Relation to the `main` branch.** This worktree's file and `docs/lotus-v2/snowstorm.md` on `main` are different documents. The `main` file (492 lines at `0050589884`, SHA256 `4c8d4d8b1864dd8b8731c435706d06b6ec17a54c6098d099fc28ec08682ff85c`) has no specification markers and describes an earlier mechanism and other existing code as "implemented & verified". Nothing here contradicts what that code does: it is simply not this core.

On merge, `main` should take this file's marked span and status lines, and its current text should move to an archive with the hash above. Until then, `SNOWSTORM_SPEC_ROOT` must name a tree carrying the span. The freeze check hashes only the marked span, so a base move must carry those bytes unchanged, and edits elsewhere in this file do not affect it. A tree without markers, including `main` today, fails closed with a missing-marker error. It must never be treated as a pass or as an empty span.

<!-- snowstorm-core-normative:begin -->
# Reconciliation core: normative specification (contract v5.11)

## §0 VERSION AND SCOPE

This is contract version 5.11 of the reconciliation core. It adds reversed vote hysteresis, conflict handling with a holding set, catch-up and collision repair, as a provisional candidate for owner review. It applies `docs/plans/snowstorm-node/v5-draft-review.md`, the simulation's vote-rule, cut-rate, split and replacement findings, the v4.5 delta review, two blockers from the independent node review, `docs/plans/snowstorm-node/node-review.md`, the review of v5 with its deltas on v5.1, v5.2 and v5.3, `docs/plans/snowstorm-node/contract-v5-review.md`, the node's questions Q15, Q20, Q22, Q23 and Q24 at `7cb02b243c`, the review of v5.4 and its delta review of v5.5, `docs/plans/snowstorm-node/contract-v5.4-review.md`, and the node's Q25 and Q26. It uses wire version 3. It is a contract only: at the time of writing no node implements it, no acceptance test has been updated for it, and it is not frozen. The scratch runs §§8.1, 8.2 and 8.5 cite patch a rule or set a value on an older node. Contract v5.10 is preserved byte-exactly in `docs/plans/snowstorm-node/archive/snowstorm-core-v5.10-span.md`, contract v5.9 in `docs/plans/snowstorm-node/archive/snowstorm-core-v5.9-span.md`, contract v5.8 in `docs/plans/snowstorm-node/archive/snowstorm-core-v5.8-span.md`, contract v5.7 in `docs/plans/snowstorm-node/archive/snowstorm-core-v5.7-span.md`, contract v5.6.1 in `docs/plans/snowstorm-node/archive/snowstorm-core-v5.6.1-span.md`, contract v5.6 in `docs/plans/snowstorm-node/archive/snowstorm-core-v5.6-span.md`, contract v5.5 in `docs/plans/snowstorm-node/archive/snowstorm-core-v5.5-span.md`, contract v5.4 in `docs/plans/snowstorm-node/archive/snowstorm-core-v5.4-span.md`, contract v5.3.1 in `docs/plans/snowstorm-node/archive/snowstorm-core-v5.3.1-span.md`, contract v5.3 in `docs/plans/snowstorm-node/archive/snowstorm-core-v5.3-span.md`, contract v5.2 in `docs/plans/snowstorm-node/archive/snowstorm-core-v5.2-span.md`, contract v5.1 in `docs/plans/snowstorm-node/archive/snowstorm-core-v5.1-span.md`, contract v5 in `docs/plans/snowstorm-node/archive/snowstorm-core-v5-span.md`, contract v4.5 in `docs/plans/snowstorm-node/archive/snowstorm-core-v4.5-span.md`, contract v4.4 in `docs/plans/snowstorm-node/archive/snowstorm-core-v4.4-span.md`, contract v4.3 in `docs/plans/snowstorm-node/archive/snowstorm-core-v4.3-span.md`, contract v4.2 in `docs/plans/snowstorm-node/archive/snowstorm-core-v4.2-span.md`, contract v4.1 in `docs/plans/snowstorm-node/archive/snowstorm-core-v4.1-span.md`, contract v4 in `docs/plans/snowstorm-node/archive/snowstorm-core-v4-span.md`, contract v3 in `docs/plans/snowstorm-node/archive/snowstorm-core-v3-span.md`, contract v2 in `docs/plans/snowstorm-node/archive/snowstorm-core-v2-span.md`, and contract v1 in `docs/plans/snowstorm-node/archive/snowstorm-core-v1-span.md`. All remain historical provenance.

**Open: freezing and relay stopping across a mesh.** N1 of the daemon re-review, `docs/plans/snowstorm-node/daemon-review.md`, stopped freezing on some or all of 8 nodes, with about 500 conflict pairs and with an honest chained burst of 8,500 or more (§13). Read it with its limits: K=7, derived and not logged, on one loaded machine, against core contract v5.7, not rerun since and not run at K=37. This is before the owner and undecided. This version doesn't adopt the refuser vote, and it doesn't state the stop as an accepted limit. §1.5 item 13, provisional, addresses relay. Whether it also helps freezing hasn't been tested.

This section controls the core where other Snowstorm descriptions conflict, including `mempool-reconciliation.md` and the paper's appendices. Of `mempool-reconciliation.md`, only the lifecycle of its §§1–4 is adopted. Its proposal identifiers, Merklix zoom, Avalanche voting and wire commands are not.

The core coordinates transaction sets over unchanged block-validity rules. It adds no consensus rule. Local confidence, a frozen batch or a matching root does not establish finality, and any block is still judged only by ordinary validation.

Tags such as [D3] mark a provisional default recorded in `src/snowstorm/docs/DECISIONS.md`, so each can be revised without re-deriving the text around it. The additional tag **[SIM]** marks a rule whose only evidence is a simulation model, not a node, with stated gaps in §13. A [SIM] rule may change before freeze. Text with neither tag's evidence says so: "argued" means hand reasoning only, and "calculated" means arithmetic only.

## §1 ARCHITECTURE

### §1.1 Model

The core is a sans-IO deterministic state machine with one owner. It has no sockets, threads, wall clock, globals or hidden randomness. The host serializes all calls, supplies time and a seed, and executes the returned actions. The core never calls a host service. The commitment function of §1.6 is the single, pure exception.

### §1.2 Events

`Actions SnowstormNode::apply(const Event&, Time)` is the only mutating entry point. Each event is a typed value.

| Event | Meaning | Rules |
|---|---|---|
| `TxAdmitted{entry,seq}` | The host admitted this exact incarnation | §§5.2, 7.4, 11.1 |
| `TxRemoved{key,incarnation,reason,seq}` | The host removed this exact incarnation | §§5.3, 11.1 |
| `BodyOutcome{...}` | Terminal result for one fetch token | §7.3 |
| `PeerConnected{peer,caps}`, `PeerDisconnected{peer}` | Connection lifecycle | §11.6 |
| `WireMessage{peer,bytes}` | One whole received frame | §6 |
| `TimerFired{}` | A scheduled time has passed | §6.9 |
| `HoldSpaceAvailable{}` | Holding capacity or budget may be available again | §§1.5, 7.3 |
| `EpochCutRequest{}` | Explicit cut request | §5.4 |
| `TipChanged{context,key,seq,kind,surviving}` | Atomic reset to a new tip, after it settled | §11.3 |
| `JournalOverflowed{context}` | The host lost journal entries | §11.2 |
| `MempoolResync{context,seq,entries}` | Authoritative live set on the same tip | §11.2 |

`last_error()` and `stats()` are const queries (§§1.4, 10).

### §1.3 Actions

`Send{peer,bytes}` | `FetchBody{peer,short_id,fetch_id,expected_tx_hash,displace}` | `Frozen{...}` | `PeerMisbehaved{peer,reason}` | `ProtocolAnomaly{kind,item,key}` | `CutReport{epoch,performed,selected,deferred}` | `HeldEvictable{key,incarnation}` | `ScheduleTimer{at}`.

Actions are returned in a deterministic order and owned by the host. The core keeps no outbound queue across calls. A `PeerMisbehaved` is a diagnostic: the host chooses any penalty, and the core disconnects nothing. An anomaly never authorizes admission or changes a decision.

### §1.4 Time, randomness, configuration and errors

**Time** is signed 64-bit monotonic microseconds, `0 <= Time <= INT64_MAX`, nondecreasing across calls. A backward time or a local arithmetic overflow returns no actions, sets `last_error()` and changes no protocol state.

**Randomness.** The only source is SplitMix64 as defined in §4.2, with its state initialized from `rng_seed`. `bounded(n)` draws a u64 `u`, rejects `u >= 2^64 - (2^64 mod n)`, and returns `u mod n`. Round selection (§8.1), nonces (§6.3), the tie coin (§8.2) and the choice of repair reporter (§6.12) use this stream in the stated order, so transcripts are portable across standard libraries. Protocol decisions use no floating-point value. Sizing (§6.8) is not a protocol decision.

**Configuration** is validated at construction: `beta_max` an exact rational in `[0,1/3)`, `epsilon` an exact rational in `(0,1)`, `1 <= M=max_set_size <= floor((2^21-256)/8)`, `7 <= sample_size <= 128`, positive `deadline_factor`, positive `max_round_duration`, `final_in_wait_limit` and `awaiting_admission_limit`, a non-null commitment, a run table covering `3..sample_size` for exactly this `beta_max` and `epsilon` (§8.3: rows below K=7 stay in the table's bytes, and aren't operating points), and the bounds in §12. An invalid or infeasible Config throws `std::invalid_argument` before protocol state is allocated. Remote input never throws or reaches an assertion.

**Errors.** Local failures set a typed `ApiError` and, unless §11 says otherwise, leave protocol state unchanged. `last_error()` is a constant-time `noexcept` query returning the result of the most recent `apply`, which is `ok` or that failure, including `capacity`. A host therefore learns that an admission or resync was refused without scanning `stats()`. Integers never wrap and operands are never silently altered.

### §1.5 Host obligations

1. **Admission.** The host mempool owns validation and admission. It notifies the core of each logical admission and removal through `TxAdmitted` and `TxRemoved`, in mempool commit order (§11.1). From v5, a logical admission means the host tracks the body, in its mempool or in the holding set of item 11. A decoded ID or a root claim never causes an insertion.
2. **Bodies.** Every `FetchBody` token receives exactly one `BodyOutcome`, even after a cancel, tip change or disconnect. The host owns timeouts. It parses the body bytes and checks that their tx_hash maps to the requested short ID under the requesting tip's key before reporting a matched binding.
3. **Body service.** The host answers peers' body requests by short ID under the requesting tip context, from its live set, its holding set and retained `Frozen` handles. A request naming a hash is served by that exact hash (§6.12), since one short ID can name two bodies. Body transfer messages are the host's wire, outside this contract.
4. **Capacity.** The host keeps tracked bodies within M. An admission beyond M sets `last_error()` to `capacity`, is not tracked and is counted. Later membership repair goes through §11.2.
5. **Parent closure.** The host does not forward a child while an in-mempool parent is untracked, for example because the parent's admission returned `capacity`. It holds the child until the parent is tracked or the child is removed. The core cannot tell an untracked parent from a confirmed one (§3.1).
6. **Journal holding.** Between capturing the mempool at position `S` and delivering `MempoolResync{S}`, the host holds journal entries above `S`, then delivers them in order after the resync. Tip marks are never dropped: they occupy a fixed slot that coalesces to the newest tip.
7. **Tip settlement.** [D17] The host journals one settlement mark at the end of each critical section that changed the tip, after that section's bulk clear, block removals, re-admissions and post-reorg trim. It writes the mark on every exit from the section, including one that re-admits nothing or fails, and writes none where the tip did not change. It delivers one `TipChanged` for the settlement marks it has read, coalesced to the newest (§11.3). A mempool clear outside a tip transition is expanded into a `TxRemoved` for each tracked body.
8. **Delivery order.** At equal Time, the host delivers replies before timers, with ties in PeerId order. It fires `TimerFired` at or after each `ScheduleTimer.at`.
9. **Use of frozen sets.** Before mining from a frozen set, the host checks each member is usable under the same identity and within block limits, and validates the block normally, falling back to ordinary selection on failure. A member that is no longer resident does not by itself disable the overlay or any later one: the host may mine from the retained handle while its inputs remain valid, or use the highest overlay whose members are all usable. Snap lookup happens before `TipChanged`, using the batches the host retained. A held body that isn't frozen is never mined. A frozen held body is mined from its retained handle, and ordinary selection skips any body spending an input of a frozen member, since otherwise block validity fails and the node falls back.
10. **Local policies.** Optional **miner-template lag** (selecting the newest frozen overlay older than a local delay) and bounded **receiver parking** (holding a sealed header with no matching overlay for a bounded time before the ordinary fallback) are local host policies, and they remain available. They read retained `Frozen` output only and add no core state, timer, event or wire message. Neither can make a block invalid or hold back validation of a block that arrives another way. The splits in §13 make a parking miss routine on an affected tip, so parking deadlines need measuring before a default is chosen.
11. **Holding set.** [D6] A small host-owned set beside the mempool, guarded by the mempool lock, whose members are tracked by the core exactly as admitted bodies are. The core can't tell where a body resides. Ordinary relay of a conflicting transaction is still refused, and held bodies are served only through body requests. All values below are unmeasured starting points.
    - **Entry.** A body enters only if it arrived on a live `FetchBody` token and matched its short ID and hash, its only ordinary refusal was a conflict with the mempool, including a variant TxId, it passes consensus and policy validation against the state without that conflict and that conflict's descendants, and it meets the current mempool minimum fee. It then journals `TxAdmitted` and reports `held` (§7.3). A body conflicting with a retained frozen batch is refused as `frozen_conflict`. **Order.** The limits below that draw `hold_limit` apply only after the body has passed consensus and policy validation. A body that can't be validated for lack of budget draws `hold_budget`. Otherwise a bad-signature body spending a stranger's outpoint could mark that outpoint at no cost.
    - **Children.** A matched child of a held body on a live token is validated against mempool ∪ holding, and held. Depth under a held parent is at most 3: this host has no mempool ancestor limit to borrow.
    - **One-shot outpoint limit.** At most 3 distinct bodies, including the mempool's, are ever held per spent outpoint in one tip. A body that left doesn't free its count, so one output can't stream fresh variants. The same body entering again doesn't count again, so displacing a body doesn't use up its outpoint. A body over this limit draws `hold_limit`.
    - **Size.** `H=max(16, M/64)` bodies and 32 MiB, inside M. A new body displaces the lowest fee rate among bodies named by `HeldEvictable`, then the lowest fee rate among other held bodies that aren't frozen and are below its own. Otherwise it draws `hold_limit`. Evicting a held parent evicts its held descendants, with each journaled.
    - **Per donor.** At most `max(4, H/16)` bodies held per first donor. A body over this limit draws `hold_budget`. [Provisional.] **Another donor can deliver it only after hold backoff clears (§7.3),** which takes `HoldSpaceAvailable`. This count has room again only when that donor's held bodies leave, which may not happen within a tip. So this limit can refuse a body for the tip, and §7.3 and §13 say what that costs.
    - **Script budget.** Token buckets per donor and node-wide, refilled by time and charged before script checks. A body with a higher fee rate is charged less, so that a free flood can't spend what a paid one needs. A donor's rate is at most 1/8 of the node-wide rate, a starting value. Exhaustion draws `hold_budget`, which sets no mark (§7.3), because a transient limit mustn't remove a pair for the tip.
    - **Denial can set a mark. It doesn't fail safe.** Every `hold_limit` lists outpoints: a refusal for a full `H` lists those the refused body shares with bodies the host tracks, and a refusal for the one-shot count lists only the outpoints at that limit, so a body can't use one full outpoint to mark another. The core marks those with fewer than two tracked spenders, until the tip (§§7.3, 8.5). A body that shares none isn't a holding candidate, and the host reports another reason. What denial then does depends on how many nodes are denied, and partial denial is a stated failure (§13).
    - **Space events.** The host sends `HoldSpaceAvailable`, at most once per second, in two cases: after a `hold_limit`, when a slot frees or a held body becomes displaceable through `HeldEvictable`; and while a `hold_budget` refusal is outstanding, when the refusing limit has room again. This is a denied node's recovery path (§7.3).
    - **Ordinary admission of a held key.** If the conflict has left the mempool and ordinary relay offers a held key, the host journals the held body's removal first, then the new admission. Without this, §5.2 sees a `host_contract_error`.
    - **Tips.** The set is cleared inside the tip transition's section, before the settlement mark, and those removals are covered by it (§11.3). `surviving` is mempool only. A resync capture includes the set. It isn't persisted across a restart.
    - **Host pools.** A host with another conflict pool, such as `TxConflicting`, must make one store own a body, so that a held body isn't also treated as merely known. Every path that tests for a mempool conflict, parallel admission or not, needs the hold path.
12. **Dropping the loser.** [D6] Holding is the base flow, and a losing node takes the winner there as a body the host verified. The mempool then changes as follows. All values are unmeasured starting points.
    - **When.** Only after a `Frozen` whose batch has a member resident only in holding. Before a freeze the mempool doesn't change, however often a preference flips.
    - **How.** The owner publishes the frozen view and posts a job carrying the tip context to a worker. The post never blocks. A full queue is counted, and the job is rebuilt from the retained batch at the next `Frozen`. The worker works in steps. Each step takes the host's chain lock and mempool lock, discards the job if the tip changed, removes at most `loser_step_limit` entries, 64 by default, leaves first, journals a `TxRemoved` with reason `conflict` for each in that section, releases both locks and waits `loser_step_pause` before the next step, starting value 1 ms, so a cone of M entries doesn't hold the locks back to back. So no step is unbounded, whatever the size of the loser's descendants, and the owner thread takes neither lock. This host has no ancestor or descendant limit, so a whole-cone removal under one lock hold isn't allowed. For a variant, children valid under the winner may stay.
    - **Fees.** There is no fee comparison. A floor-fee winner can displace a high-fee loser and its descendants. This is a stated cost.
    - **After.** Once nothing in the mempool conflicts, the host revalidates the winner and journals the removal of its held incarnation followed by a `TxAdmitted` at a new one, which §§5.3 and 5.2 treat as not live and then live again. If revalidation fails it stays held, and that is counted. Nothing depends on this step, and the batch, overlay and retained handle never change.
    - **What a miner may build on.** Before a freeze, ordinary selection reads the mempool, including the node's own side, and the block is ordinary. After `Frozen`, it may mine the overlay from retained handles (item 9), and while the drop is unfinished, ordinary selection skips the loser, its descendants and anything else spending a frozen member's input. A block is always judged by ordinary validation, with the fallback of item 9. A block containing either side clears the other through ordinary conflict removal.

13. **Relay by age.** [Provisional. Not built or run.] A host may suppress ordinary transaction relay in favour of reconciliation, which the daemon calls exclusive mode. Such a host relays a mempool body, once, when it has been in this mempool longer than `stalled_relay_after` and isn't frozen, whatever its class at the core. That's a host value, **30 s here, an unmeasured placeholder:** it's above most of the daemon's freeze times for a burst, and nothing derives it. A held body isn't relayed this way.
    - **Why age and not class.** A body stuck at this node can be open, active or retired: N1's sequence B had 1,919 active and up to 2,226 retired (§13). A rule on open bodies misses those, and a peer disclosing an ID would move a body out of it (§7.1 row 2).
    - **The timer and the once.** Age runs from this body's admission to this mempool, on this node. A freeze that a tip later undoes, a rollover, a cut and a tip reset don't restart it, so a surviving body already past the age is relayed at its next check once it's no longer frozen. Leaving the mempool ends it, and a new admission starts afresh. **Once** means once per admission, and a relay at admission counts. A restart forgets age and the once, which costs at most one more relay per body.
    - **Per hop.** The time runs at each node, so while every hop is stuck the worst case is 30 s per hop, and reaching mempools and miners can take minutes on a real network. A receiver could forward such a body at once, which this item doesn't require and nothing has tried. This is the path by which a block resets the stop, so it's a cost to weigh.
    - **What a receiver does.** The relay casts no vote, and at the sender it changes no `W`, root or run. A receiver treats the body as any admission (§7.4), **which can activate it and change that receiver's `W` and root, and clear its run.** A conflicting body gets the ordinary mempool refusal, so no denial bit lifts this way. An admission is independent admission under §7.3, so it can end a `local_rejected` mark, and refused chain bodies may recover this way. **Whether this restores freezing hasn't been tested.**
    - **What it costs.** It also relays contested, retired and pending-drop bodies, and healthy bodies that are merely slow, so a lagging peer can take a loser first with no attacker, which an attacker could already cause. Its bytes add to the stuck mesh's traffic, 23 MB/s per node in N1. An attacker who triggers it gets only ordinary relay per body, with no amplification found by reading.

### §1.6 Commitment function

`CommitmentFunction` computes the 32-byte non-coinbase transaction-set commitment ρ. It replaces v1's `RootFn(tip, all candidates)`.

- **No tip input.** Tip and epoch correlation is carried in message headers. ρ must be the value a block's non-coinbase set commitment reproduces, so that retained overlays can serve block lookup.
- **Delta, not full set.** `apply(base,inserted,erased)` returns an immutable view. `inserted` and `erased` are ascending by `TxKey` and disjoint. Required cost is `O((|inserted|+|erased|) log |base|)` hashing, with no scan of `base`.
- **Path independence.** Every application sequence reaching one final set yields the same `root()`, equal to that of `apply(empty(), whole set, {})`.
- **Purity.** It is called only at construction and inside `apply`, on the owner's thread, with no IO, no host lock, no hidden randomness and no reentry into the node.
- **No failure path.** `empty` and `apply` are `noexcept` and never return null. The function is trusted host code: an allocation failure inside it terminates the process. A host sheds load by keeping bodies out (§1.5, item 4), never by failing here.
- **Views.** A view is immutable. `root()` and `size()` may be called from any thread, and a view may be pinned beyond the call and passed to a miner thread.
- **Cost.** `apply(empty(), M bodies)` runs synchronously on the owner when a large first cut is scored. At maximum M this is estimated at about 4.7 million hash operations and has not been measured. A host sizes M with this in mind.
- **Coalescing.** The core may coalesce candidate changes and compute a view lazily, but must compute it before it compares, sends or scores the root. `stats()` makes no call. Its `working_root` is the root as last computed, which can lag `W` between those points, and is current at each POLL sent and each `Frozen`.

## §2 FIELD GF(2^64)

P(x)=x^64+x^4+x^3+x+1 (reduction constant 0x1B). **Normative:** the field and the results below, which every backend must compute identically. **Implementation, not normative:** how they are computed. Multiply uses hardware carry-less multiply (PMULL/PCLMULQDQ) selected by runtime CPU detection using function target attributes, with a portable fallback using 4-bit windowed tables. Squaring uses byte tables in portable code, and hardware kernels square with the carry-less instruction. Inverse uses Itoh–Tsujii, and batch inverse Montgomery's trick.

inv(0) returns a typed ZeroInverse error. Batch inverse rejects a batch containing zero atomically with the same error; an empty batch succeeds with empty output. solve(D) for u^2+u=D returns false iff Tr(D)=1; otherwise use the even-degree method with theta=x^61 (Tr(theta)=1), byte-wise tables, and verify y^2+y==D before returning. solve(0) returns true,y=0. Half-trace is incorrect in even-degree fields and forbidden. Runtime backend selection and portable/hardware agreement are observable without exposing mutable dispatch state.

## §3 IDENTITIES, SHORT IDS AND BODIES

### §3.1 Exact identity

`TxKey=(txid,tx_hash)` is a body's exact identity, ordered lexicographically by bytes. An `Incarnation` is the host's nonzero, strictly increasing identity for one admission, never reused: removal followed by readmission is a new incarnation. `TxHandle` is an immutable shared handle exposing txid, tx_hash and `spent_inputs()`: the sorted, unique, nonempty outpoints of that body. A handle with empty or unsorted inputs is a `host_contract_error`.

Two bodies **directly conflict** when their spent inputs intersect. Identical TxIds with different tx_hash values (**variants**) spend the same inputs and therefore always conflict, so `O_{k-1} ∪ W` never holds two bodies with one TxId. A body's **in-tip parents** are the tracked bodies whose TxId appears in its spent inputs. A parent requirement is met by TxId: for each such TxId, any one body with that TxId in `O_{k-1} ∪ W` satisfies it, or, during selection, in `O_{k-1}` or already selected (§5.4). Variants share a TxId and so the same outputs, so a child is valid under whichever variant is kept, and whether a node also tracks the other variant doesn't affect the child. An input whose TxId is not tracked is treated as confirmed. The host must not forward a child while its in-mempool parent is untracked (§1.5, item 5).

### §3.2 Short IDs and buckets

short_id is the 64-bit SipHash-2-4(k0,k1,tx_hash) result; zero maps to one. The argument is exactly the canonical 32-byte tx_hash. The core always computes it under the current tip key.

Item state and sketches are keyed by short ID. Classification and commitment are per body (§5.1). Distinct bodies under one short ID form a bucket. Sketch reconciliation establishes distinct-ID agreement in tested trials, not complete collision-body agreement. These are stated limitations (§13); ordinary validation and block fallback remain mandatory. A bucket contributes one body to `W` (§8.5), and §6.12 repairs a difference between nodes.

## §4 CODING

### §4.1 Cells and decode

Cell={int32 count;u64 s1,s3,s5}, serialized in 28 bytes little-endian. count never wraps and −2^31 is forbidden: exceeding ±(2^31−1) returns local Overflow or remote PeerMisbehaved(count_overflow). Adding nonzero x with sign sigma in {−1,+1}: count+=sigma;s1^=x;s3^=x^3;s5^=x^5. A residual is received cell minus requester reference encoding at the same index.

decode(residual,idx,in_reference) returns Zero, One{x,sigma}, Two{x1,sigma1,x2,sigma2}, or Undecodable:

- Zero iff count=0 and all syndromes zero.
- One requires |count|=1,s1!=0,s3=s1^3,s5=s1^5,schedule_includes(s1,idx), and count=+1 iff s1 absent from reference (−1 iff present).
- Two requires count in {−2,0,+2},s1!=0. D=1 xor s3*s1^−3; solve(D) succeeds; x1=s1*u;x2=x1 xor s1. Require distinct nonzero roots, s5=x1^5 xor x2^5 and schedule inclusion for both. Each sigma is −1 if root in reference, +1 otherwise; require sigma1+sigma2=count. Return roots in increasing unsigned order.
- Otherwise Undecodable. Checks do not authenticate a chosen malicious set; finite syndromes are not an injective commitment for arbitrary large sets.

### §4.2 Integer Rateless IBLT schedule

Credit: Yang et al., SIGCOMM2024. Item x has i0=0. SplitMix64 state starts x. Each step adds 0x9e3779b97f4a7c15 modulo2^64; z=(z xor(z>>30))*0xbf58476d1ce4e5b9; z=(z xor(z>>27))*0x94d049bb133111eb; output=z xor(z>>31), all operations u64 modulo arithmetic. Draw u as low32 bits of exactly one output; s=2^32−u.

Given included i, next j is the least integer j>i with `s*(j+1)*(j+2) >= 2^32*(i+1)*(i+2)`. Compute with u128 integer square root of the quadratic discriminant and exact integer adjustment. No floating point. Stop/exhaust if j>max_symbol_index; never wrap. The corresponding continuous inverse-CDF has survival (i+1)(i+2)/((j+1)(j+2)), hence marginal inclusion2/(j+2). uint32 quantization is the exact implemented law. T3 retains target1/(1+i/2), million samples and4σ tolerance. This discrete law explicitly corrects the former inverse-square formula's .6400000001303852 index1 probability, which was inconsistent with2/3.

### §4.3 Sketch

encode(set,[a,b)) returns cells. Incremental cache updates every advertised ID add/remove at every cached scheduled index. Use 64-byte-aligned SoA cell storage and precomputed (x,x^3,x^5) per ID. Body-only bucket changes do not modify sketches. Range bounds and overflow are checked before mutation.

### §4.4 Peeler

Use a worklist; each pass snapshots its dirty set; changes requeue cells; attempt singletons before pairs, batch-invert s1^3 for pair candidates and recheck staleness before solving. Run until empty, without an iteration cap. Each successful item removal changes reference membership and subtracts that item from every stored scheduled residual exactly once. A Two event is atomic and removes two distinct items. The node does not subtract them again.

Keep a per-pass claim ledger of item/sign. A repeated item claim in the same fixed snapshot/reference pass is inconsistent_symbols and terminates that decode attempt, not an endlessly toggling +x/−x cycle. A host/reference change not caused by that pass closes the current pass, applies its residual delta and starts a new pass with an empty ledger. The raw received cells remain immutable. Claimed items beyond the validated maximum possible signed difference are a structural inconsistency; storage exhaustion is separately ResourceLimit, never an iteration cap. No hostile input triggers debug assertions. Recoverably validate hostile inconsistency and capacity before any internal debug invariant assertion. Each successful decode audit records its entire original source cell, index, both original membership bits and grouped One/Two outputs before any residual update. Independently rechecking a Two uses that original pair cell, not two fictitious singleton checks.

Peeler append validates the entire input batch before mutation. A prohibited INT32_MIN count or reconstruction overflow returns Error::overflow; an out-of-range index returns Error::invalid_range; conflicting duplicate indices, within the batch or against stored raw cells, return Error::inconsistent_symbols; insufficient capacity returns Error::capacity. Each such error leaves all peeler state unchanged. Identical duplicate raw cells are no-ops.

## §5 SETS AND EPOCHS

### §5.1 State

For one tip generation:

| Name | Definition |
|---|---|
| `R` | Tracked live bodies, in the mempool or the holding set (§1.5), each with exact key and incarnation |
| `U` | **Open set.** Admitted bodies with no epoch assignment. Outside every advertised set, root, cell, exclusion list and capture |
| `A` | **Advertised IDs** of the working epoch: the IDs of bodies classed active. `A` is what cells encode and `set_size` counts |
| `W` | **Candidate bodies.** Active bodies with effective preference IN (§8.5) |
| `X` | **Exclusions.** `A \ IDs(W)` |
| Retired | Bodies whose item reached FINAL-out this epoch. Outside `A`, `W` and `U` until rollover or an idle cut |
| `E_i` | Immutable nonempty batch frozen in epoch `i` |
| `O_k` | `E_1 ∪ … ∪ E_k`, with `O_0` empty. Frozen membership cannot change until tip reset |
| `P` | **Recovery Pending.** Unadmitted IDs with a live current-epoch record (§7.2). Contribute no body to anything |
| `Ref` | Decode reference: `A ∪ (P \ probation)`. An admitted, advertised ID stays in `Ref` even if it carries a probation mark |
| Conflict set | A connected component, with at least two members, of direct conflict among tracked bodies that aren't frozen (§8.5) |

The working root in epoch `k` is `ρ(O_{k-1} ∪ W)`. The prefix root is `ρ(O_{k-1})`; in epoch 1 it is the root of the empty set. Each tracked body has exactly one class: open, active, retired or frozen. The epoch is **idle** when `W` is empty. Epoch numbers start at 1 and advance only at freeze.

### §5.2 Ordinary admission

On `TxAdmitted` for a body with no live current-epoch recovery target (§7.4), the body enters `U`. This changes no candidate, root, cell, reference, exclusion, capture or confidence state, in either order relative to any other event. It contacts no peer and opens no round.

- **Exact duplicate.** The same key at the same incarnation is a no-op.
- **Different incarnation without a removal.** A live key at a different incarnation is a `host_contract_error` with no mutation. It indicates a broken stream; §11.2 repairs it.
- **Archived body.** Readmission of a frozen key marks it live again. It stays frozen and enters no other set.
- **Rejected ID.** A body the host has actually admitted enters `U` even if its short ID is rejected for recovery (§7.3), and the event is counted as `rejected_id_admissions`. The rejection suppresses fetching, not host admission. [This replaces v1's exception; see DECISIONS.md.]

### §5.3 Removal

Removal names an exact key and incarnation. A mismatch is a ghost removal: a counted no-op. Otherwise it branches on class, for every `RemovalReason`:

| Class | Effect |
|---|---|
| Open | Leaves `U`. No epoch effect |
| Active | Leaves `A` when it was the last active body under its ID, ending that item's lifetime. If `W` changes, the root rule of §8.6 applies. If `W` becomes empty, an idle cut becomes due (§5.4) |
| Retired | Leaves retired. No epoch effect |
| Frozen | Marked not live. Batch membership, overlay roots and the retained handle do not change |

There is no bucket-wide removal: the host always knows the exact body.

### §5.4 Epoch cut

A cut assigns open membership to the working epoch. It runs only when the epoch is idle and no resync is pending. Otherwise it changes nothing and reports `performed=false`. Each attempt returns a `CutReport`.

**Triggers.** With `auto_cut` on, the core cuts at rollover (§5.5) and at a tip reset (§11.3). While idle, it also cuts at the first `TimerFired` at or after `last performed cut + min_cut_interval` once an idle cut is **due**. A cut becomes due when `U` changes, when `W` becomes empty by removal or otherwise (§5.3), or when discovery runs while idle (§7.1). The return step's own moves into `U` and deferral don't count as `U` changing. It stays due until a cut is performed: a cut declined during a pending resync leaves it due. Only `TimerFired` performs an automatic idle cut. A round that ends during another event schedules the timer instead (§8.7), so the transcript does not depend on which event ended the round. The core returns a `ScheduleTimer` for the earliest allowed time. Neither admission nor discovery cuts directly.

**Cut rate.** [D10] [SIM] At most one automatic idle cut runs per window. The window's count clears at every round end and at tip reset, and a cut made while `D<7` doesn't count. A later due cut stays due and waits for the next round end. Rollover, tip and requested cuts don't count.

**Empty cuts.** [D10] [SIM] A cut counts as empty only if no body in `U` is eligible at the moment it runs. An eligible body is always selected: no rule may run an empty cut ahead of a due cut that has one. An empty cut doesn't hold back a later cut made due by a change to `U`, so a body arriving just after an empty cut isn't delayed. Liveness doesn't need this exception, which saves 1 to 4 rounds of first-selection latency in a toy model and about one round in the simulation with empty cuts forced. A version that ran an empty cut ahead of a due real cut froze nothing in all 9 cells of the model. The exception also prevented that, but the first rule stands by itself.

**Repeats.** A voted-down body can't repeat within one `apply` or one round: `TimerFired` performs at most one cut, a vote needs replies to a round opened after that cut, and those replies arrive in later calls. So at `min_cut_interval=0`, while peers keep voting it off, a voted-off node re-selects at most once per round and doesn't freeze in that time. When they stop, it can freeze. That is a stated, bounded cost, not a safety failure.

**Pacing a repeated idle cut.** [Provisional. On a node in a review's harness, not on §13's simulator.] While a cut selects a body enough peers refuse, or `K-a` peers are silent from K=9 up, that repeat has no limit until the tip or other traffic, at every K, and the cost is polling, not cutting. At K=37 with 14 of 37 refusing and a 100 ms round, a node sends 370 polls a second rather than the idle 37. So when an automatic idle cut gives the same working root as the previous automatic idle cut, and the first cut of that run of repeats was at least `repeat_cut_hold` ago, 4 s by default, the first round after this cut opens no sooner than `previous round start + idle_poll_interval` (§6.9). Later rounds before the next cut aren't paced. The cut itself isn't delayed or changed, so every rule above stands, including that an eligible body is always selected, and `min_cut_interval` isn't involved. Zero paces from the first repeat.

**What ends it.** A change to `U`, as Triggers above counts one, a freeze, a rollover, a tip reset or an empty automatic cut ends the pacing and restarts the hold. A later cut then starts a new run of repeats. **Discovery while idle doesn't end it:** it makes a cut due and doesn't change `U`, so a peer's disclosure can't defeat this rule, and a recovered body that reaches `U` on admission does end it. **An `EpochCutRequest` neither counts as a repeat nor ends it.** Anything the request changes ends it in its own right. The node keeps one root, one time and one flag, in memory only, so a restart forgets them and costs at most one more hold.

**What it costs.** Measured on a node in a review's harness, short RTT, full mesh, with a patched snapshot. Mean and maximum latency in ms for ordinary traffic with arrival spread:

| Cell | No pacing | Pacing from the first repeat | Pacing after 4 s |
|---|---:|---:|---:|
| K=16, 20 bodies in 10 s, spread 500 ms | 412/733 | 2420/3704 | 412/733 |
| K=16, 20 bodies, spread 2000 ms | 672/1599 | 3412/5024 | 672/1599 |
| K=16, 200 bodies, spread 2000 ms | 691/2378 | 2921/6314 | 691/2378 |
| K=37, 20 bodies, spread 2000 ms | 528/1232 | 3588/5127 | 528/1232 |

So v5.6's form, which paced from the first repeat, cost 1 to 3 s on ordinary traffic and not only at low rates, which is more than v5.6 expected. This form matches no pacing in those cells, and one lagging node isn't affected. **The price is the first seconds.** At K=37 with 14 refusing, a node makes 96,210 cuts over 10 s, against 330 with pacing from the first repeat and 240,066 with none, so this bounds the long-run cost only. **By reading, not run:** a new body at least every 4 s alongside a refused one restarts the hold each time, so pacing never starts and the polling stays at its full rate. A spread above 4 s can bring back about one interval of latency, since the hold can run out before the last peer has fetched. **§13's simulator hasn't run this rule, so it hasn't shown that variant B's results survive it.** The alternative is to drop this rule and accept the polling cost in §13.

`EpochCutRequest` is always available and ignores `min_cut_interval`, so a host can set `auto_cut` off and drive batching itself. [D4]

**Idle disclosure affects timing, never content.** [D9] [SIM] A peer's disclosure can make a cut due sooner. It cannot put a body into a cut, because selection reads only open bodies the host admitted. With `auto_cut` off, an idle disclosure is counted and makes no cut due. §7.1 still applies, so it can still start a fetch.

**Return step.** [D10] [SIM] Before selecting, every performed cut returns all active and retired bodies to `U` and discards all item state. Every live recovery record has its `recovery_epoch` set to 0, which makes it dormant (§7.2), and keeps its token, expected hash, donors and reservation. Any `final_in_waiting` record ends with its item, since there is no longer a FINAL-in decision. The root run clears. The epoch number does not advance. `W` is empty at this point, so no root run is lost. `min_cut_interval` limits how often a body can be re-voted. **The default is 0, and no nonzero value is known safe.** [SIM] In the model, nonzero values fail at about 3 to 4 ticks, not at a fixed number of rounds: already at 1 round when a round lasts 3 ticks (0.92 frozen, worst seed 0.10), and at 4 rounds when it lasts 1 tick. The bound therefore depends on polling and round length, in time rather than rounds. The damage is at moderate arrival rates, while one transaction and very high load stay at about 1.0, so a test at the extremes would miss it. This step removes the v2 stranding, where retired and active-OUT bodies could wait for the next tip. A re-selected body votes again: a body peers refuse can repeat this cycle until the next tip, at most once per round and once per `min_cut_interval`.

**Selection** captures the complete eligible membership of `U`, with no age filter or count limit. Visit open bodies in topological order, breaking ties by ascending incarnation. Select a body exactly when:

1. it has no direct conflict with `O_{k-1}` or with a selected body; and
2. for every TxId of an in-tip parent, a body with that TxId is in `O_{k-1}` or already selected (§3.1); and
3. it isn't contested (§8.5).

Selected bodies become active, and a new ID's item starts with stored preference IN and zero counters. A body failing only condition 1, through a selected body and not through `O_{k-1}`, also becomes active with stored preference OUT and zero counters, so that both sides of a conflict are voted on [D6]. Other deferred bodies stay in `U`. Selection is independent of peer input and costs `O(|U| log |U| + edges)`. A cut with an empty selection still counts as performed. It leaves the epoch idle, and neither advances the epoch nor freezes. Arrivals after a cut stay in `U` for a later cut.

Nodes cut at different times, so they can select different candidates. The cut gives no common clock. Reconciliation and voting resolve the difference.

### §5.5 Freeze, rollover and overlays

The freeze predicate is in §8.7. When it holds, the following happens atomically within one call:

1. `E_k := W`, ascending by key. `O_k := O_{k-1} ∪ E_k`. Retain `ρ(O_k)` and `|E_k|`.
2. Bodies in `E_k` become frozen. All other active bodies and all retired bodies return to `U`.
3. Live recovery records become **dormant**: they keep token, expected hash, donors and reservation, but leave `P` and `Ref`, and their item state is discarded. [D5]
4. The round capture, slots, retained replies, root run, all item state and active sizing state are released. Contested marks and clocks stay (§8.5). The round duration returns to the normal formula (§6.9), and K may be raised (§8.1).
5. The epoch number becomes `k+1`. Return `Frozen{tip,tip_generation,epoch=k,overlay_root=ρ(O_k),prefix_root=ρ(O_{k-1}),batch=E_k,overlay_view}`.
6. With `auto_cut` on, perform the cut of §5.4 and return its `CutReport`.

A frozen batch is immutable. Later voting concerns only the working epoch, and no later event rewrites or invalidates an earlier batch. Item evidence from epoch `k` does not carry into epoch `k+1`.

`Frozen` carries `E_k`, not all of `O_k`, because emitting the cumulative set at each freeze would cost quadratic bytes over a tip. This departs from the paper's event. The host accumulates batches, and `prefix_root` lets it check that it has not missed one.

### §5.6 Retained overlays and historical service

For each batch the core retains its membership and bodies once across the live and archive union, plus one record `(epoch, overlay root, prefix root, size)`. It never copies cumulative membership per epoch. A responder selects a historical state by prefix root (§6.4) and streams `E_e` using transient workspace it releases before returning. Historical service is read-only: it creates no record, vote, fetch, sizing sample or retained state, and it is charged to the responder budget (§12). Everything here is released at tip reset.

### §5.7 Worked case

N1 holds `AB|D`; peers hold `ABC|D` (`ACB` is the same set). C is being recovered while ordinary E arrives. At least eight nodes are required, since `D<7` opens no round [D7], so that each node has seven peers.

| Event | `A` | `W` | `U` | `P` | Root run |
|---|---|---|---|---|---|
| Cut selects A, B | AB | AB | | | fresh |
| D admitted | AB | AB | D | | unchanged |
| Peer cells decode `+C` | AB | AB | D | C (fetch) | unchanged |
| E admitted, before or after the next row | AB or ABC | AB | DE | C or none | unchanged |
| C admitted with its target live | ABC | AB | DE | | unchanged |
| Majority moves C IN [D1] | ABC | **ABC** | DE | | **cleared; fresh run for ABC** |

The result is `ABC|DE`, with fresh confidence for ABC. E never touches the epoch. If C reached the node ordinarily first, it starts in `U`, and the decode reclassifies it to `A` without admitting it twice. The table assumes `W` is nonempty, which is what makes the OUT start in row 3 meaningful. If N1 were idle, C would instead reach `U` on admission and be selected IN by N1's next idle cut [D9] [SIM].

If `AB` froze first, `E_k=AB` is not rewritten: C's record goes dormant, its body enters `U`, and it joins N1's own next cut. N1's prefix is now `ρ(AB)`, and a peer that froze `ABC` retains no record of that root, so N1's polls draw REPLY_ABSTAIN(prefix_mismatch). After 2 rounds N1 starts catch-up (§6.11), learns `C`, appends it as a later batch and rejoins by prefix. Two nodes that reached one cumulative set by different paths need none of this: a node with `E_1=AB,E_2=C` and a node with `E_1=ABC` share prefix `ρ(ABC)`, and they reconcile normally whatever their epoch numbers.

## §6 POLLS

A poll is a one-shot exchange. The responder keeps no state for it, and there are no sessions, continuations or retransmissions. `U` never appears in any message.

### §6.1 Wire layout

All integers are little-endian u64 unless stated. Counts and rank values use canonical (minimal) CompactSize. Trailing bytes are rejected. Maximum message size `B=2^21` bytes. A cell is exactly 28 bytes as in §4.1. Every message starts with the same 82-byte header:

| Offset | Size | Field | Rule |
|---:|---:|---|---|
| 0 | 1 | `version` | 3. Any other value is ignored without penalty |
| 1 | 1 | `kind` | 0 POLL, 1 REPLY_MATCH, 2 REPLY, 3 REPLY_DIFF, 4 REPLY_ABSTAIN, 5 REPAIR_REQ, 6 REPAIR_REPLY |
| 2 | 32 | `tip_context` | |
| 34 | 8 | `epoch` | At least 1 |
| 42 | 32 | `prefix_root` | |
| 74 | 8 | `poll_id` | Nonzero; strictly increasing at its poller; never reused |

A reply echoes these fields from its poll, apart from `kind`.

**Fields after the header, in order:**

| Kind | Fields |
|---|---|
| POLL | `nonce[16]`, `root[32]`, `set_size`, `mode:u8`, `n`, `m:CompactSize`, `cells[m]` |
| REPLY_MATCH | `proof[16]` (exact total 98 bytes) |
| REPLY | `root_vote[32]`, `set_size`, `exclusion_count:CompactSize`, `exclusions[exclusion_count]`, `m:CompactSize`, `cells[m]` |
| REPLY_DIFF | `root_vote[32]`, `set_size`, `basis_check`, `missing_count:CompactSize`, `missing[]`, `wanted_count:CompactSize`, `wanted[]`, `encoding:u8`, `exclusion_count:CompactSize`, `exclusion_bytes:CompactSize`, `payload[exclusion_bytes]` |
| REPLY_ABSTAIN | `reason:u8`: 0 behind_epoch, 1 prefix_mismatch, 2 resource_limited, 3 tip_mismatch (exact total 83 bytes) |
| REPAIR_REQ | `nonce[16]`, `root[32]`, `scope:u8` (0 selected state, 1 cumulative), `range_count:CompactSize`, then `(lo, hi)` per range: at least 1 and at most 16 ranges, each `lo<=hi`, strictly ascending and disjoint |
| REPAIR_REPLY | `root_vote[32]`, `range_count:CompactSize`, then per range `count`, `xor[16]`, `hash_count:CompactSize`, `tx_hash[32][hash_count]`. `hash_count<=4`, and it is nonzero only where `lo=hi` |

**Modes.** Prefix mode (0): `n>=1`, `m=n`, cells at `[0,n)`. Probe mode (1): `n=0`; the index list is `{0} ∪ {2^j-1 <= set_size : j>=1}`, ascending; `m>=1` is at most its length, and the cells are at its first `m` indices. A probe with `n!=0` or with `m` above the list length is malformed. Cumulative mode (2): `n>=1`, `m=n`, cells at `[0,n)` over the set defined in §6.11. REPLY cells are always a dense prefix `[0,m)` with `m>=1`.

**Structural caps.** These are network constants, not Config values: fixed-part maximums of 156 bytes (POLL), 140 (REPLY) and 167 (REPLY_DIFF); at most `floor((B-156)/28)=74892` cells; at most `floor((B-167)/8)=262123` IDs across any message, where every rank and every set bitmap bit counts as an ID. Above these, or above `B`, a message is malformed.

**Structural validity.** These are checked statelessly, before any allocation owned by the message and before any reference-dependent work:

- Every enum byte is in its domain. `epoch>=1`, `poll_id>=1`.
- Exclusions, `missing` and `wanted` are strictly ascending and nonzero. `missing` and `wanted` are disjoint. `exclusion_count <= set_size` and `exclusion_count <= 262123`.
- Cell index 0, when present, has `count = set_size`. Every cell has `0 <= count <= set_size`. `count=-2^31` is forbidden.
- In REPLY_DIFF: for `raw`, `exclusion_bytes = 8*exclusion_count` and the IDs are ascending; for `bitmap`, `exclusion_bytes = ceil(set_size/8)`, computed without overflow, unused high bits are zero and the population count equals `exclusion_count`; for `rank`, `exclusion_count <= exclusion_bytes` is checked before any allocation, since each rank takes at least one byte, and the payload then decodes to exactly `exclusion_count` canonical ranks below `set_size` and is consumed exactly. Every rank addition is checked, and a wrap is malformed.

A message within the structural caps but beyond a node's local limits is not malformed. As a poll, including one with `set_size=2^31-1` and a matching count at cell 0, it draws REPLY_ABSTAIN(resource_limited). As a reply it resolves its slot terminal with no fault. Peers with different M can therefore interoperate without penalty.

**The `set_size` limit.** A POLL or REPLY is over the limit only above the largest configurable M, `floor((2^21-256)/8)=262112`, whatever this node's own M is, since refusing above its own M would cost a larger peer its fallback. Work stays bounded by the cell and claim limits. A probe naming a cell index above this node's own M draws REPLY_ABSTAIN(resource_limited), whatever its `set_size`. A REPLY_DIFF has no `set_size` limit, because its checked sum ties the value to bounded lists, so an absurd value is a failed list check (§6.6).

**Golden vectors.** With `tip_context=aa…`, `epoch=2`, `prefix_root=bb…`, `poll_id=7`, the REPLY_ABSTAIN(behind_epoch) is:

```text
0304 aa×32 0200000000000000 bb×32 0700000000000000 00
```

An empty-set prefix POLL with nonce `000102…0f`, root `cc…`, `set_size=0`, `n=1`, and one zero cell is the same header with kind `00`, then:

```text
000102030405060708090a0b0c0d0e0f cc×32 0000000000000000 00 0100000000000000 01 00000000 00×24
```

Goldens for mode 2 and kinds 5 and 6 don't exist yet. Nothing has been released, so wire version 3 stays, with no negotiation or alias.

### §6.2 Exclusions

Exclusions are the responder's `A \ IDs(W)` from its selected state. They describe its asserted candidate set against an immutable basis, and never contain `U`, frozen or FINAL-out IDs.

**REPLY** carries raw IDs, because the poller may not be able to reconstruct the set.

**REPLY_DIFF** may use a positional encoding, because the poller can reconstruct the responder's raw set exactly. The immutable decoding basis `B_j` is the ascending numeric order of `(A_cap \ wanted) ∪ missing`. It depends only on the round capture and this message's lists, so later live-set changes cannot alter its meaning.

| `encoding` | Payload |
|---|---|
| 0 raw | `exclusion_count` u64 IDs |
| 1 bitmap | One bit per `B_j` position, least significant bit first, in `ceil(set_size/8)` bytes |
| 2 rank | The first rank as canonical CompactSize, then each `rank_i - rank_{i-1} - 1` as canonical CompactSize |

A sender uses the shortest encoding, with ties to the lowest value. A receiver does not reject a longer valid one.

In a cumulative reply, the raw set and `B_j` are cumulative (§6.11). `basis_check` is the domain-2 XOR of §6.3 over the responder's whole raw selected set. A poller recomputes it over `B_j` before decoding exclusions, so a finite-syndrome alias cannot silently apply a positional exclusion to the wrong ID. A mismatch is a nonpunitive terminal slot.

### §6.3 Nonces, proofs and identity

Each slot has a fresh 16-byte nonce: two consecutive generator outputs, each serialized little-endian. The proof is two little-endian u64 XORs, for domain bytes `b∈{0,1}`, of `SipHash-2-4_nonce(b || LE64(x))` over each distinct candidate ID `x`. Candidate IDs exclude the frozen prefix, except in cumulative mode (§6.11). An ID is hashed once whatever its bucket size, and the empty proof is zero. The nonce's first and second eight bytes are the little-endian key `k0,k1`. `basis_check` is the same construction with domain byte 2, over the raw set.

**What these provide.** The nonce and the proof give correlation and consistency between the two endpoints of one exchange. A valid proof shows the replier computed the expected XOR over the poller's captured candidate IDs for this nonce, which discourages a bare echo of a root. They are not third-party authentication. They do not prove that a peer holds a body or that a peer has an independent identity, they cannot be shown to anyone else as evidence, and a colluding peer can relay them.

**Identity and transport assumptions.** `PeerId` is the host's connection identity. It is not a cryptographic identity, and the core has no Sybil resistance. The transport delivers whole frames from that connection, and may drop, delay, duplicate or reorder them. Any confidentiality or transport authentication belongs to the host's transport. Capability negotiation is out of band (§11.6).

Test vectors: nonce `000102…0f` with IDs `{1,2,3}` gives proof `eaedab5597f7fe77ebe808c0694d2469` and `basis_check` bytes `0b50b5d3b656b416`; ID `{1}` gives proof `5f474d7e4bb14a7549d5902a5f42bb00`.

### §6.4 Responder

An inbound POLL from a compatible peer is processed in this order:

1. **Structure** (§6.1). A malformed poll draws `PeerMisbehaved` and no reply.
2. **Tip.** No current tip, or a different `tip_context`, draws REPLY_ABSTAIN(tip_mismatch).
3. **State selection.** [D15] A `mode=2` poll skips this step and takes §6.11's state. Otherwise the poll's `prefix_root` selects the state. Its `epoch` is a hint: it may speed the lookup and it chooses the abstention reason, but it never selects or rejects a state.
   - Equal to the node's own prefix `ρ(O_{k-1})`: the **active state**, with raw `A`, candidates `IDs(W)`, root `ρ(O_{k-1} ∪ W)` and exclusions `X`.
   - Equal to the prefix root of a retained record for epoch `e<k`: the **historical state**, with raw and candidates `IDs(E_e)`, root `ρ(O_e)` and no exclusions.
   - Otherwise: REPLY_ABSTAIN(behind_epoch) when the poll's `epoch` is above the node's own, and REPLY_ABSTAIN(prefix_mismatch) when it is not. A prefix split is not misbehaviour, and no peel or fetch follows. The poller may answer it with catch-up (§6.11).
4. **Local limits and budget** (§12). Exceeding either draws REPLY_ABSTAIN(resource_limited). The budget is charged here, before any proof, peel or encoding work. Generating cells beyond the cached prefix is charged as it runs (§12).
5. **Root.** If `root` equals the selected root, send REPLY_MATCH with the proof over candidates, without peeling.
6. **Peel.** Peel the poll's cells minus the encoding of the selected raw set, once. Pending never enters this reference. Inbound cells are not retained or rescued.
   - On complete decode with a fitting message, send REPLY_DIFF with `missing` = negatives (responder-only) and `wanted` = positives (poller-only). `wanted` is evidence of absence, not a request for a body.
   - On incomplete decode, or a complete decode whose REPLY_DIFF would exceed `B`, send REPLY with a fallback prefix (§6.8). Lists are never truncated or fragmented.
   - An explicit peel contradiction discards all effects of that attempt, without penalty, and sends the fallback.
7. **Effects.** For the active and cumulative states only, apply §7.1 to the committed positives, with the poller as donor. A historical responder never fetches. These effects follow a sent reply. A poll that peels and then draws REPLY_ABSTAIN(resource_limited) because its fallback can't be paid for (§12) commits nothing, starts no fetch and makes no frame (§7.1). Its cells aren't retained, and a later poll covers the same IDs. [Provisional.]

A reply echoes the poll's header, including its `epoch`, even when the responder's own epoch number differs. Inbound polls supply no vote, root evidence or sizing sample, because the receiver did not select their sender.

### §6.5 Poller capture and slots

A round is opened from one serialized state, and all its polls are sent in that call. It captures tip generation, epoch, prefix root, working root and one shared **capture**: `A_cap` with each ID's item lifetime and candidate bit, plus each Pending ID with its item lifetime. The capture has at most `M+P` records, no body handles and no per-slot copy. It is immutable, so a later live-set change cannot change how a reply to this round is interpreted.

Each sampled peer has one **slot** with its poll ID, nonce, expected proof, send time and state:

| Slot state | Meaning |
|---|---|
| `unanswered` | No correlated arrival yet |
| `voted` | A correlated valid arrival supplied observations, possibly only partial ones |
| `terminal` | A correlated arrival, or the peer's disconnection, supplies no vote |

**Correlation.** A frame of at least 82 bytes with version byte 3 and a reply `kind` (1 to 4) correlates when its peer and the `poll_id` read at offsets 74–81 match a slot of the current round. Correlation reads only those fixed bytes (`peek_correlation`, `wire.h`), and only a correlated frame is parsed. A catch-up probe slot (§6.11) correlates kinds 1 to 4 the same way and reads only as §6.11 says, so it is never parsed. Kind 6 correlates only against a repair slot (§6.12), never a round's slot, and kind 5 is handled as an inbound request. A correlated frame that fails to parse resolves its slot terminal as `malformed`, is reported and counts as a reply-time measurement. A parsed reply whose header differs from the slot's context resolves its slot terminal as `header_mismatch` and is reported. Any other non-POLL frame, including one of an unknown kind whose `poll_id` matches, satisfies no slot and leaves it open, and is counted in `stale_replies`. It is not parsed and draws no penalty. A frame of version 3 shorter than 82 bytes, or an empty frame, is malformed: it satisfies no slot and draws `PeerMisbehaved`. A wrong version byte is ignored without penalty.

A slot becomes **terminal** on REPLY_ABSTAIN, a malformed reply, a proof mismatch, a header mismatch, an inconsistent reply, a reconstruction or DIFF list mismatch, a `basis_check` mismatch, an over-limit reply or `PeerDisconnected`. The first correlated arrival resolves a slot, and later ones are counted and ignored.

Terminal slots cast no vote. K stays the full latched value for every count (§8.1), and a terminal slot does not make support easier to reach. A round ends as soon as no slot is `unanswered`, or at its captured deadline. Slots do not outlive their round. A reply to an earlier round, or arriving after the round ended, is discarded: no decode, fetch, sizing sample or vote, and it is never admitted into a later round. The one exception is that it can update its peer's reply estimate (§6.9), which casts no vote.

### §6.6 Reply validation and votes

Each vote is one observation by one sampled peer on one captured live item lifetime, fixed when the reply arrives. A captured item that is no longer live at scoring (removed, readmitted as a new incarnation, support lost, or discarded by a return step) receives none. A matching Pending admission preserves its lifetime. Items first appearing after capture receive no vote in this round.

**Cumulative rounds.** In a `mode=2` reply, §6.11 replaces `A_cap` in these checks and bases with `IDs(O_{k-1}) ∪ A_cap`. Votes still fall only on captured items.

**Root vote.** A REPLY or REPLY_DIFF whose `root_vote` equals the slot's captured root would have been a REPLY_MATCH. It is terminal and attributable as `inconsistent_reply` (§6.10).

**REPLY_MATCH.** Compare the proof with the slot's expected proof. A mismatch is terminal and reported. A verified MATCH votes YES on captured candidates and NO on all other captured items. It remains valid item evidence after the working root changes, but scores only the root it was captured for (§8.6).

**REPLY_DIFF.** Check `wanted ⊆ A_cap`, `missing ∩ A_cap = ∅` and, with checked arithmetic, `set_size = |A_cap| + |missing| - |wanted|`. Then check `basis_check`, and decode exclusions against `B_j`. A failed list or set-size check is terminal with no effects and no penalty, because a finite-syndrome alias can make an honest responder produce it, and a dishonest one can only lose its own vote. The same holds for a well-formed exclusion list that does not decode against `B_j` after `basis_check` passed, for example a raw ID outside the basis. Otherwise the peer's asserted candidate set is `Ŵ_j = B_j \ X_j`, and a captured item votes YES exactly when it is in `Ŵ_j`. A captured Pending ID outside `A_cap` is present at the peer exactly when listed in `missing`. Apply §7.1 to `missing`. Lists remain unauthenticated assertions.

**REPLY.** Decode as in §6.7.
- Fully decoded on arrival: `Ŝ_j=(Ref ∪ D⁺) \ D⁻`. If `|Ŝ_j| != set_size` or `X_j ⊄ Ŝ_j`, the slot is terminal, with no penalty, because `Ref` may hold another peer's fabricated ID. Otherwise `Ŵ_j = Ŝ_j \ X_j` as above.
- Partially decoded: vote YES on decoded-present items not in `X_j`, NO on decoded-absent items and on captured items in `X_j`, and abstain on everything else. Because hostile exclusions only name IDs, they can affect only this one peer's own vote.
- Undecoded: the slot is `voted` with no observations, so all items abstain.

**Equal IDs, different root.** When a verified REPLY_DIFF or a fully decoded REPLY shows the peer's asserted candidate IDs equal to the capture's candidate IDs and its `root_vote` differs from the captured root, `same_ids_different_root` increments. It is the trigger for collision repair (§6.12) and has no other effect.

### §6.7 Fallback decoding and rescue

At reply entry, first run the checks that need no reference: correlation and parse (§6.5), the header context, a `root_vote` equal to the captured root (§6.6) and local limits. A reply failing any of them is terminal and is not peeled, so it decodes nothing and starts no fetch. Otherwise, peel the received cells minus the encoding of the current `Ref`, without changing that reference during the attempt. Apply §7.1 to committed positives, with the replier as donor. An explicit contradiction discards the attempt without penalty.

An incomplete reply keeps its indices, exclusions and one invariant residual array, `residual[i] = raw[i] - Encode_i(Ref)`, updated exactly once at scheduled indices for each net `Ref` change. A Pending-to-`A` move that keeps reference membership needs no update. Each later attempt peels a transient copy.

A retained reply is **dirty** when `Ref` changed at a scheduled index of its cells since its last attempt. **Retries have a rate.** Node-wide, at the end of an `apply` whose Time is at least `rescue_interval` after the last retry, starting value 125 ms, the core makes one peel attempt on the next dirty retained reply, in poll order after the last one retried, wrapping round. No timer is scheduled for this. A dirty reply not retried by round end is released with the rest. Changes a retry causes wait for a later retry. **Rescue** can discover donors and start fetches. It adds no observation and upgrades no arrival abstention, even within one call: consumed vote evidence is final. So a deferred retry costs only fetch latency, and the next round's first peel covers the same IDs. Retained replies are released at round end, on the replier's disconnect, or when fully decoded.

Retry work is at most 8 peel attempts per second at the starting value, whatever the admission rate, each bounded by §12's peel form. Each call makes at most one retry. A hostile slot's first peel isn't limited by this (§12).

### §6.8 Sizing

**The sizing policy is open.** Sizing evidence is under separate review, and no table is pinned by this contract. This section fixes the interface, the safety rules and the bounds. The numeric defaults and the growth and shrink behaviour below are configurable starting points. They are not measured results, and they may change without changing any rule outside this section.

Sizing cannot change a root, what a decoded reply votes or any REPLY_MATCH. It can change bytes, rounds and whether a reply decodes: an undecoded reply abstains (§6.6), and the cells sent change the budget refund, so a later poll may draw `resource_limited`. Sizing can therefore change abstentions, runs and FINAL timing. `SizingPolicy` holds the state and is supplied through `Config`, with null selecting the built-in. `SizingModel` supplies coding estimates.

- **Observations.** A timely reply of the current round yields a typed sample. MATCH gives a `DecodedObservation` of zero. DIFF gives exact counts of its asserted lists. A fully decoded REPLY gives its decoded count. A partial or undecoded REPLY gives a `CensoredFailure`. Abstentions, inbound polls, late replies and rescue yield nothing. Samples count assertions; they authenticate nothing.
- **A failed peel gives a lower bound only on honest cells.** A correct peeler decodes every cell of one or two remaining items, so a stuck nonzero cell implies `d >= peeled + 3` if the cells were honest. A forged cell produces the same value with no difference at all. A `CensoredFailure` therefore records only what was recovered and what the prefix implies. It may size a local request and is never relied on against a peer, and no rule treats it as the exact difference.
- **Equal sizes prove nothing.** `|set_size_r - set_size_q|` is a lower bound on the difference, and it can be zero when the sets differ. Zero never justifies a minimal reply on its own.
- **Bounded responder-local fallback.** `fallback_cells(input,cap)` is pure, depends only on facts from the current call, and retains nothing. The sent length is `min(room, max(fallback_floor_cells, fallback_cells(...)))`, where `room` is `reply_cell_room` (§12). For that call only, `FallbackInput` lends the pre-peel residual's ascending `{index, empty}` list and a caller-owned workspace at least as long, so a policy can estimate the difference from which cells were empty. Both are counted in §12.
- **Floating point.** A policy may use it. Its result may then vary across platforms within the policy's stated tolerance, with the effects stated above and no others. A cross-platform transcript comparison must fix the policy.
- **Growth.** If the upper-median sample is censored, or a round received fallback cells and had no decode, MATCH or DIFF success, the next prefix is at least `min(cap, 2*previous)`. Otherwise usable samples may shrink it, never below `poll_floor_cells`. A round with no usable sample retains it.
- **Reset.** Same-tip rollover clears active sizing and any prior prefix. A new tip may reuse only the designated first-round history, rescaled by set size. State is at most two banks of `max_samples_per_bank` samples.

**A host-supplied `SizingPolicy` holds the normal bank only, and can't choose a cumulative length.** `SizingPolicy` has no call naming a bank, so a node sizes cumulative rounds with a built-in policy, even when `Config` supplies another. That policy sees no sample from the host's, and the host's sees no cumulative sample. Sizing can't change a root or a decoded vote, so this costs at most bytes and rounds during catch-up. Adding a bank to the interface is a later choice, if a host needs one. A cumulative round keeps its own prefix and samples, so that a large first gap doesn't disturb the normal bank, and releases them on leaving catch-up. For sizing, probe mode is used only with no prior prefix and no usable history for the epoch, and once a prefix exists the epoch never returns to probing for sizing. §6.11's catch-up probe uses the same frame for another purpose, and gives no sizing sample.

### §6.9 Round timing

`success_threshold(K)` (§8.3) is the only derived count used by the deadline order statistic and the doubling predicate. No fixed count or percentage appears in these rules.

The **normal duration** is `min(max_round_duration, max(1, deadline_factor × t))` microseconds, where `t` is the `success_threshold(K)`-th smallest reply estimate among the sampled peers. An estimate is that peer's latest time from sending a POLL to receiving a complete correlated reply. A malformed or invalid-proof arrival counts as a measurement. An abstention does not, because it does not measure transfer of a reply. An unmeasured sampled peer uses the upper median of the measured sampled peers, or else its `PeerCaps.rtt`. Imputation precedes the order statistic.

**Late replies update the estimate.** A slow peer's reply can arrive after its round closed. If only timely replies were measured, its estimate would stay stale, and with one quick non-matching reply the duration wouldn't grow, so the node would never hear that peer for the rest of the tip. So each peer has one **late record** `(poll_id, send time)`, in fixed peer bytes. At round end, a slot still `unanswered` becomes that peer's late record, unless the record is occupied and younger than `max_round_duration`: the oldest stands, or a peer whose reply time exceeds two rounds would never match. A frame of at least 82 bytes, of kind 1, 2 or 3, from that peer with that `poll_id` at offsets 74-81 sets the estimate to the time since the send, clears the record and is counted in `late_replies`. It reads only those fixed bytes and isn't parsed. A shorter frame sets no estimate, and §6.5 handles it. It casts no vote, decodes nothing, fetches nothing and gives no sizing sample. A record can't affect a current slot: slots match only their own `poll_id`, poll IDs are never reused, and the record is checked only after a frame matches no current slot. A peer can misstate only its own estimate, as it already can by delaying an on-time reply, and the duration stays capped. Records are released on disconnect.

The duration is captured at round start. At round end, with `Y` the eligible current-root MATCH count and `U'` the `unanswered` slots, the core records whether the next duration **grows**: exactly when there was no root success and `Y + U' >= success_threshold(K)`. [D14]

At the next round start, after that round's sample is drawn, the normal duration `N` is computed for that sample, and the next duration is:

- **Grow:** `min(max_round_duration, 2 × previous duration)`.
- **Otherwise (decay):** `max(N, floor(previous duration / 2))`.

Terminal slots are not in `U'`. Rollover and a new tip reset the duration to the normal duration. No value ever exceeds `max_round_duration`, so a transient outage or a silent peer costs a bounded wait per round, and any round in which waiting could not have helped moves the duration back toward normal.

The next round opens only on `TimerFired`, never reentrantly from a message. It may open at the round's end, except that:
- after a round in which no slot supplied any observation, it does not open before `round start + duration`, so that instant abstentions cannot make a node spin; and
- while idle, or after a repeated idle cut as §5.4 paces it, it does not open before `previous round start + idle_poll_interval`; and
- in catch-up, it does not open before `previous round start + catchup_poll_interval`, or `catchup_standing_interval` where §6.11 applies that.

An overdue timer ends the round at its logical deadline and opens the next at the current Time, with no catch-up.

**`D<7`.** No round opens and no round timer is scheduled, and responders still answer (§8.1). An idle cut that is due and the two wait limits of §7.5 still schedule timers. A `PeerConnected` that brings `D` to 7 returns a `ScheduleTimer`, so polling restarts without another event.

### §6.10 Attributable faults

`PeerMisbehaved` is emitted only for: malformed grammar, oversize declarations, count overflow, raw cell counts inconsistent with `set_size`, invalid list structure, a `root_vote` equal to the captured root, a header mismatch on a correlated reply, candidate-proof mismatch, a REPAIR_REPLY hash that doesn't map to its ID under the tip key, body faults (§7.3) and exhaustion of a donor's quota through its own faults (§12). It is never emitted for a nonanswer, a received abstention, a stalled peel, a peel contradiction, a prefix mismatch, a `basis_check` mismatch, a failed DIFF check against `A_cap`, a well-formed exclusion list that does not decode against `B_j`, a local-limit outcome, an uncorrelated or late reply, a host refusal, or a quota reached with the help of refusals. The core has no reputation counters. Rate limiting and disconnection belong to the host.

### §6.11 Catch-up

[D15] This section's rules are hand reasoning, corrected by reviews. Its one simulation result, on completion under traffic, is below and is model only. Nodes reaching one cumulative set by any path share a root (§1.6), so a node apart from its peers rejoins by appending a later batch. **No frozen batch is ever rewritten.**

**Trigger.** Only a round's sampled replies count, never inbound polls. A node enters catch-up at round end when either holds:

1. more than `K-a` slots drew `prefix_mismatch` in each of 2 consecutive rounds; or
2. more than `K-a` slots drew `prefix_mismatch` or `behind_epoch` continuously for `catchup_behind_wait`, starting value 60 s.

`K-a` is 14 at K=37: past that count no round can reach root success, so this catches the larger side of a split too. It takes `K-a+1`=15 of 37 peers, above any share claimed for a hostile minority, to fire it falsely. `behind_epoch` means this node is ahead of the peer, which is routine for a node that froze first. So item 2's wait must exceed the normal spread of freeze times. That spread is unmeasured, and the value is a placeholder.

**Poller.** In catch-up, every slot polls in `mode=2`, with cells and `set_size` over the poller's `IDs(O_{k-1}) ∪ A`, and `root` its working root. A round's capture adds `IDs(O_{k-1})` by reference, from retained batches, and the decode reference is `Ref ∪ IDs(O_{k-1})`. Listed IDs go through §7.1, and a fetched body is validated by the host and earns `W` through votes as usual. Cumulative matches score under §8.6, and a freeze produces a later batch. Rounds open no closer than `catchup_poll_interval`, starting value 1 s (§6.9), so a round isn't lost to the responder's interval. §8.6 is unchanged: a round without success clears the run, and this spacing removes the cause.

**Probe.** Each catch-up round also sends one **probe**: a probe-mode POLL (`mode=1`, `n=0`, `m=1`) over the ordinary state, to the first drawn peer, in an extra slot outside K with a fresh `poll_id`, sent after the round's polls. If that peer's budget pays for only one, the `mode=2` poll is served and the probe abstains, which only delays an exit. So every count stays against K and a catch-up node can still reach `a`, at K=3 too. A correlated frame reads only `kind`, and for an abstention its reason. The probe casts no vote, decodes nothing, gives no sizing sample and clears nothing. It ends at round end.

**Exit.** The node leaves catch-up when a probe draws anything other than an abstention and either it has frozen a batch since entering, or `W` is empty. The second case lets an idle node leave, since it has nothing to freeze. The run isn't cleared on leaving, since the root doesn't change. **A node that can't exit** is a superset whose extras nobody selects, a node that froze the loser, or a node whose retired child peers froze (below). After `catchup_behind_wait` in catch-up with no freeze, its rounds open no closer than `catchup_standing_interval`, starting value 10 s. That costs K `mode=2` polls per interval, each charged to its responder, until the tip.

**Responder.** It selects the **cumulative state**: raw `IDs(O_{k-1}) ∪ A`, candidates `IDs(O_{k-1} ∪ W)`, root `ρ(O_{k-1} ∪ W)`, exclusions `X`. Budget is charged at §6.4 step 4 on this raw set, before any proof. At step 5, a `root` equal to its working root, or to a retained overlay root `ρ(O_e)`, draws REPLY_MATCH with the proof over that set's IDs. Otherwise it peels and replies as usual, then applies §7.1 to poller-only IDs. It keeps no state. A connection polling `mode=2` within `catchup_serve_interval` of the last `mode=2` poll served to it, starting value 500 ms, half the poller's spacing, draws `resource_limited`. A refused poll doesn't restart the interval. This timer is separate from §6.12's, which times only REPAIR_REQ.

**What retained means.** A responder retains every overlay of the current tip: one record per batch, `(epoch, overlay root, prefix root, size)`, with no shorter window (§5.6). That's at most M records per tip (§12), released at tip reset. It finds a root by index, without a scan. So a retained root stays matchable until the tip, however far the responder has moved on.

**Completion under traffic.** [SIM] Model only, `v6n2`: K=37, N=200, full mesh, 5 seeds per cell, 1,440 runs, a scripted split in which a subset froze less than the larger side, at arrival rates λ of .05 to 10 per tick. **It converges with no loss at subset shares up to 30%.** The subset side reaches 1.000 at shares of 5, 10 and 30%, at batch-time spreads of 5 and 20, apart from a 5% share at λ=10 and spread 5 (.923, one seed .667), and a 30% share at λ=.2 and spread 20 (.977). The larger side reaches .996 or better. **At 10% per-message loss, which is 19% per slot, a 30% subset stalls everyone, on both sides:** the subset side reaches .809, .598, .203, .601, .001 and .000 at λ of .05, .2, .5, 1, 2 and 10, and the larger side about the same. A 10% share lost one seed in 5 at λ=1, at .002. The mechanism isn't traced, and loss ran only at spread 5. Without the retained-overlay comparison above, the same cells stall, which is where a review's reports of deadlock on retired IDs, of rounds too slow to hold a root, and of a stall at load came from. With no loss, suppressing FINAL-out or reactivating retired IDs changes nothing, apart from curing that one 5% cell at λ=10, from .923 to 1.000, so a review's retired-ID mechanism may survive rarely there, and that stays open. **Neither is a rule on this evidence,** and FINAL-out works in catch-up as it does elsewhere. Convergence relies on peers sharing batch boundaries, which a full mesh may flatter. Off-chain is nonzero in every run in this set, because these splits begin apart, so that figure doesn't speak to this result.

**Which minorities this covers.**

| Node's state | Result |
|---|---|
| **Behind, its prefix still retained by peers.** This is the minority of the 75-80% cells in §13, whose side lost and which hasn't frozen it | Needs no catch-up. Historical service lists the winner, the node fetches and holds it, its own side draws NO, and it flips (§8.2) and freezes the winner. It is the base flow of §1.5 items 11 and 12: under v4.5, nothing brought this side back |
| **Froze a subset.** Peers have `ABC`, it has `AB` | Fetches `C`, appends it, and reaches their root, or a retained overlay root of theirs, in a quiet network by hand trace. Under traffic, see the model result above |
| **Each has an extra.** It has `ABX`, peers `ABY`, compatible | Appends `Y`. Peers learn `X` from its `wanted` list and may select it. If they never do, it stays a superset and freezes nothing more until the tip, unless at least `a` peers share its root |
| **Denied a body.** It has `a`, and holders' roots contain the winner | Freezes nothing more, on any traffic, while their roots differ from its own, whether or not peers froze yet. A MATCH needs the whole root, so it matches only other denied nodes. **If `H` was the limit and the refusal set a denial bit,** then when a slot frees it refetches the winner and rejoins through the first row. A held winner lifts the denial bit and restarts a running clock, once per outpoint per tip (§8.5). **If it was refused with two tracked spenders (§8.5's case A), it has no denial bit, so no lift or restart follows, and past the bound it doesn't rejoin that way:** only FINAL-in brings it back, which stops working above about 16% denied. Reaching this needs a filled `H` and an attacker's second body at the target, and it costs liveness at the target until the tip, not safety. After a second denial on that outpoint, a clock past the bound brings the bound bit at the next round end, and then only FINAL-in brings it back. **If the outpoint's count was the limit,** a freed slot doesn't help, since the count never frees within a tip, and it stays apart until the tip, unless the evidence gate of §7.7 is on. **If the refusal was `hold_budget`,** the case most of N1's refusals were, it has no mark and no denial bit, and with one tracked spender no clock, so the bound can't release it. [Provisional.] Hold backoff stops discovery fetches until `HoldSpaceAvailable` or the tip, and a per-donor count may not free within a tip (§1.5 item 11). So it stays apart with no route back in this contract until the tip, and this is open (§13). **For one pair,** if most nodes are denied, roots lack the pair everywhere and they freeze the rest (§13). **That doesn't follow with many pairs,** and this row's "at the target" describes one node only. [Provisional.] A root matches all or nothing, so nodes denied different subsets can each be apart from every other, with no majority root to rejoin. N1 of the daemon re-review ran a stop consistent with that shape, not traced, and it's open (§13) |
| **Contested by the bound, holding the winner, while peers froze it** | Peers' replies vote on its item. FINAL-in at gate `g` lifts the mark (§8.5) and it rejoins, parents first, so nested contested levels take `L` rounds each. Below `g` it freezes nothing more until the tip |
| **Retired a child peers froze.** It has `W={B}` with child `B0` retired, and peers froze `{B,B0}` as one batch | **Freezes nothing more until the tip, unless at least `a` peers share its root.** Peers don't retain its root `ρ(O ∪ {B})`, `W` isn't empty so no idle cut comes, no freeze means no rollover, and §7.1 row 1 ignores a disclosure of a retired ID. It needs this node's OUT run to qualify while peers' didn't, which should be rare without an attacker. A hand trace, not run on anything, and a review's model can't test it, having no retained roots. Fixing it would change §7.1's rule for retired IDs or the return step, which this version doesn't do (§13) |
| **Froze the loser.** It has `a`, peers `b` | **Stays split, and freezes nothing more on any traffic until the next tip, unless at least `a` peers share its root.** Appending can't resolve this. `b` draws `frozen_conflict`, and if it is fetched in catch-up the core emits `frozen_conflict_with_network`. Its cumulative root always contains `a` and theirs `b`, so no round matches. It stays in catch-up at the standing interval, relays and serves bodies, and may mine its overlay or ordinary selection, judged by ordinary validity |
| **Holds the other body of a bucket** | §8.5's adoption rule, and §6.12 if it lacks the body |

**Why a node that froze the loser waits for the tip.** A frozen batch is immutable, and a root covers the whole cumulative set, so nothing appended can make its root equal theirs. A remedy needs either a second lineage, where a node abandons its own batch, or an item path that freezes without a root match. The cheapest form a review named for the second is a match over the working epoch's batch only, for traffic that doesn't touch the pair, unexamined, and it changes §6. Either is a design change this version doesn't make, and each is a question for the owner. The tip resets it, and the cost until then is lost coordination, not an invalid block. That cost isn't only at that node: its peers draw `prefix_mismatch` from it, so at a 30% share of such nodes the rest see `y` of about 26, which by calculation needs 97 rounds on a stable root (§13). A large enough share stops the winners too. So remediation of a losing prefix is met at most for the subset and compatible rows above, within the model result above, and for a loser who hasn't frozen and can hold the winner. It isn't met for these rows.

**Costs and open points.** A retained-overlay MATCH votes NO on the poller's later items that the peer has in `W`, so such an item can return at rollover. A child fetched before its parent may end with a `local_rejected` mark in a host that treats it so, blocking long chains until the tip (suspected, not traced). A node seeing a false probe success leaves and re-enters after 2 rounds.

### §6.12 Collision repair

[D16] Hand reasoning, corrected by review. No simulation result supports it. A normal round spends one comparison here: no repair state, bytes or allocation exist until the trigger fires.

**Trigger.** At round end, all of: `same_ids_different_root` rose from at least `max(2, ceil(K/8))` distinct sampled peers in that round (5 at K=37); the round wasn't a root success; and the rate limits have room. `root_vote` is a free claim, and this threshold is below `beta_max`, so a hostile share can fire it at will. So a node runs at most `repair_concurrency` repairs, starting value 4, chooses the reporter by `bounded` among that round's reporters, runs at most one at a time per peer, and starts at most one per peer per `repair_peer_interval`, starting value 10 s. No global slot can be held by one peer. A majority side with a root success doesn't fire, so a minority of up to about 30% can stay apart until §8.5's adoption rule moves it.

**Exchange.**

1. **Ranges.** REPAIR_REQ carries a fresh nonce and up to 16 ID ranges, split by rank in the poller's own candidate IDs, and `scope` 1 for the cumulative state. It uses a dedicated repair slot, outside `K`, with a fresh `poll_id`, ending at `max_round_duration`. It supplies no vote.
2. **Reply.** Per range, the count of candidate IDs and the 128-bit XOR, for domain bytes `b∈{3,4}`, of `SipHash-2-4_nonce(b || LE64(short_id) || tx_hash)` over its candidate bodies. A fresh key means a crafted pair can't be prepared to cancel. A range with `lo=hi` also lists its `tx_hash` values, at most `repair_bucket_max=4`. A hash not mapping to that ID under the tip key is terminal and attributable.
3. **Narrow.** The poller subdivides ranges that differ, about `log_16 M` requests. A differing count ends the repair, because the premise has failed.
4. **Fetch.** An unknown hash becomes `FetchBody` with `expected_tx_hash`, keeping a **repair-bound record** for that (ID, hash), even though the ID is in `Ref`. At most 8 such records run at once per node. Failure marks on this path key by hash and don't touch the ID's rows in §7.1, so an invalid twin can't block the real body.
5. **Admit.** The host validates as usual. The body joins the live item as active, sharing its state, and §8.5 decides which body of the bucket contributes.

**Responder.** Structure, tip, state by prefix (or the cumulative state at `scope=1`), then a budget charge of `poll_base_units + |candidates| + range_count` to both buckets, with a per-connection interval of `catchup_serve_interval`, on its own timer, separate from `mode=2` polls. It keeps no state.

A collision inside a frozen batch appears as a prefix mismatch with equal cumulative IDs. Scope 1 finds it, a compatible body is appended, and a conflicting one is §6.11's last-but-one row. A frozen batch is never rewritten.

## §7 RECOVERY

### §7.1 Discovery

A committed positive decode, or a `missing` entry, of ID `x` in the current epoch's state applies the first matching row, testing in this order:

| # | Local state of `x` | Effect while `W` is nonempty | Effect while idle (`W` empty) [D9] [SIM] |
|---:|---|---|---|
| 1 | In `Ref`, retired, or an ID in `O_{k-1}` | None, except that if `x` has a live record, a discloser under quota is registered as a donor, uncharged | Same |
| 2 | Open bodies exist under `x` | **Already-admitted recovery.** All open bodies under `x` become active with a fresh item, stored preference OUT. No fetch and no second admission. `W` and the root do not change, since a contested body stays effectively OUT (§8.5) [D1] | Contested open bodies under `x` become active the same way, and this alone makes no cut due. Other open bodies stay in `U`, and an idle cut becomes due |
| 3 | The disclosing donor is over a quota (§12) | Refused and counted | Refused and counted |
| 4 | Rejected, locally rejected or in hold backoff (§7.3) | No fetch; no state change | No fetch; no state change |
| 5 | Dormant record | Register the donor, uncharged. Retarget the record to the current epoch with a fresh item. It rejoins `P`, and rejoins `Ref` unless it carries a probation mark (§5.1). No new fetch starts. While suspended (§12), only an `awaiting_admission` record retargets, and any other stays dormant | Register the donor, uncharged. It stays dormant. An idle cut becomes due |
| 6 | Suspended (§12) | No new unadmitted claim or fetch | No new unadmitted claim or fetch |
| 7 | In probation | Register the donor and possibly fetch from it. `x` does not enter `Ref` | Same |
| 8 | Otherwise | Create a record targeting the current epoch, with stored preference OUT, and emit `FetchBody`. `x` enters `P` and `Ref` | Create a dormant record with no item state and emit `FetchBody`. `x` stays out of `P` and `Ref`. An idle cut becomes due |

A contested body takes row 2 in both columns because a cut never selects it (§5.4), and this is how it gains the item evidence that can lift its mark. Peers holding it disclose it. An item in `A` with `W` empty loses its state at the next performed cut, as any active body does (§5.4), and can return on the next disclosure. So while `W` is empty, a peer disclosing any other open or dormant body can force an empty cut per round, which discards that state and blocks exit 1 of §8.5 at no cost, by reasoning. It ends when other traffic makes `W` nonempty, since then no cut runs, so this delays a lift only at an otherwise idle node.

**One frame reads "idle" once.** [Provisional, for the owner to see.] A **frame** is one peel's committed positives, or one REPLY_DIFF's `missing`. Its IDs are tested in ascending ID order, and all take the column for `W` as it stood when the frame began. §8.5 and §8.6 then apply once, at the frame's end, to its net effect. An idle frame stays idle, since the idle column activates only contested bodies, which stay effectively OUT. So this differs from one ID at a time only when earlier IDs would empty `W`.

- **Later IDs.** They take the nonempty column: an open body activates stored OUT, and a row 8 ID gets a targeted record. One at a time, which of them stayed open or dormant depended on the frame's order, which is arbitrary. `W` is then empty, so a cut is due (§5.4), and the return step sends them to `U` and makes their records dormant, where a cut selects them IN. With `auto_cut` off they stay active stored OUT until a requested cut.
- **Ascending order.** Rows 3 and 6 read quotas and suspension, which fill as the frame goes, so without an order the result at a quota would depend on the frame.
- **A change undone within the frame isn't a change.** The comparison is of `ρ` at the frame's two ends, so it covers `W` and its body commitment, and a frame that swaps a bucket twin's contributing body has changed something and clears. A root run or an IN run that one ID at a time would clear and then find `W` and its commitment restored now stands, so a run can survive that this text used to clear. No round can capture inside a frame, so the evidence is still for the same final root, and a peer can't reset a run with a change it undoes in one frame.
- **Why.** One recompute walks every body, so one per ID makes a frame cost O(IDs x bodies). On a driver with no host, the node's Q32 at `712c768921` gives 46.6 s falling to 0.034 s for 5,000 pairs, and it differed from one ID at a time in 4 of 3,000 seeds built to stress this. An exact match would need updating `W` by affected edges.
- **Two frames in one `apply`.** A reply's frame and then a rescue's (§6.7) are separate frames. The second reads `W` as the first left it, and each applies §§8.5 and 8.6 for itself, so a run the first clears stays cleared even if the second restores `W`. Their order is fixed, so this adds no order dependence.
- **What isn't a frame.** `TxAdmitted`, `MempoolResync` and §6.12 repair still recompute per event, so this doesn't close that cost.
- **Open: the price of many small frames.** An attacker can split disclosures into small frames, so the worst case is O(frames × bodies), limited only by the poll budget, whose units are unmeasured and which doesn't charge a recompute. Q32's timings are the honest case. By reading the node at `712c768921`, an open body's activation recomputes only if it conflicts, or its item is IN or already has active bodies, so about `H` recomputes per cut, or 2.7 s of owner time at 1024 and 2.6 ms each, split into steps. That's a figure by hand, not run, and it doesn't cover the idle column's walk of the conflict sets. This rule has no direct test yet.

Precedence matters here. A rejected ID with an open body takes row 2, since a rejection suppresses fetching only (§5.2). A suspended node, or an over-quota donor, can still reclassify an open body under row 2, because that creates no unadmitted claim. A rejected ID that also carries a probation mark takes row 4 and does not fetch.

Row 1's donor registration is what makes alternates exist in ordinary flow: a Pending `x` is in `Ref` unless it carries a probation mark, so a peer holding it can only name it in `missing`. It does not count against the first donor's claim limit.

Recovery requires a matching ID and hash, plus validation by the host [D2]. A decode alone only starts a fetch. While `W` is nonempty, votes then decide membership: `x` enters `W` only when a strict majority of K moves its preference IN (§8.2), or it becomes its conflict set's preferred member (§8.5) [D1]. A cut's selected items start IN because the node chose them; a recovered item starts OUT because one peer disclosed it. Therefore one peer cannot reset the root run by disclosing valid transactions one at a time.

The OUT start applies only while `W` is nonempty, which is the only time there is a root run to protect. While idle, as the frame began (below), a disclosure never classifies anything OUT. The body stays in or reaches `U`, and the idle cut selects it IN at every node that holds it. A peer can therefore cause an early idle cut, at a cost of batch size only, since there is no run to lose (§5.4) [D9] [SIM].

### §7.2 Records

Each ID has at most one record and at most one in-flight or awaiting operation. A record holds its state (`in_flight`, `awaiting_admission`, `final_in_waiting`), token, optional expected hash, up to 8 usable donors in discovery order and then PeerId order, its `recovery_epoch`, and item state when it has a target. A record created while idle, or returned by an idle cut, has `recovery_epoch` 0 and no item state. The union of records is bounded by `P=2M+32`. A new claim at the limit is refused and counted, with no eviction and no penalty. Each record is charged to its first donor against the per-donor claim limit (§12).

A record with `recovery_epoch` equal to the current epoch is in `P`, and its item collects votes as a capture member. It is also in `Ref` unless it carries a probation mark (§5.1). That mark affects votes on that item only, never cells or roots. A **dormant** record, whose `recovery_epoch` is not the current epoch, is in neither. Pending never contributes to cells, `set_size`, exclusions, proof or root. Inbound decoding never uses it.

Tokens increase monotonically across all tips and connections and are never reused. Exhaustion is a nonfatal local error.

### §7.3 Body outcomes

A stale, unknown or completed token is ignored before any payload field is read. On a live token, both enum domains are validated before status-specific fields are read. A hash is required on the `admitted`, `held`, `invalid`/matched and `refused` rows. `not_found` with any binding is legal, with or without a hash, and is handled as `not_found` with its other fields ignored. A missing or wrong required hash, or any other illegal combination, is a `host_contract_error` with no mutation and no peer penalty.

| Outcome | Effect |
|---|---|
| `admitted` or `held`/matched, with hash | Same effect for both, since the core can't tell residency. Record becomes `awaiting_admission`, keeping token, hash and reservation until the matching `TxAdmitted`, a resync that shows the body absent (§11.2), `awaiting_admission_limit` (§7.5), or tip reset |
| `not_found`, or `invalid`/unbound | Donor failure, reported as `body_not_found` or `wrong_body_binding`, with fault marks charged to that donor (§12). Mark that (peer, ID) unavailable. `x` leaves `Ref` and enters probation. Retry a known usable alternate immediately. With no alternate, a FINAL-in record enters `final_in_waiting` (§7.5), and any other record ends. A later claim may fetch but cannot restore `Ref` membership before actual admission |
| `invalid`/matched, with hash | `x` is rejected for this tip: the record ends, and later claims cannot fetch. Report `invalid_body`, with a fault mark charged to that donor. If the item was FINAL-in, also emit `final_in_consensus_invalid` |
| `refused`/matched, with hash, reason `hold_limit`, with `conflict_outpoints` | Nonpunitive, and charges no donor. The refused ID enters **hold backoff**, which stops discovery fetches until `HoldSpaceAvailable` or tip reset. It isn't a mark in the sense of §12's quota. Each listed outpoint with fewer than two tracked spenders at the core is marked until the tip with its denial bit set (§8.5), unless a live FINAL-in body spends it. **A listed outpoint with two or more tracked spenders isn't marked:** the node is voting on a real conflict set, and the bound covers that set. A FINAL-in record enters `final_in_waiting` (§7.5), whose retries backoff doesn't stop, and any other record ends |
| `refused`/matched, with hash, reason `hold_budget` | Nonpunitive, and charges no donor. The refused ID enters hold backoff, as above. **No mark is set,** so the pair stays in ordinary voting at this node, unresolved until a refetch succeeds. [Provisional.] With one tracked spender there's no conflict set and no clock, so §8.5's bound doesn't apply, and the node's root lacks a body holders have. A FINAL-in record enters `final_in_waiting`, and any other record ends |
| `refused`/matched, with hash, reason `frozen_conflict` | Nonpunitive. The record ends and `x` is marked locally rejected with **no charge to any donor**, since peers that haven't frozen yet disclose it in good faith. If the item was FINAL-in, also emit `final_in_frozen_conflict`. If the node is in catch-up, also emit `frozen_conflict_with_network` |
| `refused`/matched, with hash, any other `RefusalReason` | Nonpunitive. A FINAL-in record enters `final_in_waiting` (§7.5). Any other record ends and `x` is marked locally rejected, with a refusal mark charged to that donor, and claims cannot fetch until tip reset or independent admission |

**`conflict_outpoints`** is required on `hold_limit` and illegal on every other reason and status. It lists outpoints as §1.5 item 11 says, ascending, unique, nonempty and at most `max_inputs_per_body`. The core doesn't need to track any of those bodies yet: a host's journal can deliver the admission after the outcome, or a mempool member can be untracked by capacity or parent closure (§1.5). The core applies the two-spender test, so the field's checks don't change. Tracked spenders there are every body the core has indexed on the outpoint, whatever its class, though §8.5's sets leave frozen bodies out. A mark is keyed on the outpoint and applies when such a body arrives (§8.5). If the host's second spender hasn't reached the core yet, the bit is set and that body's `TxAdmitted` lifts it. A mark applies to one tracked body alone, with no conflict set, since the other side is gone. Anything else is a `host_contract_error`, as above.

**A denied node's recovery.** `HoldSpaceAvailable` clears every backoff at this node. It carries no tip context, so one sent before a tip change can clear the new tip's backoff, which is harmless: at most one refetch per ID. A later disclosure of the ID then fetches as usual (§7.1). If the body is held, its `TxAdmitted` gives the outpoint two tracked spenders and lifts the denial bit (§8.5). If it is refused again, the mark stands. This path doesn't run while a slot doesn't free, or at all when the refusal was the outpoint's count, which doesn't free within a tip. A denied node can't vote on a body it can't hold, and §13 states the limit. §7.7 is an optional path, off by default.

A refusal never establishes invalidity. Probation, rejected, locally rejected and unavailable marks last until tip reset. They survive rollover. Hold backoff is stored within the locally rejected limit of §12, and clears as stated. Reaching the global ceiling on their storage (§12) suspends new unadmitted claims and fetches until tip reset, and preserves existing awaiting obligations. Ordinary host admissions continue.

### §7.4 Admission association and ordering

On `TxAdmitted` for a body under ID `x`:

1. **Live current target, `W` nonempty.** If a record for `x` targets the current epoch, and the body matches its expected hash when one is set, then the body becomes active, its item state transfers unchanged, and the record is consumed exactly once. This holds whichever path delivered the body. A body with a direct conflict against `O_{k-1}` instead enters `U`, and the record is consumed; if its item was FINAL-in, emit `final_in_frozen_conflict`.
2. **Otherwise** the body enters `U`. A dormant record for `x` matching its hash, when set, is consumed. A record targeting the current epoch while `W` is empty is consumed the same way, and its item state is discarded [D9] [SIM]. A record bound to a different hash remains in place.

An admission refused for capacity (§1.5, item 4) ends any record matching it, along with that record's item, because the body will not be tracked.

The host may report `admitted` before or after the matching `TxAdmitted`. Either order gives the same state:

- **Result first:** the record waits in `awaiting_admission`.
- **Callback first:** the callback consumes the record, and the later result finds a completed token and is ignored.

An outcome after a cancel, disconnect or reorg finds a dead token and is ignored. If that body was actually admitted, its journal entry reaches the core as an ordinary admission. An old callback can therefore never promote a removed and re-admitted body, since association follows the live record and the exact current incarnation.

`PeerDisconnected` cancels that peer's in-flight tokens and immediately retries a known usable alternate. With no alternate, the record is handled like `not_found` with no alternate, except that no unavailable mark, probation mark or donor charge is made: a FINAL-in record enters `final_in_waiting`, and any other record ends. A disconnect does not cancel an awaiting record: the host still owes that admission's notification.

### §7.5 FINAL-in waiting and freeze veto

These rules are always in force. No configuration flag gates them.

A live FINAL-in Pending item vetoes freeze until actual admission (§7.4), a consensus-invalid disposition (§7.3), an idle cut (§5.4), a resync showing its body absent (§11.2), a tip reset, or abandonment. Other Pending items never veto.

A record enters `final_in_waiting` when a FINAL-in item loses its fetch: `not_found` or `invalid`/unbound with no alternate, a disconnect with no alternate, or any refusal. A waiting record keeps its reservation and its veto, and has no operation in flight. At each round end, if a usable donor is known and fewer than `max_final_in_retries` retries have been made, the core emits `FetchBody` again, with the expected hash when known, and the record returns to `in_flight`. A later claim can supply that donor. After the last retry fails, or when `final_in_wait_limit` has passed since the record first entered this state, the record and its item end and the core emits `final_in_wait_abandoned`.

An `awaiting_admission` record ends with its item when `awaiting_admission_limit` has passed since it entered that state, because a `TxAdmitted` lost to overflow before a resync may never come. If its item was FINAL-in, the core emits `final_in_wait_abandoned`; otherwise it counts `awaiting_admission_expired`. A body admitted later enters `U` as an ordinary admission, and a later outcome finds an unknown token.

The timers for both limits are scheduled even when `D<7`. The veto therefore always has an exit other than the tip.

### §7.6 Voting override

[D6] A node can now track both sides of a double spend, through the holding set (§1.5 item 11), and votes pick the side it keeps in `W` (§8.5). The following are provisional defaults for the owner to confirm or reverse.

- **A flip may override first-seen.** Anyone relying on first-seen for zero-confirmation should be told that it no longer predicts a node's side before FINAL-in or a freeze.
- **A losing node takes the winner, and the mempool follows after a freeze** (§1.5 items 11 and 12). This reverses the earlier default that a frozen winner doesn't replace the loser, which was the coordinator's recommendation. The losing node doesn't wait on the mempool: it holds the winner, its `W` follows its preference, and it keeps freezing other traffic.
- **A real conflict frozen on both sides stays split until the next tip** (§6.11).
- **An unresolved pair may leave after bounded time and wait for a block** (§8.5).

**What votes can and can't do to a host.** No vote can make a host accept a body it hasn't validated: the host validates a body before holding it, and revalidates before moving it to the mempool, and it owns admission. A freeze, which comes from votes, can make a host drop a conflicting mempool entry under §1.5 item 12. This replaces the earlier sentence that no vote can cause a host to admit anything. Voting override of any other host refusal isn't part of this version. `src/snowstorm/docs/V3-OVERRIDE-DESIGN-NOTE.md` is superseded and nothing depends on it.

### §7.7 Evidence gate (optional, off by default)

**Owner decision.** `Config.evidence_gate`, default false. **It stays off because nobody has shown it's safe.** With it off, nothing in this section happens: no state or behaviour, `FetchBody.displace` is always false, `gate_fetches` stays 0, and every other section reads as written. A node may build it, and a test of it runs only with the flag on. Nothing else may depend on it.

With it on, for a `hold_limit` outcome only:

1. **The record stays.** A record that would end stays in `P` as Pending, with its item, its expected hash and no operation in flight, in a state `gate_waiting`. It keeps the outcome's outpoints, and collects votes as any Pending item does (§7.2). It contributes nothing to `W`, roots or cells beyond a Pending item's, and it vetoes no freeze unless it is FINAL-in. Hold backoff still stops other fetches. It's limited by `P`, and dormancy works as for any record (§7.2). Item state discarded at rollover restarts its count.
2. **The count.** The core counts consecutive rounds with `y >= a` for that item. Two bodies can't both pass in one round, since `a>K/2`.
3. **The fetch.** At 3 such rounds, if no gate fetch has run for any outpoint the outcome listed, the core sets each listed outpoint's **gate bit** and emits `FetchBody` with `displace` true, to a usable donor. It's one per outpoint per tip, whatever the fetch's result. The record returns to `in_flight`.
4. **The host.** On a `displace` token, a valid matched body may exceed the one-shot count by one and displaces a held body that isn't frozen: first one spending a listed outpoint, then the lowest fee rate. A mempool body can't be displaced. If nothing can be displaced it reports `hold_limit`. `displace` changes nothing else: entry validation stands, and a `held` result then follows §7.3, whose `TxAdmitted` lifts a denial bit.
5. **Afterwards.** A later refusal of the same ID ends the record as §7.3 says. The displaced body's own record, if any, takes the ordinary path.

The values `a`, 3 rounds and one per outpoint per tip are this specification's, and no model has run them together. `v6n1`'s gate fires on a majority IN preference, swaps with no fetch and has no limit per outpoint; a review's patch ran `y>=a` for 3 rounds with no displacement. No run covers a donor that fails the fetch, and a hostile one uses up the gate as written. So the figures below show that votes can find the winner, not that this mechanism works. A FINAL-in gate at `g` is the other form tested, and it reaches about 16% of nodes at most.

**Evidence** [SIM], model only, `v6n1`'s different rule, K=37, N=200, rate 10, 10 seeds per cell, 50% start, with bodies delivered first to chosen nodes on the losing side. With no attacker votes, at 5 to 50% denied: .976 or better with no stalled seed, against .630 with 4 of 10 seeds stalled at 25% without it. Bar `g` matches that only up to 16%, and at 25% is .626 with 4 stalled. Under 20% echo DIFF: .999, .901 with 1 stalled seed, and .980 at 10, 20 and 30% denied. Under 20% YES on all: .889, .906 and .906 at 10, 20 and 30% denied, 1 seed of 10 stalled in each. Off-chain runs remain: 8 of 80 with no attacker votes, 9 of 30 under echo DIFF and 18 of 30 under YES on all. There's no no-gate baseline for attacker cells, so none of these can be charged to the gate.

**Not shown.** An attacker getting a losing body displaced in at a majority, which wasn't tested, and a bar of `a` is easier to reach with votes than `g`. Two-sided freezes: 0, but only 90 runs per gate with attacker votes. Displacement breaks the one-shot count, raising the most bodies per outpoint from 3 to 4 per node with different bodies possible across nodes, and that cost is unmodelled. The host path, the state and `displace` have run on no node.

**To fix before it's turned on,** from the review of v5.3. None is a change to this text.

- **G1, a hostile donor uses up the gate.** "Whatever the fetch's result" means a `not_found` from the attacker's own connection spends it, and the attacker is usually the first donor. §7.3's retry to an alternate is an ordinary fetch with no `displace`, so it draws `hold_limit` and ends. The route this section exists for is defeated for one more message. The review's fix is to set the gate bit when a matched body is held, and let `displace` follow alternates.
- **G2, the evidence tested a different rule,** as stated above: `v6n1`'s gate can also evict a `W` member, and the review's patch had no donor failure.
- **G3, it blocks §7.3's recovery.** A `gate_waiting` ID has a live record and is in `Ref`, so §7.1 row 1 applies, and after `HoldSpaceAvailable` a later disclosure no longer refetches. A node denied by a full `H` then recovers only through the gate.
- **G4, unspecified.** No usable donor at the third round, the gate bit when the record table is full, a K change during the count, `gate_waiting` in §7.2's list of states, and the state a dormant record returns to.
- **G5, FINAL-in.** "A held body that isn't frozen" allows displacing a FINAL-in body, which the model excludes.

## §8 EVIDENCE

### §8.1 Sample

`D` is the number of connected, compatible, pollable peers, at most 1024.

**The floor: K is at least 7.** [D7] [Owner decision.] **A node with `D<7` takes no part in its own rounds.** It opens none, and it keeps answering polls and relaying normally, since it's someone else's peer and its peers would otherwise lose a voter. K is set or lowered only at a round start, and a round opens only with `D>=7`, so K is never below 7. Its working epoch, K, runs, counters, marks and clocks are unchanged. Admission, relay, an idle cut that's due and the two wait limits of §7.5 go on. It freezes nothing, and relies on ordinary block relay.

- **A round already open finishes,** with lost slots abstaining. Its round end is an ordinary one: votes count, a clock advances, a mark can set, and if its root run qualifies, it freezes. Votes short of `a` are ignored.
- **Marks and clocks across a drop.** They stay. A clock counts round ends, so it doesn't advance while rounds are off, and the bound can't fire then except at that last round's end. `contested_min_time` does pass while rounds are off, and that fires nothing by itself. So going off can't put a pair out. At the tip they clear as usual.
- **Runs across a drop.** A drop clears nothing, and a gap costs a run nothing, since a run counts rounds. **Coming back can lower K:** if `D` returns below K, the next round lowers K and clears nonterminal runs as below, once per value of K per epoch. A flap across 7 with K at most `D` clears nothing.

**What the floor costs.** A full mesh of 8 has `D=7` everywhere, so **one crash turns rounds off at all seven others.** Blocks go on, so this isn't a stall, but double spends wait for a block. **An upgrade rollout has the same cliff,** since `D` counts only compatible, pollable peers, so many nodes sit below 7 during one. At 7 nodes or fewer there's no Snowstorm at all. Hosts should target at least 8 pollable outbound peers, and test networks need at least 8 nodes. Going off takes the loss of `D-6` peers. An attacker can't evict outbound peers, and Sybils raise `D`, so this means holding slots or attacking the network. With slots already held at low `D`, leaving is a little cheaper than staying silent: 2 peers against 3 at D=8, and 3 and 4 against 3 at D=9 and 10, where silence churns instead of stopping. A review's node runs: a flap across 7 affected only the flapping node, with no contested pair and no two-sided freeze.

**K is latched, and follows `D` down.** [D13] At the first round after a tip reset, a rollover or a performed idle cut, the node sets `K=min(D,sample_size)`, with default `sample_size=37` [D7]. No run exists at those points, so setting K clears nothing, and K is raised only there. At every other round start, `K=min(K,D)`. So a round always samples `n=K` peers, with no unsampled places. A lowering clears nonterminal runs and keeps the majority counters (§8.3). It happens only when `D` falls below K, and K doesn't rise within an epoch, so a peer flapping cannot clear a run again at the same value. **Churn with `D` at or above K clears nothing,** which is what D13 is for. At `D` below K, each lost connection can clear runs once per epoch per value of K. That costs the attacker a reconnect per epoch, not a connection, since it can return before K rises again. The delay is bounded: an attacker holding `c` silent slots, dropping one each time a run is one round short, by calculation from the tables, costs 9 rounds against 3 at `c`=3, 26 against 7 at `c`=7, and 101 against 36 at `c`=10. At `D>=K+c` it clears nothing. This replaces v5's rule, lowering at `D<t_in(K)`, under which one silent peer at D=24 with K=37 took every item OUT: a review toy froze 0.00 there and 1.00 at K=D. The model used a fixed K, so this isn't simulated. A population change during a round does not abandon it, and affects only the next round. Slots that disconnect during a round abstain.

**Drawing.** At round start, take the canonical peer list ascending by PeerId and draw `n` distinct peers by partial Fisher–Yates: for `i` in `0..n-1`, swap position `i` with `i+bounded(D-i)`. Then draw each slot's nonce in selection order, and send in that order. Each round samples afresh.

**K near the floor.** **A silent peer doesn't move an item out at any K, and neither does a lagging peer answering NO,** since `t_in<=K-1` (§8.2). The root can also succeed without that peer, since `a<=K-1`, but slowly. Rounds to the first qualifying root, from the built-in table:

| K | 7 | 8 | 9 | 10 | 11 | 16 | 37 |
|---:|---:|---:|---:|---:|---:|---:|---:|
| Every round at `y=K` | 7 | 6 | 5 | 5 | 4 | 3 | 3 |
| Every round at `y=K-1` | 51 | 25 | 20 | 14 | 11 | 5 | 3 |
| Every round at `y=K-2` | 111 | 42 | 316 | 55 | 29 | 10 | 3 |

**Silent peers.** At K=7 and 8, two silent peers leave `y=a=t_in`, so items stay IN, and a root qualifies in 111 and 42 rounds. Three are ignored, since `y+n<a`, with no freeze and no churn. **From K=9 up, exactly `K-a` silent peers shed every item, with no freeze and cuts with no limit until the tip or other traffic** (§8.2, and §5.4's pacing), and more than that are ignored. That's 3 at K=9 and 10: 7007 and 8008 cuts per seed in 4 simulated seconds on a scratch node. So the table isn't monotonic: K=8 handles three silent peers better than K=9, and K=9 is also the slowest with two.

**Hostile peers.** K=7 tolerates none. K of 8 or more is the floor for tolerating one as §13 prices it, **for freezing, not for landing a double spend:** in a review's model at K=8, one echoing peer put a pair out in all 20 seeds. A double spend has its own limits (§8.5).

### §8.2 Majority preference

[SIM] Each nonfinal item has a stored preference and two counters. At round end, with `y` YES votes and `n` NO votes against K, the update is a pure function of the stored preference, the counters, `y`, `n`, K, `a` and whether the item's body is in a conflict set. All the thresholds are derived from K.

**Outside a conflict set: reversed hysteresis.**

- If `y+n < a`, ignore the round.
- Otherwise, count IN if `y >= t_in` for a stored-IN item, or if `y >= t_out` for a stored-OUT item. Otherwise count OUT.
- Then cap the difference between the counters at 2, by raising the smaller one.

**In a conflict set.** If `y > K/2`, count IN. Otherwise, if `n > K/2`, count OUT. **Otherwise, if `y+n` reaches the plurality floor:** count IN if `y > n`, and OUT if `n > y`. Then cap the difference at 8, the same way.

**The plurality floor** is `conflict_plurality_floor` in `Config`. Zero, the default, selects `K-floor(K/5)`, 30 at K=37, read at each round end for that round's K. A nonzero value is used as it is, raised to `a` if it's lower, and a value above K turns the fallback off. **This default is provisional, pending the owner's decision on whether selective reply delay is in scope,** for the reasons below.

**Why the fallback exists.** With `p` and `q` answering nodes on two sides, a node on one side sees `p-1` and `q`, and a node on the other `p` and `q-1`. So without the fallback **no counter moves anywhere when `p,q <= floor(K/2)`, at any D:** at K=37 that's any network of 36 or fewer answering, such as 18:15 with 5 silent at D=37, and no sample can change it. Nothing ended that but the bound, with the pair out. The fallback never acts at zero abstentions, and the default floor means it acts only with at most 20% of the sample abstaining, the same `y` the bound's `L` uses (§8.5). `y=n` stays: that's the label swap the coin handles.

**Why this needs no change to `a`, `g`, `T_r` or the digest.** Hand reasoning:

1. **A round where it acts gives no confidence.** It needs `y<=K/2` and `n<=K/2`, and `K/2<a` at every K in the table, so `y<a` and `n<a`. At K=37, both are at most 18, against `a=23` and `g=31`. So that round is no success for either side of the item, it ends any run the item has, and it can't be a root success, since a matching reply votes on the item.
2. **§8.3's bound doesn't read counters.** Scores and `T_r` read only `y` and `n` in a run, whatever moved the voters. So `a`, `g`, `T_r`, `t_in`, `t_out`, the cap and the digest stand, on the same argument as the rest of this section.

**The fallback does make a two-sided freeze cheaper. v5.6 claimed otherwise, and that claim is withdrawn.** It reasoned that two-sided FINAL-in is a count of voters at those times, and that a hostile share gets nothing it lacked because holding camps below `a` gives no run. Each is true of one moment, but the attack uses two moments, and the fallback lets an attacker choose which way a node leaves the zone, with a plurality alone. To flip a node, a majority needs 19 votes at K=37, and at floor `a` the fallback needs 12 to 11.

**The attack, in a review's lock-step model and in §13's simulator, with an omniscient attacker, not on a node.** The attacker delays chosen honest replies past each victim's deadline, about 40 to 50% of replies at all victims for 10 to 20 rounds, and knows each peer's preference. K=D=37, N=38, bound 30, 3 hostile and 35 honest, 26 on A and 9 on B:

1. **Rounds 1 to 18.** One A node gets all its replies plus hostile YES on A, so `y=28`, and it freezes A at round 18. At every other node, A replies are dropped, so `y+n` stays below the floor and nothing moves or gains a run.
2. **From round 19.** Hostile peers vote B and A replies are dropped until `y_A` is 10 or 11 and `y_B` 11 or 12, with `y+n>=23`. The fallback moves nodes to B. Then `y_B` runs 18, 22, 34, 36, with no more help needed.
3. **Rounds 25 and 26.** 34 nodes freeze B, ahead of the bound.

That is 1 node on A and 34 on B in 10 of 10 seeds, at floor `a`. The same attacker without the fallback gets 0 of 10, with the other 34 nodes contested.

**The simulator has now run this attacker and these floors** (`an_seq1.txt`, `an_seq2.txt`, `an_sq5.txt`, with 30 seeds per cell unless stated, full mesh). It isn't the same attacker as the review's, and **neither is known to be optimal, so a cell's true cost is at most the lower of the two.** Smallest hostile count giving a two-sided freeze in at least half the seeds, K=37, searching over the split, where `s` is silent peers:

| Cell | Source | No fallback, v5.5 | Floor `a`, v5.6 | Floor 30 |
|---|---|---:|---:|---:|
| N=38, delay, s=0 | Both | 10 | **3** | 7 |
| N=38, delay, s=2, 4, 6 | Simulator, 10 seeds | 12, 14, 16 | 5, 7, 9 | 9, 11, 13 |
| N=38, delay, s=2, 4, 6 | Model | 12, 14, 16 | 5, 7, 11 | 9, 11, 14 |
| N=60, delay, s=0 | Simulator | 8 | **0** | 7 |
| N=60, delay, s=0 | Model, one-round start | 8 to 10 | | **4** |
| N=100, delay, s=0 | Simulator | 10 | **0** | 12 |
| N=100, delay, s=0 | Model, one-round start | 10 | | **5 or lower** |
| N=200, delay, s=0 | Simulator | 15 | **0** | 20 |
| N=60, delay, s=6 | Simulator, 10 seeds | 14 | 4 | 12 |
| N=100, delay, s=10 | Simulator, 10 seeds | 21 | 6 | 21 |
| N=38, no delay, s=0, 2, 4, 6, 8 | Model | 11, 12, 14, 16, 27 | 12, 13, 13, 14, 27 | 11, 12, 13, 14, 27 |
| N=60, no delay, s=0, 6, 12 | Model | 18, 22, 26 | 20, 22, 24 | 18, 22, 24 |
| N=100, no delay, s=0, 10, 20 | Model | 33, 36, 39 | 36, 39, 39 | 33, 39, 39 |

**Rows v5.7 had that this table doesn't.** The simulator reached no half-seed result at N=60 with s=12 or N=100 with s=20 on any floor, up to the hostile counts it searched. N=45, v5.7's other row (model: 9 and 18, **1** and 13, 6 and 15, at s=0 and 8), hasn't run this attacker on the simulator, and that model had the head start described next.

**v5.7's K<D figures for no fallback, 12 at N=60 and 18 at N=100, were too high.** That model gave its nodes a head start of margin 2, which nothing in the protocol gives them. The simulator gives one counted round and aims at the lower-key member, and with a start that flips in one round the model agrees with it on no fallback. The no-delay rows above still have that head start, so at K<D their no-fallback column may be high too.

**Floor 30 at K<D is unresolved.** At N=60 and N=100 the two sources differ by a factor of two, on fresh seeds in both: the model gets 27 of 30 at N=100 with 5 hostile, and the simulator 0 of 30 at 6. How many A replies the attacker keeps doesn't explain it, and neither does winner's curse or, by hand, the one-round start. So either the simulator's attacker leaves something unused, or the model is too kind to the attacker, and round timing is the leading untested difference. **Tracing one cell, N=100 with 5 hostile, should decide it, and that hasn't been done.** So the gap between floor 30 and no fallback at K<D runs from none to about half. Where the simulator has floor 30 above no fallback, at N=100 and N=200, that may only mean its attacker is weaker there.

**So against voters alone the fallback moves the cost by about 2 at most, either way, and only at 30% hostile or more,** in the model. **With selective delay floor `a` costs a lot: nothing at N of 60 or more, in both sources.** At K=D, no floor restores v5.5: at N=38 with no silent peer, floors 26, 28, 30 and 33 need 5, 6, 7 and 8, against 10. At K<D the same statement can't be made or refuted until the point above is settled. At N=38, FINAL-in on both sides under delay needs 6 hostile at floor `a`, 12 at floor 30 and 13 with no fallback. No attacker has run on a node.

**How much the attack depends on what the attacker can do,** in the simulator, by floor. It starts from the best attacker cell and changes one thing:

| Change | No fallback | Floor `a` | Floor 30 |
|---|---|---|---|
| **Sight of preferences,** 90% of peers | Half the seeds only at N=38, h=11 | Guessing unread peers: N=38 h=6, N=60 h=14, N=100 h=24, N=200 h=60. Leaving them alone: never half | **Never half** |
| Sight of 75% | Half only at N=38, h=11, guessing unread peers | Half only at N=200, h=60 | **Never half** |
| Sight of 50% or 25% | Never half | Never half | Never half |
| **Stale sight,** 10 ticks (2 s) | Rises to 10, 10, 16, 30 at N=38, 60, 100, 200 | Rises to 7, 4, 8, 10 | Rises to 9, 10, 16, 30 |
| **Control of links,** 25% | Half only at N=38, h=10 | Half only at N=38, h=11 | Half only at N=38, h=9 |
| **Arrival spread,** 1 tick (0.2 s) or more | Never half at any N | Never half | Never half |
| **Traffic,** rate 1 or more | Never half | Never half | Never half |
| Traffic at rate 0.1 | About as with none | About as with none | About as with none, up to 16 at N=100 |

Spread doesn't remove it: runs with any two-sided freeze at spread 5, no fallback, floor 30 and floor `a`, were 18, 27 and 47 at N=38, 14, 13 and 29 at N=60, and 4, 4 and 28 at N=100, of about 360, 270 and 240 runs per floor (30 seeds at each hostile count searched, derived from the base rows). **So under those conditions floor 30 tracks no fallback at N=60 and N=100, though at N=38 it's 27 against 18, and floor `a` doesn't track it anywhere.** Real timing should make this harder again, and a smarter attacker may do better. §13's simulator found two-sided freezes at 20% by another route. Nothing in this contract rules out selective delay, since it has no normative adversary model.

**With no attacker at all, floor `a` is also worse.** On clustered meshes with `inter` up to .5, 3,240 paired runs (`an_fc.txt`), two-sided freezes were 247 with no fallback, 255 at floor 30 (p=.057) and 279 at floor `a` (p<.0001, and p=.0001 against floor 30).

**Recorded: floor 30 is the provisional default, and it doesn't resist a fully omniscient delay attacker.** It's clearly better than floor `a`, and it closes the zone at or below 20% silent, which the owner's stall bar needs. If the owner rules selective delay in scope as a hard requirement, the only safe setting is a value above K, which turns the fallback off and brings the zone back.

**What a floor costs.** On a scratch node at `bed2f95f91`, default bound, 10 seeds, seeds where the pair ended contested at every node, floor `a` then floor `K-floor(K/5)`:

| Cell | Floor `a` | Default floor |
|---|---:|---:|
| K=37, 2 silent at 22:14, 5 silent at 21:12, 7 silent at 25:6 | 0 | 0 |
| K=16, 3 silent at 11:3 and 7:7. K=20, 4 silent at 12:5. K=12, 2 silent at 9:2 | 0 | 0 |
| **K=37, 8 silent at 22:8** | 0 | **4** |
| **K=37, 9 silent at 22:7 and 20:9** | 0 | **5 and 5** |
| K=37, 9 silent at 14:15 | 0 | 0 |
| K=37, 10 silent at 20:8 | 10 | 10 |

So at or below 20% silent, in these cells, the default behaves as v5.6 and **above 20% silent the dead zone returns,** as in v5.5. The simulator agrees on the size and differs on the starts: at N=38 with 9 silent, 4.1% stuck at floor 30 and at no fallback, on splits of 5 and 6 only, against none at floor `a`. At 5 silent it has floor 30 at none and no fallback at 1.0%, and at N=45 with 9 silent none and 0.2%. From 10 silent every floor is stuck, since the root's run there is longer than the bound. The node's 22:7 and 20:9 are splits the simulator didn't stick on, and that isn't traced. The pair then goes out at every node in those seeds, with no two-sided freeze, and other traffic goes on. That is a cost against the owner's bar that an honest network doesn't stall, taken for a higher cost of attack. It's the owner's call. A value above K gives v5.5's rule, and a value of `a` or lower gives v5.6's.

**With K<D and a partition.** A static partition isn't the danger: in that model, N=60 and 200, splits of .5 to .8 and echo of 0 to 30%, 96 rows had no two-sided freeze with or without the fallback. A rolling partition per victim is the delay attack above, and it works at K<D.

**Earlier evidence, none of it from §13's simulator, and all at floor `a`.** A review's lock-step model: no two-sided freeze in 85 attacker cells, 6 better with the fallback and none worse. **Those attackers held camps apart or voted one way throughout. None froze one node and then moved the rest, so these cells say nothing about the attack above.** Holding a pair open wasn't cheaper either: 168 echo cells, 15 better, none worse, none two-sided. K=37, half start: N=40 with 5 silent and N=50 with 15 silent never unified without the fallback, and did in 2 to 3 rounds with it. By reasoning, the second is above 20% silent, so the default floor gives that up. Scratch node at `bed2f95f91`, with this version's bound, counting seeds where the pair ended contested at every node, without the fallback and then with it: K=37, D=37, 2 silent, 22:14: 1 of 20, then 0. K=37, D=37, 5 silent, 21:12 and 22:11: 1 each of 20, then 0. K=16, 2 silent, 5:10 and 11:4: 6 and 2 of 20, then 0. K=16, 3 silent, 11:3: 5 of 20, then 0. K=8, 1 silent, 2:6 and 6:2: 6 and 7 of 40, then 0. K=10, 1 silent, 3:7 and 7:3: 3 and 4 of 40, then 0. K=12, 1 silent, 4:8: 2 of 40, then 0. K=7 and 9 with 1 silent have no zone, and didn't change. No two-sided freeze in any cell. Those starts reach the zone through fetch timing, which hasn't been traced. **It doesn't cure a hostile echo:** K=37 in the model with 20% echoing and 8 to 40 silent, the pair goes out in all 20 seeds with or without it.

**Tie coin at a full sample.** [D19] When a round sampled every pollable peer (`n=D`), sampling supplies no randomness. A node doesn't sample itself and doesn't count its own preference, and neither changes here. So at an exact half split each node sees the side it isn't on as larger, all move together, and the split survives with the labels swapped, forever, with support below `a` and no timer to end it. So in such a round the node draws one `bounded(2)` at step 2 of §8.7, whether or not an item uses it. If the draw is 0, this round's update is skipped for each item where `y<a` and `n<a`. Its counters and preference stay as they were. Runs aren't read here. This is deterministic given the node's seed. The safety argument, which is hand reasoning: a skipped update leaves the state an ignored round would leave, so it reaches no state that lost replies couldn't, and §8.3's bound never reads counters. With `n<D` no draw occurs, so the simulated cells at N=200 are unaffected. The coin covers conflict items, which is how an exact half split ends, if the bound doesn't end it first. The fallback leaves this as it was: at an exact half each node sees the other side as larger, so the coin's condition holds, and it's evaluated first.

Reversed hysteresis doesn't remove this lock and doesn't worsen it: in a lock-step model of this section alone, at K=D and even N from 8 to 38, an exact half split locks under the majority rule and under 24/19-style rules alike, and no other start does. With the coin, no start locked (30 seeds per start, N from 8 to 38), with at most 24 rounds to unanimity under the hysteresis rule. It also happens on a node, with identical link delays: at K=D=19 in T9, where a 10:10 split had counters at 1005 and 1004 after 2 simulated seconds. **This rule must pass at zero jitter:** adding jitter to a test only hides the lock. A scratch coin on the v4.3 node gave 0 stuck of 1000 at delta 100, where 8.6% stuck without it, though that patch applied to every round below `a`, not this exact rule. This rule hasn't run on a node or against the vote oracle.

**Both.** Preference follows the larger counter, and keeps its value on a tie. With the cap of 2, a stored-IN item with a full lead needs 3 failing rounds to go OUT. An item at equal counters moves on one.

| K | 7 | 8 | 16 | 32 | **37** | 64 | Rule |
|---:|---:|---:|---:|---:|---:|---:|---|
| `t_in`, stay IN | 5 | 6 | 12 | 21 | **24** | 40 | `a` at K=7 and 8, `a+1` from K=9 |
| `t_out`, move IN | 4 | 5 | 9 | 17 | **19** | 33 | `floor(K/2)+1` |
| FINAL-in gate (§8.3) | 6 | 7 | 14 | 27 | **31** | 54 | `max(a, ceil(5K/6))` |

**Only K=37 has been simulated. The rule for any other K, including the table's other columns and K up to 128, is unverified.** `t_in` is `a` at K=7 and 8, and `a+1` from K=9 up, where K=37 stays at 24. **It stops at K=9 by judgement:** `K-a` is 3 or more from there, about a third of the sample at K=9 to 11. At `a+1`, two silent peers would shed every item at K=7 and 8, the smallest valid K, where silence is most likely.

The bar to stay IN is above the bar to come in. A hostile share echoing each poller's own view then can't hold two camps apart, since a camp needs more support to stay than a majority needs to draw it over. At K=7 and 8 the gap is one vote. The smallest echo share that can hold two camps apart at K=D, by search for fixed points in a model, is 3 of 7 and 3 of 8, against 4 of each at `a+1`. Both are above §13's 20%, and K=7 claims no tolerance of a hostile peer (§8.1). `t_in>=t_out` holds at every K.

**Check near the floor, which measures freezing, not just preference.** A preference check isn't enough: v5.4's `t_in=2` at K=3 passed one, while stopping every freeze.

- **At K=7 and 8, two things hold.** An item that stays IN has `y>=a`, so a root success is possible, and silence alone can't move a preference, since `y+n>=a` with `y<a` needs `n>0`.
- **Models,** written from this text by a reviewer, lock-step, at K=D. An item at any start, with the coin, 100 seeds per start, K=7 to 9: none unresolved, at most 26 rounds to all frozen. With the coin off, the half split locks in all 100 seeds at K=7. Preferences alone, 1000 seeds per start, K=7 and 8: none locks, at most 12 and 14 rounds to unanimity. Two peers lagging for 10 rounds at K=7 and 8: all freeze, in 24 and 20 rounds with no idle cuts, against 18 and 17 rounds with 66 and 77 at `a+1`. Two silent at K=7 and 8: all freeze, in 111 and 42 rounds, against none with 6000 and 7000 idle cuts in 1000 rounds.
- **Scratch nodes,** with the rule patched. No fault, and one silent peer, K=7 to 9: all freeze with the body. Two silent at K=7 and 8: all freeze with the body, with 12 and 14 cuts per seed. Three silent at K=7 and 8: none freezes, with 5 and 6 cuts per seed. A gate at 7 with `D=6`: none freezes, with 7 cuts per seed in 4 simulated seconds, one per node.
- **A peer refusing a body, in a review's node runs.** At K=7 to 9, holders freeze with 1 or 2 refusers. It takes `K-t_in+1` refusers to shed it: 3 at K=7 and 9, with thousands of cuts per second at the harness's short round times, and other traffic freezes without it. At K=37 that's 14.
- The coin's condition doesn't read `t_in`, so its hand reasoning stands. Neither does §8.3's bound, so `a`, `g`, `T_r` and the digest don't change, and K=37 isn't affected. Nothing has run at K<D near the floor, which arises only when K is latched below a recovered `D`, or `sample_size` is set low.

**Silence.** Abstentions supply no vote and do not reduce K, and silence alone cannot produce a success. It can now move a preference in one narrow case: a round with at least `a` votes and fewer than `t_in` YES counts against a stored-IN item whatever the cause. With all answers YES at K=37, that needs exactly 14 silent peers, since 15 leaves the round ignored, and at any K from 9 up exactly `K-a`. That was the model's rule too. At K=7 and 8, `t_in=a`, so silence alone can't move a preference, and an item that stays IN can reach a root success.

**Differences from the model.** The model counted `y+n` per slot, as it has no partial decode, and the contract counts per item. It treated a body as a conflict item from the start, including a lone body, and here the conflict rule applies from when the node knows of the conflict, with a counter difference above the new cap clamped at the next update. The lone-body difference changes results (§13).

### §8.3 Confidence

Let `p0=(1+beta_max)/2`. `p0` is the null of the confidence bound. `beta_max=1/5` is a parameter of that bound and isn't a liveness claim (§13). The derived threshold is:

`a = success_threshold(K) = min{ y : Pr[Binomial(K,p0) >= y] < 1/2 }`, computed by exact rational comparison.

It gates FINAL-out, root success, the deadline order statistic, the doubling predicate and §8.2's vote floor. **FINAL-in has a higher gate,** `g(K)=max(a, ceil(5K/6))`, 31 at K=37 [SIM]. An item's IN side succeeds when `y >= g(K)`, its OUT side when `n >= a` and the root when its support reaches `a`, always against full K. Since `g(K)+a>K`, at most one side succeeds. A round with `y` from `a` to `g(K)-1` is a round without success for the item, so it clears the item's run. Consecutive successes on one side accumulate. A success on the other side starts a new run. A round without success clears the run. A change of K clears a nonterminal run, but never the majority counters.

**Score.** [D11] A success contributes the integer

`e'_K(y) = floor(2^s · -log2 Pr[Binomial(K,p0) >= y])`, with `s = 4`, computed exactly from the rational tail.

Since `Pr[Binomial(K,p0) >= y] < 1/2` for `y >= a`, every contribution is at least `2^s`. The score of a run of length `r` is the integer sum `S_r`. An item holds one integer score and one length, and so does the root run. Decisions use no float and no product of tails.

**Run thresholds.** Let `b=epsilon/2` for each item side and `b=epsilon` for the root. `T_r` is defined over the integer sum by this procedure, in integers, with `Q=2^120`:

1. For `y` in `a..K`, `v(y) = ceil(Q · 2 · Pr[Binomial(K,p0)=y])`. All other `y` are excluded by the gate.
2. `M_0(0)=Q`, and `M_r(t) = Σ_y ceil(M_{r-1}(t - e'_K(y)) · v(y) / Q)`.
3. `G_r(t) = Σ_{u>=t} M_r(u)` and `τ = floor(Q · 4b)`.
4. For `r>=3`, `T_r` is the least attainable score `t` with `G_r(t) <= τ`. If none exists, no score qualifies at that length. No run of length 1 or 2 qualifies, so one or two strong rounds cannot qualify.
5. `R` is the least `r>=3` with `G_r(r · e'_K(a)) <= τ`, meaning every all-success path of that length qualifies. `R` is inclusive: the table has entries for `r` in `3..R`. `R` is computed separately for root and item, and each scope stops at its own `R`.

A run of length `r` **qualifies** exactly when `T_r` exists and `S_r >= T_r`. Length and score stop changing at `R`, so a root run that a veto holds open saturates. An item reaches FINAL at its first qualifying length. `T_r` is not monotone against `e'_K(a)` (K=32: `T_4-T_3=63`, `e'(20)=17`), so below `R` a vetoed root run can qualify and later stop qualifying. That only delays a freeze, and FINAL latches on first qualification.

**Why the budget holds.** By induction on step 2, rounding up gives `M_r(t) >= Q · 2^r · Pr_{p0}[S_r=t, Y_i>=a ∀i]`. So qualifying at length `r` has probability at most `2^-r · τ/Q <= b · 2^-(r-2)` under independent `Binomial(K,p0)` support. Summed over `r>=3`, each run start spends at most `b`. The floor in `e'_K` costs no budget, because the tail is calculated for this integer statistic itself and not for a real-valued one it approximates. `e'_K` is nondecreasing in `y` and the gate is monotone, so the event is monotone in each `Y_i`. The bound therefore also holds when each round's support, given the past, is stochastically at most `Binomial(K,p0)`, which covers abstentions.

**What v5 leaves unchanged.** Scores and `T_r` never read §8.2's counters, so `t_in`, `t_out` and both caps don't enter this bound. The FINAL-in gate only removes qualifying paths: each is a path the table already allows, so the budget still holds, conservatively, on the IN side. The FINAL-out gate and the root gate stay at `a`. **Therefore `p0`, `a`, `e'_K`, `T_r`, `R`, the table bytes and the digest don't change, and no fixture is invalidated by the table.** At K=37 and constant `y`, FINAL-in now first qualifies at length 5 (`y=31`), 4 (`y=32`) or 3 (`y>=33`). The table was computed for gate `a`, and a table for gate `g(K)` would be different and hasn't been computed.

**Check values at `beta_max=1/5`, `epsilon=10^-9`.** The K=3 row checks bytes the digest covers. **K below 7 isn't a valid operating point (§8.1),** and rows below K=7 stay in the table only so its identity doesn't change, and go unread. These come from a scratch calculator, agreeing with an exact-rational version wherever that was run, and they are not a substitute for an independent oracle. The definition above is normative.

| K | a | `e'(a)` | `e'(K)` | `R` root | `R` item | `T_3` root, item | `T_4` root, item |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 3 | 3 | 35 | 35 | 24 | 24 | none | none |
| 8 | 6 | 26 | 94 | 42 | 44 | none (first `T_6`=564, 564) | none |
| 16 | 11 | 25 | 188 | 47 | 48 | 564, 564 | 570, 581 |
| 32 | 20 | 17 | 377 | 244 | 253 | 572, 585 | 635, 649 |
| 37 | 23 | 17 | 436 | 263 | 272 | 578, 595 | 643, 660 |
| 64 | 39 | 16 | 754 | 1423 | 1474 | 594, 611 | 660, 677 |
| 128 | 78 | 18 | 1509 | 193 | 200 | 605, 622 | 672, 690 |

**Table production.** The node consults a run table and never runs the dynamic program at construction or in operation. `run_qualifies` is a lookup that cannot allocate or fail. A table's canonical bytes are, little-endian: the 21 ASCII bytes of the tag `snowstorm-run-table-1` with no terminator; `s` as u32; `beta_max` and `epsilon` as u64 numerator and denominator in lowest terms; the first and last K as u32; then for each K ascending: `a` as u32, `e'_K(a..K)` as u32, then two lists, root first: `R` as u32, followed by `T_r` as u64 for `r` in `3..R` inclusive, with `2^64-1` meaning none. Its identity is the SHA-256 of those bytes.

The generator runs steps 1 to 5 over the score offset from `r·e'_K(a)`, with no floating point. The recursion fits 256-bit intermediates, while `v(y)` and `e'_K(y)` need arbitrary-precision integers, since for example `5^128` takes 298 bits and the exact floor compares a tail to the 16th power. A digest is recorded only after two independently written generators produce identical bytes, and a slow exact-rational oracle confirms them for small K, under the review rules of the freeze procedure. The built-in table covers K in `3..64` at the default `beta_max` and `epsilon`. A host using any other values or a larger `sample_size` builds a table with `build_run_table`, offline or at startup, and supplies it in `Config`.

**Feasibility.** `sample_size` is at most 128. `build_run_table` returns `infeasible` when any `R` exceeds 4096 or the total number of DP transitions exceeds `2^42`. An infeasible configuration has no table, and so fails at construction (§1.4). A scratch calculation puts the default parameters at about `8.3·10^10` transitions for K in `3..64`, with about 42 seconds for K=64 alone in unoptimized code, and `1.1·10^12` for K in `3..128`. K=1024, with `R=5692`, is no longer supported.

### §8.4 FINAL

FINAL is immutable for the item lifetime and takes no further updates. **An item can't be FINAL-in with stored preference OUT.** A run measures recent support and the counters measure the whole lifetime, so a run can qualify while `count_out` is larger. Reaching FINAL-in then sets the stored preference to IN, in the staged step of §8.7, and the counters keep their values. FINAL-out moves the item's bodies to retired, out of `A` and exclusions. FINAL-out on a Pending item has no bodies: the item and its record end. An outcome still owed for its token then finds an unknown token and is ignored. A later body enters `U` under §7.4, and a later claim starts afresh under §7.1. FINAL-in cannot leave through a tally. Removal, rollover, an idle cut and tip reset end the lifetime. Per-item FINAL is not a freeze gate.

### §8.5 Effective preference

`W` is computed from stored preferences and the following derived constraints. They are pure rules: they fabricate no FINAL-out, overwrite no terminal decision and cast no vote. A blocked body is outside `W` and appears in `X` when no other body keeps its ID in `W`.

**One body per bucket.** At most one body under a short ID contributes to `W`, compatible or not. It is the **adopted** body if one is set, and otherwise the lower `TxKey` among the bucket's eligible bodies. At round end, for an effectively IN bucket with more than one body, the node computes the root with each other body substituted, at most `repair_bucket_max` per bucket. If that root equals a `root_vote` reported by at least `a` replies of the round, that body is adopted until another reaches `a`. Forging this needs a majority of the sample. A body that doesn't contribute stays active, and its ID stays out of `X`. So a minority follows the majority inside a bucket without a new vote type.

**Conflict.** [D6] [SIM] A body directly conflicting with `O_{k-1}` or with any live FINAL-in body, kept or not, is effectively OUT. It cannot replace a frozen winner within a tip. In each conflict set, the **candidates** are the contributing active members that aren't contested and are stored IN or FINAL-in, and, while no member of the set is retired, the stored-OUT active members as well. Take candidates in order of FINAL-in first, then larger `count_in - count_out`, then lower `TxKey`, and keep each that conflicts with none already kept and with no other live FINAL-in body. A kept body is effectively IN, even when stored OUT: this is the set's **preferred member**. Every other member is effectively OUT and blocked. **That includes a stored-OUT member that isn't kept, however strong its votes:** it gains no IN run and can't reach FINAL-in until it's kept or contested, and then §8.4 applies. Its counters go on moving. **Blocking of a run is per item, as is the run:** an item is blocked only when it has an active body and none of its bodies is in `W`, so a non-contributing bucket twin doesn't clear a run its ID keeps through the contributing body. **An ID with no body isn't blocked.** A Pending item has no conflict, so it can build a run and reach FINAL-in, up to 9 rounds sooner than a node holding that body behind a kept member. If an admission then blocks it, that clears the run. If directly conflicting bodies are both FINAL-in, emit `conflict_double_final_in` once per unordered pair and keep neither. A flip clears the root run (§8.6), and the mempool doesn't change.

**Contested state.** [D6] [SIM] Marks are kept per spent outpoint, not per set, so they outlast the bodies and the epochs. For each outpoint two tracked bodies spend, the node keeps a **clock**, started when it first tracks the two, and a conflict set's clock is the earliest among its shared outpoints. A clock keeps running after an outpoint is down to one spender, and **the bound still fires then, marking the remaining body,** since a removal still in the journal can make the core and host differ on the count, and only the clock then covers that body. The body that remains is a set of one for the bound's conditions, so it can be marked if it hasn't frozen or reached FINAL-in by then. It isn't in a conflict set for §8.2 or for a preferred member. With no spender left, nothing is marked, and a later body on that outpoint keeps the old clock, so past the bound it's marked at the next round end. An outpoint becomes **marked**:

- with its **bound bit**, when the bound's rounds have ended on its set's clock, `contested_min_time` has passed since that clock started, and the set has no frozen or FINAL-in member. All the set's shared outpoints are marked together, except one carrying a denial bit, whose body is already out; or
- with its **denial bit**, when a `hold_limit` outcome lists it (§7.3).

**The bound.** A nonzero `contested_bound` is the bound. Zero, the default, selects `max(30, L(K)+18)`, read at each round end for that round's K. `L(K)` is the smallest root run length that qualifies under the node's run table with every round at `y=K-floor(K/5)`, or at `y=K` if that never qualifies, so a pair survives 20% silent peers. On the built-in table:

| K | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16 | 17 | 18 | 19 | 20 | 21 | 22 | 25 | 37 |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `L(K)` | 51 | 25 | 20 | 55 | 29 | 29 | 19 | 16 | 32 | 21 | 19 | 14 | 12 | 20 | 15 | 13 | 14 | 7 |
| Default bound | 69 | 43 | 38 | 73 | 47 | 47 | 37 | 34 | 50 | 39 | 37 | 32 | 30 | 38 | 33 | 31 | 32 | **30** |

K=23, 24 and every K from 26 to 64 also have 30, so **K=37 doesn't move.** K above 64 needs a custom table and hasn't been computed.

**A minimum time.** [Provisional.] A set's bound also needs `contested_min_time` to have passed since its clock started, 2 s by default, read at each round end. A bound whose rounds are done fires at the first round end after that time. Zero turns it off. It's a floor under the bound's rounds and not an addition to them, and it doesn't raise the bound. A set's time is that of its earliest clock, as for its rounds. It uses the time a clock first started, so a lift's restart gives the rounds back and doesn't move it. It lasts as its clock does, across rollovers and idle cuts, and a tip clears it. It has no effect on a denial bit, which sets at the outcome, and a conflict with no room for a clock still counts as past the bound at once. It needs no peer input, so no attacker can extend it.

**Why.** Rounds end as soon as replies are in (§6.9), so the bound's real length is about the bound times the RTT, with no floor. The 18 above counts rounds with voters already holding both bodies, and nothing in it covers the time for voters to get there. **Confirmed on a node, 9 nodes on loopback with links joined one at a time, rounds of about 0.4 ms,** default bounds of 69 and 43 at K=7 and 8. In the 5 failed tries of 24, all on a 6-3 split, the bound fired on all 9 nodes within 105 to 176 ms of the first clock, with every slot voted. With a bound of 1000000, 24 of 24 resolved, and in the five slow tries the slowest node took 227 to 294 rounds and about 110 ms. In the one slow try read vote by vote, at K=7, nodes' clocks started up to 95 ms apart as links joined, and votes stayed at 4 and 5 of 7 for about 100 ms until the last nodes joined, and then went to 7. With a 2 s minimum and the bound unchanged, 24 of 24 tries resolved in up to 322 rounds and 175 ms, the minimum held 3245 checks, and the bound never fired. At K=37 on 38 nodes, 30 of 30 resolved and the minimum was never reached. A patched scratch node, not the tree. **That shape is a regtest's:** a parallel join gave 40 of 40 without this rule.

**Its limit.** At §12's 200 ms round, 30 rounds is already 6 s, so it changes nothing there. At K=37 it stops mattering at an RTT of about 70 ms, and at K=10, with 73 rounds, at about 27 ms. **On a faster network it gives an attacker more rounds, and that hasn't been tested,** with §8.2's attack or any other. At 10 ms it's about 200 rounds where the bound says 30, and the table below goes the wrong way with rounds, down to 0 hostile at N=60 by 100 rounds. Against that, by hand, a victim whose replies are dropped waits out its deadline, so it gets fewer rounds per second, and §6.9's doubling below slows it further. The 2 s isn't derived: it would cover a regtest fetch timeout of 1 s and one retry, and it hasn't been checked against a real fetch timeout, of which `Config` has none. The simulator's ticks are too slow for it to bind, so it can't test the fast case without scaling. **So it's a floor that's kept small, and it isn't to be raised to cure a slow fetch.**

**With §6.9's doubling.** They don't interact by rule: doubling reads no clock, the minimum reads no duration, and rounds aren't held open or paced while it runs, so a pair that can land still lands inside it. In effect they cover opposite cases. Doubling needs `Y+U'>=a` with `Y<a`, so unanswered slots. **In the failure above every slot voted, so `U'` was 0, and doubling gave no protection,** which is why the bound could fire in 105 ms. Where doubling does run, from silent peers or dropped replies, and rounds wait out their deadlines, 11 rounds from a 1 ms round already pass 2 s, so a bound of 30 or more outlasts the minimum and it changes nothing: §8.8's figures in time stand. Where rounds decay, the minimum is what binds. So a node's mark comes at the later of the two, and the minimum adds no wait to §8.8's many-minute cases. This is by reading. No run has had both active.

**The bound also limits §8.2's sequential attack, so it isn't to be raised casually, including to cover a slow fetch.** A longer hold lets one node freeze at lower `y` and gives the flip more rounds. Least hostile for a two-sided freeze in a review's model, one-round start, K=37, at least 5 of 10 seeds, at bounds of 30, 45, 60, 100 and 300:

| | 30 | 45 | 60 | 100 | 300 |
|---|---:|---:|---:|---:|---:|
| Round time at which 2 s gives this bound, K=37 | 67 ms or more | 44 ms | 33 ms | 20 ms | 6.7 ms |
| N=60, floor 30 | 4 | 2 | 2 | 0 | 0 |
| N=60, no fallback | 9 | 7 | 6 | 4 | 3 |
| N=38, floor 30 | 7 | 7 | 7 | 7 | 3 |
| N=38, no fallback | 10 | 10 | 10 | 10 | 6 |

This is the model that §8.2 finds more favourable to the attacker at K<D, and the simulator hasn't run a varied bound. Read it as a direction and not a price. `contested_min_time` acts as a longer bound on a fast network, and this table is why it stays small. So, as a direction, on a mesh with 30 to 45 ms rounds the model's cost at N=60 halves, and on a datacentre mesh it could reach 0. N=38 holds at 7 until 300.

**The 2 s stands, provisionally, and this doesn't move it.** Without it, 5 of 24 tries failed at K=7 and 8 with no attacker, which fails the owner's bar. Against it there's only a direction: this model is the one §8.2 finds more favourable to the attacker at K<D, it's lock-step, and a delaying attacker itself slows rounds towards the deadline, which reduces the effect. Lowering it on that would trade a measured failure for a modelled one, and it's not known what lower value would keep that result. **Owed:** a cell that runs this attacker with the floor on. The benefit is narrow too: the failure needed a link-at-a-time join, and it's K=7 and 8. A later K=37 run, at `min_cut_interval` of 1 s, got 198 of 200 with the floor, which held only in its two misses and didn't cure them. That cause is under test and isn't this rule's.

**The 18 is three things:** at most 16 rounds a member can spend behind a kept member, the round it overtakes in, which gives it no run, and one more because §8.7 sets marks at step 3 and evaluates freeze at step 6, so a bound equal to the last round of the run would win by one round. With honest replies it's 9 rounds behind, which leaves 8 spare. FINAL-in's item run can be up to 2 rounds longer than the root's, so this covers a root's landing of the pair, not always FINAL-in.

**This default is a provisional decision, for the owner to review.** It holds `W` for longer under a pair: up to 73 rounds rather than 30 at K from 10 to 25. That's rounds, not time. With silent peers and no root success, §6.9 doubles a round up to `max_round_duration`, 16 s by default, so a bound can take many minutes (§8.8).

**A K lowered within an epoch raises the bound,** and that unsets no mark. **A K raised by relatching lowers it, and a clock past the new bound fires at the next round end, once `contested_min_time` has passed.** So a pair at K=7 with its clock at 40, relatching to K=37 at a rollover, goes out, though K=37 would land it in 3 rounds. It takes `D` recovering to 11 or more mid-tip with a pair still unresolved at the relatch. It's safe and rare, and it costs that pair until the tip. No rule changes this.

A tracked body that isn't frozen and spends a marked outpoint is **contested**, now or whenever it arrives, whether or not any other body spends that outpoint. So a lone body keeps the mark.

A contested body is effectively OUT at this node, isn't a candidate above and isn't selected by a cut. It stays open until a disclosure activates it (§7.1). Once active it goes on collecting item evidence, and its stored preference can move without effect. Neither the mark nor the conflict step clears or stops its IN confidence run. FINAL-out goes on. Counters can't clear a mark.

A mark and a clock last until tip reset. They survive rollover, an idle cut and the return step, and clocks keep running across them. **A mark lifts in only two ways before that:**

1. **FINAL-in.** A contested body reaching FINAL-in, at gate `g(K)`, lifts every mark on the outpoints it spends, in the staged step of §8.7. It is then an ordinary FINAL-in member, and blocks the rest. That is 31 of 37 peers in a run, which a hostile share can't supply alone, and it means the network has decided. It covers a denied or contested node that holds the winner.
2. **Tracking the refused body.** A denial bit lifts at a later `TxAdmitted` that gives its outpoint two tracked spenders. The set is then an ordinary conflict set whose clock starts there, unless one is already running. **The first lift on an outpoint with a running clock restarts that clock, once per outpoint per tip,** recorded by a third bit, the **restart bit**. A later lift leaves the clock running, and if it's past the bound, the bound bit follows at the next round end, given `contested_min_time`. A bound bit doesn't lift this way. **Why this doesn't defeat the bound.** Repeated restarts would let whoever can displace a body hold the pair in `W` again and again. One restart caps it: an outpoint's pair spends at most the bound in `W` before a denial and at most the bound after the lift, so 60 rounds where the bound is 30, once, or `contested_min_time` where that's longer. The restart doesn't move that time. A set's clock is the earliest among its outpoints, so several outpoints can't take turns, and merged sets can't reset it. A fresh outpoint gets a fresh clock under any rule. **What it does depends on the case,** in a review's model. **A,** refused with two tracked spenders for a full `H`: no denial bit, the clock runs and the bound bit sets at the bound, so a later admission brings no lift and no restart. That node needs FINAL-in, and contested nodes vote against the body while it waits: .582 frozen at 20% denied. **B,** refused as a lone body: a denial bit and no clock, so the lift starts a fresh clock and uses no restart, as v5.2 did: 1.000 at 10 to 20%, .926 at 25%, .977 at 30%. **C,** two tracked, one displaced, then denied: the only case the restart serves, not run, and by reasoning it should behave like B. No node has run any of them.

Exit 1 has run in a review's model, not a node: up to 16% denied, where denied nodes hold both bodies, the FINAL-in lift brought every node back. Exit 2 has run only in models, `v6n1` and a review's. So a hostile share can't hold the rest of `W` back through an unresolved pair beyond the bound, with one exception, **now observed in the model:** a FINAL-in member makes a set immune to the bound, so a pair can stay in `W` while the root can't reach `a`. With nodes denied at 20 to 25%, holders rarely reach `g`, so some hit the bound while others gain FINAL-in, and seeds stopped everywhere (§13). **At the limit.** Marks and clocks share `max_indexed_inputs` records (§12). At that limit a new mark isn't recorded and is counted, and the outcome's other effects stand, so a denied lone body stays in `W`, as in v5. A conflict set with a shared outpoint that has no record, because the table is full, is contested with no record: it can't have a clock, and failing toward the pair being out is better than a pair with no bound. That has nothing stored, so it lasts while that outpoint has two spenders and no member is FINAL-in, at most until the tip. So a set with a running clock and one unrecorded outpoint is contested at once. If a spender leaves an unrecorded pair, the other returns to `W` as a lone body, with no clock to catch it. Reaching the limit is priced in §13. If a contested pair was all of `W`, the epoch goes idle, and the pair waits for a block or a lift.

**Dependency closure.** [D8] A child is effectively OUT while any TxId of its in-tip parents has no body in `O_{k-1} ∪ W` (§3.1). After the conflict step, repeatedly remove violators until none remain. The result is unique, and `O_{k-1} ∪ W` is always dependency-closed.

Activating either constraint clears the blocked item's nonterminal IN confidence run and preserves its majority counters and fetch reservation. A blocked item cannot gain IN confidence until unblocked. The exception is above: a contested body isn't blocked by this section's conflict step.

**Closure blocks every child it names, not only a kept one it removes.** An item is blocked when its contributing body has a parent TxId with no body in `O_{k-1} ∪ W`, whether a conflict step kept that body or not, and whatever its stored preference. That includes a stored-OUT child in no conflict set, and a child of a parent that is only stored OUT. It also includes a contested child: the exception above is for the mark and the conflict step, not closure. So a parent leaving `W` at step 3 of §8.7 clears the child's run at that step, and a parent entering `W` at step 3 lets the child gain a run from the next round's votes.

**Why.** Such a child can't enter `W`, so its run can only buy FINAL-in, which no tally undoes (§8.4). After a double spend flips, a child of the losing side could finish a run it already has: at K=37 with `y>=33`, a run of length 1 or 2 needs only 2 or 1 more rounds. Closure would still keep that child out of `W`, but it would come first in any conflict set it joined and block its rivals for its lifetime, and a contested child's FINAL-in would lift marks. **§8.3's bound doesn't decide this:** it doesn't read `W`, and it holds per run start on either reading. A cleared run only starts again, as it does after any round without success. **The cost is only a later FINAL-in.** `W`, `X`, votes, counters and FINAL-out don't read this rule. A parent outside a conflict set comes in within 3 rounds of majority, since its lead is capped at 2 and counters move while blocked, and that doesn't add up along a chain of such parents. So with `y>=33` at K=37 and a parent at the full OUT lead, the child reaches FINAL-in in round 6, not 3. A parent in a conflict set can hold it longer, up to the 16 rounds given below: at -8 against +8, round 12 in a review's model of one node. **Contested levels do add up, at `L` per level.** A contested body enters `W` only after FINAL-in, so nested contested levels resolve one at a time: rounds 3, 6, 9 and 12 at K=37 with `y>=33`, and 5, 10, 15 and 20 at `y=31`. Peers that froze keep voting, so `y` holds, and nothing is lost beyond those rounds. The timings are that model's, and neither a node nor §13's simulator has run this rule.

**This narrows that state and doesn't remove it.** With honest votes only, `y_child<=y_parent`, so a child never finishes ahead of its parent, and the parent's FINAL-in then keeps it in `W`. So the state needs a hostile share. **With one, it's still reachable.** Hostile peers vote YES on the child and NO on the parent: in that model at K=37, with `y_parent=23` and `y_child=33`, the parent is kept with no run and the child reaches FINAL-in at round 3 under this rule, since its parent is in `W`. Moving the parent out afterwards, as §8.2's attack does, leaves the child FINAL-in on the losing side, blocking its rivals for its lifetime. By hand, from 26 of 35 on one side, that takes about 5 hostile peers plus §8.2's delay. It hasn't run end to end.

**A Pending item isn't blocked by this rule.** It has no contributing body, and only a body names its parents, so the node can't apply the test. Its run goes on, and it can reach FINAL-in with its body withheld, and §7.5's veto then applies. **At admission the rule applies:** a nonterminal IN run clears, and a FINAL-in stands, since this section overwrites no terminal decision. Closure keeps that body out of `W` while a parent is out, and it blocks its rivals as above. That's accepted, as the same limit: it needs peers to give `g` votes on a child whose parent this node has out, and it's hand reasoning.

Cost is bounded by the affected edges, at most the indexed-input limit (§12) per recomputation. Recomputation occurs only at round end and on membership events.

**When blocking is read.** Step 2 of §8.7 reads §8.5's state as it stands when step 2 starts, after every membership event so far: a reply's disclosure activating a body under §7.1 row 2, an inbound POLL (§6.4 step 7), a rescue retry (§6.7), each taking effect at its frame's end (§7.1), `TxAdmitted` with a live target (§7.4), `TxRemoved` and `MempoolResync`. So a body activated mid-round with a lower `TxKey` at zero counters can block a member also at zero counters, which clears its IN run and gives it none that round. It takes a new valid conflicting body each time, and it can't displace a member with a larger margin. A member unblocked by such an event gets a run from that round's votes. **Step 2 doesn't see its own counter updates,** since §8.5 recomputes at step 3, so a member that overtakes in round `t` gets no run for round `t`. At K=37 with margin 8 and `y>=33`, it overtakes in round 9 and reaches FINAL-in in round 12.

**Blocking doesn't strand a winner.** It keeps counting. Margins are capped at 8, so from behind it overtakes within at most 9 consecutive majority rounds with honest replies, 8 if it has the lower key, and 16 if only its own margin moves. A round with the kept member in the majority undoes one. It doesn't overtake if the two are level at the cap and the kept member has the lower key, which takes a peer voting YES on both or partial decodes, not a lagging or silent peer. A kept member can also retire first: at K=37, a kept A at +8 can reach FINAL-out in 3 rounds at `n>=33`, while B at -8 stays stored OUT. With A retired, B isn't a candidate until it's stored IN, so `W` holds neither for rounds 4 to 9. This is hand reasoning, and a review's model found no stranding from blocking at K=37. **The model differs here:** its stored-OUT loser isn't blocked. A patched copy that blocks it, with 610 paired runs over 61 cells of pairs, attackers and denial at K=37, gave the same frozen, worst-seed, two-sided and off-chain figures to three decimals in every cell, so §13's figures aren't moved by this rule in those cells.

**The bound hands over to FINAL-in only when `g` is reachable within it.** Contested nodes vote NO on both members, so if every node reaches the bound first, support for the winner collapses, FINAL-in never comes, and the pair leaves `W` for the tip. A flat 30 is shorter than the run at K=7 with one silent peer, and at K from 10 to 25 with 20% silent, and that's why the default depends on K.

**On a scratch node at `bed2f95f91`,** with §8.2's fallback, 20 seeds, all nodes contested under a bound of 31 or 30, and on one side, with no contested seed, under this default: K=10 with 2 silent, 7:2. K=11 with 2 silent, 8:2. K=12 with 2 silent, 9:2. On one side under the default: K=12 at 5:6, K=16 with 3 silent at 11:3 and 7:7, K=20 with 4 silent at 12:5. **Those ran at §8.2's floor `a`. K=37 with 9 silent at 20:9 was also on one side there, and at the default floor it's contested in 5 of 10 seeds,** since 9 of 37 is above 20% (§8.2). **The new `L` needs §8.2's fallback at or below 20% silent:** without it K=16 with 3 silent at 11:3 was contested in 5 of 20, as above. A review's lock-step model, for what it adds at closer starts: K=8 at 5/8 with one silent ended contested in 1 of 1000 under 30, and none under 42.

**Where it still doesn't land:**

- **More than 20% silent, at any K.** Past `g`, only the root can land a pair, and its run is then longer than the bound. All nodes contested on the scratch node, 20 seeds: **K=7 with 2 silent (29%),** where `y=5` needs 111 rounds against 69. **K=8 with 2 silent (25%),** where `y=6` needs 42 rounds against 43, which a run must start in the first round to meet: 39 of 40 seeds at 6:1 ended with all nodes contested, and in the other the nodes hadn't resolved after 20 simulated seconds, since rounds had doubled, and had by 100. **K=9 with 2 silent (22%),** where `y=7` needs 316 rounds against 38. K=37 with 10 silent (27%), where `y=27` needs 36 rounds against 30, while 9 silent lands. In each of these the pair leaves `W` for the tip, other traffic and a lone body freeze, and nothing is unsafe.
- **Fewer than `a` answering.** With `y+n<a` no counter moves and no root can succeed, so any bound ends it with the pair out.
- **A hostile share echoing, at a sample with abstainers** (§8.2): it holds camps below `a` until the bound.
- **Conflict sets with a FINAL-in member.** The bound needs the set, a connected component, to have no FINAL-in member, so the immunity above applies: with A FINAL-in and conflicting only B, and C and D conflicting B and each other, the C-D pair has no bound. With honest votes C overtakes, so this needs hostile YES votes on both.

A kept FINAL-in member blocks the rest for good, as intended, **with one exception:** in a set A-B on `o1` and B-C on `o2`, all marked, A reaching FINAL-in lifts `o1` only. B is still contested through `o2`, so it isn't blocked and can run to FINAL-in beside A, which is `conflict_double_final_in`. Neither is then kept, as above, so neither freezes. **C stays out too.** B's FINAL-in lifts `o2`, but C conflicts a live FINAL-in body, so it's effectively OUT and blocked, although nothing kept conflicts it. If C could enter `W`, it would need no FINAL-in to freeze: with `y` from `a` to `g-1` it gets a root run and no IN run. Another node where A didn't reach FINAL-in keeps B and can freeze B, and that is a two-sided freeze on `o2`. So all three are out while those FINAL-ins live, at most until the tip, and the failure is toward the pair being out. The cost arises only in this anomaly, and it needs a hostile share and something like §8.2's attack.

**A second pair can still arise.** C reaching FINAL-in before B gives pairs A-B and B-C, 2 anomalies, and a C contested through another outpoint keeps its run, as above. On A-B, C-D and then B-C, all FINAL-in, there are 3. This is hand reasoning, and three-way sets are unmodelled, so **T27 needs one case:** a chain A-B on `o1` and B-C on `o2`, all marked, A reaching FINAL-in, then B reaching FINAL-in, asserting `o1` alone lifts, `conflict_double_final_in` is emitted once, and none of A, B and C freezes, with C gaining no IN run.

[SIM] Rule D8's effect on `W` is unchanged in this version. A blocked child appears in peers' exclusions, and those count as NO. A parent's OUT period can therefore push a child to a real FINAL-out through ordinary votes, although the rule itself fabricates none. Its behaviour on chains under flips, and under the rules of §8.2, is untested.

### §8.6 Root run

Only verified REPLY_MATCH replies to the captured root count as root matches. A round is a root success when their count `y` reaches `success_threshold(K)`, and it contributes `e'_K(y)` to one consecutive run, whose thresholds use budget `epsilon` (§8.3).

Any change to `W` or its body commitment clears the run immediately, including a recovery, a preference move, an active removal or a constraint change. One frame of disclosures counts once, at its end, so a `W` and body commitment that it changes and restores haven't changed (§7.1). [Provisional.] A round whose captured root differs from the current root at scoring contributes nothing to the new root. Confidence for a new root is always fresh. Ordinary admissions, `U` changes and Pending changes leave `W` and hence the run untouched. A round without success, a change of K, an idle cut, rollover and tip reset also clear it.

### §8.7 Round end and freeze

Round-end processing is one ordered step:

1. Discard retained replies and fix all arrival observations.
2. Update counters, preferences, runs and FINAL for captured live items, staging terminal outcomes so that traversal order cannot pick a winner.
3. Publish anomalies, lift marks for step 2's FINAL-in, set marks for clocks at the bound and past `contested_min_time`, then apply §8.5 to obtain the current `W`. An item reaching FINAL-out returns `HeldEvictable` for its bodies, which the host may ignore for a body in its mempool.
4. If `W` or its commitment changed, clear the root run. Otherwise score the round's root matches under §8.6.
5. Record sizing and timing (§§6.8, 6.9).
6. Evaluate freeze.
7. If idle with a cut due, include its time in the next `ScheduleTimer`. The cut itself runs on `TimerFired` (§5.4). A `TimerFired` that ends a round runs these steps first, then any due cut, then opens the next round.
8. Schedule the next round.

Freeze exactly when the root run qualifies under §8.3, `W` is nonempty, no FINAL-in item is Pending (§7.5) and no resync is pending (§11.2). An empty candidate continues polling and emits nothing. There is no early freeze outside round end, and each batch emits once.

### §8.8 What this establishes

The accounting tests a local null: support for a side or root is at most `p0` throughout a run. Call a FINAL or freeze **false** when it qualifies under that null. Under a valid conditional response model, the probability of a false FINAL or freeze per item side, and separately for the root, is at most `epsilon` per run start, so it scales with the number of runs: 3000 run starts per tip gives about `3·10^-6` per item at `epsilon=10^-9`.

**The bound is in rounds, not time,** apart from §8.5's minimum time, which only sets a floor. On a node in a review's harness with a short RTT and rounds under full growth (§6.9), time until every node was contested: 305 s at K=37 with 15 silent, 993 s at K=10 with 4, 441 to 449 s at K=16 with 6, 497 s at K=8 with 3 and 921 to 929 s at K=7 with 3. **If the tip interval is shorter than this, the bound never fires in that tip, and `W` is held to the tip.** Doubling needs `Y+U'>=a` with `Y<a`. Where a pair can land, at or below 20% silent and unanimous, `Y>=a` is a root success, durations decay and the pair lands fast: K=10 with 2 silent in 0.3 s, K=16 with 3 in 0.1 s. So the many-minute cases are mostly ones where a pair can't land anyway, or a hold. K=37 already costs 5 to 7 minutes, so that isn't new, and the added cost of this bound's default is at K=10, about 11 more minutes at worst.

**Epsilon is not a split-freeze probability.** A freeze at 61% support is not false under this definition, yet a 39% side can later freeze something else after support moves. Nothing here bounds the chance that two honest nodes freeze different sets, and nothing here is a liveness claim.

This is a conditional local bound. For one round, sampling without replacement appears no worse than the binomial: a scratch calculation across D up to 10,000 and K up to 64, with `floor(0.6·D)` supporters, found the hypergeometric tail never exceeded the binomial at any `y >= a`. That is a calculation, not a proof. Live asynchronous replies, correlated or nonstationary preferences and network convergence are open obligations. Passing acceptance tests establishes neither statistical safety nor agreement. A frozen batch is local coordination state and not finality.

## §9 SIMULATOR AND EVALUATION

A simulator drives `SnowstormNode` only through `apply`, keeps ground truth outside the core, and sends actual serialized messages. It stamps every result with source commit, dirty flag, binary hash, configuration hash, seed and start time. Each evaluation states its transaction-body traffic, byte accounting and service-delay assumptions before claiming a complete network model.

Evaluation must report false and split freezes, assumption violations and limit hits explicitly. Measurements of v1 sessions or of earlier simulator models do not establish v3 behaviour. These behaviours are unmeasured on a node until such a run exists: completion on all-terminal rounds, dependency closure on chained transactions, the recovered-item path as an isolated effect, the idle discovery, return-step and cut-rate rules under load [SIM], first-qualifying lengths under the integer score, and every v5 rule. The separate simulation model behind the [SIM] rules doesn't drive `SnowstormNode` and doesn't meet this section's standard.

## §10 STATS AND OBSERVABILITY

`stats()` is a read-only value copy, may allocate and is never part of a hot path. It exposes every body's class, incarnation and effective preference; `A`, `X`, `Ref`; items with run scores; records; failure marks; per-donor fault and refusal charges; batches with roots; prefix and working roots; root run; the latched K; the round with its slots and terminal causes; peers; both budget balances; the run table digest; exact allocation attribution; counters for every discarded input class; and the previous call's committed decodes with original source cells, reclassifications, associations, votes applied and whether the candidate changed.

These let an independent harness recompute sets, reference, residuals and votes without trusting the core's reported membership. Nodes receive no oracle truth. Observation is a host policy, not a core behaviour switch: a harness may select a lighter simulation mode only if the same calls and actions occur, and acceptance runs use full observation.

Named diagnostics include `same_ids_different_root` (§6.6), `prefix_isolated_rounds` (a round where more than `K-a` slots draw `prefix_mismatch`), `idle_disclosures` (§7.1), `rejected_id_admissions` (§5.2), `awaiting_admission_expired` (§7.5), `late_replies` (§6.9), `held_bodies`, `hold_backoffs`, `hold_budget_refusals` (§7.3), `contested_sets` and `contested_marks_dropped` (§8.5), `rescues_deferred` (§6.7), `gate_fetches` (§7.7), `catchup_rounds` (§6.11), and `repairs_started`, `repair_polls`, `repair_bodies` and `repair_aborted` (§6.12). A host can use these to observe the limitations in §13.

## §11 TRANSITIONS AND STALE EVENTS

### §11.1 Journal order

`TxAdmitted`, `TxRemoved`, `TipChanged` and `MempoolResync` carry a strictly increasing `JournalSeq` that reflects mempool commit order. Sequence numbers need not be contiguous. An event at or below the last applied sequence is stale unless §11.5 says otherwise: it is ignored and counted. Validation-interface signals cannot provide this stream, because they do not cover every removal in commit order. The host therefore writes a journal at its mempool mutation points.

### §11.2 Journal overflow and resync

A bounded journal can overflow. When it does:

1. The host delivers `JournalOverflowed{context}`. The core sets `resync_pending`. While set, cuts decline and freeze is withheld, because membership may be stale. Rounds continue, and frozen history is unaffected. A wrong context is stale. A repeat while set has no further effect. Staleness depends on context only, so an overflow cannot be ignored because of a sequence number.
2. A worker captures the mempool with its journal position `S`, and the host delivers `MempoolResync{context,S,entries}`, holding any later entries until that is delivered (§1.5, item 6). `entries` may be in any order, and the result does not depend on it.
3. The core applies it atomically as a diff against `R`. A tracked live body absent from `entries`, or at a different incarnation, is removed under §5.3 with reason `other`. An entry not tracked is admitted under §§5.2 and 7.4. Unchanged bodies keep their class and item state. Any `awaiting_admission` record whose body is absent from `entries` ends, with its item, so that a lost `TxAdmitted` cannot hold a reservation or a veto. `BodyOutcome` carries no journal position, so this can also end a record whose admission committed above `S`. That body then arrives as an ordinary admission and enters `U`, and only its item state is lost. The root run clears only if `W` changes. `resync_pending` clears, and if an idle cut is due the core returns a `ScheduleTimer`. Journal events at or below `S` are now stale.

`MempoolResync` with a different tip context or with `S` below the last applied sequence is stale. It leaves `resync_pending` set, and the host captures again. If the live bodies after the diff, together with archived bodies that are not live, would exceed M, it sets `capacity` with no mutation, and `resync_pending` stays set, so a host that never repairs loses only coordination. The cost is `O(M log M)` and occurs only on overflow. A resync never reaches a peer, except through later advertised changes.

### §11.3 Tip and reorg

`TipChanged` is an atomic reset, identical for connect and disconnect. Tip generation increments, including when the context repeats. Discarded: all epochs, overlays and archive; `U`, `A`, `W`, items, records, marks, hold backoff, contested marks and clocks, catch-up and repair state, per-donor charges and over-quota flags, rounds and sizing's active state. All tokens become stale. Preserved: connections, reply estimates and token and poll-ID generators. `surviving` is the complete live set under the new tip, mempool only: the holding set was cleared in the same section (§1.5 item 11). It enters `U` at the new key; the epoch becomes 1; K is latched afresh; and with `auto_cut` on, the first cut runs at once. Journal events at or below `seq` become stale. `resync_pending` clears, because `surviving` is authoritative.

**Settlement.** [D17] The host delivers `TipChanged` only after the transition has settled, meaning that every re-admission and the post-reorg trim have been journaled (§1.5, item 7). `seq` is the position of that settlement mark. Journal entries of the same section are covered by it, including removals written before its first tip mark, so the host applies them to its own live-set copy and does not forward them. To do that, it either writes a first mark at the section's first mutation, or reads the journal only up to a settlement mark. `surviving` is therefore complete when the epoch-1 cut runs, and no survivor reaches `U` as a staggered ordinary admission. The core has no settling state. One transition can span several critical sections, each ending at a consistent settled state with its own mark. The fixed slot of §1.5 item 6 coalesces marks the owner has not yet read, so a deep reorg costs one reset when the owner is behind, and otherwise one per section.

If the journal overflowed across a tip, `surviving` comes from a fresh capture of the settled mempool, and the `TipChanged` itself is the repair (§1.5, item 6).

Block-included bodies are absent from `surviving`. Frozen bodies omitted by a block that remain live are in `surviving`, and start over in `U`. Old asynchronous results and replies cannot mutate the new generation. The host's lookup against retained overlays happens before this event.

If `surviving` exceeds M, the core still moves to the new tip, because a tip cannot be refused. It tracks none of them, sets `resync_pending` and sets `capacity`. A later `MempoolResync` within M repairs it.

### §11.4 Restart

Core state is in memory only. After a restart the node is a fresh participant: new seed, new PeerIds, no pins, empty history. The first `TipChanged` supplies survivors. Tests assert convergence, not resumption. Before the first tip, journal events, `EpochCutRequest` and `MempoolResync` return `no_tip`, peers may connect, polls draw `tip_mismatch` and no round opens.

### §11.5 Stale-event rules

| Input | Stale when | Result |
|---|---|---|
| `TxAdmitted`, `TxRemoved` | `seq` at or below last applied | Ignored, counted |
| `TxRemoved` | Key not tracked, or incarnation differs | Ghost removal: no-op, counted |
| `BodyOutcome` | Token unknown, completed or cancelled | Ignored before payload validation, counted |
| Reply | No current slot with this peer and `poll_id` at offsets 74–81, or slot already resolved (§11.5, Counters) | Discarded, counted, not parsed. No decode, fetch, sizing or vote. It can update its peer's estimate under §6.9 |
| Reply | Correlates, but fails to parse | Terminal as `malformed`, reported (§6.5) |
| Reply | Correlates and parses, but header context differs from the slot | Terminal as `header_mismatch`, reported (§6.5) |
| `WireMessage` | Peer unknown or incompatible | Ignored, counted |
| `TimerFired` | Nothing due | No effect |
| `JournalOverflowed` | Wrong tip context | Ignored, counted |
| `MempoolResync` | Wrong tip context, or `seq` below last applied | Ignored, counted. `resync_pending` stays set, and the host captures again |
| `TipChanged` | `seq` at or below last applied | Ignored, counted |

**Counters.** Stale `TxAdmitted`, `TxRemoved`, `JournalOverflowed`, `MempoolResync` and `TipChanged` inputs count in `stale_journal_events`; a ghost removal in `ghost_removals`; a stale `BodyOutcome` in `stale_body_outcomes`; a reply with no slot in `stale_replies`; a later arrival for a resolved slot in `duplicate_replies`; and a message from an unknown or incompatible peer in `unknown_peer_messages`.

### §11.6 Peers

`PeerId` is nonzero and never reused within a node's lifetime. A reconnect has a new one, and a repeated connect is a `host_contract_error`. The host negotiates capability before announcing a peer, for example with a feature bit, and supplies `protocol_version`, a positive measured `rtt`, and `pollable`, by which it can keep a class of connection out of the sample. An `rtt` of zero or below sets `invalid_argument` and connects nothing. Only `protocol_version=3` peers enter protocol handling. Others generate no traffic and no penalty. There is no in-band negotiation or compatibility with v1, which was never released.

`PeerDisconnected` resolves that peer's slot as terminal, keeps observations it already supplied, releases its retained reply, removes it as a donor, cancels its in-flight tokens and retries alternates or ends the record (§7.4). Its messages already delivered stand; later ones are stale. A connect or disconnect changes `D`, and K only as §8.1 allows.

## §12 RESOURCE BOUNDS

Remote input cannot cause an assertion, an unchecked allocation, an integer overflow or unbounded work. Every count is checked against a limit before allocation, using checked u64/u128 arithmetic. Let `M=max_set_size`, `D<=1024`, `P=2M+32`, `F=8M+128`, `B=2^21`.

| Collection | Maximum |
|---|---|
| Tracked bodies (`U` ∪ active ∪ retired ∪ archive); distinct IDs | M each |
| Frozen batches and root records per tip | M |
| Item records | M+P |
| Recovery records, all states | P |
| Probation; rejected; locally rejected; unavailable (peer, ID) | F each |
| Failure marks charged to one connection, per tip | `Q=max(16, floor(F/64))` |
| Live records charged to one first donor | `max(16, floor(P/8))` |
| Donors per ID; all donor records | 8, whatever `D` is, because a donor can be connected but not pollable; `8*(M+P+F)` |
| Capture records per round; slots | M+P; K, plus one catch-up probe slot |
| Retained replies; retained cells | K; `K*max_cells` |
| `max_symbol_index`; `max_cells` | `min(2^39-1,64M+4096)`; `min(max_symbol_index+1,74892)` |
| `reply_cell_room(X)` | `min(max_cells, floor((B-140-8|X|)/28))`, at least 4 since `|X|<=M` |
| Signed claims per inbound peel; per reply peel | 2M; 2M+P |
| Indexed spent inputs; inputs per body | `max_indexed_inputs`, derived default 16M; `max_inputs_per_body`, derived default `max_indexed_inputs/16` |
| Sizing | Two banks of `max_samples_per_bank`; one workspace of `max_cells` residual cells and terms, reserved once |
| Active-state cached cells; staged extension | `max_cells`, plus each probe index `2^j-1 <= M` at or above `max_cells`, each. That is `max_cells+1` from M=131071, because probe 131071 lies above the prefix, and `max_cells` below it. At most one staged extension at a time, kept until published or cancelled, and released at tip reset |
| Sketch-cached distinct IDs | M. Each charges one item record, one schedule row and its slot table share (see byte accounting) |
| Actions per call | `16(D+1)+4*max_cells+4P` records, each `Send<=B` |
| Held bodies | `H=max(16,M/64)`, inside M; other limits in §1.5 item 11, in host memory |
| Repairs at once; ranges; bodies per bucket; repair-bound records | `repair_concurrency`=4; 16; 4; 8 |
| Late records | One per peer, in fixed peer bytes (§6.9) |
| Contested marks and clocks | `max_indexed_inputs` outpoint records, each with a clock, its first start time and three bits, plus a gate bit with §7.7 on; never evicted before the tip, and refused and counted at the limit (§8.5) |
| Catch-up state | One flag, one abstention timer, one counter and one probe slot; a cumulative round's sizing bank replaces the active one |
| Outbound queue across calls | None |

An admission above a limit is a typed `capacity` error with no partial mutation.

**Responder budget.** [D18] Two token buckets refill by Time: one per connected peer and one for the whole node. A poll reaching §6.4 step 4 costs

`poll_base_units + |selected raw set| + m + reply_cell_room(|selected X|)`,

an upper bound on its work, charged to both buckets before any work. It proceeds only if both can pay, and otherwise neither is charged and it draws REPLY_ABSTAIN(resource_limited). When the reply is built, `reply_cell_room` minus the cells actually sent is refunded to both. With `C = poll_base_units + M + 2*max_cells`, derived defaults are `poll_base_units=64`; per peer `units_per_second=16C` and `burst_units=4C`, with a new connection starting at `C` rather than at burst, so a reconnect buys one poll and not eight; node-wide `units_per_second=max(2^24,16C)` and `burst_units=max(2^22,4C)`, starting at burst. These are configurable values, not measurements. At maximum M, sustained honest load can saturate the node-wide default, and so can hostile load: the bucket has no fair share, so a few peers sending maximal polls can consume it and make honest polls abstain. This bounds work, not availability, and a host running near that M must measure and set its own values. One unit per raw ID understates a historical poll, which encodes `E_e` afresh at about `2·ln(m)` cell updates per ID. The bound still holds at a different constant, which is unmeasured. Other rate limiting belongs to the host.

**Cell generation beyond the cached prefix.** In the active state, a range a peer can reach is generated by budgeted resumable extension. Historical service keeps nothing (§5.6), so it stages no extension and its encoding is covered by the poll's cost. One unit is one item visited; one schedule hit read or stepped past, including steps below the range and repeats of hits past the row; one cell written or moved, with a cell's columns counting once; or one comparison in a search of cached indices that are not consecutive. One hit can be charged twice, once read and once written, so the count is an upper bound on these operations. Work actually done is charged to both buckets as it runs, in addition to the poll's cost. If a bucket cannot pay, the poll draws REPLY_ABSTAIN(resource_limited), and the staged extension stays for a later poll to resume, so a repeated request makes progress and repeats no work. No cells were sent, so the whole `reply_cell_room` part of the upfront charge is refunded, and the rest of it and the extension work stay charged. A step may exceed its budget by one item or by the final publication. That excess is charged, and a balance stops at zero.

**Units are not equal in time.** One run under load measured about 5 to 90 ns per unit depending on shape, with a generator step costing about 15 times the rest. That is one run. The budget figures above stay unmeasured and provisional, and none was changed for it. Any time limit derived from units must assume the dearest shape. For scale, if all of the node-wide `2^24` units per second were extension work, that spread is about 0.08 to 1.5 seconds of work per second.

**Peel work.** One peel attempt, inbound or on a reply, costs at most `O(c log c + |Ref| + h)`: `c` signed claims, sorted and merged into the reference once per commit, plus `h` scheduled-index updates, at most the schedule hits of the claimed items within the received cells. Work of `c × |Ref|` isn't allowed. Reply peels draw on no budget, since a reply needs an open slot, so a peer gets at most one first peel per slot, and a round at most K. Retries have their own rate (§6.7), since otherwise work per second would grow as hostile retained replies times admissions per second. **First peels are bounded per round, not per second.** **Measured, for one reply shape:** a reply that decodes nothing takes about 185 ms, at M=65536, K=8, with 30000 active bodies and a 2.1 MB reply of 74892 cells, in an `-O3 -DNDEBUG` build with other jobs running. About 65 ms encodes the reference over the reply's cells, and 118 ms is the peeler with no claim. One with 40000 claims takes about 233 ms. So a review's estimate of 5 to 20 ms, which this section used to quote, was low by ten to forty times at this size. At that cost 7 hostile slots are about 1.3 to 1.6 s of owner thread per 200 ms round, for 14.7 MB sent, and honest fallback replies this large cost the same. Smaller M and shorter replies haven't been measured. Optimization is under way, and no figure from it is used here. **This contract adds no budget for it,** since a budget would make a reply abstain where the text says it votes. Whether this needs a cheaper path or a limit stays open. An inbound poll's peel is covered by its charge. The review measured 0.70 s for one crafted 2.1 MB reply at M=65536 with 30000 bodies under the quadratic form, on a node, and about 0.7 µs per unit for polls, above the one-run figures below. The fixed form hasn't been measured, so unit prices and budgets must be measured again. The claim limit bounds this per call.

**A peel over its claim limit** commits nothing: its reply is undecoded (§6.6), and an inbound poll gets the fallback (§6.4). A partial list would let the sender choose which claims a node acts on.

**Failure-mark quotas.** [D12] Each new mark in probation, rejected, locally rejected or unavailable is charged to the donor whose outcome created it. A mark that already exists charges nothing. Marks from `not_found`, unbound and invalid outcomes are **fault marks**, and locally rejected marks from `refused` outcomes are **refusal marks**. Both count toward `Q`, since they use the same storage. A connection whose total reaches `Q` has its further claims refused until the next tip reset or its disconnection, and each refusal is counted. Charges and the over-quota flag reset at tip reset, so honest long-lived peers do not accumulate them across blocks. The core emits `PeerMisbehaved(failure_quota)` at most once per tip per connection, and only when that connection's fault marks alone reach `Q`. A quota reached with refusals emits nothing, because an attacker who splits conflicting spends can make a node refuse what honest peers relay. The per-donor limit on live records works the same way and is counted without a report. Existing obligations stand.

**Failure-mark ceiling.** `F` remains the global limit on each table, as a backstop. Reaching it within one tip needs charges from at least `ceil(F/Q)` distinct PeerIds: 9 at M=1, and at least 64 at `M>=112`. A `not_found` makes two marks and only one of them in probation, so filling the probation table takes about twice that many donors. No single connection can reach it. Reaching it sets a node-wide suspended flag for the rest of the tip (§7.3), rather than evicting marks. A host's connection policy decides how expensive those PeerIds are, including reconnects (§13).

**Byte accounting:** every core allocation belongs to fixed node bytes (at most 4096), fixed peer bytes (at most 1024), one record capacity above, or an explicit variable payload. Actual requested capacities, padding, indices and shared-handle storage count. Host body payloads and the immutable shared run table are host memory. In `AllocationObservation`, a node-based container reports `live_records` equal to `capacity_records` in allocated nodes, with `record_bytes` the node size. A vector reports size and capacity. A payload with no record count, such as sketch rows and batch IDs, uses `variable_bytes` with zero records. Each record type is at most 128 bytes, excluding counted variable payloads, and a completed idle peer holds no dynamic capacity. The bound is per record type, not per ID: a distinct ID in the sketch cache has a 56-byte item record, a 128-byte schedule row and 32 bytes of slot table, all counted, for 216 bytes per item of capacity in the current engine and about 57 MB at maximum M. The slot table has `bit_ceil(2M)` 16-byte slots, so its share is 32 bytes per item at maximum M and up to 64 at smaller M. Rows and slots belong only to admitted items, are reserved at construction, and are bounded by M rather than by IDs a peer shows.

## §13 LIMITATIONS

- **Open, against the owner's bar that an honest network doesn't stall: silent peers on a sparse mesh stall it, with no attacker.** [SIM] Model, K=37, N=200, random regular graph, 10 seeds per cell, each run with one conflicting pair (`an_fa6.txt`, `an_fa7.txt`). Whether the pair matters hasn't been separated out. Mean frozen share and seeds stalled at arrival rates of .1, 1 and 10:

  | Silent | D=37 | D=64 | D=100 | D=150 | Full mesh |
  |---|---:|---:|---:|---:|---:|
  | 12% | .98, .87, .73 (0, 3, 3) | 1.00, .97, 1.00 (0, 1, 0) | 1.00 all (0) | .99, 1.00, 1.00 (0) | 1.00 all (0) |
  | 15% | .93, .62, .39 (1, 9, 8) | .98, .82, .90 (0, 5, 2) | .99, .96, 1.00 (0, 1, 0) | 1.00 all (0) | 1.00 all (0) |
  | **20%** | **.91, .51, .09 (4, 10, 10)** | **.92, .53, .10 (3, 10, 10)** | .97, .86, .74 (0, 3, 4) | .98, .95, 1.00 (2, 1, 0) | 1.00 all (0) |
  | 25% | .69, .38, .07 (10 each) | .80, .44, .08 (10 each) | .86, .48, .09 (10 each) | .91, .51, .10 (4, 10, 10) | 1.00, .99, .95 (0, 0, 2) |

  **It starts at about 12%, the lowest share these cells ran, and at 20% it stalls D=37 and D=64 in every seed at rate 1 or more.** `an_fa3.txt`, at rate 10 with 30 seeds per cell, has a first trace at 10%: 1 of 30 stalled at D=37, frozen .97 to .99, and none at 5%. **Sampling the whole network cures it:** `sample_mix=1` gives 1.000 at D=37 and .999 to 1.000 at D=64, and a half mix gives .19 to .77. Changing `t_in`, spread, staleness or catch-up doesn't: frozen stays at .09 to .56. A node's own silent share doesn't simply explain it, and the cause isn't traced. Silent peers on a static neighbour set of about 37 are the shape §13's peer selection expects. **This contract adds no rule for it. The host peer-replacement runs are pending.** One early setting reached 1.0 in a check, with eclipse effects still to review, so nothing here relies on it. These runs are the model's, and no node has run them.
- **Not finality.** Partitions or nonrepresentative peers can yield different frozen sets. Ordinary block validity remains the authority, and block fallback is mandatory.
- **Open defect: refused bodies stall unrelated traffic in an honest network.** [SIM] **This is a defect against the owner's bar that an honest network doesn't stall, not a limitation of an adversarial setting. No rule in this contract fixes it.** Model at 24/19 (K=37, N=200, 10 seeds per cell): a valid body with no conflict, which each honest node accepts independently with probability `hold`, against 10 per tick of other traffic. Frozen, mean / worst seed:

  | `hold` | ≤ .55 | .65 | .75 | .80 | .85 | .95 |
  |---|---:|---:|---:|---:|---:|---:|
  | No attacker, refused rate 0.2 (2% of traffic) | 1.000 / 1.000 | .744 / .572 | .278 / .046 | **.209 / .032** | .318 / .033 | .798 / .616 |
  | No attacker, refused rate 1 | 1.000 / 1.000 | .625 / .450 | .487 / .032 | .198 / .032 | .230 / .032 | .499 / .033 |
  | 10% echo DIFF, rate 0.2 | 1.000 / 1.000 | not run | not run | .296 / .032 | not run | .561 / .040 |
  | 10% echo DIFF, rate 1 | 1.000 / 1.000 | not run | not run | .279 / .032 | not run | .273 / .034 |

  Holding doesn't help, because this refusal isn't a conflict, so no second body exists and §1.5 item 11 and §8.5 never apply. Refusal in the model is independent per node, which a real policy difference wouldn't be, so these figures aren't a prediction for any real policy.

  **`vr`: no threshold, gate or bound fixes it,** at the same `hold` values from .65 up. FINAL-in gates of 28, 34 and 35 change nothing. A refused-body bound helps only in some cells: at rate 0.2 and `hold` .80, 10 rounds gives .45 / .05 and 30 rounds .21 / .03, and at `hold` .95 either leaves .80 / .62. At rate 1, worst seeds stay at .03 from `hold` .75 up. Changing `t_in` moves the stall to other `hold` values: 26 gives .46 / .05 at `hold` .80, 28 gives .59 / .06, 30 gives .68 / .07 at `hold` .85 and .48 / .06 at .95, and 31 gives .16 / .03 at .95.

  **The one rule that did is a refuser majority vote, and it's an owner decision, not a rule here.** A node tracks a body it refused as an ID with no body, starting OUT, and votes by majority. Frozen 1.000, worst seed 1.000, in every cell above at both rates and at every `hold` from .20 to .95. **What it costs:** a refused body then freezes at nodes that refused it, by votes. A body's frozen share was 1.00 at `hold` from .75 up, .95 to 1.00 at .65, .10 to .18 at .55, .01 to .05 at .50, and under .02 at .35, so a body most nodes refused can freeze. A refuser would then freeze a body its host hasn't accepted, against §7.6's framing that votes can't bring a body into a host, and §13's argument against fabricated bodies, that `W` holds only bodies a host tracked after validation. Such a node's root covers a body its host won't hold, so by hand reasoning it can't mine that overlay and falls back. A policy shared by a whole minority is overridden by the rest. Model only, with independent refusal, and the 10% echo DIFF cells are the only attacker it has met.
- **Open: freezing and relay stopped across a mesh, on real nodes.** [Provisional. Before the owner and undecided.] N1 of the daemon re-review, `docs/plans/snowstorm-node/daemon-review.md`, at `8ba132375c`, with 8 nodes on one loaded machine and default limits. **K=7, derived from 8 nodes and no sample-size flag, not logged,** at which no hostile peer is tolerated and one crash turns rounds off (§8.1). So it isn't the settled K=37, and thresholds at K=37 aren't known. **It ran against core contract v5.7,** and hasn't been rerun on v5.8 to this text, so it tests neither the minimum time nor the frame rule. Half the runs had a partition first, including the 11 of 11 below, though the run with no partition also had honest bodies only on the sender. States are read 60 s after a block. **This contract doesn't adopt the refuser vote above, and it doesn't state this stop as an accepted limit.**
  - **Sequence A, about 500 conflict pairs,** cheap for an attacker. Frozen counts and cuts stopped, on all nodes or some: over 4 runs on the clean build, 1 fully stuck, 1 with one node stuck, 2 slow. 100 and 250 pairs didn't trigger it, one run each. Raising the per-donor limit of §1.5 item 11 to `H` left none stuck in 4 runs, which names the trigger. That limit exists to bound a donor, so it doesn't show the fix. **The refusal here is mostly `hold_budget`, about 1,500 to 1,900 per node:** no mark, no denial bit, and with one tracked spender no clock, so no bound applies, and hold backoff stops discovery fetches. `HoldSpaceAvailable` didn't rescue it, since no room appeared. So a node's root lacks a body holders have, with no route back in this contract, and this is the state N1 stopped in. By hand and weakly, `D×64` is 448 at D=7, between the clean 250 and the stuck 500, which would be 2,368 at D=37, though held counts were only 78 to 289. It needs a run at a larger D. The conflict flood cleared within two blocks in one run.
  - **Sequence B, an honest chained burst with no conflict,** 200 chains on one donor. 5,000 and 7,000 ran clean. 8,500 stuck 4 nodes at 5,700 and others at 7,614, and 10,000 stuck. Bodies were refused for the tip after a fetch deadline or a waiting cap of 4,096, and those two aren't separated. A 30 s timeout refused 0 in one run and 5,977 in another. 10,000 independent transactions ran clean. The hold budget wasn't involved, so the control above doesn't cover this, and whether it's the same mechanism isn't established.
  - **Relay stopped too.** With exclusive mode on, unrelated transactions stayed on the sender, 11 of 11 in one run. §1.5 item 13 addresses this. Admission at a receiver may also end `local_rejected` marks, so it could help sequence B's freezing, but that hasn't been tested.
  - **Recovery isn't always one tip.** After one block, some runs had everything frozen, and two were still split 40 s later, when watching stopped.
  - **In the core.** A node whose peers assert a body it refused never sees its own root, so no freeze comes. Peers asserting the body means no FINAL-out, so `W` doesn't empty and no cut comes. The node's Q32: one anchor and 8 peers asserting one refused body ran 240 rounds with `cuts_performed` at 1 and a later unrelated body open throughout. A FINAL-in item with no body vetoes a freeze as well, by reading. §7.5 bounds that per record, but a later claim can make a new record once a backoff clears, so it isn't shown to be bounded overall.
  - **Not established.** Thresholds on a real network, K=37, and whether any stall rule helps. A cut on stall hasn't been modelled, and it couldn't give a denied node its peers' root.
- **Liveness against hostile peers: the model supports about 10%, not 20%.** [SIM] All figures are the simulation model (K=37, N=200, full mesh, one tick per round unless stated, no packet loss), not node evidence. The first three rows are the earlier conflict-free sweep, 3 seeds per cell, frozen fraction for reversed hysteresis `t_in=24, t_out=19` with cap 2 and gate 31, at arrival rates of 1, 10 and 100 per tick. The last row is `v6b`, the corrected model with a lone body under hysteresis, at rates 1 and 10, with one double spend. `v6b` has 2,480 runs:

  | Hostile share | Echo | Contrarian | Random guess over `A` | NO | Silent |
  |---:|---|---|---|---|---|
  | 10% | 1.00 | 1.00 | 1.00 | 1.00 | 1.00 |
  | 15% | 1.00, latency to 25 | 1.00, latency to 155 at spread 5 | 1.00, then 0.41 to 0.86, then 0.28 to 0.43 | Not listed here | Not listed here |
  | 20%, no conflict | 1.00, latency to 38 | **0.25, 0.06, 0.01** | **0.30, 0.07 to 0.20, 0.01 to 0.40** | 1.00, latency to 179 | 1.00, latency to 121 |
  | 20%, with a pair: worst seed | MATCH .961, DIFF .064 | **.03, a total stall** | **.04, a total stall** | .03 | 1.00 |

  **At 10%,** `v6b` ran nine attackers: echo MATCH and DIFF, NO, contrarian, per-poller contrarian, silent, two balancers and random guess. No seed fell below .9, and the lowest cell mean is .993. **So it isn't strictly 1.000 with a pair.** Off-chain runs: 7 of 720. Two-sided freezes: 0 of 720. Without a pair, every seed froze 1.000. The v4.5 rules gave 0.88, 0.85, 0.47 at 10% and 0.29, 0.07, 0.01 at 20% (worst attacker, averaged over spreads; the worst single spread gives 0.72, 0.65, 0.27 and 0.26, 0.06, 0.01). **No tested rule survives 20% for liveness.**

  **At 20%,** contrarian and random guess stall everything, with or without a pair: .25 and .31 at rate 1, .03 and .06 to .11 at rate 10. The other seven votes freeze 1.000 without a pair. With a pair, they have rare near-total stalls: 1 to 5% of seeds in each affected cell, with worst seeds of .03 for NO, .06 for echo DIFF, .07 for a balancer and .13 for per-poller contrarian. Silent and echo MATCH had none. So reversed hysteresis cures echo without a conflict, and mostly with one.

  **The earlier NO and silent stalls at 20% were a model error,** which treated a lone body as a conflict item where §8.2 puts it under hysteresis. A real form remains under the contract: a body held only in `U` isn't disclosed, so nodes differ in whether they know of a conflict, and with 20% silent the margin to 62% support is 18 points, so a lasting minority root can stall the rest.

  Rejected, with reasons in the simulation lane's report: MATCH casts no item vote (DIFF echo defeats it), IN-biased thresholds, accept voting, and a deadline for every item.
- **There is no safety claim at 20%, beyond the per-node ones below.**
  - **A node never holds conflicting bodies in `O ∪ W`.** Argued, by §8.5. It also holds at any hostile share.
  - **Two nodes freezing opposite sides of a double spend.** Not ruled out, **and it happened at 20%, so "no two-sided freeze" isn't true at 20%.** §8.8 bounds no split. On the corrected model, `v6b` has 1 in 1,760 runs at 20%, a balancer at rate 10, and 0 of 720 at 10%. **`v5a`'s denied cell, 30% of nodes denied a slot under v5's rollover mark, had one too: 1 node on one body and 28 on the other, with no attacker.** With no denial and no attacker, 0 in the honest cells of `v5a`. That's a coordination failure, not a consensus failure: each node's own set stays conflict-free, and no invalid block follows. The earlier 7,108 flip runs were on the model with the lone-body error, so they aren't used here. Rows of other results that don't print this count aren't evidence either way.
  - **Fabricated bodies can't be forced IN.** Argued: `W` holds only bodies a host tracked after validation, and a fabricated ID has no body. Also simulated: none froze at any node, and none reached FINAL-in, in any run.
  - **A valid body that many honest nodes refuse.** Not ruled out. At 20% hostile, `t_out=19` needs about 12 of about 30 honest votes, so a body held by about 40% of honest peers can move IN by calculation. In the model at 24/19, such bodies froze at up to 7.89% of node-body pairs (`hold` .95, rate 0.2, no attacker), against the 3.9% found earlier under 25/19 and 26/19. The stall this causes is the open defect above.
  - **Prefix splits.** At 20% echo, `off_chain` appeared at 26/23 (4 runs of 36), 26/19 (1 of 615) and 28/21 (1 of 54). At 24/19, the conflict-free cells at 20% had none (90 runs), and 30% echo had 4. On the corrected model with a double spend, `v6b` has 7 runs off-chain at 10% and 17 at 20%, with at most 15 nodes off-chain in a run. Several other runs ended with more than one chain and `off_chain` 0, which means different lengths at the end of the run.
- **Small networks.** [D19] Two stalls found on a node at K=D, both lasting to the tip with no attacker, are resolved by rules that have run on no node: the half-split lock (§8.2) and deafness to slow peers (§6.9). Scratch patches cured them, on v4.3 and in the scenarios tried. The node review's trials at K=D are the test.
- **What the exact candidate has run.** [SIM] `v5a`, `v5b` and `v6b` run 24/19 with holding, preferred member, cap 8 and bound 30. With no attacker and no denial (`v5a`, 10 seeds per cell): frozen 1.00, no two-sided freeze and no off-chain run, at splits from 50 to 90%, with repeated splits every 100 ticks, and with per-message loss to 10%. That's model evidence for a rule with a rollover mark. The mark to the tip, the lifts of §8.5 and the activation of §7.1 row 2 aren't in those runs. Nor is §8.5's blocking of a stored-OUT loser, so the model isn't the exact candidate on that either, though a patched copy didn't change these figures (§8.5). K=37's `t_in` and bound are the ones it ran.
- **Open items, none of them claims.** Sparse topology. Tick synchrony: the model's events are limited to ticks. Three-way conflict sets. Chains under flips. Any K but 37. K following `D` down (§8.1), which only a review toy has run. Echo with partial knowledge against these rules: an echo attacker can learn part of `W` by polling, and that was run only on v4.5's rules, where accuracy of 0.5 to 0.6 at 20% gave 0.01 to 1.00. Hold limits, spam rules and repair have no simulation result used here, §6.11's catch-up has only `v6n2`'s model runs, and no node has run any of this.
- **A losing node needs a path to the winner.** [SIM] Model, K=37, N=200, 5 seeds per load cell, 600-round horizon, full mesh, random refusals. Frozen fractions of the pair and of unrelated traffic:

  | Flow | Result |
  |---|---|
  | No holding as the only rule | From 70% up, the minority froze nothing unrelated in 600 rounds. Winning doesn't release the side refusing the winner |
  | No holding, repeated independent splits every 100 rounds, rate 10 | At 80% the majority freezes only 0.254 and the minority 0.106, since each pair strands a different 20%. This is the realistic case for repeated double spends |
  | No holding, 10% loss | No side freezes the pair at any split up to 80%, and unrelated frozen is 0 from 60% up |
  | Counterfactual: the loser replaced in the base flow, rate 10 | Pair on 0.91 to 1.00 of both sides at all splits, t90 3 to 12 rounds, unrelated 0.89 to 0.98. 10% loss: t90 10 to 32, unrelated 0.88 to 0.96. Repeated splits, fixed or independent: unrelated 0.97 to 0.98 on both sides. Weakest: 50/50, 3 or 4 of 5 seeds fully frozen |

  **The counterfactual isn't this flow.** It replaced the body in the model's one set at a majority preference. This contract holds the body and drops the loser after a freeze. `v5a` runs both bodies tracked, and the entry above gives its clean cells, but the model has no mempool step, so §1.5 item 12 itself isn't run. Holders are assigned per node at random, so each row is its nominal split ±3 points at N=200. The model has no retry within a round, so "10% loss" per message is 19% per slot. Other gaps: an unresolved model gap at 80% and 5% loss, where the simulation's t50 is 1331 against 52 from the calculation.
- **Double spends: the model's result.** [SIM] With holding, preferred member, cap 8 and a bound of 30 rounds, at 25/19 and 26/19, everything froze (1.00), with one final prefix and no two-sided freeze, under 20% echo at starts of 50/50 and 65/35 (48 runs, with 24 more honest; rate 10, spread 5, fetch lag 1 and 3). With a bound of 50, one run of 72 ended at 0.16 with two final sets. **The bound's need at 24/19 isn't shown:** in `v5b` the mark fires 0 to 0.2 times per node. The no-bound cells at hand had cap 0 and no preferred member, so they don't test the bound alone, and 25/19 and 26/19 cells with no bound read .16 to 1.00. It does matter under denial, in the table below. A round's duration can double during a contested phase, to 16 s, so 30 rounds can take minutes, about a tip. An attacker gets one split per tip for one pair. After a rollover an unmarked pair's counters start again from zero, while its clock runs on.
- **Hold denial doesn't fail safe.** [SIM] A denied node has no way to match holders, since §8.6 scores only an exact root and theirs contains the winner. Model, K=37, N=200, rate 10, 10 seeds per cell, denial for the whole run, no attacker, on a review's copy of the simulator:

  | Denied | Start | v5's rollover mark: frozen (worst) | Mark to the tip: frozen (worst) | Mark to the tip: off-chain, more than one final set, two-sided, of 10 |
  |---:|---:|---|---|---|
  | 10% | 50 | Not run | .905 (.866) | 0, 10, 0 |
  | 30% | 50 | .627 (.098), **one two-sided freeze** | .873 (.098) | 5, 6, 0 |
  | 30% | 65 | .658 (.098) | .873 (.098) | 5, 6, 0 |
  | 30% | 80 | .831 (.098) | .890 (.098) | 5, 6, 0 |
  | 50%, 70% | 50, 65 | Not run | 1.000 (1.000), pair frozen nowhere | 0, 0, 0 |
  | 100% | 50, 65 | .111 (.104) | 1.000 (1.000), pair frozen nowhere | 0, 0, 0 |
  | 100% | 80 | .811 (.761) | 1.000 (1.000) | 0, 0, 0 |

  **These cells are the case where a denied node holds only its own side.** **The tip mark fixes only the all-denied end.** There the pair freezes nowhere, everything else freezes, and the pair waits for a block. **Partial denial stays bad under either mark.** At 10%, the denied nodes freeze nothing more, which is the .905. Around 30%, holders' support falls to about 70%, which the calculation below prices at 292 rounds, and some seeds stall everyone (.098). At 50% and up, nobody reaches `a` with the pair in the root, the bound marks everyone, and all go on without the pair. So denial hurts most between about 10% and 40%. No attacker cell got worse under the tip mark at 10% and 20% (20 runs per attacker and share). The exits of §8.5 aren't in these runs.

  **Denial by routes, from `v6n1`.** Model, K=37, N=200, rate 10, 10 seeds per cell, 5 to 50% of nodes, with and without the model's catch-up, no attacker votes, no node.

  - **The fourth body: closed.** Under v5.1, an attacker spending its own outpoint four ways could disclose the fourth only to chosen nodes, which refused it and marked the outpoint though they held the others, with no denial exit: as low as .63, with up to 4 of 10 seeds stopping everyone at 20 to 25%. **Marking only outpoints with fewer than two tracked spenders closes this:** 1.000, with 0 two-sided freezes and 0 off-chain runs, over 320 runs. Such nodes vote on a real conflict set under the bound. A fourth body stays out of reach at nodes that refused it, and only the attacker can make one. §7.3's two-input form is closed by the count refusal's list, by reasoning.
  - **Own bodies first: open.** An attacker delivers its own bodies to chosen nodes first, filling their count, and those nodes refuse the winner for the tip, with no mark. It owns every body and chooses when the winner appears, so this takes no timing skill. **The cost is about one outpoint and a connection to each target, reusable next tip if not mined, and it repeats each tip.** A target stops on all traffic until the tip, and falls back on ordinary block relay. Aimed at the losing side, at a 50% start:

    | Chosen nodes | 5% | 10% | 16% | 20% | 25% | 30% | 35% | 50% |
    |---|---:|---:|---:|---:|---:|---:|---:|---:|
    | Frozen, mean (worst seed) | .97 (.93) | .91 (.87) | .85 (.79) | .69 (.12) | .63 (.11) | .99 (.96) | .99 (.94) | .98 (.84) |
    | Seeds stopping everyone, of 10 | 0 | 0 | 0 | **2** | **4** | 0 | 0 | 0 |
    | Chosen nodes' own frozen | .37 | .10 | .10 | .19 | .64 | 1.00 | 1.00 | 1.00 |

    So **up to 16%, chosen nodes stop, at .10, and the rest go on. At 20 and 25% the whole network stalls in some seeds. From 30% it stops working as denial,** because the attacker's own body wins among the nodes it reached. At a 65% start the same route reads .88 to 1.00, with 1 of 10 seeds stalled at each of 10% and 50%. Fixes that fail, by reasoning: a higher count, a count per first donor, keeping the lowest keys, a count that frees over time, no count, and a mark or clock at refusal. Only peers' votes are outside the attacker's control, which is why §7.7 is the one candidate.
  - **A lone body refused for a full `H`: mark or clock is an owner decision.** As written, §8.5 marks at refusal. The alternative starts a clock at refusal and marks at the bound. **Worst mean: mark .450, clock .769.** The mark stalls 2 to 6 of 10 seeds at 20 to 25%, and the clock doesn't. The clock degrades above 30%, to .769 to .812, against the mark's 1.000 with the pair frozen nowhere, with 1 of 10 seeds stalled at 35% and 50%. Off-chain runs: mark 38 of 320, clock 6 of 320. The mark stays because it's pinned, and neither form is shown safe.

  **Off-chain runs by route, and 0 two-sided freezes doesn't mean a clean run.** `v6n1` had 0 two-sided freezes in 2,420 runs and 338 runs off-chain, each pooled with and without the model's catch-up: fourth body closed 0 of 320, v5.1's fourth body 32 of 320, lone body marked 38 of 320, clocked 6 of 320, own bodies first 30 of 160 at a 50% start and 44 of 160 at 65%, and with §7.7's gate 16 and 42 of those 160. In §7.7's cells with attacker votes, 1 of 30 at 10% YES on all, 18 of 30 at 20% YES on all and 9 of 30 at 20% echo DIFF. The listed tallies sum to 236, and the other 102 of the 338 are runs with the bar-`g` gate.

  **Recovery and its limit.** A node denied by a full `H` recovers its fetch when a slot frees (§7.3), with what follows in §6.11's row, and only then. A node denied by the outpoint's count doesn't recover before the tip, with §7.7 off. While denied, it can't vote on a body it can't hold.

  **Filling `H` is also cheap, by hand reasoning, unmeasured, and it isn't the price of denial.** It needs no sybils. The per-donor limit counts only first donors, and cells disclose held bodies to neighbours, who fetch from honest donors, so seeding one node fills others. An attacker aiming at the bad band isn't excluded, since timing limits the spread. With 2 held bodies per outpoint, a fill needs `H/2` outpoints: 16 at M=2048, 512 at M=65536. The 32 MiB limit can be reached sooner. **A held loser never pays a fee,** so fee-rate displacement can't protect a real pair: its held side can bid any rate. Only the mempool side pays, and only if mined, about 3 to 100 kB at the floor fee per fill. A fill only has to be full when the target arrives. Held losers come free as they reach FINAL-out, about 60 rounds in `v5a`, so keeping `H` full costs about `H/2` fresh outpoints per 60 rounds, and the one-shot limit resets each tip. For illustration, at 1 s rounds and a 10-minute tip that's about 160 outpoints at M=2048 and 5,120 at M=65536, reusable next tip if not mined. **Denial of chosen nodes is within reach of anyone with one output and connections to them.**

  **Exhausting the mark table has a price, and removes the bound's mark.** By hand: 16M records at the default need 16M outpoints spent by two tracked bodies or listed in a refusal, about 53 pairs of 32 MiB bodies per tip, about 1.7 GB held at each target and the same on the mempool side, about 544 MB of floor-fee block space once for the outputs, and 16M script checks per tip, which the script budget limits and which has no stated value. So it isn't cheaper than filling `H` at default limits. The table has no per-donor share, as `hold_limit` charges no donor. Its derived size at small M hasn't been checked. At the limit, §8.5 applies.

  **The budget route needs no coins.** Bodies spending any public outpoint with a bad signature spend script budget. `hold_budget` sets no mark, so this no longer buys a tip-long mark, but a sustained flood across enough connections keeps a real pair out for as long as it lasts, with the node's own side still in `W` and its root apart. The donor rate limit of §1.5 is a starting value and doesn't stop many connections.
- **Fabricated IDs cost fetches, and did nothing else.** [SIM] Model at 24/19, 240 runs at 10% and 20% hostile: frozen 1.000, apart from the known 20% contrarian stall, and no fabricated body reached FINAL-in or froze. The cost was 600 failed fetches per node over 600 ticks. That rate comes from how the model's attacker is written, so it isn't a limit. Per-donor quotas bound this per connection, not for connections in aggregate.
- **Spam through holding is bounded, not free of cost.** A held body enters `A`, so cells disclose it to every polling neighbour, and later hops are charged to honest donors. A loser never pays a fee. The one-shot limit bounds this to 3 bodies per outpoint per tip network-wide, so total traffic scales with outpoints the attacker controls, and `H`, fee-rate eviction and the script budget limit each node. Denial through a full `H` stops the denied node freezing, as above. None of these numbers is measured. **A stranger's transaction can't be evicted through a drop without its key,** by hand reasoning, unless policy lets a third party malleate its witness: a variant needs only the same TxId and passes consensus and policy. If any standard script is malleable, a third party could also make that transaction a conflict set and get it marked for the tip. Script policy hasn't been examined for this.
- **Cut rules have gaps.** [SIM] 5040 model runs of variant B, K=37, N=200, 5 to 10 seeds per cell. The cut limit never fired in the unforced sweep, so that sweep isn't evidence for it, and it stays as a bound. Events were limited to ticks, empty cuts were forced with one seed per cell, and the real rate of empty cuts is unknown.
- **A node apart from its peers.** [D15] By hand trace, §6.11 brings back a node that froze a subset, or that holds a compatible extra its peers select, in a quiet network, and a loser who hasn't frozen. **In the model with no loss, a subset also converges under traffic at shares up to 30%; at 19% per-slot loss, a 30% subset stalls everyone** (§6.11). That relies on peers sharing batch boundaries, which a full mesh may flatter, and it's model only until a node runs it. **A node that froze the loser, a node denied a body and a superset whose extras nobody selects freeze nothing more, on any traffic, unless at least `a` peers share their root.** Roots cover the whole set, and only an exact match scores. The first waits for the next tip, for the reasons in §6.11, and a large enough share of them stops the winners too. A node denied by a full `H` can recover when a slot frees, and one denied by the outpoint's count waits for the tip. Bodies still reach them by host relay, they can mine by ordinary selection, and batches stay valid and immutable. `prefix_isolated_rounds` counts the prefix condition. Hand reasoning, apart from the denied cells above. A hostile or absent peer can delay all of it. The rate of `> K-a` entries at a hostile share is by calculation about `1e-5` per round at 20%, and 36% over 600 rounds at 25%, which only slows a node for one epoch.
- **Why holding exists: a split without it stalls the network.** [D6] [SIM] A node that can't hold both bodies can match only its own side, so support for any root is at most that side's share. Holding removes this where nodes can hold, and it returns at a node denied a slot, whose root lacks the winner. The model's v4.5 flow, with no holding, gave these results (honest, N=200, K=37, 10 seeds per cell, 450 ticks after the pair arrives):
  - **Band at load.** Seeds stall from 55% holders, at least half stall from 58% to 72%, and every seed stalls at 65-70%. K=32 has the same shape, so changing K within this range won't remove the band.
  - **Above the band the minority stays stuck.** At 75-80% holders, the majority freezes the conflict body at 0.97 to 1.00 of nodes, while the minority's background fraction stays at about 0.156. Nothing in that flow brings that side back. §6.11's first row is the answer here, and `v5a` supports it in the model where the node can hold a body.
  - **Even splits lose the pair.** At 50%, and at 55% with no other load, the conflict body freezes nowhere and everything else freezes everywhere. This follows from §§6.6 and 8.2 without holding: about 49% YES makes nodes shed their side through NO votes. With a common body, `W` becomes that body and it can freeze. With only the pair, `W` empties and nothing freezes (§8.7). So the earlier claim that an even split stops everyone holds only in the second case.
  - **The cost isn't rounds to freeze the pair.** The rest of the traffic waits on it, and the floor at load is about the share frozen before the pair arrived, which is why the tables below understate the stall.
  - **Gaps.** Honest peers only, no loss, full mesh, independent refusals and fetch lag 1. Holders are assigned at random, so a nominal split is ±3 points at N=200. Seeds in these cells either stall or don't, so a cell's mean is a poor summary near the band's edges. "Stalled" means under 0.9 frozen by the end of the run, not proven permanent.

  More generally, a root needs enough support to freeze, whatever keeps support low. These are calculated expected rounds to freeze in the large-population limit, assuming independent `Binomial(K,p)` support on a stable root, for the K named in each row, under the `T_r` of §8.3. They are calculations, not measurements:

  | Agreeing fraction `p` | 65% | 70% | 75% | 80% |
  |---:|---:|---:|---:|---:|
  | Expected rounds to freeze, K=32 | about 3.3 million | 686 | 24 | 8.9 |
  | Expected rounds to freeze, K=37 (default) | about 1.7 million | 292 | 18 | 7.4 |

  At 1 s per round (unmeasured) and a tip of a few minutes, that means freezing at large populations practically stops below about 70% at K=37 and about 72% at K=32.

  **Small populations do not follow this table.** §8.1 draws distinct peers, so support is hypergeometric. A node with `D>=K` and `s` supporters always sees `y >= K-(D-s)`, so **a minority of at most `K-a` peers (14 at K=37) cannot stop a freeze**, though it can delay one: every round succeeds, and the majority side freezes within `R` rounds, 263 at K=37. Below the configured K, K is `D` (§8.1) and `y=s` exactly, so a side either freezes or never does. A minority side with `s<a` never freezes. Just past the boundary the same split is far worse than the table, because `y` is capped close to `a` and scores little per round. These are calculations over the built-in table at K=37, for `floor(0.65D)` supporters, every peer answering on a stable root:

  | Peers `D`, supporters `s` | 39, 25 | 40, 26 | 41, 26 | 64, 41 | 100, 65 | 1000, 650 | Binomial limit |
  |---:|---:|---:|---:|---:|---:|---:|---:|
  | Expected rounds to freeze | 263 | 263 | 1.2·10^19 | 5.7·10^14 | 2.8·10^9 | 2.8·10^6 | 1.7·10^6 |

  Rounding of `s` also moves individual populations at higher fractions: at 70%, `D=64` (44 supporters) gives about 3250 rounds against the limit's 292. So at `D` from 37 to 40 a stable 65/35 support split freezes the majority and stops the minority, and 263 rounds may still exceed a tip. From `D=41` upward it stops both sides, in these calculations. The attacker's cost for a double spend is one self-signed transaction with two valid witnesses split across the network, and it can be repeated every block, so holding and §8.5 matter. The effect of any stall is lost coordination, not an invalid block: ordinary relay and block validation are unaffected.
- **Ground short-ID collisions cost repair work.** [D16] A 64-bit short ID can be ground, at an estimated 2^32 hash-pair evaluations per tip, not measured. Two bodies with one short ID are invisible to the sketch, so nodes holding different bodies reach equal IDs with different roots. §8.5's bucket rule and §6.12's repair address this, by hand reasoning only. A node that lacks both the trigger and a sample reaching `a` stays apart until the tip, as can a minority of up to about 30%. An attacker can grind `TxKey` to pick the default body of its own pair. `same_ids_different_root` makes the condition observable. A hostile share can hold repair capacity: `root_vote` is free, 7 of 37 slots beat the threshold of 5 each round, and with few honest reporters hostile ones take most of the 4 slots, each for up to about a minute. That's bounded and has no safety effect, but a real collision can wait many minutes. Hand reasoning. Neither case produces an invalid block, and ordinary relay applies.
- **No proof of holdings.** Root votes, proofs and lists are peer assertions. A finite sketch is not an injective proof for arbitrary sets.
- **Disclosure can delay.** Recovery can revise `W` and restart confidence, so repeated disclosure of valid current-epoch members that gain a majority can delay agreement. Fabricated IDs cannot enter `W`. While idle, a peer can cause cuts earlier than `U` would otherwise accumulate, at a cost of batch size [SIM]. Catch-up and repair add bounded responder work and polls that a hostile peer can cause.
- **Withheld bodies.** Probation limits assumption chains and does not guarantee delivery. Fetch liveness for a body the host refuses is not promised. Donor quotas are charged to honest relayers of hostile bodies, apart from the uncharged rows of §7.3.
- **Failure-mark exhaustion needs many PeerIds, not one, but connections are cheap.** Quotas stop one connection from suspending recovery, but reconnects are new PeerIds, so the ceiling is reachable by connection churn unless the host limits it.
- **Refusal marks can mute an honest peer for a tip.** A split that makes a node refuse what a peer relays uses up that peer's quota at that node until the next tip. This is unreported (§12).
- **Slow fetches can fill `P`.** Eight connections at the per-donor limit can fill `P` with slow fetches until host timeouts.
- **Latched K.** K lowered by a connection loss stays low until the next rollover, performed idle cut or tip, so a small K's slow runs can persist after peers return. A brief loss of most connections leaves K low whatever `D` returns to. A review toy with fixed K and 7 hostile of 44 peers froze 1.00 at K=20, .96 at K=12 and .01 at K=8. The likely recovery is items going OUT, `W` emptying and an idle cut relatching, which the toy can't show. K follows `D` down and never below 7, so a latched K is never above `D`, and a sample is never short. A review toy: at D=24 with one silent or NO peer, K=37 froze 0.00 and K=D froze 1.00 in 2 rounds, and at 19% per-slot loss with `D` from 24 to 32, K=D froze 1.00 in 15 to 22 rounds. The toy has no conflict sets or cuts, and the simulator's K is fixed. With peers fewer than K and any fault, a K near the floor has little margin, and §8.1 says what each K tolerates.
- **§13's simulator cells need a rerun.** [SIM] The sequential attacker, the floors and the dead zone have now run (§8.2), and chains under flips ran 2,160 runs with no two-sided freeze and 9 off-chain (`an_fc.txt`), with no comparison of §8.5's closure rule on and off, so that question isn't answered. Every other simulator figure in this section ran without §8.2's conflict-rule fallback. It acts only with abstentions, and only below `a`, so cells with no abstaining nodes should change little, but a review's lock-step model, which isn't this simulator, showed differences at N=200 with 40 silent peers and in an echo cell that went from 4 of 10 seeds on one side to 9. **Read this section's conflict, denial and attacker figures as v5.5's until the rerun.** Below K=7 nothing here applies, and the simulator's K is fixed. §5.4's pacing, §8.5's bound and its closure rule are also not in those runs, though K=37's bound hasn't moved. Those cells don't have §8.2's sequential attacker. **§5.4's hold hasn't run on the simulator.**
- **A cheaper two-sided freeze under selective reply delay, open for the owner.** §8.2's fallback lowers the hostile count for a two-sided freeze when an attacker can delay chosen replies, at K=37 and N=38 from 10 to 7 at the default floor and 3 at floor `a`, in a review's model and the simulator, with an omniscient attacker. The default floor is provisional and doesn't resist that attacker, and at K<D its cost is unresolved. Arrival spread, traffic and partial sight of preferences each make the attack much harder (§8.2). Whether that attacker is in scope is the owner's decision, and this contract has no normative adversary model.
- **A dead zone in the conflict rule, closed only at or below 20% silent.** Without §8.2's fallback, no counter moves when each side has at most `floor(K/2)` answering nodes, at any D, and it reaches K=37: 18:18 with 2 silent, 18:15 (55%) with 5, and 18:10 (64%) with 10. In the model, networks of about 45 nodes or fewer reach it, whatever D is, and it thins out above that. The scratch node reached it at K=37 from lopsided starts, at a low rate (§8.2). v5.5's statement that this needs D of exactly 37 and an exact 18:18 split was wrong. **At the default floor it returns above 20% silent:** K=37 with 9 silent has the pair contested at every node in 5 of 10 seeds, as v5.5 did (§8.2).
- **Peer selection: two-sided freezes on clustered meshes with no attacker, open for the owner.** [SIM] Model only, K=37, `sim_v22`, without this version's fallback, pacing or closure rule. With the fallback, on the same cells up to `inter` .5, the count moves from 247 to 255 at floor 30 and 279 at floor `a` (§8.2). `inter` is the share of a node's edges that leave its community, with 2 to 8 communities, N=200 and 1000, and D from 40 to 300. Runs with a two-sided freeze, pooled:

  | `inter` | .05 | .1 | .2 | .3 | .4 | .5 | .6 and up |
  |---|---:|---:|---:|---:|---:|---:|---:|
  | Pair assigned at random | 82 of 540 | 120 of 960 | 72 of 540 | 9 of 960 | **0** of 540 | 0 of 960 | 0 |
  | Two random origins | | 53 of 180 | | 11 of 180 | **0** of 180 | 0 of 180 | 0 |
  | Split forced by community | | 147 of 180 | | 17 of 180 | 5 of 180 | 8 of 180 | **0** |

  **So they stop at `inter` of .4 for independent starts and .6 for forced splits,** within these cells, with a 95% limit of about 11% for each 30-run cell. Single cells reach 30 of 30, and the minority reaches about half the network. Each community tends to freeze the side most of it saw first: 836 of the 1028 communities that froze one side in those runs. Between about .2 and .5 there's a stall too, with frozen means as low as .17 at N=200, D=40, 2 communities, `inter` .2. A random regular graph had none in 100 seeds per cell. **An addrman-shaped mesh had none:** N=200 and 1000, 20, 37 or 64 outbound with reach of 1, .5 and .3, its generator holding `D` to at least 37, 0 of 1620 conflict runs and 0 of 900 runs without a pair, frozen .995 or better. **Reaching `D>=37` takes about 20 outbound,** by that lane's estimate, on that generator, where 20 outbound gave a mean degree of 46 to 64. This contract adds no rule for peer selection, and the owner decides whether it should. Sparser meshes and an attacker choosing edges haven't been run on this.
- **The bound can outlast a tip.** It's in rounds, and at full growth it took 305 s at K=37 and up to 993 s at K=10 on a node (§8.8). If the tip interval is shorter, the bound never fires in that tip.
- **`contested_min_time` hands an attacker more rounds on a fast network, untested.** §8.5 gives its 2 s, its evidence from one regtest shape, and why it stays small. No attacker has run with it on a node, in a model or on the simulator.
- **A node that retired a child its peers froze can't rejoin until the tip,** by hand trace only (§6.11). No rule here addresses it, and the rate without an attacker is unknown.
- **A child can reach FINAL-in on a losing side.** §8.5's closure rule narrows this and doesn't remove it, with a hostile share or a withheld body.
- **Open, for the owner: the lower `TxKey` is favoured when margins are level.** A node on the higher key flips after one round, and a node on the lower key doesn't. In a review's K=37, N=200 model, a 50/50 start went to the lower key in all 10 seeds. So grinding `TxKey` reaches further than the short-ID limit above says, where it only picks a pair's default body. Model only.
- **Open arrivals are invisible to reconciliation until a cut.** Discovery can wait while an epoch is unfinished. Host relay is separate.
- **No Sybil resistance.** The population is connections, so inbound peers can inflate `D`. The `pollable` flag is a host policy hook, not a defence proof.
<!-- snowstorm-core-normative:end -->


## 1. Executive Summary & Pseudo-Consensus Philosophy

This historical section and its subsections are preserved unchanged in [Snowstorm superseded designs](research/snowstorm-superseded-designs.md); the normative reconciliation-core specification above replaces them.

## 2. Why Snowstorm is *Pseudo-Consensus*

A foundational architectural principle of Lotus V2 is the strict boundary between **Hard Consensus Validity** and **Snowstorm Pseudo-Consensus Coordination**.

### 2.1 Hard Consensus Invariance (`consensus.md` C01–C28)

The prior description is preserved unchanged in [Snowstorm superseded designs](research/snowstorm-superseded-designs.md); use the normative core contract above for current reconciliation semantics.

### 2.2 Incentive Compatibility: Why Participation is a Strict Nash Equilibrium

The prior description is preserved unchanged in [Snowstorm superseded designs](research/snowstorm-superseded-designs.md); use the normative core contract above for current reconciliation semantics.

### 2.3 Three-Stage Block Reception Pipeline (`Stage 1: Cached Layer Match` $\to$ `Stage 1.5: 1-RTT Peer Miniblock Delta` $\to$ `Stage 2: cmpctblock`)

The prior description is preserved unchanged in [Snowstorm superseded designs](research/snowstorm-superseded-designs.md); use the normative core contract above for current reconciliation semantics.

### 2.4 System, Network, and Adversary Model

The prior description is preserved unchanged in [Snowstorm superseded designs](research/snowstorm-superseded-designs.md); use the normative core contract above for current reconciliation semantics.

## 3. Resolving the Set-Reconciliation Trilemma

This historical section and its subsections are preserved unchanged in [Snowstorm superseded designs](research/snowstorm-superseded-designs.md); the normative reconciliation-core specification above replaces them.

## 4. Mathematical & Wire Specification of `RatelessMiniblock`

This historical section and its subsections are preserved unchanged in [Snowstorm superseded designs](research/snowstorm-superseded-designs.md); the normative reconciliation-core specification above replaces them.

## 5. Multi-Peer Coupled BCH Peeling & The Six Formal Theorems

This historical section and its subsections are preserved unchanged in [Snowstorm superseded designs](research/snowstorm-superseded-designs.md); the normative reconciliation-core specification above replaces them.

## 6. Epoch Crystallization State Machine, Hypergeometric SPRT Confidence & `BatchId(E)` Conflict Quarantine

This historical section and its subsections are preserved unchanged in [Snowstorm superseded designs](research/snowstorm-superseded-designs.md); the normative reconciliation-core specification above replaces them.

## 7. Complete 16-Pass Adversarial Red-Team Matrix

This historical section and its subsections are preserved unchanged in [Snowstorm superseded designs](research/snowstorm-superseded-designs.md); the normative reconciliation-core specification above replaces them.

## 8. Benchmark Summary

This historical section and its subsections are preserved unchanged in [Snowstorm superseded designs](research/snowstorm-superseded-designs.md); the normative reconciliation-core specification above replaces them.

## 9. References

1. **[Vermorel, Séchet, Chancellor, & van der Wansem 2018]** Joannes Vermorel, Amaury Séchet, Shammah Chancellor, and Tomas van der Wansem, *"Canonical Transaction Ordering for Bitcoin"*, June 12, 2018.
2. **[Vermorel, Séchet, Chancellor, & Cox 2018]** Joannes Vermorel, Amaury Séchet, Shammah Chancellor, and Jason Cox, *"Merklix Tree for Bitcoin"*, July 2018.
3. **[Chancellor 2026]** Shammah Chancellor, *"Adaptive PoW Monetary Policy Without Oracles: A Constructive Mechanism for Pseudo-Stability via Work-Coupled Tail Emission and Burn"*, Lotus Network Technical Paper, 2026.
4. **[Merkle 1987]** Ralph C. Merkle, *"A Digital Signature Based on a Conventional Encryption Function"*, in *Advances in Cryptology — CRYPTO '87*, Lecture Notes in Computer Science, vol. 293, pp. 369–378, Springer, 1988.
5. **[Minsky, Trachtenberg, & Zippel 2003]** Yaron Minsky, Ari Trachtenberg, and Richard Zippel, *"Set Reconciliation with Nearly Optimal Communication Complexity"*, *IEEE Transactions on Information Theory*, vol. 49, no. 9, pp. 2213–2218, September 2003, DOI: `10.1109/TIT.2003.815784`.
6. **[Dodis, Ostrovsky, Reyzin, & Smith 2004/2008]** Yevgeniy Dodis, Rafail Ostrovsky, Leonid Reyzin, and Adam Smith, *"Fuzzy Extractors: How to Generate Strong Keys from Biometrics and Other Noisy Data"*, in *Advances in Cryptology — EUROCRYPT 2004* (extended version in *SIAM Journal on Computing*, vol. 38, no. 1, pp. 97–139, 2008; introduces BCH syndrome decoding / PinSketch).
7. **[Luby 2002]** Michael Luby, *"LT Codes"*, in *Proceedings of the 43rd Annual IEEE Symposium on Foundations of Computer Science (FOCS)*, pp. 271–280, November 2002.
8. **[Shokrollahi 2006]** Amin Shokrollahi, *"Raptor Codes"*, *IEEE Transactions on Information Theory*, vol. 52, no. 6, pp. 2551–2567, June 2006, DOI: `10.1109/TIT.2006.874390`.
9. **[Goodrich & Mitzenmacher 2011]** Michael T. Goodrich and Michael Mitzenmacher, *"Invertible Bloom Lookup Tables"*, in *Proceedings of the 49th Annual Allerton Conference on Communication, Control, and Computing*, pp. 792–799, September 2011 (`arXiv:1101.2245`).
10. **[Corallo 2016]** Matt Corallo, *"BIP 152: Compact Block Relay"*, Bitcoin Improvement Proposals, May 2016.
11. **[Ozisik et al. 2019]** A. Pinar Ozisik, Gavin Andresen, Brian N. Levine, Darren Tapp, George Bissias, and Sunny Katkoori, *"Graphene: A New Protocol for Block Propagation Using Set Reconciliation"*, in *Proceedings of the ACM Special Interest Group on Data Communication (SIGCOMM)*, pp. 303–317, August 2019.
12. **[Naumenko et al. 2019]** Gleb Naumenko, Gregory Maxwell, Pieter Wuille, Alexandra Fedorova, and Ivan Beschastnikh, *"Erlay: Efficient Transaction Relay for Bitcoin"*, in *Proceedings of the 2019 ACM SIGSAC Conference on Computer and Communications Security (CCS)*, pp. 817–831, November 2019 (`arXiv:1905.10518`).
13. **[Chawla et al. 2019]** Nakul Chawla, Hans Walter Behrens, Darren Tapp, Dragan Boscovic, and K. Selçuk Candan, *"Velocity: Scalability Improvements in Block Propagation Through Rateless Erasure Coding"*, in *2019 IEEE International Conference on Blockchain and Cryptocurrency (ICBC)*, pp. 447–454, May 2019.
14. **[Rocket et al. 2019]** Team Rocket, Maofan Yin, Kevin Sekniqi, Robbert van Renesse, and Emin Gün Sirer, *"Scalable and Probabilistic Leaderless BFT Consensus through Metastability"*, `arXiv:1906.08936`, 2019.
15. **[Babel et al. 2023/2025]** Kushal Babel, Andrey Chursin, George Danezis, Lefteris Kokoris-Kogias, and Alberto Sonnino, *"Mysticeti: Low-Latency DAG Consensus with Fast Commit Path"* (*"Mysticeti: Reaching the Limits of Latency with Uncertified DAGs"*), `arXiv:2310.14821` / *Network and Distributed System Security Symposium (NDSS)*, 2025.
16. **[Yang, Gilad, & Alizadeh 2024]** Lei Yang, Yossi Gilad, and Mohammad Alizadeh, *"Practical Rateless Set Reconciliation"*, in *Proceedings of the ACM SIGCOMM 2024 Conference*, pp. 186–205, August 2024 (`arXiv:2402.02668`).
17. **[Nakamoto 2008]** Satoshi Nakamoto, *"Bitcoin: A Peer-to-Peer Electronic Cash System"*, October 2008 (`https://bitcoin.org/bitcoin.pdf`).
18. **[Oak 2026]** Professor Oak, *"Snowball to Snowstorm: Rateless Set Reconciliation and Probabilistic Mempool Preconsensus for Proof-of-Work Blockchains"*, October 2026.


## Changes

- Archived the complete prior document without changing its bytes; retained the §2 hard-consensus/optional-coordination introduction and §9 bibliography unchanged here. Superseded frame, partition, decimation, degree-3, sizing, streaming, BatchId, Avalanche and SnapBlock sections now point to the archive.
- Replaced the old “implemented & verified” status with the actual specification/contract-authoring state. Historical benchmark, simulator and integration results do not validate this core.
- Resolved §2.1/§5.4 legacy mandatory Merklix root gates in favor of explicit host admission, raw-snapshot Done and separately labelled untrusted RootMatched evidence. Ordinary validation and fallback remain mandatory; root votes do not authenticate bodies.
- Resolved §2.4/§4.1/§5.3 identity conflicts: short IDs use tx_hash only, zero maps to one, collision bodies share one sketch ID, and body-specific removal updates roots without incorrectly changing the ID sketch. Full collision-body dissemination is not claimed.
- Resolved §5 Theorem 2’s legacy sign/count and isolated-projection rules in favor of mixed-sign count-zero pairs, current-reference membership, the S5 check, always-on bounded Pending assumptions and body-failure probation.
- Resolved §6.2’s ξ regularization, M0+8 alternative, imputed abstention, settled-only root and 95%-wave rules in favor of the marked exact support extension, M0+1 clamp, explicit abstention, Lambda>-Btx candidate set and all-or-deadline waves.
- Corrected the integer schedule’s demonstrated index-1 probability conflict while retaining T3’s target, sample count and tolerance. Corrected positive-decode minus-set removal and structural contradictory-cell termination without an iteration cap.
- Defined immutable snapshot candidate/exclusion metadata, logical request versus poll correlation, conservative RTT adaptation, terminal resource/expiry responses, and bounded awaited-admission/body-policy outcomes. These resolve ambiguity before executable-contract freeze.
- Replaced incomplete peer-byte accounting with actual bounded ownership accounting, including Pending, failure tables, donor and snapshot state, Actions and audit storage. The fixed per-peer floor is explicitly counted.
- The mandated root-match shortcut establishes asserted candidate agreement, not unconditional raw-set equality. Finite-horizon threshold calibration does not establish unlimited-height or selected-evidence statistical safety. These limitations remain explicit for evaluation and the paper.
- Artifact review clarification: defined atomic malformed-batch peeler append errors; made live BodyResult enum validation precede ignored-field handling; cancelled in-flight donor fetches on disconnect while preserving already-admitted callback obligations; distinguished caller-owned Stats copies from fully counted compact retained diagnostics; and required ordered committed-decode/model-lifecycle observations for independent reference auditing. No trial counts, retained-state limits or returned-action accounting were reduced.
- Clarified that every prescribed T1–T16 workload retains full per-call independent auditing, while an explicitly selected simulator observation mode may avoid those host-side scans without changing core calls or Actions. Defined deterministic endpoint/bytes/time-only transport hooks for both delivery directions and required explicit separation of reconciliation bandwidth from body-service traffic assumptions.
- Postfreeze correction: resource suspension cancels speculative in-flight work while preserving existing awaiting-admission tokens, reservations and already-supported Pending/confidence until their normal callback or tip reset. The original frozen revision is retained; this separately reviewed correction adds overlap regressions without reducing any existing test count or resource limit.
- User-authorized postfreeze correction: replaced per-height positive-decode history with bounded live fetch, awaiting-admission and actual open-session decoded-plus support; own-removal and copied assumptions do not manufacture decoded provenance. Existing filters, resource limits and all 103 prior cases remain unchanged; paired-history regressions are added separately.
- Contract v2 replaces the marked span. The v1 span is archived byte-exactly. v2 is not frozen, and it neither revalidates nor rewrites v1's historical manifests.
- Separated ordinary admission from reconciliation: the host mempool owns admission, new bodies enter open set U, and an explicit epoch cut assigns dependency-closed, conflict-compatible membership. Verified recovery can revise the working candidate; a frozen batch is never rewritten.
- Replaced `Done`, sessions, continuations, the 68-symbol budget, the continuous support model and predictable wave estimators with one-shot wire v3 polls, REPLY_ABSTAIN, captured round contexts, and one derived success threshold for all roles. Terminal abstentions cast no vote and do not reduce K.
- Added exclusions with an immutable decoding basis, exact byte layouts, `basis_check`, epochs and cumulative overlays, a tip-free commitment function, a sizing policy interface, exact transaction identities and incarnations, a journal overflow and resync event, and bounded historical service.
- Corrected the description of nonces and proofs: they provide correlation and consistency between two endpoints, not third-party authentication.
- Contract v3 replaces the marked span, resolving the independent review of v2. The v2 span is archived byte-exactly. v3 is not frozen. Its decisions are provisional pending owner review, and the idle-epoch rules are subject to simulation.
- Idle epochs: while `W` is empty, discovery does not classify OUT and only affects cut timing; an idle cut returns active-OUT and retired bodies to `U`.
- Replaced the exact-product run rule, which could not be computed at the default K, with a fixed integer score and integer thresholds pinned by a digest. `sample_size` is capped at 128.
- Defined the missing recovery transitions, made the FINAL-in veto and its exits unconditional, and moved voting override out of this version into a non-normative note.
- Added per-donor failure quotas, a latched K, a capped and decaying round duration, a node-wide responder budget and a queryable last error.
- Responders now select state by prefix root. §§5.7 and 13 no longer promise a continuation after a losing freeze, and they state the variant stall and the whole-tip collision cost plainly.
- `TipChanged` is delivered after a reorg settles, resync and overflow staleness were corrected, and the medium and low review findings were fixed.
- Contract v4 replaces the marked span, resolving the independent re-review of v3. The v3 span is archived byte-exactly. v4 is not frozen, every decision is provisional and no owner answer exists yet.
- Corrected the blast radius of a variant or conflict split: it stops the whole network for the tip, not a minority. This is marked as an open owner question, and D6 is otherwise unchanged. Named miner-template lag and receiver parking as local host policies.
- Failure charges reset at the tip, with quota reporting split so that refusals cannot be aimed at honest peers. Pending IDs now register alternate donors. Idle cuts always make records dormant, and a due cut stays due until performed. Awaiting records time out. Decay uses the next sample's normal duration. The run table has one list per scope.
- Sizing inputs lend residual cells and a workspace. Extension work and the per-ID schedule row are counted in §12.
- Contract v4.1 corrects v4 after its verification, with v4 archived byte-exactly. Reply checks that need no reference now precede the peel. Sizing is described accurately: it can change whether a reply decodes, not what a decoded reply votes. The refund on a mid-extension abstention and the bound on cached and staged cells are stated, with extension scoped to the active state. No rule was added beyond these.
- Contract v4.2 corrects v4.1 from the finished math work, with v4.1 archived byte-exactly. §12 now counts the probe cell above the prefix and the slot table (216 bytes per item, about 57 MB at maximum M), words extension units as an upper bound, and records the spread of unit costs. §2 separates normative results from implementation. No rule or budget figure changed.
- Contract v4.3 changes the default `sample_size` from 32 to 37 (`a=23`, `q=0.4645`), with v4.2 archived byte-exactly. K=32 stays valid and in the built-in table range, and its check values stay. K=37's check values are added and the split figures in §13 name their K. No rule changed.
- Contract v4.4 answers the node implementer's questions Q1 to Q13, with v4.3 archived byte-exactly. It forbids the repeat idle cut with a sit-out on voted-down bodies, rules out FINAL-in with stored OUT, meets a parent requirement by TxId, and corrects §13: small populations don't follow the binomial table. It records provisional defaults and adds no vote or conflict-flip rule.
- Contract v4.5 applies the independent review of v4.4, with v4.4 archived byte-exactly. It removes the sit-out, which stopped honest freezing in the review's toy model, and limits automatic idle cuts to one per round, keeping v4.3's bounded re-vote. It warns about larger `min_cut_interval` values, qualifies the even-split claim and makes three wording fixes. Q7, Q10, Q13 and the nine standing readings are unchanged.
- Contract v5 is a provisional candidate for owner review, with v4.5 archived byte-exactly. It adds reversed vote hysteresis, a FINAL-in gate, capped counters, a holding set with a bounded drop of the loser after a freeze, reversing an earlier default, a preferred member and bounded contested state for double spends, catch-up by cumulative poll, collision repair with one body per bucket in `W`, and rules from the v4.5 delta review and the simulation's cut findings. It adds a tie coin at a full sample and measures late replies, which fix two no-attacker stalls the node review reproduced, and it bounds peel work. The run table, `p0`, `a` and its digest are unchanged. The model supports liveness at about 10% hostile peers, not 20%, and §13 lists what beats it and what hasn't been tested.
- Contract v5.1 applies the adversarial review of v5, with v5 archived byte-exactly. A hold denial now marks outpoints until the tip, FINAL-in lifts a mark, and a transient budget limit gets its own refusal with no mark. The claim that denial fails safe is withdrawn, because a two-sided freeze occurred in the model. Catch-up gets paced rounds and a probe outside K, K follows `D` down at each round start, reply-peel retries have a rate, and §13 is corrected against the raw results. A node that froze the loser, or a denied minority, is stated to freeze nothing more until its condition ends.
- Contract v5.2 applies the delta review of v5.1, with v5.1 archived byte-exactly. A refusal marks only outpoints with fewer than two tracked spenders, `hold_limit` comes only after validation, a clock isn't restarted by a lift, and a conflict with no room for a clock counts as past the bound. §6.11 states what retained means and holds its completion under traffic as unconfirmed, with no rule added. §13 takes the corrected attacker results and makes no safety claim at 20%.
- Contract v5.3 applies the delta review of v5.2, with v5.2 archived byte-exactly. A count refusal lists only outpoints at the limit, the bound still fires on an outpoint down to one spender, and a denial lift restarts a clock once per outpoint per tip. An evidence gate is specified as an option, off by default, for the owner. §13 takes the denial routes from `v6n1`, including the targeted route's stall, and states that no threshold, gate or bound fixes the refused-body defect. Catch-up's completion under traffic is settled in the model by `v6n2`, with no FINAL-out rule and a stall under loss stated.
- Contract v5.3.1 corrects text from the delta review of v5.3, with v5.3 archived byte-exactly. No rule changes. §8.5 gives the restart's evidence by case, §6.11 states that a node refused with two tracked spenders doesn't rejoin past the bound, §13 corrects its off-chain labels and total, and §7.7 states what its evidence doesn't cover and what to fix before it's turned on.
- Contract v5.4 answers two gaps the node found, with v5.3.1 archived byte-exactly. `t_in` becomes `min(K-1, a+1)`, which changes only K=3 to 6, so one silent or lagging peer no longer sheds every item there. §8.5 states that a stored-OUT member that isn't kept is blocked, and that blocking is read as of the membership events so far, including a disclosure in the same round. §7.3 and §8.5 also state readings the node's Q23 used, and these are behaviour: §7.3's two-spender test counts every body indexed on the outpoint, the body left on an outpoint isn't in a conflict set, with no spender left nothing is marked and a later body keeps the old clock, and a set with no record is contested only while that outpoint has two spenders and no member is FINAL-in. They should be tested. K=37, `a`, `g`, the run table and its digest don't change. Contract v5.5 replaces this `t_in` and corrects the stranding claim, and `min(K-1, a+1)` is no longer the rule.
- Contract v5.5 applies the review of v5.4, with v5.4 archived byte-exactly. **`t_in` is `a` at K of 8 or less and `a+1` from K=9,** which restores 3 at K=3, where `t_in=2` stopped every freeze with one refusing peer, and fixes two silent peers at K=7 and 8. **`contested_bound` defaults to `max(30, L(K)+17)`,** a provisional decision for the owner, unchanged at 30 from K=11 up. §8.5 no longer claims the bound ends every block: it says when the bound hands over to FINAL-in, gives the real overtaking delay, and states where a double spend still doesn't land. §8.5 also states when blocking is read, that step 2 doesn't see its own counter updates, that a blocked run is per item, that an ID with no body isn't blocked, the FINAL-out path and the three-way exception. §13 records the conflict rule's dead zone and the lower-key bias as open. K=37, `a`, `g`, the run table and its digest don't change
- Contract v5.6 applies the delta review of v5.5 and the owner's decision that K is at least 7, with v5.5 archived byte-exactly. **§8.2's conflict rule gains a fallback,** `y+n>=a` then the plurality, closing a dead zone that reaches K=37, with its safety reasoning, and §13's simulator cells are marked for a rerun. **A node with `D<7` takes no part in its own rounds,** and keeps answering and relaying. `sample_size` is at least 7, the table and digest keep their K=3 rows as non-operating points, the K below 7 text goes, and §8.1 states the costs. **The bound's default becomes `max(30, L(K)+18)` with `L` at `y=K-floor(K/5)`,** provisional, K=37 staying at 30, and §8.5 says which cases stay out. **§5.4 paces a repeated idle cut,** provisional, hand reasoning, not run, and says how that could disturb variant B. §6.8 says a host's `SizingPolicy` can't choose a cumulative length. §12's peel estimate is marked unverified, with no budget added. §8.5 names the T27 case the three-way exception needs and the cost of a relatch to a higher K. K=37's `a`, `g`, 24/19, `T_r` and the digest don't change..
- Contract v5.6.1 settles one reading in §8.5, with v5.6 archived byte-exactly. Closure blocks every child it names, including one no conflict step kept, such as a stored-OUT child in no conflict set or a contested child, so its nonterminal IN run clears at step 3 and it gains none until its parents are back. `W`, `X`, votes, counters, `a`, `g`, 24/19, `T_r` and the digest don't change. It's hand reasoning, and §13's figures, which have no chains under flips, aren't moved by it.
- Contract v5.7 applies the delta review of v5.6.1, with v5.6.1 archived byte-exactly. **§8.2's safety claim for the fallback is withdrawn:** in a review's model an attacker delaying chosen replies freezes one node and moves the rest by plurality, at K=37 and N=38 with 3 hostile rather than 10. The floor becomes `conflict_plurality_floor`, default `K-floor(K/5)`, 30 at K=37, provisional pending the owner's decision on selective delay, at 7 hostile there, and above 20% silent the dead zone returns. **§5.4's pacing starts only after `repeat_cut_hold`,** 4 s by default, provisional, after its first form measured 1 to 3 s of latency on ordinary traffic, and the text closes five gaps. **§8.5** says contested chains add `L` per level, that the closure rule narrows and doesn't remove a child's FINAL-in on a losing side, and that a Pending item isn't blocked, and §6.11 gains a row for a retired child. §8.8 and §13 give the bound's cost in time, §13 adds peer selection, open, and §12 records the measured first peel. `a`, `g`, 24/19, `T_r`, the digest and K=37's bound don't change.
- Contract v5.8 applies the delta review of v5.7, with v5.7 archived byte-exactly. §8.2's K<D table is corrected from both sources, floor 30 there is marked unresolved, and it cites the simulator's runs of the attacker and floors, with how the attack depends on sight of preferences, arrival spread and traffic. Floor 30 is recorded as a provisional default that doesn't resist a fully omniscient delay attacker. §8.5 states that the bound limits that attack. **A rule changes: any live FINAL-in body, kept or not, makes a conflicting body effectively OUT,** so the third member of a chain stays out, and `conflict_double_final_in` is once per unordered pair. **§13 opens with a stall from silent peers on sparse meshes, with no attacker, open against the owner's bar.** `a`, `g`, 24/19, `T_r`, the digest and K=37's bound don't change.
- Contract v5.9 adds `contested_min_time` to §8.5, with v5.8 archived byte-exactly: 2 s by default, provisional, a floor under the bound's rounds and not a raised bound. A trace on 9 nodes confirmed the cause of the K=7 and 8 failures: rounds of 0.4 ms let the bound fire within 105 to 176 ms, before the mesh had finished joining. §8.5 states its limit, that it changes nothing at §12's 200 ms round and gives an attacker more rounds on a faster network, untested, and how it sits with §6.9's doubling. `a`, `g`, 24/19, `T_r`, the digest and the bound's table don't change.
- Contract v5.10 applies the node's Q32 and the daemon re-review's N1, with v5.9 archived byte-exactly, all provisional. §7.1 has one frame read "idle" once, and §8.6 follows it. The "Denied a body" row no longer says many denied nodes freeze the rest, which holds only for one pair. §1.5 item 13 stops exclusive relay holding a body back past `stalled_relay_after`, an unmeasured placeholder. §§0 and 13 cite N1 and leave it open before the owner: the refuser vote isn't adopted and the stop isn't an accepted limit. `a`, `g`, 24/19, `T_r`, the digest, the bound and the wire don't change. The K=37 cut rule waits for its test.
- Contract v5.11 applies the delta review of v5.8 to v5.10, with v5.10 archived byte-exactly, all provisional. **The Denied row and §13 name `hold_budget`,** N1's measured refusal, and item 11 no longer says another donor may deliver the body as if that were free. **§1.5 item 13 is an age rule,** relayed once, with its time per hop and its timer stated, and it no longer says the relay touches nothing at a receiver or can't restore freezing. §7.1 tests a frame's IDs in ascending order, says one `apply` can hold two frames, and leaves the price of small frames open. §8.6 names the body commitment. §6.4 step 7 follows a sent reply. §8.5's table gains the round time for the 2 s floor, which stands. §13 gives N1's limits and marks K=7 as derived. §8.2 notes rows it dropped and gives denominators. N1 stays open before the owner, and the refuser vote isn't adopted. `a`, `g`, 24/19, `T_r`, the digest, the bound, the 2 s and the wire don't change. The K=37 cut rule waits for its test.
