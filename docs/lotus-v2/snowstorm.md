# Snowstorm reconciliation core

Status: **contract v4.5, wire version 3, resolving the independent re-review of v3, its v4 verification and the node implementer's questions. Every decision is provisional, and [SIM] rules await a simulation result. Not frozen. A node and acceptance tests exist on the `snowstorm/node-impl` branch, written against v4.3, and neither has been updated or run against this text.**

**Provisional defaults, for the owner to confirm or reverse.** The owner prefers a prime K and has given a direction on double spends, but hasn't decided these: K=37; an unresolved double spend may leave after bounded time and wait for a block; a frozen winner doesn't replace the loser in the mempool; a real conflict frozen on both sides stays split until the next tip; a flip may override first-seen. This version adds no vote or conflict-flip rule, so leaving after bounded time and flipping have no mechanism here yet.

The marked specification below takes precedence over historical Snowstorm descriptions in this documentation tree. Optional coordination does not replace ordinary transaction or block validation. Old performance and finality claims are preserved as historical material, not evidence for this core.

**Versions.** Contract v1, with marker-inclusive SHA256 `a8bf64af0022f6f840c56160d55755c7b6b974cb44445f3c097dd1001cc1a238`, is preserved byte-exactly in [the v1 archive](../plans/snowstorm-node/archive/snowstorm-core-v1-span.md). Contract v2, with marker-inclusive SHA256 `ba7c0de346a264dfcbd33a234c7d4f33143ec81a9317c599f60f848ed6f2a930`, is preserved byte-exactly in [the v2 archive](../plans/snowstorm-node/archive/snowstorm-core-v2-span.md). It was reviewed but never frozen or implemented. Contract v3, with marker-inclusive SHA256 `7173ef43815949b3bbb22a65c77b763be5fc61f24238ec3fbd2443c1a5274cd0`, is preserved byte-exactly in [the v3 archive](../plans/snowstorm-node/archive/snowstorm-core-v3-span.md), with the same status. Contract v4, with marker-inclusive SHA256 `e1435f34b3dfde29a92bd8e53c9fb0cdeaee1528c33dc79c268165b9fad69b80`, is preserved byte-exactly in [the v4 archive](../plans/snowstorm-node/archive/snowstorm-core-v4-span.md), also with the same status. Contract v4.1, with marker-inclusive SHA256 `442fd5031635f07d049dd0cc982c2722e18d227c6dd94ab79dc1728c16a43706`, is preserved in [the v4.1 archive](../plans/snowstorm-node/archive/snowstorm-core-v4.1-span.md) in the same way. Contract v4.2, with marker-inclusive SHA256 `fcf856bb476e3cfeb1014b86615d89ceca5b029b5c4be2933abfe11cb007713c`, is preserved in [the v4.2 archive](../plans/snowstorm-node/archive/snowstorm-core-v4.2-span.md) in the same way. Contract v4.3, with marker-inclusive SHA256 `91ad2e58cd09bb13ededeabe3cbb877d91b1769d0ac02933fbe3295f6ac11c95`, is preserved in [the v4.3 archive](../plans/snowstorm-node/archive/snowstorm-core-v4.3-span.md) in the same way. Contract v4.4, with marker-inclusive SHA256 `2d7f493503d38358adb4e3da94b163ba81b65803a54a1cc3359b5d487d31c5e5`, is preserved in [the v4.4 archive](../plans/snowstorm-node/archive/snowstorm-core-v4.4-span.md) in the same way. The frozen v1 evidence stays verifiable from its own commits, as [the freeze procedure](../../daemon/lotusd/src/snowstorm/docs/V2-FREEZE-PROCEDURE.md) shows. No manifest for any contract after v1 exists yet.

**Relation to the `main` branch.** This worktree's file and `docs/lotus-v2/snowstorm.md` on `main` are different documents. The `main` file (492 lines at `0050589884`, SHA256 `4c8d4d8b1864dd8b8731c435706d06b6ec17a54c6098d099fc28ec08682ff85c`) has no specification markers and describes an earlier mechanism and other existing code as "implemented & verified". Nothing here contradicts what that code does: it is simply not this core.

On merge, `main` should take this file's marked span and status lines, and its current text should move to an archive with the hash above. Until then, `SNOWSTORM_SPEC_ROOT` must name a tree carrying the span. The freeze check hashes only the marked span, so a base move must carry those bytes unchanged, and edits elsewhere in this file do not affect it. A tree without markers, including `main` today, fails closed with a missing-marker error. It must never be treated as a pass or as an empty span.

<!-- snowstorm-core-normative:begin -->
# Reconciliation core: normative specification (contract v4.5)

## §0 VERSION AND SCOPE

This is contract version 4.5 of the reconciliation core. It applies the independent review of version 4.4, which answered the node implementer's questions against version 4.3 and corrected §13's split figures. It uses wire version 3. It is a contract only: at the time of writing no node implements it, no test has run against it and it is not frozen. Contract v4.4 is preserved byte-exactly in `docs/plans/snowstorm-node/archive/snowstorm-core-v4.4-span.md`, contract v4.3 in `docs/plans/snowstorm-node/archive/snowstorm-core-v4.3-span.md`, contract v4.2 in `docs/plans/snowstorm-node/archive/snowstorm-core-v4.2-span.md`, contract v4.1 in `docs/plans/snowstorm-node/archive/snowstorm-core-v4.1-span.md`, contract v4 in `docs/plans/snowstorm-node/archive/snowstorm-core-v4-span.md`, contract v3 in `docs/plans/snowstorm-node/archive/snowstorm-core-v3-span.md`, contract v2 in `docs/plans/snowstorm-node/archive/snowstorm-core-v2-span.md`, and contract v1 in `docs/plans/snowstorm-node/archive/snowstorm-core-v1-span.md`. All remain historical provenance.

This section controls the core where other Snowstorm descriptions conflict, including `mempool-reconciliation.md` and the paper's appendices. Of `mempool-reconciliation.md`, only the lifecycle of its §§1–4 is adopted. Its proposal identifiers, Merklix zoom, Avalanche voting and wire commands are not.

The core coordinates transaction sets over unchanged block-validity rules. It adds no consensus rule. Local confidence, a frozen batch or a matching root does not establish finality, and any block is still judged only by ordinary validation.

Tags such as [D3] mark a provisional default recorded in `src/snowstorm/docs/DECISIONS.md`, so each can be revised without re-deriving the text around it. The additional tag **[SIM]** marks a rule that a separate simulation lane is still testing under load. A [SIM] rule may change before freeze.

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
| `EpochCutRequest{}` | Explicit cut request | §5.4 |
| `TipChanged{context,key,seq,kind,surviving}` | Atomic reset to a new tip, after it settled | §11.3 |
| `JournalOverflowed{context}` | The host lost journal entries | §11.2 |
| `MempoolResync{context,seq,entries}` | Authoritative live set on the same tip | §11.2 |

`last_error()` and `stats()` are const queries (§§1.4, 10).

### §1.3 Actions

`Send{peer,bytes}` | `FetchBody{peer,short_id,fetch_id,expected_tx_hash}` | `Frozen{...}` | `PeerMisbehaved{peer,reason}` | `ProtocolAnomaly{kind,item,key}` | `CutReport{epoch,performed,selected,deferred}` | `ScheduleTimer{at}`.

Actions are returned in a deterministic order and owned by the host. The core keeps no outbound queue across calls. A `PeerMisbehaved` is a diagnostic: the host chooses any penalty, and the core disconnects nothing. An anomaly never authorizes admission or changes a decision.

### §1.4 Time, randomness, configuration and errors

**Time** is signed 64-bit monotonic microseconds, `0 <= Time <= INT64_MAX`, nondecreasing across calls. A backward time or a local arithmetic overflow returns no actions, sets `last_error()` and changes no protocol state.

**Randomness.** The only source is SplitMix64 as defined in §4.2, with its state initialized from `rng_seed`. `bounded(n)` draws a u64 `u`, rejects `u >= 2^64 - (2^64 mod n)`, and returns `u mod n`. Round selection (§8.1) and nonces (§6.3) use this stream in the stated order, so transcripts are portable across standard libraries. Protocol decisions use no floating-point value. Sizing (§6.8) is not a protocol decision.

**Configuration** is validated at construction: `beta_max` an exact rational in `[0,1/3)`, `epsilon` an exact rational in `(0,1)`, `1 <= M=max_set_size <= floor((2^21-256)/8)`, `3 <= sample_size <= 128`, positive `deadline_factor`, positive `max_round_duration`, `final_in_wait_limit` and `awaiting_admission_limit`, a non-null commitment, a run table covering `3..sample_size` for exactly this `beta_max` and `epsilon` (§8.3), and the bounds in §12. An invalid or infeasible Config throws `std::invalid_argument` before protocol state is allocated. Remote input never throws or reaches an assertion.

