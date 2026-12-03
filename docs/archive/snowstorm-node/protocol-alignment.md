# Snowstorm protocol alignment

Status: read-only investigation, 2026-11-01, with Section 9 added and later updated for contract v5.40. Sections 1 to 8 predate contract v2 and are unchanged. Nothing in them is adopted by being written here. It reports where the sources disagree with the owner-confirmed target and proposes a versioned amendment. It does not change the specification, contract, paper, tests or code.

## Summary

- **No single source describes the target.** The frozen contract has no epochs at all. The paper's main text has the right lifecycle, but its appendices still let ordinary admissions join the active set. `mempool-reconciliation.md` has the right `AB|D` ownership model, attached to a different wire protocol and voting system.
- **The core defect is that an ordinary admission becomes a candidate immediately.** The frozen spec sets `Lambda=0` on admission, so the transaction joins the candidate set, the root changes and root confidence resets (§8, L195 and L197). This is the opposite of the target.
- **The target needs a new contract version, not another correction.** Earlier corrections kept every test and count. This one retires test expectations, so it must be explicit and independently reviewed (Section 3.1).
- **The 20 versus 26 discrepancy is stale text.** Current rules use one derived value, `a_K`, for both the gate and the timing rank. It equals 20 at K=32. No current rule uses 26 for timing (Section 4).
- **Terminal abstentions:** the frozen per-item rule shrinks K, which breaks the target. Keeping K fixed under that formula would count silent peers as NO votes, so the abstention rule also forces a change of evidence model (Section 5).
- **Eight owner questions remain** (Section 6). The most consequential are how a recovered item enters W (Q1) and how a working set stays dependency-closed when preferences move (Q8).

## How to read this

**Citation forms.** Line numbers refer to the files at the hashes below.

| Short form | File |
|---|---|
| `S L…` | `docs/lotus-v2/snowstorm.md`, marked normative span L7–L224 |
| `MR L…` | `docs/lotus-v2/mempool-reconciliation.md` |
| `C L…` | `daemon/lotusd/src/snowstorm/CONTRACT.md` |
| `DEC L…` | `daemon/lotusd/src/snowstorm/docs/DECISIONS.md` |
| `P-core L…` | paper `sections/core.tex` |
| `P-conf`, `P-state`, `P-epochs`, `P-timing`, `P-impl`, `P-ribbit`, `P-eval`, `P-confl`, `P-lim`, `P-fut` | paper `appendices/` files |
| `P-main`, `P-stack`, `P-tps` | paper `main.tex`, `sections/epoch-stack.tex`, `sections/tps-results.tex` |
| `SP L…`, `IN L…`, `CONF L…` | `.scratch/oneshot/SPEC-PROPOSED.md`, `.scratch/inputs/SNOWSTORM-SPEC-INPUTS.md`, `.scratch/oneshot/CONFORMANCE.md` |
| `SIM L…` | `snowstorm_rateless_stream.cpp` under `~/.gemini/antigravity/brain/81ca0285-02fd-4894-a877-b02ecdece37f/scratch/.scratch/tps_scaling_20261031/` |

**Evidence labels.** **Confirmed** means the cited text or code says it directly. **Interpretation** means my reasoning from that text. **Target** means the owner-confirmed behaviour in the task brief, which also appears at lines 132–149 of the paper's `.scratch/handoffs/lotusd-snowstorm-orchestration.txt`.

**Source pins (SHA-256 prefix).** The paper's sections and appendices are uncommitted in the `latex` repository, so file hashes are the only pin.

| File | Hash |
|---|---|
| parent HEAD, on branch `snowstorm/node` | `4117c40259e21af6…` |
| daemon HEAD | `4cb465f6ec1e24d7…` |
| normative span (matches `ACCEPTANCE.sha256` line 44) | `a8bf64af0022f6f8…` |
| `mempool-reconciliation.md` | `34061aef54cbc010…` |
| `CONTRACT.md` | `adeacc932a82e8a7…` |
| `DECISIONS.md` | `2e7eff615d71bca8…` |
| `main.tex` | `00d8703f71cc4341…` |
| `core.tex` | `afb9c05ecb27ffdb…` |
| `confidence.tex` | `d03f6a239707d9ef…` |
| `state.tex` | `7233c4814cccc5c2…` |
| `epochs.tex` | `abbf88c16091e689…` |
| `timing.tex` | `bbc4bc7c5971d2b2…` |
| `implementation.tex` | `15c591698fa91d9b…` |
| `SPEC-PROPOSED.md` | `445d4258e32ab1ed…` |
| `SNOWSTORM-SPEC-INPUTS.md` | `a8d6f14d49f30a2f…` |
| simulator source read here | `ff732ad0f6196915…` |

The simulator source read here is not the file named in the `corrected_rate25` log header, which records `415caeba…`. I use it only to show design choices, not as measurement provenance.

### The incompatible descriptions

Keep these separate. Each is internally coherent, and combining them silently would produce a protocol nobody specified.

| # | Description | Status | Admission | Voting | Wire |
|---|---|---|---|---|---|
| 1 | Marked span in `snowstorm.md`, with `CONTRACT.md` and the frozen tests | Frozen. Takes precedence over historical descriptions (S L5, L10) | Into R, then a candidate at once | Hypergeometric log-likelihood ratio: `C`, `Lambda`, `K=min(D,8)` | v1: REQ, SYMBOLS, CLOSE sessions |
| 2 | `mempool-reconciliation.md` | Banner says "Production Protocol" but cites miniblock, fraud-proof and `BatchId` material that `snowstorm.md` has since retired (MR L3; S L229–L273) | Into `U`, with one revisable `W_e` | Avalanche votes on an immutable `BatchId` (MR L73, L85) | Merklix command family, `AVABATCH` (MR L89–L99) |
| 3 | `SPEC-PROPOSED.md` | In progress. `CONF` reports convergence at round 27, while the commit that recorded this revision says "No review has been run on this revision" (`ec2ed91a2a`) | Into A, starting OUT (SP L258) | Binomial gate plus exact run thresholds | v3 one-shot POLL and REPLY |
| 4 | Paper appendices | Rendering of description 3, explicitly flagged as predating open-set ownership (P-main L147) | Into A, starting OUT (P-state L20, L30) | As description 3 | As description 3 |
| 5 | Paper main text | Current design intent. Only the preliminary TPS sweep measures it (P-core L151; P-tps L4) | Into `U` (P-core L36–L38) | As description 3 | Refers to description 4 |

