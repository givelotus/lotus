# IMPCD v3.0.0 Ledger: Hash-Based Post-Quantum Signatures in Lotus Script

**Methodology:** IMPCD v3.0.0 (`iterative-multi-perspective-debugging-v3.0.0-runtime.md`)
**Design Rendering:** `docs/lotus/research/pq-hash-signatures-design.md`
**Current State:** Converged (`Converged` Stop Rule Triggered at Iteration 2)

---

## 1. Author Intent (Fixed Anchor)

Verbatim owner statements governing this design (only the owner may change this section):

1. *"SHRINCS that are compatible with bitcoin core"*; SLH-DSA (FIPS-205) as a standalone scheme is explicitly NOT wanted.
2. *"The state could easily be maintained on chain to avoid the recovery problems."*
3. *"fee bumps don't happen on lotus. replacements don't happen on lotus, a transaction that never confirms could be a problem, but is small and the wallet would track that and the next on chain spend would bump the state."*
4. *"you can look at the indexer in the wallet and pick n+1"*.
5. *"SHRINCS should be left in a PR for now using a pair of opcodes that can be soft-forked in."*
6. *"I don't want to need to add new opcodes for devs later."*

**What this concept MUST NOT become:**
- Do not freeze an unstandardised BIP 363 Draft into Lotus genesis consensus.
- Do not design, implement, or vendor standalone NIST SLH-DSA (FIPS-205).
- Do not add speculative opcodes beyond the minimal set required for affordable in-script verification.
- Do not alter existing contracts' branch roots, existing opcode semantics, existing prices, or live testnet validity.

---

## 2. Completion Criteria

Every criterion below must be answered by locked claims before convergence:

1. **BIP 363 Compatibility:** A BIP 363 signature produced by the pinned reference implementation (`bitcoin/bips` PR #2407 `0e04c857ad30` / `shrincs.py`) verifies on Lotus byte-for-byte on both stateful and stateless paths.
2. **Part A Sufficiency:** Part A generic primitives suffice to verify both stateful and stateless BIP 363 paths (plus bare WOTS) in Lotus Script at stated cu/byte costs well within VM limits (`10,000` B script, `8,192` B element, `1,000,000` cu/invocation), so a later BIP 363 parameter/format change requires NO consensus change.
3. **Static Cost & Size-Pass Soundness:** Every new opcode (Part A and Part B) has an exact static cu formula and a sound `SizePass` transfer rule with bounded work and no unbounded loops.
4. **Soft-Fork Tightening:** Part B (`CHECKSHRINCS` / `CHECKSHRINCSVERIFY`) is provably a strict tightening of pre-activation consensus rules (`Valid_post ⊆ Valid_pre`, `C_enforce >= C_account`, identical `StateRoot`).
5. **Zero Regression:** Zero changes to existing contracts' branch roots, existing opcodes, existing prices, or live testnet validity.

---

## 3. Perspective Roster

Core IMPCD v3 perspectives (mandatory):
- **P1 — Anchor:** Rejects any drift from the six verbatim owner quotes or scope boundary.
- **P2 — Adversary:** Hunts for concrete counterexamples—hash/ADRS mismatches vs. BIP 363, `SizePass` undercharging or soundness holes, `MAX_ELEMENT_BYTES` overflows, WOTS+C reuse traps, Snowstorm/indexer attacks, and soft-fork tightening violations.
- **P3 — Minimalist:** Proposes deletions—challenges every opcode, parameter bit, and mode.

Domain perspectives:
- **P4 — Hash-Based-Signature Cryptographer**
- **P5 — Node / Consensus Implementer**
- **P6 — Static-Cost Reviewer**
- **P7 — Wallet / Key-Management Engineer**
- **P8 — Soft-Fork / Upgrade Reviewer**

---

## 4. Atomic Claim Ledger (Post-Iteration 1)

*Status values: `open` | `locked`. Claims unchanged across two accepted iterations lock in Iteration 2. Ledger size: 35 claims (+3 from 32 = +9.4%, well within the 20% growth guard).*

### Group A: Pinned BIP 363 Revision & Scope

- **C1** (`open`): The normative BIP 363 specification pinned by this design is `bitcoin/bips` PR #2407 commit `0e04c857ad30c1fd26f7875e1981f64cf35f0c91` (BIP 363 Version `0.2.0`, 2026-12-15; matching `SHRINCS/shrincs-bip` commit `c0cccc61c02ab0973f7e33aa88db2a12091b5439`; companion `SHRINCS/libshrincs` `e33b4a62a686` covers formally verified WOTS+C only), with 48-byte public keys (`pk_seed(16) || sl_root(16) || sf_root(16)`), 548–4,615-byte stateful FXMSS/WOTS+C signatures, and 5,777-byte stateless SLH-DSA (`d=5, h'=9, a=13, k=10, n=16, lg_w=4`) signatures.
- **C2** (`locked`): Standalone NIST SLH-DSA (FIPS-205) parameter sets are excluded from Lotus consensus, VM opcodes, and vendored libraries; only BIP 363's custom-parameter stateless fallback is verified (in script under Part A, and natively in the unmerged Part B PR).
- **C3** (`locked`): Because BIP 363 v0.2.0 is a Draft with incomplete test vectors, a WIP security proof, and no finalized Bitcoin consensus `ctx`, Lotus MUST NOT freeze BIP 363 into genesis consensus; Part A merges generic primitives pre-genesis and Part B remains an unmerged soft-fork PR.

### Group B: Opcode Allocation & Part A Primitives

- **C4** (`open`): Part A assigns exactly two previously unassigned single-byte opcodes at genesis: `0xb5` (`WOTS_PK`) and `0xb6` (`TWEAK_MERKLE`), conflict-free against `opcodes.json`, PR #774 (`0x95`, `0x96`, `0xc7`), `origin/feat/crypto-opcodes` (`0x97`, `0xb7`), `origin/feat/bls-opcodes` (`0xf7`, `0xf8`), and `origin/feat/pq-selectors` (`0xbd`/`0xc6` profiles 4–5), leaving 18 unassigned single-byte `OP_SUCCESS_N` slots after Part A.
- **C5** (`resolved`: superseded by the owner decision of 2026-12-15 to assign `0xfb`/`0xfc` at genesis; no reservation, activation height or soft-fork gate): Part B reserves two unassigned single-byte `OP_SUCCESS_N` slots—`0xfb` (`CHECKSHRINCS`, `OP_SUCCESS_251`) and `0xfc` (`CHECKSHRINCSVERIFY`, `OP_SUCCESS_252`); Part A MUST keep `0xfb` and `0xfc` OUT of `opcodes.json["opcodes"]` and `GenesisAssigned`, recording them only in a separate top-level `"reserved"` array in `opcodes.json` and in `docs/lotus/scripts.md` §Unassigned bytes so `check_opcode_coverage.py` passes.
- **C6** (`locked`): Existing Merkle opcodes (`MERKLEROOT_SORTED` `0xc0`, `MERKLEROOT_INDEXED` `0xc1`, `SMT_ROOT` `0xc7`) cannot verify BIP 363 Merkle paths because they require 32-byte nodes and lack `pk_seed` midstate and advancing 22-byte `ADRS` tweaks; without `TWEAK_MERKLE`, variable-depth FXMSS in script pays a 256-iteration `ENUMERATE` worst-case (~16,640 cu) even for a 1-step UXMSS signature.
- **C7** (`open`): No dedicated `FORS_PK` opcode is needed in Part A because `TWEAK_MERKLE` (`hash_leaf = 1`) together with PR #774's `SLICE` (`0x95`) / `SPLICE` (`0x96`) verifies BIP 363's 10×13 FORS forest in a single depth-1 `10 ENUMERATE` loop for ~1,400–1,600 cu total (including inline 4-byte endian reversal for `be32(tree_index)`), while remaining agnostic to future FTS schemes (FORS+C, PORS+FP).
- **C8** (`open`): `WOTS_PK` (`0xb5`) has stack `sig msg pk_seed adrs_base N(params) → pk_out` with `N(params)` on top so `SizePass` reads it via `LiteralValue(previous)` (emitting `PUSH_16` whenever `params > 16`).
- **C9** (`open`): `WOTS_PK` `N(params)` encodes `hash_alg` (0=SHA-256, 1=BLAKE3), `n_code` (0=16 B, 1=32 B), `w_code` (0=`b=2`, 1=`b=4`, 2=`b=8`, 3=error — so `b | 8` always holds), `mode` (0=WOTS-TW, 1=WOTS+C, 2=Plain untweaked WOTS requiring `n_code == 1` to eliminate the $2^{64}$ untweaked 16 B collision break), `adrs_mode` (0=untweaked iff `mode == 2`, 1=BIP 363 tweaked with `pk_type = hash_type + 1`, `grind_type = hash_type + 6`, preserving `adrs_base[10..13]` in `F`/`T` and omitting it in `H_grind`), and `target_sum` (16-bit constant sum in `[1, L*(w-1)-1]` for WOTS+C, 0 otherwise); any reserved bit, out-of-range field, or malformed input length is a consensus script error.
- **C10** (`locked`): In `WOTS_PK` WOTS+C mode (`mode == 1`), if `sum(indexes) != target_sum`, the opcode fails with a consensus script error (no empty sentinel push).
- **C11** (`locked`): Every valid `WOTS_PK` parameter combination has `len(sig) <= 4,256` bytes ($\le$ `MAX_ELEMENT_BYTES = 8,192`), output width `16` or `32` bytes, and bounded chain work ($\le 8,670$ steps, no unbounded loops).
- **C12** (`open`): `TWEAK_MERKLE` (`0xb6`) has stack `leaf auth_path pk_seed adrs_base N(params) → root` with `N(params)` on top encoding `hash_alg` (0=SHA-256, 1=BLAKE3), `n_code` (0=16 B, 1=32 B), `adrs_mode` (0=FXMSS prefix-update `u8(adrs_base[0])`/`be64(adrs_base[1..8])`, 1=XMSS/FORS payload-update `be32(adrs_base[14..17])`/`be32(adrs_base[18..21])`), and `hash_leaf` (0=already hashed, 1=apply `F` to leaf preimage first); `k == 0` returns `leaf` (`hash_leaf == 0`) or `F(pk_seed, adrs_base, leaf)` (`hash_leaf == 1`); any reserved bit, non-multiple `auth_path`, `k > 255`, or height overflow is a script error.
- **C13** (`locked`): `WOTS_PK` and `TWEAK_MERKLE` match BIP 363 v0.2.0 (`wots_c_pubkey_from_sig`, `wots_tw_pubkey_from_sig`, `fxmss_pubkey_from_sig`, `xmss_pubkey_from_sig`, `fors_pubkey_from_sig`) byte-for-byte on all valid inputs.

### Group C: Part A Static Cost & Size-Pass Soundness

- **C14** (`open`): `WOTS_PK` `SizePass` transfer pops 5 items and validates `LiteralValue(previous)`: if valid, it pushes `16` (`n_code == 0`) or `32` (`n_code == 1`) and charges `4 + 2 * (S_max + c_T + (mode == 1 ? 1 : 0))` cu (504 cu BIP 363 WOTS+C, 1,074 cu BIP 363 WOTS-TW, 2,082 cu 67-chain plain WOTS), applying even in `Unknown` `SizeState` per `costs-and-fees.md:112`; if `LiteralValue(previous)` is absent or invalid (e.g., inside an unexecuted `IF` arm), it pushes `32` and charges `17,380` cu. `SizeState` stays `Known` when entry is `Known`.
- **C15** (`open`): `TWEAK_MERKLE` `SizePass` transfer pops 5 items (capturing `proof_bound = bound(auth_path)`) and validates `LiteralValue(previous)`: if valid, it pushes `16` (`n_code == 0`) or `32` (`n_code == 1`) and charges `3 + (n == 32 ? 4 : 2) * (min(255, proof_bound / n) + hash_leaf)` cu (5 cu 1-step UXMSS, 21 cu 9-step XMSS, 31 cu 13-step FORS; using `proof_bound = 8,192` in `Unknown` state); if absent or invalid, it pushes `32` and charges `3 + 4 * (min(255, proof_bound / 16) + 1)` cu (`1,027` cu in `Unknown` state). `SizeState` stays `Known` when entry is `Known`.
- **C16** (`open`): Both `WOTS_PK` and `TWEAK_MERKLE` static cost formulas are monotone non-decreasing in operand bounds, linear-time in `SizePass`, soundly upper-bound execution at `2 cu` per SHA-256/BLAKE3 compression, register `CheckCostProfile` bases (`4` and `3`), and define unapproved-profile metering in `Machine::Execute` so `executed_cost <= charged_cost` holds under `differential_cost.py`.

### Group D: Part A Proof-of-Sufficiency Wallet Scripts

- **C17** (`open`): Wallet Script (a) is a self-initialized single-lineage stateful vault/anchor UTXO (accounting for `state-output-unauthorized` on external `CHECKSIG` senders), using `STATEVERIFY` + `ENFORCEOUTPUT` in MAST branch 0 (stateless fallback in branch 1), exact tree-shape leaf ordinal `ord` (UXMSS: `leaf_index <= 1`, `ord = ((255 - leaf_height) << 1) - leaf_index`; BXMSS depth `d`: `leaf_height == 255 - d`, `ord = leaf_index`), and constant-length `SPLICE` (`514 SPLICE`, `18 SPLICE`), verifying in ~280 B script, 564–4,631 B witness, and ~890–1,400 cu static script cost (~97× cheaper than the 86,734 cu baseline).
- **C18** (`open`): Wallet Script (b) (stateful SHRINCS without on-chain counter, using constant-length `SPLICE` and validating `len(auth_path) == 16*(255 - leaf_height)` and `leaf_index < 2^leaf_depth`) verifies in ~210 B script, 548–4,615 B witness, and ~785–1,295 cu static script cost.
- **C19** (`open`): Wallet Script (c) (full BIP 363 stateless fallback in script using Part A primitives + PR #774 `SLICE`/`SPLICE`) verifies in ~560 B script, 5,777 B witness, and ~8,500–9,500 cu static script cost (< 1% of the 1,000,000 cu invocation cap; `L(tx)` ~21.5k cu), proving future BIP 363 changes require no consensus change.
- **C20** (`open`): Wallet Script (d) (bare single-use one-time-key address) verifies in ~70 B script / 514 B witness / ~595 cu (WOTS+C) or ~45 B script / 2,144 B witness / ~2,140–2,150 cu (32 B WOTS; tweaked `mode == 0` gives full 256-bit classical / 128-bit quantum second-preimage security vs 128-bit classical collision security for untweaked `mode == 2`).

### Group E: Wallet State Management & Lotus Hazard Model

- **C21** (`open`): On-chain counter covenants (Script (a)) MUST enforce a monotone floor `ord >= on_chain_ord` (using C17's UXMSS/BXMSS ordinal `ord`) and write `next_on_chain_ord = ord + 1` on continuation (with terminal drain either keeping a dust state-anchor or permanently retiring the key), and MUST follow single-active-UTXO lineage discipline (never sharing one Script (a) key across independent UTXOs without a shared durable local counter).
- **C22** (`open`): Because Lotus has no RBF and no fee bumping, the sole single-device protocol-level reuse hazard is an unconfirmed tx that never confirms; wallets MUST persist `next_ctr → next_ctr + 1` before signing (store-then-sign; noting VM/disk snapshot rollback remains a hazard), and re-broadcasting MUST re-send the persisted raw signed transaction bytes—never rebuild/re-sign (e.g., changing anti-fee-sniping `tx.lock` alters `SIGHASH` and leaks the leaf).
- **C23** (`open`): Reusing a WOTS+C leaf (`w=16, L=32, S=240`) on two distinct messages drops $\mathbb{E}[\sum \min(d_1, d_2)]$ to ~155.5 and yields an exact 2-signature `H_grind` forgery cost of **median $2^{38.6}$ SHA-256 hashes (p5 $2^{31.7}$, 1-in-500 $2^{26.9}$)**—**0.15 to 18.5 seconds on one RTX 4090 GPU**, far faster than Lotus's 2-minute PoW block interval; the leak occurs on the wire regardless of which conflicting tx wins a Snowstorm vote, so any leaf reuse on an unspent UTXO is immediately exploitable until confirmed.
- **C24** (`locked`): Concurrent stateful signing by two devices on one seed guarantees leaf reuse unless leaf/key spaces are disjointly partitioned or secondary devices are restricted to the stateless path.
- **C25** (`open`): A malicious or lagging remote Chronik indexer can omit recent spends and report a stale counter; because `STATEVERIFY` rejects stale counters at node validation *after* a tricked wallet has already broadcast a reused-leaf signature, Script (a) wallets reading `on_chain_ord` remotely MUST verify UTXO inclusion against PoW header `utxo_root` (`StateRoot`), and Script (b) wallets MUST use `next_ctr = max(local_next_ctr, indexer_max_used_ctr + 1)` rather than trusting an unauthenticated remote indexer alone.
- **C26** (`open`): On seed restore when an unconfirmed or unbroadcast spend may exist, the recommended default is to spend via the stateless fallback path and sweep to fresh keys; if stateful continuation on a restored covenant key is required, apply skip-ahead margin `M >= 16` (`+M` for BXMSS; `+2*M` on UXMSS `ord`, noting UXMSS permanently adds `16*M` B to future signatures).

### Group F: Part B Native BIP 363 Soft Fork & Tightening Proof

- **C27** (`open`): Part B assigns `0xfb` (`CHECKSHRINCS`, plain) and `0xfc` (`CHECKSHRINCSVERIFY`, VERIFY) with stack `sig msg ctx pubkey N(mode) → Boolean / empty`, matching BIP 363 v0.2.0 `shrincs_verify` byte-for-byte with no dependence on the following instruction; non-sig checks (`mode ∈ {0,1,2}`, `len(pubkey) == 48`, `len(ctx) <= 255`) run first and error in both forms, while invalid/empty/wrong-length `sig` or mode-vs-indicator mismatch (`mode == 1 && indicator == 0xff`, `mode == 2 && indicator < 0xff`) is a non-verifying signature (pushes `N(0)` in `0xfb`, fails in `0xfc`, matching `scripts.md:760`); `EvaluateVmSimulated` (`AssumeSignatures()`) enforces step 1 and accepts simulated sigs.
- **C28** (`open`): Part B `SizePass` transfer pops 5 items and pushes `16` (`0xfb`) or nothing (`0xfc`), staying `Known`; `C_enforce` charges `10 + 2*(254 + depth_bound) + ceil(5*(msg_bound + ctx_bound)/1024)` (520–1,028 cu + `H_msg`, including 4 fixed `H_msg_sf` compressions) when `mode == 1` (even in `Unknown` state, using `depth_bound = 255`) or (`mode == 0` and `sig_bound < 5,777`), and `5,594 + ceil(5*(msg_bound + ctx_bound)/1024)` otherwise (including absent/invalid constant `mode`), covering a batch of one for `CHECKSHRINCSVERIFY`.
- **C29** (`open`): Part B is a strict soft-fork tightening (`Valid_post ⊆ Valid_pre`): `C_account` remains permanently frozen on `GenesisAssigned` (so `L(tx)`, `C_block`, `FeeFloorFor`, fee burn, coinbase claim, and `StateRoot` are identical pre- and post-activation), while `C_enforce(W) = structural(W) + instructions(W) >= structural(W) = C_account(W)` ensures any block passing `MAX_INVOCATION_COST` and block script-cost limits post-activation also passes pre-activation.
- **C30** (`resolved`: superseded by the owner decision of 2026-12-15 to assign `0xfb`/`0xfc` at genesis; no reservation, activation height or soft-fork gate): Part B activation is controlled by per-network `Consensus::Params::shrincsActivationHeight` (`std::nullopt` on mainnet and testnet; `0` on regtest), requires a $\ge$ 6-month advance release notice before mainnet activation, depends on the pre-genesis `RevealsReservedOpcode` relay-policy fix (`origin/feat/crypto-opcodes`), and notes testnet's `fRequireStandard = false` (`chainparams.cpp:410`) requires wallets never to create unguarded `0xfb`/`0xfc` outputs on testnet before testnet activation.

### Group G: Non-Regression, Parity & Integration Requirements

- **C31** (`locked`): Part A and Part B introduce zero changes to existing opcode bytes, existing opcode semantics, existing static cost formulas, existing contract branch roots, or live testnet validity.
- **C32** (`open`): `WOTS_PK` and `TWEAK_MERKLE` MUST be reflected identically across `lotusd` (`src/lotus_v2/vm.cpp`, `vm.h` `VM_OPCODE_REGISTRY_SHA256`, `vm_cost.inc`, `vm_test/opcode_coverage.json`), `docs/lotus/tools/opcodes.json` (with `0xfb`/`0xfc` only in `"reserved"`), `docs/lotus/scripts.md`, `docs/lotus/costs-and-fees.md`, the Python reference model & shared JSON vectors, `tools/lotus-compiler` (`src/{opcodes.ts,vm.ts,view-vm.ts,vm-cost.ts,optimizer.ts}`, `python/lotus_v2_vm_cost.py`, `test/fixtures/node-static-cost.json`), and `sdk/dart/lib/src/v2/vm_cost.dart`.
- **C33** (`open`): For Lotus transaction spends, SHRINCS wallet scripts (Part A Scripts (a)–(c) and Part B `CHECKSHRINCS`/`CHECKSHRINCSVERIFY`) sign `msg = SIGHASH(sighash_mode)` (32 B) with default `ctx = b""` (while Part B's explicit `ctx` operand also verifies arbitrary Bitcoin BIP 363 `ctx` strings and data signatures); shared JSON test vectors generated directly by pinned `shrincs.py` (`0e04c857ad30`) MUST verify byte-for-byte across `shrincs.py`, the Python reference model, `lotusd`, and `lotus-compiler` on both stateful (UXMSS & BXMSS, 1–4 B `leaf_index`) and stateless paths.
- **C34** (`open`): `WOTS_PK` and `TWEAK_MERKLE` specify MSB-first `base_2b`, canonical `16..1,024` B `Numeric(params)` decoding, explicit `start_height`/`start_index` extraction and `k == 0` semantics, and BLAKE3 Block 0 pre-compression (avoiding `blake3.c:135` per-step re-compression of `seed_pad`).
- **C35** (`resolved`: superseded by the owner decision of 2026-12-15 to assign `0xfb`/`0xfc` at genesis; no reservation, activation height or soft-fork gate): Part B `lotusd` implementation MUST pin `TransactionStaticInvocationCost` / `V2TransactionLinearCost` to `Scan(..., /*genesis=*/true, false)` (`C_account`), check `sum C_enforce <= 2 * max_block_size` separately in `V2BlockScriptCostWithinBudget` without polluting `g_v2_tx_cost_cache`, and gate `0xfb`/`0xfc` via a `SCRIPT_VERIFY_SHRINCS` flag mixed into `ScriptCacheKey` (reorg-safe) and `VmScriptRevealsReservedOpcode` (refusing before activation, relaying after).

---

## 5. Iteration Log

### Iteration 0 (Baseline)
- **Ledger:** 32 open claims (`C1`–`C32`), 0 locked.

### Iteration 1 (Independent Audit & Consensus Step)
- **Reviser 1:** `impcd-reviser-1` (Gemini 4 Carbon High, board `#7`)
- **Reviser 2:** `impcd-reviser-2` (Gemini 4 Hydrogen High, board `#6`)
- **Disagreement / Step-Size Error:** Low — both independent revisers converged on every Sev $\ge 7$ defect (`C5`, `C9`, `C14`/`C15`, `C17`/`C21`, `C23`, `C29`/`C30`) with matching concrete counterexamples. Consensus step **ACCEPTED**.
- **Consensus Resolutions Applied:**

| Claim(s) | Max Sev | Evidence | Resolution Applied |
|---|---|---|---|
| `C1` | 2 | Counterexample | Noted `libshrincs` scope (WOTS+C only) and `H_msg_sf` $\ge 4$ compressions in §1.1/§1.3. |
| `C4` | 5 | Counterexample | Added `feat/bls-opcodes` (`0xf7`, `0xf8`) and `feat/pq-selectors`; updated remaining `OP_SUCCESS_N` count to 20 before / 18 after Part A. |
| `C5` | 7 | Counterexample | Kept `0xfb`/`0xfc` OUT of `opcodes.json["opcodes"]` at genesis; placed only in top-level `"reserved"` array and `scripts.md` §Unassigned bytes. |
| `C7`, `C19` | 5 | Counterexample | Updated FORS (~1,400–1,600 cu) and Script (c) (~8,500–9,500 cu) estimates; noted PR #774 `SLICE`/`SPLICE` dependency and endian reversal. |
| `C8`, `C9`, `C12`, `C34` | **9** | Counterexample | Forbade `mode == 2 && n_code == 0` ($2^{64}$ collision break); dropped `b = 6` (`w_code`: 0/1/2 = `b=2/4/8`); defined `base_2b`, `PUSH_16`, `Numeric(params)`, `adrs_base[10..13]`, `start_height`/`start_index`, `k == 0`, and BLAKE3 Block 0 pre-compression. |
| `C14`, `C15`, `C16` | 7 | Counterexample | Added invalid-constant `SizePass` fallbacks (`17,380` cu / `1,027` cu / `32` B), preserved valid constant in `Unknown` state (`costs-and-fees.md:112`), fixed `506 -> 504` cu typo, and specified `CheckCostProfile` + unapproved-profile metering. |
| `C17`, `C18`, `C20`, `C21` | **8** | Counterexample | Scoped Script (a) to self-initialized single-lineage vault (`state-output-unauthorized`), defined exact UXMSS (`((255-h)<<1)-i`) & BXMSS (`i`) leaf ordinals, terminal drain, constant-length `SPLICE`, and table label `Static Script Cost (cu)`. |
| `C22`, `C23`, `C25`, `C26` | **9** | Counterexample | Replaced false WOTS+C forgery math with exact DP bound (**median $2^{38.6}$, p5 $2^{31.7}$, 0.15–18.5 s on 1 GPU**); forbade rebuild-and-resign; required UTXO proof against `utxo_root` for remote `on_chain_ord`; clarified `indexer_max_used_ctr + 1` and UXMSS `+2*M` skip-ahead. |
| `C27`, `C28` | 6 | Counterexample | Clarified `0xfb`/`0xfc` validation order & mode-mismatch as non-verifying sig; included 4 `H_msg_sf` compressions (`254 + depth_bound`, 520–1,028 cu) + invalid-constant fallback (`5,594` cu) + `EvaluateVmSimulated`. |
| `C29`, `C30`, `C35` | **8** | Counterexample | Specified exact `lotusd` Part B plumbing (`TransactionStaticInvocationCost` pinned to `genesis = true`, separate `C_enforce` block-budget check without polluting `g_v2_tx_cost_cache`, `SCRIPT_VERIFY_SHRINCS` in `ScriptCacheKey` and `VmScriptRevealsReservedOpcode`, testnet `fRequireStandard = false` warning). |
| `C32`, `C33` | 5 | Argument | Made `C32` normative with full artifact list; added `C33` (`SIGHASH` + `ctx = b""` convention and shared `shrincs.py` JSON test vectors). |

- **Disputed Items:** None.
- **Minority Report (open Sev $\ge 8$):** None (all 4 Sev $\ge 8$ items from Iteration 1 resolved by consensus).
- **Ledger Distance:** 21 claims modified, 3 added (`C33`–`C35`), 0 removed (35 claims total, +9.4%).

### Iteration 2 (Verification & Convergence)
- **Reviser 1:** `impcd-reviser-1` (Gemini 4 Carbon High, board `#11`) — all 35 claims `PASS`, zero open findings of Sev $\ge 3$.
- **Reviser 2:** `impcd-reviser-2` (Gemini 4 Hydrogen High, board `#10`) — all 35 claims `PASS`, zero open findings of Sev $\ge 3$.
- **Prose nit fixed:** Corrected Design §3.2 parenthetical `2 * c_T = 138` cu to `134` cu (`c_T = ceil((22+4256+9)/64) = 67`).
- **Ledger Distance (`d(c_1, c_2)`):** **0 substantive claim changes** (`T(c_1) = c_1`).
- **Growth Guard:** 32 → 35 claims (+9.4% $\le$ 20% cap).
- **Claim Locking (§3.5):** Claims unchanged across both accepted iterations (`C2`, `C3`, `C6`, `C10`, `C11`, `C13`, `C24`, `C31`) marked `locked`; all remaining claims (`C1`, `C4`, `C5`, `C7`–`C9`, `C12`, `C14`–`C23`, `C25`–`C30`, `C32`–`C35`) passed Iteration 2 unchanged at the fixed point.
- **Minority Report (open Sev $\ge 8$):** Empty (0 items).
- **Completion Criteria (1)–(5):** All 5 answered.
- **Stop Rule Triggered (§5):** **`Converged`** — fixed point reached; design locked for implementation.