**Errors.** Local failures set a typed `ApiError` and, unless §11 says otherwise, leave protocol state unchanged. `last_error()` is a constant-time `noexcept` query returning the result of the most recent `apply`, which is `ok` or that failure, including `capacity`. A host therefore learns that an admission or resync was refused without scanning `stats()`. Integers never wrap and operands are never silently altered.

### §1.5 Host obligations

1. **Admission.** The host mempool owns validation and admission. It notifies the core of each actual logical admission and removal through `TxAdmitted` and `TxRemoved`, in mempool commit order (§11.1). A decoded ID or a root claim never causes an insertion.
2. **Bodies.** Every `FetchBody` token receives exactly one `BodyOutcome`, even after a cancel, tip change or disconnect. The host owns timeouts. It parses the body bytes and checks that their tx_hash maps to the requested short ID under the requesting tip's key before reporting a matched binding.
3. **Body service.** The host answers peers' body requests by short ID under the requesting tip context, from its live set and retained `Frozen` handles. Body transfer messages are the host's wire, outside this contract.
4. **Capacity.** The host keeps tracked bodies within M. An admission beyond M sets `last_error()` to `capacity`, is not tracked and is counted. Later membership repair goes through §11.2.
5. **Parent closure.** The host does not forward a child while an in-mempool parent is untracked, for example because the parent's admission returned `capacity`. It holds the child until the parent is tracked or the child is removed. The core cannot tell an untracked parent from a confirmed one (§3.1).
6. **Journal holding.** Between capturing the mempool at position `S` and delivering `MempoolResync{S}`, the host holds journal entries above `S`, then delivers them in order after the resync. Tip marks are never dropped: they occupy a fixed slot that coalesces to the newest tip.
7. **Tip settlement.** [D17] The host journals one settlement mark at the end of each critical section that changed the tip, after that section's bulk clear, block removals, re-admissions and post-reorg trim. It writes the mark on every exit from the section, including one that re-admits nothing or fails, and writes none where the tip did not change. It delivers one `TipChanged` for the settlement marks it has read, coalesced to the newest (§11.3). A mempool clear outside a tip transition is expanded into a `TxRemoved` for each tracked body.
8. **Delivery order.** At equal Time, the host delivers replies before timers, with ties in PeerId order. It fires `TimerFired` at or after each `ScheduleTimer.at`.
9. **Use of frozen sets.** Before mining from a frozen set, the host checks each member is usable under the same identity and within block limits, and validates the block normally, falling back to ordinary selection on failure. A member that is no longer resident does not by itself disable the overlay or any later one: the host may mine from the retained handle while its inputs remain valid, or use the highest overlay whose members are all usable. Snap lookup happens before `TipChanged`, using the batches the host retained.
10. **Local policies.** Optional **miner-template lag** (selecting the newest frozen overlay older than a local delay) and bounded **receiver parking** (holding a sealed header with no matching overlay for a bounded time before the ordinary fallback) are local host policies, and they remain available. They read retained `Frozen` output only and add no core state, timer, event or wire message. Neither can make a block invalid or hold back validation of a block that arrives another way. A host may also hold a refused body in its own bounded pool; if it later admits that body, the core sees an ordinary `TxAdmitted`. The splits in §13 make a parking miss routine on an affected tip, so parking deadlines need measuring before a default is chosen.

### §1.6 Commitment function

`CommitmentFunction` computes the 32-byte non-coinbase transaction-set commitment ρ. It replaces v1's `RootFn(tip, all candidates)`.

- **No tip input.** Tip and epoch correlation is carried in message headers. ρ must be the value a block's non-coinbase set commitment reproduces, so that retained overlays can serve block lookup.
- **Delta, not full set.** `apply(base,inserted,erased)` returns an immutable view. `inserted` and `erased` are ascending by `TxKey` and disjoint. Required cost is `O((|inserted|+|erased|) log |base|)` hashing, with no scan of `base`.
- **Path independence.** Every application sequence reaching one final set yields the same `root()`, equal to that of `apply(empty(), whole set, {})`.
- **Purity.** It is called only inside `apply`, on the owner's thread, with no IO, no host lock, no hidden randomness and no reentry into the node.
- **No failure path.** `empty` and `apply` are `noexcept` and never return null. The function is trusted host code: an allocation failure inside it terminates the process. A host sheds load by keeping bodies out (§1.5, item 4), never by failing here.
- **Views.** A view is immutable. `root()` and `size()` may be called from any thread, and a view may be pinned beyond the call and passed to a miner thread.
- **Cost.** `apply(empty(), M bodies)` runs synchronously on the owner when a large first cut is scored. At maximum M this is estimated at about 4.7 million hash operations and has not been measured. A host sizes M with this in mind.
- **Coalescing.** The core may coalesce candidate changes and compute a view lazily, but must compute it before it compares, sends or scores the root.

## §2 FIELD GF(2^64)

P(x)=x^64+x^4+x^3+x+1 (reduction constant 0x1B). **Normative:** the field and the results below, which every backend must compute identically. **Implementation, not normative:** how they are computed. Multiply uses hardware carry-less multiply (PMULL/PCLMULQDQ) selected by runtime CPU detection using function target attributes, with a portable fallback using 4-bit windowed tables. Squaring uses byte tables in portable code, and hardware kernels square with the carry-less instruction. Inverse uses Itoh–Tsujii, and batch inverse Montgomery's trick.

inv(0) returns a typed ZeroInverse error. Batch inverse rejects a batch containing zero atomically with the same error; an empty batch succeeds with empty output. solve(D) for u^2+u=D returns false iff Tr(D)=1; otherwise use the even-degree method with theta=x^61 (Tr(theta)=1), byte-wise tables, and verify y^2+y==D before returning. solve(0) returns true,y=0. Half-trace is incorrect in even-degree fields and forbidden. Runtime backend selection and portable/hardware agreement are observable without exposing mutable dispatch state.

## §3 IDENTITIES, SHORT IDS AND BODIES

### §3.1 Exact identity

`TxKey=(txid,tx_hash)` is a body's exact identity, ordered lexicographically by bytes. An `Incarnation` is the host's nonzero, strictly increasing identity for one admission, never reused: removal followed by readmission is a new incarnation. `TxHandle` is an immutable shared handle exposing txid, tx_hash and `spent_inputs()`: the sorted, unique, nonempty outpoints of that body. A handle with empty or unsorted inputs is a `host_contract_error`.

Two bodies **directly conflict** when their spent inputs intersect. Identical TxIds with different tx_hash values (**variants**) spend the same inputs and therefore always conflict, so `O_{k-1} ∪ W` never holds two bodies with one TxId. A body's **in-tip parents** are the tracked bodies whose TxId appears in its spent inputs. A parent requirement is met by TxId: for each such TxId, any one body with that TxId in `O_{k-1} ∪ W` satisfies it, or, during selection, in `O_{k-1}` or already selected (§5.4). Variants share a TxId and so the same outputs, so a child is valid under whichever variant is kept, and whether a node also tracks the other variant doesn't affect the child. An input whose TxId is not tracked is treated as confirmed. The host must not forward a child while its in-mempool parent is untracked (§1.5, item 5).

### §3.2 Short IDs and buckets

short_id is the 64-bit SipHash-2-4(k0,k1,tx_hash) result; zero maps to one. The argument is exactly the canonical 32-byte tx_hash. The core always computes it under the current tip key.

Item state and sketches are keyed by short ID. Classification and commitment are per body (§5.1). Distinct bodies under one short ID form a bucket. Sketch reconciliation establishes distinct-ID agreement in tested trials, not complete collision-body agreement. These are stated limitations (§13); ordinary validation and block fallback remain mandatory.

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
| `R` | Tracked live bodies, each with exact key and incarnation |
| `U` | **Open set.** Admitted bodies with no epoch assignment. Outside every advertised set, root, cell, exclusion list and capture |
| `A` | **Advertised IDs** of the working epoch: the IDs of bodies classed active. `A` is what cells encode and `set_size` counts |
| `W` | **Candidate bodies.** Active bodies with effective preference IN (§8.5) |
| `X` | **Exclusions.** `A \ IDs(W)` |
| Retired | Bodies whose item reached FINAL-out this epoch. Outside `A`, `W` and `U` until rollover or an idle cut |
| `E_i` | Immutable nonempty batch frozen in epoch `i` |
| `O_k` | `E_1 ∪ … ∪ E_k`, with `O_0` empty. Frozen membership cannot change until tip reset |
| `P` | **Recovery Pending.** Unadmitted IDs with a live current-epoch record (§7.2). Contribute no body to anything |
| `Ref` | Decode reference: `A ∪ (P \ probation)`. An admitted, advertised ID stays in `Ref` even if it carries a probation mark |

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