`docs/plans/implementation-entry.md` contains no Snowstorm unit: a search for "snowstorm" finds zero matches, and its units are I01–I03. It constrains nothing here.

## 1. Alignment table

**Per-source tags** compare each source with the Target. `AGREE` and `DISAGREE` apply where the Target speaks. `MISSING` means the source does not address the element. `(silent)` means the Target says nothing, so the cell only records the source's position.

| Element | Spec (marked span) | `mempool-reconciliation` | Paper | `CONTRACT.md` | `DECISIONS.md` | Cross-source verdict |
|---|---|---|---|---|---|---|
| **Host owns admission; Snowstorm is notified** | AGREE, with an exception: a later admission under a rejected ID is not inserted (L39, L88) | AGREE (L13, L51) | AGREE (core L30, L36) | AGREE (L15, L89) | AGREE (L75) | **Agree.** The rejected-ID exception stays as a stated limitation |
| **Ordinary admission enters U** | DISAGREE: enters R, and `Lambda=0` makes it a candidate (L88, L197); root resets (L195) | AGREE (L20, L25, L33) | Main AGREE (core L36). Appendices DISAGREE: A plus OUT (state L20, L30; conf L22; confl L4). Conflict acknowledged at main L147 | MISSING. T8 and T9 exercise the R model (L47–L48) | MISSING. L65 assumes own admission only suppresses Pending | **Disagree** |
| **Explicit epoch cut** | MISSING. No epoch concept; conflict resolution out of scope (L41, L90) | AGREE (L25, L97). The trigger is an unspecified "adaptive cut condition", and no production caller exists at the audited pin | Main AGREE (core L38). Appendix implies a cut at rollover (epochs L13) | MISSING | MISSING | **Disagree/missing.** Trigger unresolved (Q4) |
| **Recovery revises W; admitted recovery reclassifies** | MISSING. A decode updates `plus` and may fetch (L120). No classification exists | AGREE, with direct W entry (L34, L38, L50–L54) | Main AGREE, "may be associated" (core L40). Appendix: preference is preserved and W entry needs IN (ribbit L111) | MISSING | MISSING | **Disagree on the mechanism** (Q1, Q2) |
| **Pending: membership and origin** | Live support only: in-flight, awaiting or decoded `plus`. Ordinary admissions are not Pending (L187–L191) | "Pending association" exists but is a different concept (L38) | Ordinary admissions excluded (core L40; stack L21). Adds policy-waiting and FINAL-in wait (state L22; impl L71) | L49 (T10); no independent statement | Live support with per-`plus` provenance (L61–L70) | **Agree** that ordinary admissions stay out. **Disagree** on lifetime states |
| **Pending: body outcomes** | not_found goes to probation (L134); invalid to rejected (L132); local_rejected removes the item (L138) | Late body falls back to ordinary admission (L113) | not_found and invalid agree (impl L75–L76). POLICY **preserves** the item and its votes (impl L77–L81) | T10 pins the spec (L49) | MISSING for local_rejected | **Disagree** on policy refusal (Q6) |
| **Pending: suspension and caps** | Awaiting records survive; union cap 2M+32 (L154, L171, L175) | Bounded generically (L111) | Same (impl L71, L160) | L7 records the correction | L72–L78 | **Agree** |
| **Pending across an epoch boundary** | MISSING | Target expires; body falls to `U` (L40, L52, L113) | Appendix keeps the item Pending, reset to OUT, with bindings retained (epochs L13; impl L83) | MISSING | MISSING | **Disagree** (Q5). `SIM L2119–L2122` follows MR |
| **Evidence: model** | Log hypergeometric ratio with D, M0, M1; saturating `C` and `Lambda` (L195–L205) | Avalanche confidence on `BatchId` (L73, L85) | Binomial gate `a_K`, evidence `e_K`, run thresholds `T_r` (core L83–L100; conf L30–L60) | T13 pins 19/26/35/12 (L52); L89 limits T=25 | MISSING | **Disagree** (Q3) |
| **Evidence: sample size K** | `K=min(D,8)`, also `params.h` L26 (L195) | Existing quorum (L91) | `3≤K≤D`; `D<3` idles; no production value selected; K=32 evaluated (core L52; state L36; eval L8) | Inherits | MISSING | **Disagree** (Q7) |
| **Item votes after a root change** | Captured votes discarded for that wave (L195, L205) | No confidence carries over (L35, L75) | Eligible captured item votes survive; root score does not (conf L121; impl L43) | T13 (L52) | MISSING | **Disagree.** Target speaks only of root confidence |
| **Successive epochs** | MISSING. One height-scoped set; a later root change invalidates frozen status (L88, L207) | One revisable epoch; successor opens after its parent finalizes (L23) | Sealed batches and epoch k+1 (core L34, L107) | MISSING; §8 is the only coverage | MISSING | **Disagree/missing** |
| **Freeze predicate** | `C≥Broot` **and** every candidate `Lambda=+Btx` (L207) | Atomic `FINALIZED(P_r)` (L83) | Root run qualifies, W nonempty, no FINAL-in item Pending; per-item FINAL **not** required (core L107; conf L123) | T13 (L52) | MISSING | **Disagree** |
| **Frozen immutability** | DISAGREE: "later root change invalidates frozen status … permits a new transition" (L207; `wave.cpp` L36) | AGREE (L40, L58) | AGREE (core L34, L46; epochs L15) | MISSING | MISSING | **Disagree** |
| **Later voting scoped to working epoch** | DISAGREE: votes cover all R (L197) | AGREE (L33, L62) | AGREE (core L48; stack L37) | MISSING | MISSING | **Disagree** |
| **Root confidence reset on root change** | AGREE (L195, L197, L207) | AGREE (L35, L83) | AGREE (core L40, L105; conf L121) | AGREE (T13, L52) | MISSING | **Agree in substance,** but only this mechanism survives the amendment |
| **Root function scope** | Tip identity is a **RootFn input**; root covers candidate bodies (L41; `node.h` L14) | Exact parent binding in the announcement (L93) | Tip not in the commitment; root is `ρ(O_{k-1}∪W)` (state L28; core L46) | L89 | MISSING | **Disagree.** A tip-keyed root cannot match a block's non-coinbase commitment (interpretation; Section 2.4) |
| **Overlays for mining and lookup** | MISSING; SnapBlock out of scope (L41) | Cumulative F inside `W_e` (L18). Different mechanism | AGREE: `O_k`, GBT and snap lookup (core L42–L46, L124; epochs L19–L23) | MISSING; L101 requires integration later | MISSING | **Missing from the contract** |
| **`Frozen` output** | `{root, txids}` (L32; `node.h` L39) | `FINALIZED(P_r)` | `{tip, k, ρ(O_k), txids of O_k}` (conf L125–L127) | Inherits | MISSING | **Disagree** |
| **Wire messages** | v1 REQ, SYMBOLS, CLOSE; sessions; no epoch field (L96–L112; `messages.h`) | Merklix commands; 168-byte announcement (L93–L99) | v3 POLL, MATCH, REPLY, DIFF; stateless (impl L9–L19; ribbit L85) | T11 pins v1 (L50) | Session-owner notes (L39–L50) | **Disagree three ways** (Q3) |
| **Epoch and prefix on the wire** | MISSING (tip context only, L96) | Slot in the announcement (L93) | AGREE: every message has epoch and frozen-prefix root (impl L9) | MISSING | MISSING | **Disagree** |
| **Exclusions** | `E=R_ID\C_ID`, from `Lambda≤−Btx` only (L90, L197); versioned list (L100, L112) | No exclusion concept | `A\IDs(W)`; FINAL-out leaves A; raw IDs in base (core L42; conf L64; impl L14). Bitmap and Elias–Fano are experimental (timing L31) | L57 pins honest excluded-extra fixtures | L40–L41: immutable pinned metadata | **Disagree** on scope. Under the Target, `U` must never appear here (Section 2.2) |
| **Abstentions** | Per-item K **shrinks** (L205; `wave.cpp` L119–L122). Terminal status counts as a root nonmatch (L108, L195) | Neutral `UINT32_MAX` (L85) | No vote, K unchanged (core L75; P-conf L21, L137). Base has no received-abstention message (impl L9–L19) | T13 pins Kx (L52; `voting_tests.cpp` L377) | MISSING | **Disagree.** See Section 5 |
| **Round deadline** | `2·max selected RTT` (L195) | n/a | `4·(a_K-th estimate)`, nondecreasing, conditional doubling (timing L18–L20; core L142) | T16 pins spec (L55) | MISSING | **Disagree.** See Section 4 |
| **Tip reset** | Reset everything; surviving handles re-enter R (L90) | Reassigned through new-parent validation (L58) | Lookup first, then epoch 1 with survivors IN (epochs L34) | T8/T12 (L47, L51) | L74 | **Compatible,** with the survivor classification added in Section 2.3 |