**Cut rate.** [D10] [SIM] Between two round ends, at most one automatic idle cut runs. A later due cut stays due and waits for the next round end. A cut whose selection was empty doesn't hold back a later cut made due by a change to `U`, so a body arriving just after an empty cut isn't delayed. Rollover, tip and requested cuts don't count, and with `D<3` no round ends, so this limit doesn't apply. A voted-down body can't repeat within one `apply` or one round: `TimerFired` performs at most one cut, a vote needs replies to a round opened after that cut, and those replies arrive in later calls. So at `min_cut_interval=0` a voted-off node re-selects at most once per round until the tip, and doesn't freeze in that time. That is a stated, bounded cost, not a safety failure.

`EpochCutRequest` is always available and ignores `min_cut_interval`, so a host can set `auto_cut` off and drive batching itself. [D4]

**Idle disclosure affects timing, never content.** [D9] [SIM] A peer's disclosure can make a cut due sooner. It cannot put a body into a cut, because selection reads only open bodies the host admitted. With `auto_cut` off, an idle disclosure is counted and makes no cut due. §7.1 still applies, so it can still start a fetch.

**Return step.** [D10] [SIM] Before selecting, every performed cut returns all active and retired bodies to `U` and discards all item state. Every live recovery record has its `recovery_epoch` set to 0, which makes it dormant (§7.2), and keeps its token, expected hash, donors and reservation. Any `final_in_waiting` record ends with its item, since there is no longer a FINAL-in decision. The root run clears. The epoch number does not advance. `W` is empty at this point, so no root run is lost. `min_cut_interval` limits how often a body can be re-voted. **A nonzero value of about two round durations or more can stop honest low-load freezing:** in a toy model, not the node, a constant wait of 2 rounds between selections froze nothing once a transaction took 2 rounds or more to reach every node, because a body must stay in `W` for over half the time for a majority to form. This is unmeasured. This step removes the v2 stranding, where retired and active-OUT bodies could wait for the next tip. A re-selected body votes again: a body peers refuse can repeat this cycle until the next tip, at most once per round and once per `min_cut_interval`.

**Selection** captures the complete eligible membership of `U`, with no age filter or count limit. Visit open bodies in topological order, breaking ties by ascending incarnation. Select a body exactly when:

1. it has no direct conflict with `O_{k-1}` or with a selected body; and
2. for every TxId of an in-tip parent, a body with that TxId is in `O_{k-1}` or already selected (§3.1).

Selected bodies become active, and a new ID's item starts with stored preference IN and zero counters. Deferred bodies stay in `U`. Selection is independent of peer input and costs `O(|U| log |U| + edges)`. A cut with an empty selection still counts as performed. It leaves the epoch idle, and neither advances the epoch nor freezes. Arrivals after a cut stay in `U` for a later cut.

Nodes cut at different times, so they can select different candidates. The cut gives no common clock. Reconciliation and voting resolve the difference.

### §5.5 Freeze, rollover and overlays

The freeze predicate is in §8.7. When it holds, the following happens atomically within one call:

1. `E_k := W`, ascending by key. `O_k := O_{k-1} ∪ E_k`. Retain `ρ(O_k)` and `|E_k|`.
2. Bodies in `E_k` become frozen. All other active bodies and all retired bodies return to `U`.
3. Live recovery records become **dormant**: they keep token, expected hash, donors and reservation, but leave `P` and `Ref`, and their item state is discarded. [D5]
4. The round capture, slots, retained replies, root run, all item state and active sizing state are released. The round duration returns to the normal formula (§6.9), and K may be raised (§8.1).
5. The epoch number becomes `k+1`. Return `Frozen{tip,tip_generation,epoch=k,overlay_root=ρ(O_k),prefix_root=ρ(O_{k-1}),batch=E_k,overlay_view}`.
6. With `auto_cut` on, perform the cut of §5.4 and return its `CutReport`.

A frozen batch is immutable. Later voting concerns only the working epoch, and no later event rewrites or invalidates an earlier batch. Item evidence from epoch `k` does not carry into epoch `k+1`.

`Frozen` carries `E_k`, not all of `O_k`, because emitting the cumulative set at each freeze would cost quadratic bytes over a tip. This departs from the paper's event. The host accumulates batches, and `prefix_root` lets it check that it has not missed one.

### §5.6 Retained overlays and historical service

For each batch the core retains its membership and bodies once across the live and archive union, plus one record `(epoch, overlay root, prefix root, size)`. It never copies cumulative membership per epoch. A responder selects a historical state by prefix root (§6.4) and streams `E_e` using transient workspace it releases before returning. Historical service is read-only: it creates no record, vote, fetch, sizing sample or retained state, and it is charged to the responder budget (§12). Everything here is released at tip reset.

### §5.7 Worked case

N1 holds `AB|D`; peers hold `ABC|D` (`ACB` is the same set). C is being recovered while ordinary E arrives. At least four nodes are required, since `D<3` idles [D7].

| Event | `A` | `W` | `U` | `P` | Root run |
|---|---|---|---|---|---|
| Cut selects A, B | AB | AB | | | fresh |
| D admitted | AB | AB | D | | unchanged |
| Peer cells decode `+C` | AB | AB | D | C (fetch) | unchanged |
| E admitted, before or after the next row | AB or ABC | AB | DE | C or none | unchanged |
| C admitted with its target live | ABC | AB | DE | | unchanged |
| Majority moves C IN [D1] | ABC | **ABC** | DE | | **cleared; fresh run for ABC** |

The result is `ABC|DE`, with fresh confidence for ABC. E never touches the epoch. If C reached the node ordinarily first, it starts in `U`, and the decode reclassifies it to `A` without admitting it twice. The table assumes `W` is nonempty, which is what makes the OUT start in row 3 meaningful. If N1 were idle, C would instead reach `U` on admission and be selected IN by N1's next idle cut [D9] [SIM].

If `AB` froze first, `E_k=AB` is not rewritten: C's record goes dormant, its body enters `U`, and it joins N1's own next cut. **No continuation with an `ABC` network is promised.** N1's prefix is now `ρ(AB)`, and a peer that froze `ABC` retains no record of that root. Every poll N1 sends such a peer draws REPLY_ABSTAIN(prefix_mismatch), so no peel, fetch or vote follows. N1 remains isolated from those peers until the next tip, and the condition is counted as `prefix_isolated_rounds` (§§6.4, 13) [D15]. This is different from two nodes that reached one cumulative set by different paths: a node with `E_1=AB,E_2=C` and a node with `E_1=ABC` share prefix `ρ(ABC)`, and they reconcile normally whatever their epoch numbers.

## §6 POLLS

A poll is a one-shot exchange. The responder keeps no state for it, and there are no sessions, continuations or retransmissions. `U` never appears in any message.

### §6.1 Wire layout

All integers are little-endian u64 unless stated. Counts and rank values use canonical (minimal) CompactSize. Trailing bytes are rejected. Maximum message size `B=2^21` bytes. A cell is exactly 28 bytes as in §4.1. Every message starts with the same 82-byte header:

| Offset | Size | Field | Rule |
|---:|---:|---|---|
| 0 | 1 | `version` | 3. Any other value is ignored without penalty |
| 1 | 1 | `kind` | 0 POLL, 1 REPLY_MATCH, 2 REPLY, 3 REPLY_DIFF, 4 REPLY_ABSTAIN |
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

**Modes.** Prefix mode (0): `n>=1`, `m=n`, cells at `[0,n)`. Probe mode (1): `n=0`; the index list is `{0} ∪ {2^j-1 <= set_size : j>=1}`, ascending; `m>=1` is at most its length, and the cells are at its first `m` indices. A probe with `n!=0` or with `m` above the list length is malformed. REPLY cells are always a dense prefix `[0,m)` with `m>=1`.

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

`basis_check` is the domain-2 XOR of §6.3 over the responder's whole raw selected set. A poller recomputes it over `B_j` before decoding exclusions, so a finite-syndrome alias cannot silently apply a positional exclusion to the wrong ID. A mismatch is a nonpunitive terminal slot.

### §6.3 Nonces, proofs and identity

Each slot has a fresh 16-byte nonce: two consecutive generator outputs, each serialized little-endian. The proof is two little-endian u64 XORs, for domain bytes `b∈{0,1}`, of `SipHash-2-4_nonce(b || LE64(x))` over each distinct candidate ID `x`. Candidate IDs exclude the frozen prefix. An ID is hashed once whatever its bucket size, and the empty proof is zero. The nonce's first and second eight bytes are the little-endian key `k0,k1`. `basis_check` is the same construction with domain byte 2, over the raw set.

**What these provide.** The nonce and the proof give correlation and consistency between the two endpoints of one exchange. A valid proof shows the replier computed the expected XOR over the poller's captured candidate IDs for this nonce, which discourages a bare echo of a root. They are not third-party authentication. They do not prove that a peer holds a body or that a peer has an independent identity, they cannot be shown to anyone else as evidence, and a colluding peer can relay them.

**Identity and transport assumptions.** `PeerId` is the host's connection identity. It is not a cryptographic identity, and the core has no Sybil resistance. The transport delivers whole frames from that connection, and may drop, delay, duplicate or reorder them. Any confidentiality or transport authentication belongs to the host's transport. Capability negotiation is out of band (§11.6).