**Internal contradictions found (confirmed).**

1. Paper main text versus appendices on ordinary admission. The paper acknowledges this at P-main L147.
2. A prefix-mismatched poll receives **no reply** (P-impl L23), yet a "structurally valid complete reply under a different prefix counts for timing" (P-conf L8; P-impl L155). Only the experimental arm obviously produces such a reply (P-timing L29).
3. The MR L3 banner and its §6.4 link (L85) cite content that `snowstorm.md` has replaced with pointers to the superseded-designs archive.
4. The simulator has two preference rules for the same event:
   - Its self-test helper forces recovered items IN (`SIM L2869–L2874`).
   - Its live decode path starts an already-admitted item OUT or keeps its Pending state, and adds it to W only if preference is IN (`SIM L4225–L4238`).
5. `S L3` says the contract is "being authored" and the core is not implemented, while C L5–L9 records a freeze and two corrections. The `src/` directory has components but no `SnowstormNode` definition.

## 2. Disagreements with the Target

### 2.1 Worked case, as each source behaves today

N1 holds `AB|D`; peers hold `ABC|D`. C is being recovered when ordinary E arrives.

| Source | Result | Why |
|---|---|---|
| Frozen spec | **Fails**: no `|` exists; the candidate is effectively `ABCDE` | D and E enter R; `Lambda=0` puts both in the candidate set; each admission resets `C` (S L88, L195, L197) |
| Paper appendices | **Partial**: root is unaffected but E enters A | E is advertised in cells and exclusions at once, which contradicts P-core L36 and L42 (P-state L20, L30) |
| `mempool-reconciliation` | **Passes** the lifecycle | Table at MR L29–L36, but built on the wrong wire and voting layers |
| Paper main, with Section 3 amendment | **Passes** | Section 3.8 |

### 2.2 Core API and set definitions (confirmed)

| # | Current | Conflict with Target |
|---|---|---|
| API-1 | `on_tx_admitted` always mutates candidate state (`node.h` L64; S L88, L197) | Ordinary admission must have no epoch or root effect |
| API-2 | No cut call exists (`node.h` L49–L92) | "Explicit epoch cut" has no entry point |
| API-3 | `TxBody` exposes only txid, tx_hash and short_id (`types.h` L68–L78) | Neither conflict compatibility nor dependency closure can be checked. P-state L12 already assumes spent-input identities on the handle |
| API-4 | `Frozen{root,txids}` (`node.h` L39) | No tip, epoch, prefix or batch identity. Mining and lookup cannot use it |
| API-5 | `RootFn(tip, bodies)` (`node.h` L14; S L41) | A tip-mixed root is not a block-commitment root |
| API-6 | `Stats.frozen` is one bool (`stats.h` L257); no U, A or archive views | The `U`, working and overlay split cannot be observed or tested independently |
| SET-1 | `Reference=(own R_ID∪plus)\minus` (S L116, L118) | Applied naively, every U item makes peers decode a negative. The reference must be the epoch scope only |
| SET-2 | `E=R_ID\C_ID` (S L90) | Applied naively, all of U would be serialized as exclusions. That is a wrong vote and an unbounded-looking list |
| SET-3 | Removal has one semantic for all reasons (S L51) | Removal must branch on class: U has no effect; A revises W; frozen membership never changes |

### 2.3 Pending rules (confirmed unless noted)

- **PEND-1. No epoch binding.** Pending entries carry no epoch (`pending.h` L15–L22). Without a recovery target, a late body cannot be distinguished from an ordinary arrival.
- **PEND-2. Own membership has the wrong meaning.** "Own membership suppresses Pending" (S L187) treats U membership as held. Under the Target, a decode of an ID already in U must reclassify the item instead of starting a fetch, and S L120 has no such branch.
- **PEND-3. Independent admission loses its context.** An independent admission "consumes" the record (S L136). Under the Target it must also complete the association if the record's epoch is still current, so that "C arrives ordinarily" and "C arrives through recovery" produce the same result. Compare MR L38 and `SIM L3014–L3047`.
- **PEND-4. Policy refusal.** See Q6.
- **PEND-5. Session-based provenance.** The provenance rule at S L189 and DEC L61–L70 is tied to session `plus` entries. It cannot survive unchanged if sessions are replaced (Q3).

### 2.4 Evidence accounting and root

- **EV-1 (confirmed).** Per-item `Kx` shrinks with abstentions (S L205; `wave.cpp` L122, L126; `voting_tests.cpp` L377). The Target says K does not shrink.
- **EV-2 (interpretation).** The formula cannot simply be held at fixed K. `L(Y;D,M0,M1,K)` is negative for low Y, so a fixed K would turn silent peers into negative evidence. That contradicts "cast no vote" and S L205's "not imputed". The binomial gate has no such problem, because abstention only fails to add support (P-conf L137). The Target's abstention rule therefore effectively forces the gate model.
- **EV-3 (confirmed).** The freeze predicate requires all items saturated (S L207), whereas the paper says per-item FINAL is not a freeze gate (P-conf L123).
- **EV-4 (confirmed).** Item votes are discarded on a root change in the spec and retained in the paper (see the table). Interpretation: retaining them is safer for liveness, because a recovery event no longer erases a round of unrelated item evidence. Root evidence still resets in both.
- **Root function (interpretation).** The block commitment has no tip input, and P-state L28 and SP L48 keep tip correlation separate. Lookup therefore requires a tip-free root, and any tip binding belongs in the message context.

### 2.5 Epoch semantics (confirmed)

The frozen spec has none of the following: U, cut, batch, overlay, epoch number, successor, idle state or historical service. Its "Frozen" is a repeatable status over one mutable set (S L207). These are additions, except that S L207's invalidation rule must be removed outright.

### 2.6 Wire contract (confirmed)

- v1 has no epoch or prefix field (`messages.h` L25–L61), so a behind or ahead responder cannot be recognized.
- SYMBOLS carries a root vote with no prefix (S L100), so roots from different frozen prefixes are indistinguishable. Interpretation: this would break frozen-prefix isolation.
- Neither v1 nor v3 has a general terminal-abstention status. v1's `expired` and `resource_limited` are close, but "behind epoch" and "prefix mismatch" are absent (S L100; P-impl L9–L19).
- The simulator's evidence concerns v3 only. C L91 confirms that old simulator measurements are not evidence for this core, and the reverse also holds: v1 sessions have no epoch-scale measurements.

## 3. Proposed contract v2

Each item is the smallest change that resolves its disagreement. Wording marked "text" is proposed normative language. Q-numbers mark dependencies on Section 6, and each item is written for my recommended answer.

### 3.1 Versioning and process

The target needs an explicit major version, because C L7 and L9 describe corrections that kept every prior case and count, whereas this retires pinned expectations such as T13's K=8 voting.

1. Copy the current marked span byte-exactly to a new archive file, for example `docs/lotus-v2/research/snowstorm-core-v1.md`. Record that its hash reproduces `a8bf64af…`.
2. Replace the marked span. The checker requires exactly one marker pair (C L28), so a parallel span is not possible.
3. Add a provenance paragraph to `CONTRACT.md` in the style of C L5–L9. Old manifest `f4c5b178…`, source commits and corrections all remain historical.
4. Publish a retirement map listing every removed or changed test by name and reason. Do not edit tests silently or lower any trial count for retained behaviour (C L32, L36).
5. Run independent review, then generate a new manifest with an external trust anchor (C L24–L26). The author must not self-certify it.
6. Append a new section to `DECISIONS.md`. Do not rewrite L61–L78, which describe v1 accurately.

Authority for this is in the handoff's reconcile section, lines 154–157, which asks for explicit versioned changes and preserved manifests.