Test vectors: nonce `000102…0f` with IDs `{1,2,3}` gives proof `eaedab5597f7fe77ebe808c0694d2469` and `basis_check` bytes `0b50b5d3b656b416`; ID `{1}` gives proof `5f474d7e4bb14a7549d5902a5f42bb00`.

### §6.4 Responder

An inbound POLL from a compatible peer is processed in this order:

1. **Structure** (§6.1). A malformed poll draws `PeerMisbehaved` and no reply.
2. **Tip.** No current tip, or a different `tip_context`, draws REPLY_ABSTAIN(tip_mismatch).
3. **State selection.** [D15] The poll's `prefix_root` selects the state. Its `epoch` is a hint: it may speed the lookup and it chooses the abstention reason, but it never selects or rejects a state.
   - Equal to the node's own prefix `ρ(O_{k-1})`: the **active state**, with raw `A`, candidates `IDs(W)`, root `ρ(O_{k-1} ∪ W)` and exclusions `X`.
   - Equal to the prefix root of a retained record for epoch `e<k`: the **historical state**, with raw and candidates `IDs(E_e)`, root `ρ(O_e)` and no exclusions.
   - Otherwise: REPLY_ABSTAIN(behind_epoch) when the poll's `epoch` is above the node's own, and REPLY_ABSTAIN(prefix_mismatch) when it is not. A prefix split is not misbehaviour, and no peel or fetch follows.
4. **Local limits and budget** (§12). Exceeding either draws REPLY_ABSTAIN(resource_limited). The budget is charged here, before any proof, peel or encoding work. Generating cells beyond the cached prefix is charged as it runs (§12).
5. **Root.** If `root` equals the selected root, send REPLY_MATCH with the proof over candidates, without peeling.
6. **Peel.** Peel the poll's cells minus the encoding of the selected raw set, once. Pending never enters this reference. Inbound cells are not retained or rescued.
   - On complete decode with a fitting message, send REPLY_DIFF with `missing` = negatives (responder-only) and `wanted` = positives (poller-only). `wanted` is evidence of absence, not a request for a body.
   - On incomplete decode, or a complete decode whose REPLY_DIFF would exceed `B`, send REPLY with a fallback prefix (§6.8). Lists are never truncated or fragmented.
   - An explicit peel contradiction discards all effects of that attempt, without penalty, and sends the fallback.
7. **Effects.** For the active state only, apply §7.1 to the committed positives, with the poller as donor. A historical responder never fetches.

A reply echoes the poll's header, including its `epoch`, even when the responder's own epoch number differs. Inbound polls supply no vote, root evidence or sizing sample, because the receiver did not select their sender.

### §6.5 Poller capture and slots

A round is opened from one serialized state, and all its polls are sent in that call. It captures tip generation, epoch, prefix root, working root and one shared **capture**: `A_cap` with each ID's item lifetime and candidate bit, plus each Pending ID with its item lifetime. The capture has at most `M+P` records, no body handles and no per-slot copy. It is immutable, so a later live-set change cannot change how a reply to this round is interpreted.

Each sampled peer has one **slot** with its poll ID, nonce, expected proof, send time and state:

| Slot state | Meaning |
|---|---|
| `unanswered` | No correlated arrival yet |
| `voted` | A correlated valid arrival supplied observations, possibly only partial ones |
| `terminal` | A correlated arrival, or the peer's disconnection, supplies no vote |

**Correlation.** A frame of at least 82 bytes with version byte 3 and a reply `kind` (1 to 4) correlates when its peer and the `poll_id` read at offsets 74–81 match a slot of the current round. Correlation reads only those fixed bytes (`peek_correlation`, `wire.h`), and only a correlated frame is parsed. A correlated frame that fails to parse resolves its slot terminal as `malformed`, is reported and counts as a reply-time measurement. A parsed reply whose header differs from the slot's context resolves its slot terminal as `header_mismatch` and is reported. Any other non-POLL frame, including one of an unknown kind whose `poll_id` matches, satisfies no slot and leaves it open, and is counted in `stale_replies`. It is not parsed and draws no penalty. A frame of version 3 shorter than 82 bytes, or an empty frame, is malformed: it satisfies no slot and draws `PeerMisbehaved`. A wrong version byte is ignored without penalty.

A slot becomes **terminal** on REPLY_ABSTAIN, a malformed reply, a proof mismatch, a header mismatch, an inconsistent reply, a reconstruction or DIFF list mismatch, a `basis_check` mismatch, an over-limit reply or `PeerDisconnected`. The first correlated arrival resolves a slot, and later ones are counted and ignored.

Terminal slots cast no vote. K stays the full latched value for every count (§8.1), and a terminal slot does not make support easier to reach. A round ends as soon as no slot is `unanswered`, or at its captured deadline. Slots do not outlive their round. A reply to an earlier round, or arriving after the round ended, is discarded entirely: no decode, fetch, sizing sample or vote, and it is never admitted into a later round.

### §6.6 Reply validation and votes

Each vote is one observation by one sampled peer on one captured live item lifetime, fixed when the reply arrives. A captured item that is no longer live at scoring (removed, readmitted as a new incarnation, support lost, or discarded by a return step) receives none. A matching Pending admission preserves its lifetime. Items first appearing after capture receive no vote in this round.

**Root vote.** A REPLY or REPLY_DIFF whose `root_vote` equals the slot's captured root would have been a REPLY_MATCH. It is terminal and attributable as `inconsistent_reply` (§6.10).

**REPLY_MATCH.** Compare the proof with the slot's expected proof. A mismatch is terminal and reported. A verified MATCH votes YES on captured candidates and NO on all other captured items. It remains valid item evidence after the working root changes, but scores only the root it was captured for (§8.6).

**REPLY_DIFF.** Check `wanted ⊆ A_cap`, `missing ∩ A_cap = ∅` and, with checked arithmetic, `set_size = |A_cap| + |missing| - |wanted|`. Then check `basis_check`, and decode exclusions against `B_j`. A failed list or set-size check is terminal with no effects and no penalty, because a finite-syndrome alias can make an honest responder produce it, and a dishonest one can only lose its own vote. The same holds for a well-formed exclusion list that does not decode against `B_j` after `basis_check` passed, for example a raw ID outside the basis. Otherwise the peer's asserted candidate set is `Ŵ_j = B_j \ X_j`, and a captured item votes YES exactly when it is in `Ŵ_j`. A captured Pending ID outside `A_cap` is present at the peer exactly when listed in `missing`. Apply §7.1 to `missing`. Lists remain unauthenticated assertions.

**REPLY.** Decode as in §6.7.
- Fully decoded on arrival: `Ŝ_j=(Ref ∪ D⁺) \ D⁻`. If `|Ŝ_j| != set_size` or `X_j ⊄ Ŝ_j`, the slot is terminal, with no penalty, because `Ref` may hold another peer's fabricated ID. Otherwise `Ŵ_j = Ŝ_j \ X_j` as above.
- Partially decoded: vote YES on decoded-present items not in `X_j`, NO on decoded-absent items and on captured items in `X_j`, and abstain on everything else. Because hostile exclusions only name IDs, they can affect only this one peer's own vote.
- Undecoded: the slot is `voted` with no observations, so all items abstain.

**Equal IDs, different root.** When a verified REPLY_DIFF or a fully decoded REPLY shows the peer's asserted candidate IDs equal to the capture's candidate IDs and its `root_vote` differs from the captured root, `same_ids_different_root` increments. This is a diagnostic with no other effect (§13).

### §6.7 Fallback decoding and rescue

At reply entry, first run the checks that need no reference: correlation and parse (§6.5), the header context, a `root_vote` equal to the captured root (§6.6) and local limits. A reply failing any of them is terminal and is not peeled, so it decodes nothing and starts no fetch. Otherwise, peel the received cells minus the encoding of the current `Ref`, without changing that reference during the attempt. Apply §7.1 to committed positives, with the replier as donor. An explicit contradiction discards the attempt without penalty.

An incomplete reply keeps its indices, exclusions and one invariant residual array, `residual[i] = raw[i] - Encode_i(Ref)`, updated exactly once at scheduled indices for each net `Ref` change. A Pending-to-`A` move that keeps reference membership needs no update. Each later attempt peels a transient copy.

Touched replies are retried in poll order until none is dirty. **Rescue** can discover donors and start fetches. It adds no observation and upgrades no arrival abstention, even within one call: consumed vote evidence is final. Retained replies are released at round end, on the replier's disconnect, or when fully decoded.

Work per call is bounded by the retained-reply limit times one plus the number of `Ref` changes in that call.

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

Probe mode is used only with no prior prefix and no usable history for the epoch. Once a prefix exists, the epoch never returns to probing.

### §6.9 Round timing

`success_threshold(K)` (§8.3) is the only derived count used by the deadline order statistic and the doubling predicate. No fixed count or percentage appears in these rules.

The **normal duration** is `min(max_round_duration, max(1, deadline_factor × t))` microseconds, where `t` is the `success_threshold(K)`-th smallest reply estimate among the sampled peers. An estimate is that peer's latest time from sending a POLL to receiving a complete correlated reply. A malformed or invalid-proof arrival counts as a measurement. An abstention does not, because it does not measure transfer of a reply. An unmeasured sampled peer uses the upper median of the measured sampled peers, or else its `PeerCaps.rtt`. Imputation precedes the order statistic.

The duration is captured at round start. At round end, with `Y` the eligible current-root MATCH count and `U'` the `unanswered` slots, the core records whether the next duration **grows**: exactly when there was no root success and `Y + U' >= success_threshold(K)`. [D14]

At the next round start, after that round's sample is drawn, the normal duration `N` is computed for that sample, and the next duration is:

- **Grow:** `min(max_round_duration, 2 × previous duration)`.
- **Otherwise (decay):** `max(N, floor(previous duration / 2))`.

Terminal slots are not in `U'`. Rollover and a new tip reset the duration to the normal duration. No value ever exceeds `max_round_duration`, so a transient outage or a silent peer costs a bounded wait per round, and any round in which waiting could not have helped moves the duration back toward normal.

The next round opens only on `TimerFired`, never reentrantly from a message. It may open at the round's end, except that:
- after a round in which no slot supplied any observation, it does not open before `round start + duration`, so that instant abstentions cannot make a node spin; and
- while idle, it does not open before `previous round start + idle_poll_interval`.

An overdue timer ends the round at its logical deadline and opens the next at the current Time, with no catch-up.

**`D<3`.** No round opens and no round timer is scheduled, and responders still answer. An idle cut that is due and the two wait limits of §7.5 still schedule timers. A `PeerConnected` that brings `D` to 3 returns a `ScheduleTimer`, so polling restarts without another event.

### §6.10 Attributable faults

`PeerMisbehaved` is emitted only for: malformed grammar, oversize declarations, count overflow, raw cell counts inconsistent with `set_size`, invalid list structure, a `root_vote` equal to the captured root, a header mismatch on a correlated reply, candidate-proof mismatch, body faults (§7.3) and exhaustion of a donor's quota through its own faults (§12). It is never emitted for a nonanswer, a received abstention, a stalled peel, a peel contradiction, a prefix mismatch, a `basis_check` mismatch, a failed DIFF check against `A_cap`, a well-formed exclusion list that does not decode against `B_j`, a local-limit outcome, an uncorrelated or late reply, a host refusal, or a quota reached with the help of refusals. The core has no reputation counters. Rate limiting and disconnection belong to the host.

## §7 RECOVERY

### §7.1 Discovery

A committed positive decode, or a `missing` entry, of ID `x` in the current epoch's state applies the first matching row, testing in this order:

| # | Local state of `x` | Effect while `W` is nonempty | Effect while idle (`W` empty) [D9] [SIM] |
|---:|---|---|---|
| 1 | In `Ref`, retired, or an ID in `O_{k-1}` | None, except that if `x` has a live record, a discloser under quota is registered as a donor, uncharged | Same |
| 2 | Open bodies exist under `x` | **Already-admitted recovery.** All open bodies under `x` become active with a fresh item, stored preference OUT. No fetch and no second admission. `W` and the root do not change [D1] | Bodies stay in `U`. An idle cut becomes due |
| 3 | The disclosing donor is over a quota (§12) | Refused and counted | Refused and counted |
| 4 | Rejected or locally rejected | No fetch; no state change | No fetch; no state change |
| 5 | Dormant record | Register the donor, uncharged. Retarget the record to the current epoch with a fresh item. It rejoins `P`, and rejoins `Ref` unless it carries a probation mark (§5.1). No new fetch starts. While suspended (§12), only an `awaiting_admission` record retargets, and any other stays dormant | Register the donor, uncharged. It stays dormant. An idle cut becomes due |
| 6 | Suspended (§12) | No new unadmitted claim or fetch | No new unadmitted claim or fetch |
| 7 | In probation | Register the donor and possibly fetch from it. `x` does not enter `Ref` | Same |
| 8 | Otherwise | Create a record targeting the current epoch, with stored preference OUT, and emit `FetchBody`. `x` enters `P` and `Ref` | Create a dormant record with no item state and emit `FetchBody`. `x` stays out of `P` and `Ref`. An idle cut becomes due |

Precedence matters here. A rejected ID with an open body takes row 2, since a rejection suppresses fetching only (§5.2). A suspended node, or an over-quota donor, can still reclassify an open body under row 2, because that creates no unadmitted claim. A rejected ID that also carries a probation mark takes row 4 and does not fetch.

Row 1's donor registration is what makes alternates exist in ordinary flow: a Pending `x` is in `Ref` unless it carries a probation mark, so a peer holding it can only name it in `missing`. It does not count against the first donor's claim limit.

Recovery requires a matching ID and hash, plus validation by the host [D2]. A decode alone only starts a fetch. While `W` is nonempty, votes then decide membership: `x` enters `W` only when a strict majority moves its preference IN (§8.2) [D1]. A cut's selected items start IN because the node chose them; a recovered item starts OUT because one peer disclosed it. Therefore one peer cannot reset the root run by disclosing valid transactions one at a time.

The OUT start applies only while `W` is nonempty, which is the only time there is a root run to protect. While idle, a disclosure never classifies anything OUT. The body stays in or reaches `U`, and the idle cut selects it IN at every node that holds it. A peer can therefore cause an early idle cut, at a cost of batch size only, since there is no run to lose (§5.4) [D9] [SIM].

### §7.2 Records

Each ID has at most one record and at most one in-flight or awaiting operation. A record holds its state (`in_flight`, `awaiting_admission`, `final_in_waiting`), token, optional expected hash, up to 8 usable donors in discovery order and then PeerId order, its `recovery_epoch`, and item state when it has a target. A record created while idle, or returned by an idle cut, has `recovery_epoch` 0 and no item state. The union of records is bounded by `P=2M+32`. A new claim at the limit is refused and counted, with no eviction and no penalty. Each record is charged to its first donor against the per-donor claim limit (§12).

A record with `recovery_epoch` equal to the current epoch is in `P`, and its item collects votes as a capture member. It is also in `Ref` unless it carries a probation mark (§5.1). That mark affects votes on that item only, never cells or roots. A **dormant** record, whose `recovery_epoch` is not the current epoch, is in neither. Pending never contributes to cells, `set_size`, exclusions, proof or root. Inbound decoding never uses it.

Tokens increase monotonically across all tips and connections and are never reused. Exhaustion is a nonfatal local error.

### §7.3 Body outcomes

A stale, unknown or completed token is ignored before any payload field is read. On a live token, both enum domains are validated before status-specific fields are read. A missing or wrong required hash, or any illegal combination, is a `host_contract_error` with no mutation and no peer penalty.

| Outcome | Effect |
|---|---|
| `admitted`/matched, with hash | Record becomes `awaiting_admission`, keeping token, hash and reservation until the matching `TxAdmitted`, a resync that shows the body absent (§11.2), `awaiting_admission_limit` (§7.5), or tip reset |
| `not_found`, or `invalid`/unbound | Donor failure, reported as `body_not_found` or `wrong_body_binding`, with fault marks charged to that donor (§12). Mark that (peer, ID) unavailable. `x` leaves `Ref` and enters probation. Retry a known usable alternate immediately. With no alternate, a FINAL-in record enters `final_in_waiting` (§7.5), and any other record ends. A later claim may fetch but cannot restore `Ref` membership before actual admission |
| `invalid`/matched, with hash | `x` is rejected for this tip: the record ends, and later claims cannot fetch. Report `invalid_body`, with a fault mark charged to that donor. If the item was FINAL-in, also emit `final_in_consensus_invalid` |
| `refused`/matched, with hash, any `RefusalReason` | Nonpunitive. A FINAL-in record enters `final_in_waiting` (§7.5). Any other record ends and `x` is marked locally rejected, with a refusal mark charged to that donor, and claims cannot fetch until tip reset or independent admission |

A refusal never establishes invalidity. Probation, rejected, locally rejected and unavailable marks last until tip reset. They survive rollover. Reaching the global ceiling on their storage (§12) suspends new unadmitted claims and fetches until tip reset, and preserves existing awaiting obligations. Ordinary host admissions continue.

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

The timers for both limits are scheduled even when `D<3`. The veto therefore always has an exit other than the tip.

### §7.6 Voting override

Voting override of a host policy refusal is not part of this version [D6]. A policy refusal is handled as any other refusal in §7.3, and no vote can cause a host to admit anything. **Whether to keep this, given the blast radius in §13, is an open owner question.** The provisional default is that a frozen winner doesn't replace the loser in the mempool. The design for a later version is in the non-normative note `src/snowstorm/docs/V3-OVERRIDE-DESIGN-NOTE.md`. Nothing in this specification depends on that note.