| Tests | Expected effect (interpretation; the first lane's inventory should confirm) |
|---|---|
| T1–T5 (field, cells, schedule, sketch, peeler) | Unchanged |
| T14 (boundaries), T15 (determinism) | Unchanged in purpose; transcripts regenerate |
| T6 (set store) | Retained, with U and A scoping added |
| T7, T8, T9, T10, T11, T12, T16 | Rewritten against the v2 wire and scoped sets, keeping their workloads and adversarial intent |
| T13 | Replaced. Its hand-computed LLR vectors retire. New exact vectors cover `a_K`, `e_K` and `T_r`, including K=4 and K=16 boundaries |
| New T17 | Open set: `AB|D` plus E in both event orders; no root, cell or vote change from ordinary admission |
| New T18 | Cut: complete capture, dependency closure, conflict compatibility, idle and empty cases |
| New T19 | Recovery: already-admitted, duplicate, removal and re-admission, late body after freeze |
| New T20 | Overlays: immutable batches, cumulative roots, lookup across retained overlays |
| New T21 | Terminal abstentions versus delayed replies |

The worked case needs at least **four** nodes under the paper's model, because `D<3` idles (P-state L36) and each of three nodes has D=2. MR L117 asks for "exact three-node". That test must change, or its D precondition must (Q7).

### 3.2 C2-1: scoped sets (resolves API-1, SET-1, SET-2, SET-3)

Text:

> R is partitioned into the open set U and the active advertised set A. On `on_tx_admitted`, a body enters U and changes no candidate, root, cell, reference or confidence state, unless a live current-epoch recovery target exists for that ID (C2-3). Frozen membership and body handles are retained separately until tip reset. U ∪ A ∪ archive is bounded by the existing M limits.
>
> Reference and exclusions are scoped to the epoch: `Reference=(A_ID∪plus)\minus`; `E=A_ID\C_ID`. Removal from U has no epoch effect. Removal from A revises W and follows the root rule if W changes. Frozen membership is never changed by removal. Tip reset moves all surviving handles to U and then performs the cut.

The rejected-ID exception at S L88 stays, with its diagnostic, as a documented limitation.

### 3.3 C2-2: explicit cut (resolves API-2, API-3; depends on Q4, Q8)

```cpp
// node.h: explicit, and no-op unless the working epoch is idle.
Actions on_epoch_cut(Time now);
// types.h, TxBody: sorted unique spent-input identities (P-state L12).
virtual std::span<const OutPointKey> spent_inputs() const noexcept = 0;
```

Text:

> A cut selects every x in U such that: x is not archived; x has no direct input conflict with the overlay or the selected set; and every in-tip parent of x is in the overlay or selected. Selection is the least fixed point of these rules. Selected items enter A with preference IN and leave U. Others stay in U. Cut selection has no age filter or count prefix. An empty selection leaves the epoch idle; it neither advances the epoch nor freezes.

Why the core computes this rather than receiving a list from the host (interpretation):

- The rule is structural, not transaction validation, so host ownership of validation is preserved.
- A single-owner call sees exactly the admissions delivered so far, which gives "captures complete membership" a precise meaning.
- A pure rule can be checked by an independent oracle.
- Parent links derive from `spent_inputs` txids, so the same field solves Q8 with no new action.

The alternative is `on_epoch_cut(span<TxHash> selected)`, computed by the host. That is defensible if host policy must shape the selection, but the core could not check completeness.

### 3.4 C2-3: recovery association (resolves PEND-1, PEND-2, PEND-3; depends on Q1, Q2)

- Add `recovery_epoch` to the existing per-ID Pending record, charged within the existing record cap. It carries no wire field and no host field.
- Decoded `+x` with x in U: move x from U to A immediately. There is no fetch and no second `on_tx_admitted`.
- Decoded `+x`, unadmitted and eligible: `FetchBody` as today, tagged with the current epoch.
- `on_tx_admitted` with a live target for the current epoch, **regardless of which path delivered the body**: move to A and consume the record exactly once.
- Duplicate results and callbacks stay no-ops (S L39, L136).
- A failed conflict or closure check leaves x in U, or effectively OUT, with no peer penalty.

### 3.5 C2-4: freeze, rollover, overlays (resolves API-4, API-5, API-6, EV-3)

Remove from S L207: "later root change invalidates frozen status … permits a new transition". Then:

> Freeze when the root run qualifies, W is nonempty and no FINAL-in item is Pending (subject to Q6). Atomically: `E_k := W`; `O_k := O_{k-1} ∪ E_k`; retain `ρ(O_k)`; then roll over. `A\W` returns to U. Recovery targets expire. Fetch and awaiting records survive with their tokens and reservations but leave the reference, and a later body enters U (Q5). The working epoch advances to k+1 and the cut runs (Q4).

```cpp
struct Frozen { TipContext tip; std::uint64_t epoch; Root overlay_root; Root prefix_root;
                std::vector<TxId> batch_txids; };  // E_k only
using RootFn = std::function<Root(std::span<const TxHandle>)>;  // tip removed
```

`batch_txids` carries only `E_k`, which **departs from P-conf L125–L127** (all of `O_k`). Emitting `O_k` at every freeze costs quadratic bytes over a tip, and the host can accumulate batches. The RootFn change here is semantic only. Whether RootFn should be incremental rather than hashing the full span belongs to the integration lane, and it matters: the handoff at lines 315–316 forbids rescanning history.

Add `Stats` views for U, A, W, archive batches, overlay roots and the current epoch number.

### 3.6 C2-5: evidence and root run (resolves EV-1, EV-4; depends on Q3, Q7)

Replace S §8 L195–L205 with the rules at P-core L75, L83–L100 and P-conf L20–L60: preference counters, gate `a_K`, evidence `e_K`, run thresholds `T_r` with `b=ε/2` per item side and `b=ε` for the root. K is the full selected sample for every count.

Root rule, restated without change:

> Any change to effective W membership or its candidate-body commitment clears root evidence immediately. Eligible captured item observations remain usable; they score no root other than the one captured.

`voting.h`'s LLR functions and the `hypergeometric_*` and `estimate_m1` entry points are retired from the public contract. The preview scoring in `wave.cpp` is superseded.

### 3.7 C2-6 to C2-8

**C2-6 timing.** See Section 4. **C2-7 abstentions.** See Section 5.

**C2-8 wire (Q3).** Adopt the v3 grammar at P-impl L9–L19 and add one kind:

```
REPLY_ABSTAIN (kind 4): pollID, reason:u8
  0=behind_epoch, 1=prefix_mismatch, 2=resource_limited
```

The header's epoch and prefix fields echo the poll. This removes the need to infer abstention from a mismatched header, which also resolves internal contradiction 2. v1 is dropped without negotiation, because the protocol is unreleased (project feedback memory: no compatibility for unreleased tiers). If Q3 is answered the other way, the smallest alternative is a v2 of the session grammar: add `epoch:u64` and `frozen_prefix_root[32]` to all three kinds, define `root_vote` as `ρ(O_{k-1}∪W)`, and add `behind_epoch` and `prefix_mismatch` as terminal statuses at S L100.

### 3.8 Worked case under v2

N1 holds `AB|D`. Peers hold `ABC|D`. The table assumes Q1(b) and at least four nodes.

| Event | A | W | U | P | Root run |
|---|---|---|---|---|---|
| Cut | AB | AB | (empty) | | fresh |
| D admitted | AB | AB | D | | unchanged |
| Peer cells decode `+C` | AB | AB | D | C (fetch) | unchanged |
| E admitted, in either order relative to the next row | AB or ABC | AB | DE | | unchanged |
| C admitted, or decoded if C was already in U | ABC | AB | DE | | unchanged |
| Peers vote C IN by majority | ABC | **ABC** | DE | | **cleared; fresh run for ABC** |

**If AB freezes first:** `E_k=AB` is immutable; C's target expires; its fetch survives. When the body arrives C enters U. It joins the next cut, or the next working epoch if a current-epoch decode then establishes a new target. Nothing rewrites AB.

**Under Q1(a)** the last two rows collapse, and W becomes ABC at association.

## 4. The RTT-rank discrepancy

**Confirmed.** Current rules use one value for both roles. At K=32 it is 20. No current normative or paper rule uses 26 for timing.

### Where each number comes from

| Value | Meaning | Source |
|---|---|---|
| **20** | `a_32`, the strict upper-median confidence gate: `min{y: P[Bin(32,0.6)≥y]<1/2}` | P-core L86; P-conf L33; table row at P-conf L102; `snowstorm_fountain.h` L3613 (same directory as `SIM`). Recomputed here: `P[≥20]=0.4618`, `P[≥19]=0.6039` |
| **20** | Deadline order statistic, same `a_K` | P-timing L18; P-core L142; P-eval L16; SP L227; `SIM L8116–L8120` |
| **20** | Doubling threshold, `Y+U≥a_K` | P-timing L20; SP L227 |
| 26 | Old confidence gate `⌈0.8·32⌉`, **superseded** | IN L636, then IN L818 and L829; comparison arm at P-eval L76 |
| 26 | Old RTT rank, 4× the `⌈0.8·K⌉`-th time, **superseded** | IN L623; called "historical 80% RTT rank" at P-eval L16; **stale comment** at `SIM L6842` |
| 26 | `M1tx=⌈0.8·D⌉` at D=32 in the frozen LLR: an assumed population count, not a rank or sample gate | S L195; C L52; `voting_tests.cpp` L82–L90, L281. There K is 8, not 32 |
| 26 | Support count at 80% agreement, `⌈0.8·32⌉`, as a table input | P-conf L102 |
| 26 | Rounds to FINAL at K=8 and 80% agreement. A coincidence | P-conf L100 |

The frozen contract has neither timing value. Its deadline is `2·max selected RTT` (S L195), with `K≤8`. Its separate retransmit deadline `2·RTT_j` (S L181) is unrelated to all of these.

### How it happened (confirmed)

1. The deadline began as 4× the upper median (IN L493).
2. A K=16 trace with fast and slow peers moved it to 4× the `⌈0.8K⌉`-th time (IN L623).
3. The liveness amendment replaced the gate and told the author to update "every rule that references the old gate" (IN L818). The disposition then adopted the upper median (IN L829).
4. The regenerated spec uses `successThreshold` for the deadline (SP L227), and its header says "dependent timing gates use the exact null upper median" (SP L3).
5. A review option would have kept the old timing rank while lowering the gates. It was not adopted, and was marked as needing author authorization (`~/repos/lotus-snowstorm-spec/.scratch/impcd/iteration-26/revision-b.md` L25, L52). I found no such authorization in the input bundle.

### What it means (interpretation)

The gate asks how many votes are required, and the rank asks how long to wait for them. Tying them means a round waits long enough to hear the quorum it needs. An unrelated 26 would wait for six more peers than the gate requires. Under the recommended rule, at K=32 and `p0=0.6`:

| Quantity | Gate or rank 20 | Gate or rank 26 |
|---|---|---|
| Success chance per round with 80% support, `P[Bin(32,0.8)≥r]` | 0.9939 | 0.5355 |
| Sampled slow peers needed to inflate the order statistic | 13 | 7 |
| Chance of drawing at least that many from a 20% slow population, Binomial approximation | 0.0061 | 0.4645 |

The cost is that a deadline at rank 20 can end before the 12 slower peers reply, and those peers then abstain. That is response selection, which P-core L114 and P-lim L12 leave open. These figures are not a security proof. P-eval L76's 80% comparison arm also needs care: the simulator's rank follows the same flag as the gate (`SIM L8116`), so that arm appears to change both, though P-eval L76 mentions only the gate.

### C2-6, proposed text

> `success_threshold(K)` is the sole derived value for confidence, root success, the deadline order statistic and the doubling predicate. The normal round duration is `4 ×` the `success_threshold(K)`-th smallest request-to-reply estimate among the K sampled peers. It is captured at round start and never shrinks within a tip. No constant 20, 26 or 0.8 appears in the protocol.

Also correct the stale comments at `SIM L6842` and `L7000` when any of that code is ported.

## 5. Terminal abstentions

**Target:** they cast no vote and do not reduce K.

| Source | Treatment | Against Target |
|---|---|---|
| S L108 | Correlated `expired` or `resource_limited` with the current poll_id "counts as answered nonmatch"; no item evidence. Old-poll terminal gives no new-wave answer | Root: K fixed, but scored as Y-not-incremented, so it can contribute negative evidence |
| S L195 | Missing peers are nonmatches; a wave ends when all selected have answered, terminal included | Does not wait for a terminal reply (good) |
| S L205; `wave.cpp` L119–L122, L126; `voting_tests.cpp` L377 | Abstainers excluded, and `Kx` counts only eligible peers. The test asserts `k==1` | **Reduces K per item. Disagrees** |
| MR L85, L91 | Neutral `UINT32_MAX`; quorum never reduced | Agrees in spirit |
| P-core L75 | "Abstentions supply no vote and do not reduce K" | **Agrees** |
| P-core L66, P-impl L23, P-timing L29 | Behind responder abstains **silently** in the base contract | Agrees, but the poller must wait out the deadline |
| P-core L145, P-timing L29 | Experimental: received epoch-mismatch abstention is excluded from backoff's unanswered count; K unchanged | **Agrees.** Only an experimental extension |
| P-eval L85 | Received abstentions still block the all-answered condition in the tested binary, wasting about 122–127 ms per affected round | The Target's "don't wait" is not what was measured |
| P-timing L29, P-fut L12 | Ending a round once all slots are terminal is an unmeasured proposal | Open |
| P-conf L13, L137; P-lim L12 | Silent, late, invalid and undecoded observations abstain; K stays captured | **Agrees** |
| P-impl L155 | Correlated malformed or invalid-proof arrivals count for timing, not votes | Agrees |
| C L50, L52 | T11 pins terminal statuses; T13 pins abstention evidence | Pins the disagreeing per-item rule |
| DEC | Nothing on abstentions | Missing |

### C2-7, proposed text

> Each selected slot is `unanswered`, `voted` or `terminal`. A slot becomes terminal on a correlated current-poll response that supplies no vote: REPLY_ABSTAIN, a malformed or invalid-proof arrival, or a terminal status. Terminal slots cast no vote; every count uses the full selected K. Terminal slots are excluded from `unanswered` in the doubling predicate, and a round ends when no slot is `unanswered`. An incomplete decode is not terminal for the items it did observe; it votes on those and abstains on the rest. Late or stale data is discarded and never upgrades evidence. Rescue can discover bodies but adds no vote.

This adopts the experimental behaviour and terminal-slot completion because the handoff at lines 305–307 asks not to wait for replies that already arrived. It remains **unmeasured**, as P-timing L29 says, and T21 and a matched run must cover it. Note also that a correlated behind-epoch abstention is not misbehaviour.

## 6. Owner questions

Independent work can continue on every item not listed under a question. Each recommendation is mine, not a decided rule.

**Q1. How does a recovered, admitted item enter W?**
- (a) Directly on association: W becomes ABC at once (MR L34; `SIM` self-test helper L2869–L2874).
- (b) It joins A, preference starting OUT or preserved from Pending, and enters W only when majority moves it IN (P-ribbit L111; P-conf L22; `SIM` live path L4225–L4238).
- **Recommend (b).** Both give the worked case's ABC|DE with fresh confidence. Under (a), one peer can reset the root run by disclosing one valid transaction per round, and any item a peer cut early spreads into everyone's W. Epochs then trend toward a union and may not close under load (interpretation; compare P-core L186). The live simulator's numbers come from (b).

**Q2. What does "verified" require, and are MR §§5–7 in scope?**
- (a) ID decode, plus host hash binding and validation, plus Q1's majority (paper; P-core L61).
- (b) Exact TxId and TxHash membership proof against a pinned remote proposal, with Merklix zoom, `BatchId` and Avalanche (MR L50, L62–L75, L83–L99).
- **Recommend (a),** taking only MR §§1–4's lifecycle. Option (b) requires a second voting system and wire protocol. The cost of (a) is a stated limitation: short-ID collisions can associate the wrong colliding body, which surfaces as a persistent root mismatch rather than an invalid block (S L53; P-lim L16).

**Q3. Which baseline for evidence and wire?**
- (a) Binomial gate and v3 one-shot polls (paper), reusing field, schedule, cell and peeler code and retiring sessions and LLR.
- (b) Keep LLR and v1 sessions, adding epoch fields.
- (c) Binomial gate with v2 sessions.
- **Recommend (a).** Your abstention rule and "root-confidence run" already point to the gate model (EV-2), and handoff lines 176 and 246–249 describe polls and proofs. The only measurements are for (a). Cost: the v1 session code and its tests (`session_*`, T7, T11) are superseded.

**Q4. When does the cut happen?**
- (a) Immediately at freeze, and again when an idle epoch sees U nonempty at the next scheduling point (P-core L34; `SIM L2130–L2132`, L5868–L5874, L7810–L7816).
- (b) A separate scheduler or adaptive trigger (MR L97; P-core L38's "separate cut event", which it uses only for the empty case).
- **Recommend (a),** with `on_epoch_cut` kept public so (b) stays possible. Under (a) epochs run back to back, and that is the only form measured. A batching policy is a later local tuning question. It does not need a protocol change.

**Q5. A recovered body arrives after its epoch froze.**
- (a) Keep the token and reservation, expire the target, leave the reference; the body enters U (MR L40, L113; `SIM L2119–L2122`, L2839–L2849).
- (b) Carry the item into the successor as Pending, reset to OUT, and associate it on admission (P-epochs L13; P-impl L83).
- **Recommend (a).** It matches "arrivals stay in U", and it avoids masking: an inherited Pending item in the reference cancels in the residual, so a peer can't re-establish it by a fresh decode. The "documented successor rules" in your brief are not one rule, which is why this is a question.

**Q6. May voting override host policy refusal?**
- (a) Never. `local_rejected` is final for the tip, as in S L138.
- (b) Only for validated direct-conflict alternatives (P-confl L6).
- (c) The full paper rule: (b), plus `CONSENSUS_ONLY` for nonconflict FINAL-in items, with policy-waiting state and an authorization query (P-impl L77–L91).
- **Recommend (c) in the contract, implemented after the basic epoch flow,** with the host deciding each request. It is the only form with fixture evidence (P-confl L18; the simulator's conflict test), and a node refusing what the majority froze otherwise stops matching for the rest of the tip. A FINAL-in Pending veto under (a) would have no exit, so if you choose (a), a refusal must end the veto (P-impl L81).

**Q7. What is the default K?**
- (a) `min(D,32)` when `D≥3`, as a Config value.
- (b) Keep `min(D,8)`.
- (c) Config value with no default.
- **Recommend (a).** K=32 is the only measured value, and P-state L36 selects no production crossover, so it should stay configurable. At K=8, 70% agreement takes 44 rounds to FINAL, compared with 72 at K=32, while 100% takes 6 versus 3, so neither dominates (P-conf L100, L102). With `D<3` idling, three-node regtests produce no rounds, so regtest fixtures need at least four nodes.

**Q8. How does W stay dependency-closed when preferences move?**

No source answers this. A cut's set is dependency-closed (P-core L38), but majority can then move a parent OUT while its child stays IN, and a block built from that overlay would be invalid. The paper's derived OUT rule covers only conflicts (P-confl L12). MR L56 forbids importing unrelated parents but has no preference model. The simulator has no transaction dependencies, so no measurement covers this.
- (a) Add a derived constraint: a child is effectively OUT while any in-tip parent is outside `O_{k-1}∪W`. Compute it from `spent_inputs`, as a pure rule, without fabricating FINAL-out.
- (b) Have the host veto at freeze, leaving the core unaware.
- (c) Document as a limitation and rely on ordinary block fallback.
- **Recommend (a).** Nodes need to compute the same W, and a pure rule keeps that deterministic. Option (b) makes roots depend on local host timing, and (c) defeats mining from overlays. Chained transactions must be added to the simulator before any performance claim covers them.

## 7. Confirmed disagreements and interpretation, separated

**Confirmed from cited text or code:**
- D1. Ordinary admission is a candidate at once in the frozen spec; it enters U in MR and the paper's main text; it enters A in the paper's appendices.
- D2. The frozen spec and contract have no epochs, cut, overlays or epoch wire fields.
- D3. Frozen status is revocable in the frozen spec and immutable elsewhere.
- D4. Three incompatible wire grammars and three voting models exist.
- D5. Per-item K shrinks under abstention in the spec and code; K is fixed in the paper.
- D6. Four deadline rules exist across the sources (`2·max`, upper median, `⌈0.8K⌉`-th, `a_K`-th), and only `a_K` is current. 26 in timing is historical, and it survives in a stale simulator comment.
- D7. Recovered-item preference differs between MR, paper and the simulator's own two paths.
- D8. Late bodies go to U in MR and the simulator, but stay Pending in the paper's appendices.
- D9. Policy refusal removes an item in the spec and preserves it in the paper.
- D10. RootFn takes the tip in the spec; the commitment excludes it in the paper.
- D11. `Frozen` output differs across spec and paper.
- D12. The paper contradicts itself on prefix-mismatch replies. The base grammar has no abstention message.
- D13. The paper's D≥3 rule makes MR's "exact three-node" test produce no rounds.
- D14. Only the paper's main text and MR require dependency closure, and no source maintains it after a cut.

**My interpretation, not stated by any source:**
- I1. Fixed-K LLR would turn abstentions into NO evidence, so the Target's abstention rule forces the gate model (EV-2).
- I2. A naive port leaks U into reference and exclusions (SET-1, SET-2).
- I3. A tip-mixed root cannot serve block lookup.
- I4. Direct W entry causes union growth under load (Q1).
- I5. Inherited Pending masks fresh decodes (Q5).
- I6. The slow-peer attack figures in Section 4, which use a Binomial approximation and are not a security statement.
- I7. The core can compute the cut itself and needs no association round trip, given `spent_inputs` (C2-2).
- I8. `Frozen` should carry the batch rather than the whole overlay (C2-4), departing from the paper.
- I9. All recommendations in Section 6, and the test-impact mapping in Section 3.1, which the implementation inventory lane should check.

## 8. Noted for other lanes

- **Calibration lane.** The `corrected_rate25` log prints item 70% as `127r` for K=4, while P-conf's table shows 394, with `R_item=394` in the same log row. A hand calculation at Y=3 supports 394: `(2·0.4752)^r ≤ 2×10⁻⁹` first holds at r=394. Check the simulator's table printer before relying on its K=4 row.
- **Simulator lane.** The simulator source read here (`ff732ad0…`) differs from the file recorded in the log header (`415caeba…`). Bind any measurement claim to the logged hash.
- **Paper author, not changed here.** P-main L147 already records that appendix rules need reconciling. Any Section 6 answers imply further edits to P-state L20 and L30, P-conf L22, P-confl L4, P-epochs L13, P-impl L23 and L83, and possibly P-conf L125–L127.

## 9. Contract v5.40 walkthrough

This re-walks the protocol walkthrough table of `contract-v2-review.md` against the v5.40 span, SHA256 `05af6622920307471ad662919da1a43eb210029cb5ac8c3f14e56f9e671468db`. **These are hand traces of the text. Nothing was executed, and no node exists.** v5.39 and v5.40 change only the core's interface for refused IDs and their TxId conflicts, which no row traces, so the rows stand as traced against v5.38. A toy model in that review supports only the direction of the idle rules, and a separate simulation lane is testing them under load, so rows that depend on [SIM] rules are provisional.

| Scenario | v2 result | v5.40 result | Rules |
|---|---|---|---|
| Worked case, E before C's admission | Pass | **Pass.** `W` is nonempty, so row 8 creates a Pending OUT record. C becomes active on admission, and majority moves it IN, clearing the run. `ABC\|DE` with fresh confidence | §§5.7, 7.1, 7.4 |
| Worked case, E after | Pass | **Pass.** Same result, and E touches nothing | §5.2 |
| C arrives by relay first | Pass given nonempty `W` | **Pass.** Row 2 reclassifies with no second admission when `W` is nonempty. When idle, C stays in `U`, and a cut selects it IN | §7.1 row 2 |
| C arrives by relay during the fetch | Pass | **Pass.** §7.4 consumes the record, and the later outcome finds a completed token | §7.4 |
| Majority moves C IN before the body arrives | Defined | **Pass.** Stored IN while Pending, and admission changes `W` then. The end state is the same | §§7.4, 8.6 |
| AB froze first | `E_k` immutable; later reconciliation fails (H1) | **Pass by hand trace.** `E_k` immutable. N1's prefix is unknown to `ABC` peers, so catch-up fires after 2 rounds, `C` is appended as a later batch, and N1 rejoins. Under traffic, it converges in the model with no loss at subset shares up to 30%, and a 30% subset stalls everyone at 19% per-slot loss. A node that froze the losing side of a real conflict stays split until the tip | §§5.7, 6.11 [D15] |
| Identical overlays, different epoch numbers | Fails (H1) | **Pass.** State is selected by prefix root | §6.4 step 3 |
| Removal and readmission | Pass | **Pass.** New incarnation and lifetime, and the old capture gets no vote | §§5.3, 6.6 |
| Reorg during a revisable epoch | H8 on survivors' timing | **Pass.** `TipChanged` is delivered after settlement, so `surviving` is complete at the epoch-1 cut | §§1.5, 11.3 [D17] |
| Variant or conflict split | H2 | **Provisional candidate.** Holding, flip, and an exit marked until the tip after the bound, 30 rounds at K=37. The host drops the loser after a freeze, reversing an earlier default. 24/19 ran in the model with a rollover mark, and honest cells were clean. **Partial hold denial stalls, chosen nodes can be denied for about one outpoint, which stalled the network in some seeds at 20 and 25%, with an optional gate off by default, and two-sided freezes occurred in the model at 20% and under denial** | §§1.5, 7.6, 8.2, 8.5, 13 [D6] |
| Short-ID collision | H3 | **Provisional candidate.** One body per bucket and a repair exchange, by hand reasoning. A minority of up to about 30% can stay apart until adoption | §§6.12, 8.5, 13 [D16] |
| Disconnect mid-round | Recovery undefined (B3b), K change (B5) | **Pass.** No alternate behaves as `not_found` without marks. K follows `D` down at the next round start, and doesn't change at `D>=K` | §§7.4, 8.1 |
| Cancel, then validation completes later | Pass | **Pass.** Dead token ignored, and the journal delivers an ordinary admission | §7.4 |
| Journal overflow and resync | H7 | **Pass.** Staleness by context, host holds entries above `S`, a stale resync leaves the flag set, absent awaiting records end, and an `admitted` outcome after the resync expires at its limit | §§1.5, 7.5, 11.2 |
| Arrival spread by rounds, idle nodes (new) | Nothing freezes (B1) | **Provisional pass [SIM].** Discovery while idle does not classify OUT, each holder cuts IN, and a returned body re-votes | §§5.4, 7.1 |
| Honest nodes diverging permanently? | Within a tip: H1, H2, H3 | **Within a tip, still yes:** the three documented limitations above. All end at the tip reset, and ordinary validation is never bypassed | §13 |
| Stalling forever? | B1, B5, B6, B3 | **Resolved for those paths:** B1 [SIM], B5 latched K, B6 cap and decay, and B3 veto exits. H2 and H3 can still prevent a freeze for one tip, at any node. **§13's refused-body stall is an open defect with no attacker** | §§5.4, 6.9, 7.5, 8.1 |
| One peer forcing resets or blocking cuts? | B1, B5, B4 | **Reduced.** Cuts: timing only [SIM]. Runs: cannot be reset by churn at `D>=K`, and at most once per value of K per epoch below that. Recovery: stops at that connection's per-tip quota, and refusal marks are never reported. Many connections can still reach the ceiling, and §13 says so | §§5.4, 8.1, 12 |

The answers to Q1 to Q6 used here are the coordinator's provisional answers. No owner answer exists yet.