**One seam.** Everything that depends on this decision is the `refused` row of §7.3, together with `RefusalReason`. Replacement, if chosen later, adds a host action at that row. The host's eviction and admission then reach the core as an ordinary `TxRemoved` and `TxAdmitted` in commit order, and §7.4 associates them with the live record. No other rule consults a refusal, so §8.5, §11 and the wire would not change.

## §8 EVIDENCE

### §8.1 Sample

`D` is the number of connected, compatible, pollable peers, at most 1024. `D<3` opens no round, and the node relies on ordinary block relay.

**K is latched.** [D13] At the first round after a tip reset, a rollover or a performed idle cut, the node sets `K=min(D,sample_size)`, with default `sample_size=37` [D7], and keeps it. No run exists at those points, so setting K clears nothing, and K is raised only there. While K is latched, a round samples `n=min(D,K)` peers and every count is still against K. The `K-n` unsampled places behave as abstentions, which are conservative and do not reduce K. K is lowered only at a round start where `D < success_threshold(K)`, because success has become impossible: then `K=min(D,sample_size)`, which clears nonterminal runs under §8.3. Peer churn therefore cannot clear a run while success remains reachable. A population change during a round does not abandon it, and affects only the next round.

**Drawing.** At round start, take the canonical peer list ascending by PeerId and draw `n` distinct peers by partial Fisher–Yates: for `i` in `0..n-1`, swap position `i` with `i+bounded(D-i)`. Then draw each slot's nonce in selection order, and send in that order. Each round samples afresh.

**Small K.** The `D<3` rule exists for correctness only. It does not make small samples useful: at K=3, success requires all three peers, one silent peer blocks it, and a run needs 24 unanimous rounds (§8.3). A K of 8 or more is the practical floor.

### §8.2 Majority preference

Each nonfinal item has a stored preference and two cumulative counters. At round end, if strictly more than `K/2` sampled peers voted for a side, increment that side's counter once. Preference follows the larger counter and keeps its value on a tie. Abstentions supply no vote and do not reduce K. Silence alone therefore cannot produce a success or move a preference; it can delay decisions.

### §8.3 Confidence

Let `p0=(1+beta_max)/2`. The single derived threshold for every role is:

`a = success_threshold(K) = min{ y : Pr[Binomial(K,p0) >= y] < 1/2 }`, computed by exact rational comparison.

It gates item-side confidence, root success, the deadline order statistic and the doubling predicate. A side succeeds when its support `y` reaches `a`, always against full K. Consecutive successes on one side accumulate. A success on the other side starts a new run. A round without success clears the run. A change of K clears a nonterminal run, but never the majority counters.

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

**Why the budget holds.** By induction on step 2, rounding up gives `M_r(t) >= Q · 2^r · Pr_{p0}[S_r=t, Y_i>=a ∀i]`. So qualifying at length `r` has probability at most `2^-r · τ/Q <= b · 2^-(r-2)` under independent `Binomial(K,p0)` support. Summed over `r>=3`, each run start spends at most `b`. The floor in `e'_K` costs no budget, because the tail is calculated for this integer statistic itself and not for a real-valued one it approximates. `e'_K` is nondecreasing in `y` and the gate is monotone, so the event is monotone in each `Y_i`. The bound therefore also holds when each round's support, given the past, is stochastically at most `Binomial(K,p0)`, which covers abstentions and any `K-n` unsampled places.

**Check values at `beta_max=1/5`, `epsilon=10^-9`.** These come from a scratch calculator, agreeing with an exact-rational version wherever that was run, and they are not a substitute for an independent oracle. The definition above is normative.

| K | a | `e'(a)` | `e'(K)` | `R` root | `R` item | `T_3` root, item | `T_4` root, item |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 3 | 3 | 35 | 35 | 24 | 24 | none | none |
| 8 | 6 | 26 | 94 | 42 | 44 | none (first `T_6`=564, 564) | none |
| 16 | 11 | 25 | 188 | 47 | 48 | 564, 564 | 570, 581 |
| 32 | 20 | 17 | 377 | 244 | 253 | 572, 585 | 635, 649 |
| 37 | 23 | 17 | 436 | 263 | 272 | 578, 595 | 643, 660 |
| 64 | 39 | 16 | 754 | 1423 | 1474 | 594, 611 | 660, 677 |
| 128 | 78 | 18 | 1509 | 193 | 200 | 605, 622 | 672, 690 |

**Table production.** The node consults a run table and never runs the dynamic program at construction or in operation. `run_qualifies` is a lookup that cannot allocate or fail. A table's canonical bytes are, little-endian: the ASCII tag `snowstorm-run-table-1`; `s`; `beta_max` and `epsilon` as u64 numerator and denominator in lowest terms; the first and last K; then for each K ascending: `a`, `e'_K(a..K)` as u32, then two lists, root first: `R` as u32, followed by `T_r` as u64 for `r` in `3..R` inclusive, with `2^64-1` meaning none. Its identity is the SHA-256 of those bytes.

The generator runs steps 1 to 5 over the score offset from `r·e'_K(a)`, with no floating point. The recursion fits 256-bit intermediates, while `v(y)` and `e'_K(y)` need arbitrary-precision integers, since for example `5^128` takes 298 bits and the exact floor compares a tail to the 16th power. A digest is recorded only after two independently written generators produce identical bytes, and a slow exact-rational oracle confirms them for small K, under the review rules of the freeze procedure. The built-in table covers K in `3..64` at the default `beta_max` and `epsilon`. A host using any other values or a larger `sample_size` builds a table with `build_run_table`, offline or at startup, and supplies it in `Config`.

**Feasibility.** `sample_size` is at most 128. `build_run_table` returns `infeasible` when any `R` exceeds 4096 or the total number of DP transitions exceeds `2^42`. An infeasible configuration has no table, and so fails at construction (§1.4). A scratch calculation puts the default parameters at about `8.3·10^10` transitions for K in `3..64`, with about 42 seconds for K=64 alone in unoptimized code, and `1.1·10^12` for K in `3..128`. K=1024, with `R=5692`, is no longer supported.

### §8.4 FINAL

FINAL is immutable for the item lifetime and takes no further updates. **An item can't be FINAL-in with stored preference OUT.** A run measures recent support and the counters measure the whole lifetime, so a run can qualify while `count_out` is larger. Reaching FINAL-in then sets the stored preference to IN, in the staged step of §8.7, and the counters keep their values. FINAL-out moves the item's bodies to retired, out of `A` and exclusions. FINAL-out on a Pending item has no bodies: the item and its record end. An outcome still owed for its token then finds an unknown token and is ignored. A later body enters `U` under §7.4, and a later claim starts afresh under §7.1. FINAL-in cannot leave through a tally. Removal, rollover, an idle cut and tip reset end the lifetime. Per-item FINAL is not a freeze gate.

### §8.5 Effective preference

`W` is computed from stored preferences and the following derived constraints. They are pure rules: they fabricate no FINAL-out, overwrite no terminal decision and cast no vote. A blocked body is outside `W` and appears in `X` when no other body keeps its ID in `W`.

**Conflict.** A body directly conflicting with `O_{k-1}` or a live FINAL-in winner is effectively OUT. It cannot replace a frozen winner within a tip. Among active stored-IN bodies with a direct conflict, take bodies in order of FINAL-in first, then larger `count_in - count_out`, then lower `TxKey`, and keep each body that conflicts with none already kept. If directly conflicting bodies are both FINAL-in, emit `conflict_double_final_in` once and keep neither.

**Dependency closure.** [D8] A child is effectively OUT while any TxId of its in-tip parents has no body in `O_{k-1} ∪ W` (§3.1). After the conflict step, repeatedly remove violators until none remain. The result is unique, and `O_{k-1} ∪ W` is always dependency-closed.

Activating either constraint clears the blocked item's nonterminal IN confidence run and preserves its majority counters and fetch reservation. A blocked item cannot gain IN confidence until unblocked.

Cost is bounded by the affected edges, at most the indexed-input limit (§12) per recomputation. Recomputation occurs only at round end and on membership events.

[SIM] Rule D8 is unchanged in this version, but its behaviour on chains is unmeasured. A blocked child appears in peers' exclusions, and those count as NO. A parent's OUT period can therefore push a child to a real FINAL-out through ordinary votes, although the rule itself fabricates none. The simulation lane covers this before freeze.

### §8.6 Root run

Only verified REPLY_MATCH replies to the captured root count as root matches. A round is a root success when their count `y` reaches `success_threshold(K)`, and it contributes `e'_K(y)` to one consecutive run, whose thresholds use budget `epsilon` (§8.3).

Any change to `W` or its body commitment clears the run immediately, including a recovery, a preference move, an active removal or a constraint change. A round whose captured root differs from the current root at scoring contributes nothing to the new root. Confidence for a new root is always fresh. Ordinary admissions, `U` changes and Pending changes leave `W` and hence the run untouched. A round without success, a change of K, an idle cut, rollover and tip reset also clear it.

### §8.7 Round end and freeze

Round-end processing is one ordered step:

1. Discard retained replies and fix all arrival observations.
2. Update counters, preferences, runs and FINAL for captured live items, staging terminal outcomes so that traversal order cannot pick a winner.
3. Publish anomalies, then apply §8.5 to obtain the current `W`.
4. If `W` or its commitment changed, clear the root run. Otherwise score the round's root matches under §8.6.
5. Record sizing and timing (§§6.8, 6.9).
6. Evaluate freeze.
7. If idle with a cut due, include its time in the next `ScheduleTimer`. The cut itself runs on `TimerFired` (§5.4). A `TimerFired` that ends a round runs these steps first, then any due cut, then opens the next round.
8. Schedule the next round.

Freeze exactly when the root run qualifies under §8.3, `W` is nonempty, no FINAL-in item is Pending (§7.5) and no resync is pending (§11.2). An empty candidate continues polling and emits nothing. There is no early freeze outside round end, and each batch emits once.

### §8.8 What this establishes

The accounting tests a local null: support for a side or root is at most `p0` throughout a run. Call a FINAL or freeze **false** when it qualifies under that null. Under a valid conditional response model, the probability of a false FINAL or freeze per item side, and separately for the root, is at most `epsilon` per run start, so it scales with the number of runs: 3000 run starts per tip gives about `3·10^-6` per item at `epsilon=10^-9`.

**Epsilon is not a split-freeze probability.** A freeze at 61% support is not false under this definition, yet a 39% side can later freeze something else after support moves. Nothing here bounds the chance that two honest nodes freeze different sets.

This is a conditional local bound. For one round, sampling without replacement appears no worse than the binomial: a scratch calculation across D up to 10,000 and K up to 64, with `floor(0.6·D)` supporters, found the hypergeometric tail never exceeded the binomial at any `y >= a`. That is a calculation, not a proof. Live asynchronous replies, correlated or nonstationary preferences and network convergence are open obligations. Passing acceptance tests establishes neither statistical safety nor agreement. A frozen batch is local coordination state and not finality.

## §9 SIMULATOR AND EVALUATION

A simulator drives `SnowstormNode` only through `apply`, keeps ground truth outside the core, and sends actual serialized messages. It stamps every result with source commit, dirty flag, binary hash, configuration hash, seed and start time. Each evaluation states its transaction-body traffic, byte accounting and service-delay assumptions before claiming a complete network model.

Evaluation must report false and split freezes, assumption violations and limit hits explicitly. Measurements of v1 sessions or of earlier simulator models do not establish v3 behaviour. These behaviours are unmeasured until such a run exists: completion on all-terminal rounds, dependency closure on chained transactions, the recovered-item path as an isolated effect, the idle discovery and return-step rules under load [SIM], and first-qualifying lengths under the integer score.

## §10 STATS AND OBSERVABILITY

`stats()` is a read-only value copy, may allocate and is never part of a hot path. It exposes every body's class, incarnation and effective preference; `A`, `X`, `Ref`; items with run scores; records; failure marks; per-donor fault and refusal charges; batches with roots; prefix and working roots; root run; the latched K; the round with its slots and terminal causes; peers; both budget balances; the run table digest; exact allocation attribution; counters for every discarded input class; and the previous call's committed decodes with original source cells, reclassifications, associations, votes applied and whether the candidate changed.

These let an independent harness recompute sets, reference, residuals and votes without trusting the core's reported membership. Nodes receive no oracle truth. Observation is a host policy, not a core behaviour switch: a harness may select a lighter simulation mode only if the same calls and actions occur, and acceptance runs use full observation.

Named diagnostics include `same_ids_different_root` (§6.6), `prefix_isolated_rounds` (a round where more than half of K draws `prefix_mismatch`), `idle_disclosures` (§7.1), `rejected_id_admissions` (§5.2) and `awaiting_admission_expired` (§7.5). A host can use these to observe the limitations in §13.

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

`TipChanged` is an atomic reset, identical for connect and disconnect. Tip generation increments, including when the context repeats. Discarded: all epochs, overlays and archive; `U`, `A`, `W`, items, records, marks, per-donor charges and over-quota flags, rounds and sizing's active state. All tokens become stale. Preserved: connections, reply estimates and token and poll-ID generators. `surviving` is the complete live set under the new tip. It enters `U` at the new key; the epoch becomes 1; K is latched afresh; and with `auto_cut` on, the first cut runs at once. Journal events at or below `seq` become stale. `resync_pending` clears, because `surviving` is authoritative.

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
| Reply | No current slot with this peer and `poll_id` at offsets 74–81, or slot already resolved | Discarded, counted, not parsed. No decode, fetch, sizing or vote |
| Reply | Correlates, but fails to parse | Terminal as `malformed`, reported (§6.5) |
| Reply | Correlates and parses, but header context differs from the slot | Terminal as `header_mismatch`, reported (§6.5) |
| `WireMessage` | Peer unknown or incompatible | Ignored, counted |
| `TimerFired` | Nothing due | No effect |
| `JournalOverflowed` | Wrong tip context | Ignored, counted |
| `MempoolResync` | Wrong tip context, or `seq` below last applied | Ignored, counted. `resync_pending` stays set, and the host captures again |
| `TipChanged` | `seq` at or below last applied | Ignored, counted |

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
| Capture records per round; slots | M+P; K |
| Retained replies; retained cells | K; `K*max_cells` |
| `max_symbol_index`; `max_cells` | `min(2^39-1,64M+4096)`; `min(max_symbol_index+1,74892)` |
| `reply_cell_room(X)` | `min(max_cells, floor((B-140-8|X|)/28))`, at least 4 since `|X|<=M` |
| Signed claims per inbound peel; per reply peel | 2M; 2M+P |
| Indexed spent inputs; inputs per body | `max_indexed_inputs`, derived default 16M; `max_inputs_per_body`, derived default `max_indexed_inputs/16` |
| Sizing | Two banks of `max_samples_per_bank`; one workspace of `max_cells` residual cells and terms, reserved once |
| Active-state cached cells; staged extension | `max_cells`, plus each probe index `2^j-1 <= M` at or above `max_cells`, each. That is `max_cells+1` from M=131071, because probe 131071 lies above the prefix, and `max_cells` below it. At most one staged extension at a time, kept until published or cancelled, and released at tip reset |
| Sketch-cached distinct IDs | M. Each charges one item record, one schedule row and its slot table share (see byte accounting) |
| Actions per call | `16(D+1)+4*max_cells+4P` records, each `Send<=B` |
| Outbound queue across calls | None |

An admission above a limit is a typed `capacity` error with no partial mutation.

**Responder budget.** [D18] Two token buckets refill by Time: one per connected peer and one for the whole node. A poll reaching §6.4 step 4 costs

`poll_base_units + |selected raw set| + m + reply_cell_room(|selected X|)`,

an upper bound on its work, charged to both buckets before any work. It proceeds only if both can pay, and otherwise neither is charged and it draws REPLY_ABSTAIN(resource_limited). When the reply is built, `reply_cell_room` minus the cells actually sent is refunded to both. With `C = poll_base_units + M + 2*max_cells`, derived defaults are `poll_base_units=64`; per peer `units_per_second=16C` and `burst_units=4C`, with a new connection starting at `C` rather than at burst, so a reconnect buys one poll and not eight; node-wide `units_per_second=max(2^24,16C)` and `burst_units=max(2^22,4C)`, starting at burst. These are configurable values, not measurements. At maximum M, sustained honest load can saturate the node-wide default, and so can hostile load: the bucket has no fair share, so a few peers sending maximal polls can consume it and make honest polls abstain. This bounds work, not availability, and a host running near that M must measure and set its own values. One unit per raw ID understates a historical poll, which encodes `E_e` afresh at about `2·ln(m)` cell updates per ID. The bound still holds at a different constant, which is unmeasured. Other rate limiting belongs to the host.

**Cell generation beyond the cached prefix.** In the active state, a range a peer can reach is generated by budgeted resumable extension. Historical service keeps nothing (§5.6), so it stages no extension and its encoding is covered by the poll's cost. One unit is one item visited; one schedule hit read or stepped past, including steps below the range and repeats of hits past the row; one cell written or moved, with a cell's columns counting once; or one comparison in a search of cached indices that are not consecutive. One hit can be charged twice, once read and once written, so the count is an upper bound on these operations. Work actually done is charged to both buckets as it runs, in addition to the poll's cost. If a bucket cannot pay, the poll draws REPLY_ABSTAIN(resource_limited), and the staged extension stays for a later poll to resume, so a repeated request makes progress and repeats no work. No cells were sent, so the whole `reply_cell_room` part of the upfront charge is refunded, and the rest of it and the extension work stay charged. A step may exceed its budget by one item or by the final publication. That excess is charged, and a balance stops at zero.

**Units are not equal in time.** One run under load measured about 5 to 90 ns per unit depending on shape, with a generator step costing about 15 times the rest. That is one run. The budget figures above stay unmeasured and provisional, and none was changed for it. Any time limit derived from units must assume the dearest shape. For scale, if all of the node-wide `2^24` units per second were extension work, that spread is about 0.08 to 1.5 seconds of work per second.

**A peel over its claim limit** commits nothing: its reply is undecoded (§6.6), and an inbound poll gets the fallback (§6.4). A partial list would let the sender choose which claims a node acts on.

**Failure-mark quotas.** [D12] Each new mark in probation, rejected, locally rejected or unavailable is charged to the donor whose outcome created it. A mark that already exists charges nothing. Marks from `not_found`, unbound and invalid outcomes are **fault marks**, and locally rejected marks from `refused` outcomes are **refusal marks**. Both count toward `Q`, since they use the same storage. A connection whose total reaches `Q` has its further claims refused until the next tip reset or its disconnection, and each refusal is counted. Charges and the over-quota flag reset at tip reset, so honest long-lived peers do not accumulate them across blocks. The core emits `PeerMisbehaved(failure_quota)` at most once per tip per connection, and only when that connection's fault marks alone reach `Q`. A quota reached with refusals emits nothing, because an attacker who splits conflicting spends can make a node refuse what honest peers relay. The per-donor limit on live records works the same way and is counted without a report. Existing obligations stand.

**Failure-mark ceiling.** `F` remains the global limit on each table, as a backstop. Reaching it within one tip needs charges from at least `ceil(F/Q)` distinct PeerIds: 9 at M=1, and at least 64 at `M>=112`. A `not_found` makes two marks and only one of them in probation, so filling the probation table takes about twice that many donors. No single connection can reach it. Reaching it sets a node-wide suspended flag for the rest of the tip (§7.3), rather than evicting marks. A host's connection policy decides how expensive those PeerIds are, including reconnects (§13).

**Byte accounting:** every core allocation belongs to fixed node bytes (at most 4096), fixed peer bytes (at most 1024), one record capacity above, or an explicit variable payload. Actual requested capacities, padding, indices and shared-handle storage count. Host body payloads and the immutable shared run table are host memory. In `AllocationObservation`, a node-based container reports `live_records` equal to `capacity_records` in allocated nodes, with `record_bytes` the node size. A vector reports size and capacity. A payload with no record count, such as sketch rows and batch IDs, uses `variable_bytes` with zero records. Each record type is at most 128 bytes, excluding counted variable payloads, and a completed idle peer holds no dynamic capacity. The bound is per record type, not per ID: a distinct ID in the sketch cache has a 56-byte item record, a 128-byte schedule row and 32 bytes of slot table, all counted, for 216 bytes per item of capacity in the current engine and about 57 MB at maximum M. The slot table has `bit_ceil(2M)` 16-byte slots, so its share is 32 bytes per item at maximum M and up to 64 at smaller M. Rows and slots belong only to admitted items, are reserved at construction, and are bounded by M rather than by IDs a peer shows.

## §13 LIMITATIONS

- **Not finality.** Partitions or nonrepresentative peers can yield different frozen sets. Ordinary block validity remains the authority, and block fallback is mandatory.
- **A node that froze a losing prefix is isolated until the next tip.** [D15] If a node froze `AB` while the peers it polls froze `ABC`, those peers hold no record of its prefix, and its polls draw `prefix_mismatch`. It cannot decode, fetch or vote against them, and no rejoin protocol exists in this version, so it loses coordination with them for the rest of the tip. Bodies still reach it by host relay. The batch itself stays valid and immutable. `prefix_isolated_rounds` counts the condition. Nodes that reach one cumulative set by different paths are not affected, since state is selected by prefix root.
- **A variant or conflict split can stop the whole network for a tip.** [D6, an open owner question, §7.6] A host mempool holds one body per TxId and one spend per output, and a variant has a different tx_hash and so a different short ID. If nodes split between two variants or two spends, each node's host refuses the other side's body, so a root can match only among nodes on the same side. Support for any root is then at most that side's share of the sample, on **both** sides. These are calculated expected rounds to freeze in the large-population limit, assuming independent `Binomial(K,p)` support on a stable root, for the K named in each row, under the `T_r` of §8.3. They are calculations, not measurements, and a simulation is checking them:

  | Agreeing fraction `p` | 65% | 70% | 75% | 80% |
  |---:|---:|---:|---:|---:|
  | Expected rounds to freeze, K=32 | about 3.3 million | 686 | 24 | 8.9 |
  | Expected rounds to freeze, K=37 (default) | about 1.7 million | 292 | 18 | 7.4 |

  At 1 s per round (unmeasured) and a tip of a few minutes, that means freezing at large populations practically stops below about 70% at K=37 and about 72% at K=32, and a 65/35 split stops both sides for the tip.

  **Small populations do not follow this table.** §8.1 draws distinct peers, so support is hypergeometric. A node with `D>=K` and `s` supporters always sees `y >= K-(D-s)`, so **a minority of at most `K-a` peers (14 at K=37) cannot stop a freeze**, though it can delay one: every round succeeds, and the majority side freezes within `R` rounds, 263 at K=37. Below `D=K`, K is `D` and `y=s` exactly, so a side either freezes or never does. A minority side with `s<a` never freezes. Just past the boundary the same split is far worse than the table, because `y` is capped close to `a` and scores little per round. These are calculations over the built-in table at K=37, for `floor(0.65D)` supporters, every peer answering on a stable root:

  | Peers `D`, supporters `s` | 39, 25 | 40, 26 | 41, 26 | 64, 41 | 100, 65 | 1000, 650 | Binomial limit |
  |---:|---:|---:|---:|---:|---:|---:|---:|
  | Expected rounds to freeze | 263 | 263 | 1.2·10^19 | 5.7·10^14 | 2.8·10^9 | 2.8·10^6 | 1.7·10^6 |

  Rounding of `s` also moves individual populations at higher fractions: at 70%, `D=64` (44 supporters) gives about 3250 rounds against the limit's 292. So at `D` from 37 to 40 a 65/35 split freezes the majority and stops the minority, which then has the prefix split of the limitation above, and 263 rounds may still exceed a tip. From `D=41` upward it stops both sides, in these calculations. With only the split pair in `W`, a roughly even split, which an ordinary first-seen double-spend race can produce, stops everyone, since a freeze needs a nonempty `W`. With other agreed items in `W`, it may not: each node's own side can draw a NO majority and go stored OUT, the node then votes NO on both, and the other items freeze. In a toy model, not the node, the pair dropped out at every node in all trials at 200 and 1000 peers, and less often at 60 and 40. So the band where a split stalls at load may be nearer 60% to 72%, and the simulation lane has to confirm this. The attacker's cost is one self-signed transaction with two valid witnesses, or one double spend, split across the network, and it can be repeated every block. So **coordination can be switched off per tip for very little cost.** The effect is lost coordination, not an invalid block: ordinary relay and block validation are unaffected. §8.5 cannot resolve this, because a host never tracks both bodies. T33 pins this behaviour.
- **Ground short-ID collisions can stop freezing for the whole tip.** [D16] A 64-bit short ID can be ground. Two bodies with one short ID are invisible to the sketch, so nodes holding different bodies reach equal IDs with different roots. Items agree, roots never match, and nothing freezes on that tip if neither side reaches the threshold. The blast radius is the whole tip, not one candidate. The cost is estimated at about 2^32 hash-pair evaluations per tip, which is an estimate and has not been measured. One attacker can repeat it on every tip. No in-protocol repair is specified in this version, and `same_ids_different_root` makes the condition observable. A collision can also associate the wrong open body with a recovered ID, with the same consequence. Neither produces an invalid block, and ordinary relay applies.
- **No proof of holdings.** Root votes, proofs and lists are peer assertions. A finite sketch is not an injective proof for arbitrary sets.
- **Disclosure can delay.** Recovery can revise `W` and restart confidence, so repeated disclosure of valid current-epoch members that gain a majority can delay agreement. Fabricated IDs cannot enter `W`. While idle, a peer can cause cuts earlier than `U` would otherwise accumulate, at a cost of batch size [SIM].
- **Withheld bodies.** Probation limits assumption chains and does not guarantee delivery. Fetch liveness for a body the host refuses is not promised.
- **Failure-mark exhaustion needs many PeerIds, not one, but connections are cheap.** Quotas stop one connection from suspending recovery, but reconnects are new PeerIds, so the ceiling is reachable by connection churn unless the host limits it.
- **Refusal marks can mute an honest peer for a tip.** A split that makes a node refuse what a peer relays uses up that peer's quota at that node until the next tip. This is unreported (§12).
- **Slow fetches can fill `P`.** Eight connections at the per-donor limit can fill `P` with slow fetches until host timeouts.
- **Latched K.** K lowered by a large connection loss stays low until the next rollover, performed idle cut or tip, so a small K's slow runs can persist after peers return.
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
