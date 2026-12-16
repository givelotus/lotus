# IMPCD v3.0.0 Ledger: Hash-Based Post-Quantum Signatures in Lotus Script

**Methodology:** IMPCD v3.0.0 (`iterative-multi-perspective-debugging-v3.0.0-runtime.md`)
**Design Rendering:** `docs/lotus/research/pq-hash-signatures-design.md`
**Iteration:** 0 (Initial Baseline — Ready for Two Independent Revisers)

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
- **P1 — Anchor:** Rejects any drift from the six verbatim owner quotes or scope boundary (no standalone SLH-DSA; no genesis freeze of BIP 363; no extra opcodes needed later).
- **P2 — Adversary:** Hunts for concrete counterexamples—hash/ADRS mismatches vs. BIP 363, `SizePass` undercharging or soundness holes, `MAX_ELEMENT_BYTES` overflows, WOTS+C reuse traps, Snowstorm/indexer attacks, and soft-fork tightening violations.
- **P3 — Minimalist:** Proposes deletions—challenges every opcode, every parameter bit, and every mode to ensure nothing unnecessary survives.

Domain perspectives:
- **P4 — Hash-Based-Signature Cryptographer:** Verifies exact BIP 363 v0.2.0 bit-level equivalence (`ADRS`, `F`, `H`, `T_sf`, `T_sl`, `T_k`, `H_grind`, `H_msg_sf`, `H_msg_sl`, `base_2b`, WOTS-TW checksum, WOTS+C constant-sum, cross-path binding) and WOTS reuse security bounds.
- **P5 — Node / Consensus Implementer:** Checks VM framing, canonical encoding, error vs. false semantics, `vm.cpp` / `vm_cost.inc` integration, `LiteralValue(previous)` compatibility, and C++/Python/TS/Dart parity.
- **P6 — Static-Cost Reviewer:** Audits `C_enforce` and `C_account` formulas against `costs-and-fees.md` (`1 cu = H_ref`, `2 cu` per SHA-256 compression, `5 cu/KiB` SHA-256), `SizePass` monotonicity, and non-constant fallback bounds.
- **P7 — Wallet / Key-Management Engineer:** Audits all four wallet scripts, monotone-floor on-chain counter (`leaf_ctr >= on_chain_ctr`), dropped-tx retry, Chronik indexer trust, two-device hazards, and restore skip-ahead / stateless sweep.
- **P8 — Soft-Fork / Upgrade Reviewer:** Audits `GenesisAssigned` vs. `Assigned`, `C_account` vs. `C_enforce`, `Scan` short-circuiting, relay-policy prerequisite (`RevealsReservedOpcode`), activation height defaults, 6-month notice, and mempool/cache invalidation.

---

## 4. Atomic Claim Ledger

*Status values: `open` | `locked`. Distance between ledger versions counts substantive claim additions, removals, or modifications.*

### Group A: Pinned BIP 363 Revision & Scope

- **C1** (`open`): The normative BIP 363 specification pinned by this design is `bitcoin/bips` PR #2407 commit `0e04c857ad30c1fd26f7875e1981f64cf35f0c91` (BIP 363 Version `0.2.0`, 2026-12-15; matching `SHRINCS/shrincs-bip` commit `c0cccc61c02ab0973f7e33aa88db2a12091b5439`), with 48-byte public keys (`pk_seed(16) || sl_root(16) || sf_root(16)`), 548–4,615-byte stateful FXMSS/WOTS+C signatures, and 5,777-byte stateless SLH-DSA (`d=5, h'=9, a=13, k=10, n=16, lg_w=4`) signatures.
- **C2** (`open`): Standalone NIST SLH-DSA (FIPS-205) parameter sets are excluded from Lotus consensus, VM opcodes, and vendored libraries; only BIP 363's custom-parameter stateless fallback is verified (in script under Part A, and natively in the unmerged Part B PR).
- **C3** (`open`): Because BIP 363 v0.2.0 is a Draft with incomplete test vectors, a WIP security proof, and no finalized Bitcoin consensus `ctx`, Lotus MUST NOT freeze BIP 363 into genesis consensus; Part A merges generic primitives pre-genesis and Part B remains an unmerged soft-fork PR.

### Group B: Opcode Allocation & Part A Primitives

- **C4** (`open`): Part A assigns exactly two previously unassigned single-byte opcodes at genesis: `0xb5` (`WOTS_PK`) and `0xb6` (`TWEAK_MERKLE`), neither of which conflicts with `opcodes.json`, PR #774 (`0x95`, `0x96`, `0xc7`), or `origin/feat/crypto-opcodes` (`0x97`, `0xb7`).
- **C5** (`open`): Part B reserves two unassigned single-byte `OP_SUCCESS_N` slots—`0xfb` (`CHECKSHRINCS`, `OP_SUCCESS_251`) and `0xfc` (`CHECKSHRINCSVERIFY`, `OP_SUCCESS_252`)—leaving them unassigned in `GenesisAssigned` so they remain `OP_SUCCESS_N` at genesis.
- **C6** (`open`): Existing Merkle opcodes (`MERKLEROOT_SORTED` `0xc0`, `MERKLEROOT_INDEXED` `0xc1`, `SMT_ROOT` `0xc7`) cannot verify BIP 363 Merkle paths because they require 32-byte nodes and lack `pk_seed` midstate and advancing 22-byte `ADRS` tweaks; without `TWEAK_MERKLE`, variable-depth FXMSS in script pays a 256-iteration `ENUMERATE` worst-case (~16,640 cu) even for a 1-step UXMSS signature.
- **C7** (`open`): No dedicated `FORS_PK` opcode is needed in Part A because `TWEAK_MERKLE` with `hash_leaf = 1` verifies BIP 363's 10×13 FORS forest in a single depth-1 `10 ENUMERATE` loop for ~915 cu total, while remaining agnostic to future FTS schemes (FORS+C, PORS+FP).
- **C8** (`open`): `WOTS_PK` (`0xb5`) has stack `sig msg pk_seed adrs_base N(params) → pk_out` with `N(params)` on top so `SizePass` reads it via `LiteralValue(previous)` (supporting 16-byte numeric literals and small-int opcodes).
- **C9** (`open`): `WOTS_PK` `N(params)` encodes `hash_alg` (SHA-256 / BLAKE3), `n` (16 / 32 B), `b` (2 / 4 / 6 / 8 bits), `mode` (WOTS-TW / WOTS+C / Plain untweaked WOTS), `adrs_mode` (untweaked / BIP 363 tweaked where `pk_type = hash_type + 1` and `grind_type = hash_type + 6`), and `target_sum` (16-bit constant sum for WOTS+C, 0 otherwise); any reserved bit, out-of-range field, or malformed input length is a consensus script error.
- **C10** (`open`): In `WOTS_PK` WOTS+C mode (`mode == 1`), if `sum(indexes) != target_sum`, the opcode fails with a consensus script error (no empty sentinel push).
- **C11** (`open`): Every valid `WOTS_PK` parameter combination has `len(sig) <= 4,256` bytes ($\le$ `MAX_ELEMENT_BYTES = 8,192`), output width `16` or `32` bytes, and bounded chain work ($\le 8,670$ steps, no unbounded loops).
- **C12** (`open`): `TWEAK_MERKLE` (`0xb6`) has stack `leaf auth_path pk_seed adrs_base N(params) → root` with `N(params)` on top encoding `hash_alg` (SHA-256 / BLAKE3), `n` (16 / 32 B), `adrs_mode` (0 = FXMSS prefix-update `byte[0]`/`bytes[1..8]`, 1 = XMSS/FORS payload-update `bytes[14..17]`/`bytes[18..21]`), and `hash_leaf` (0 = already hashed, 1 = apply `F` to leaf preimage first); any reserved bit, non-multiple `auth_path`, `k > 255`, or height overflow is a script error.
- **C13** (`open`): `WOTS_PK` and `TWEAK_MERKLE` match BIP 363 v0.2.0 (`wots_c_pubkey_from_sig`, `wots_tw_pubkey_from_sig`, `fxmss_pubkey_from_sig`, `xmss_pubkey_from_sig`, `fors_pubkey_from_sig`) byte-for-byte on all valid inputs.

### Group C: Part A Static Cost & Size-Pass Soundness

- **C14** (`open`): `WOTS_PK` `SizePass` transfer pops 5 items and pushes `16` (constant `params` with `n_code == 0`) or `32` (otherwise), keeping `SizeState` `Known`; its static cu charge is `4 + 2 * (S_max + c_T + (mode == 1 ? 1 : 0))` for constant `params` (504 cu for BIP 363 WOTS+C, 1,074 cu for BIP 363 WOTS-TW, 2,082 cu for 67-chain plain WOTS) and `17,380` cu when `params` is non-constant or `SizeState` is `Unknown`.
- **C15** (`open`): `TWEAK_MERKLE` `SizePass` transfer pops 5 items (recording `proof_bound = bound(auth_path)`) and pushes `16` (constant `params` with `n_code == 0`) or `32` (otherwise), keeping `SizeState` `Known`; its static cu charge is `3 + (n == 32 ? 4 : 2) * (min(255, proof_bound / n) + hash_leaf)` for constant `params` (5 cu for 1-step UXMSS, 21 cu for 9-step XMSS, 31 cu for 13-step FORS) and `3 + 4 * (min(255, proof_bound / 16) + 1)` when `params` is non-constant.
- **C16** (`open`): Both `WOTS_PK` and `TWEAK_MERKLE` static cost formulas are monotone non-decreasing in operand bounds, linear-time in `SizePass`, and soundly upper-bound actual execution work at `2 cu` per SHA-256/BLAKE3 compression (consistent with `APPROVED_MERKLE_STEP[1..2] = 2`).

### Group D: Part A Proof-of-Sufficiency Wallet Scripts

- **C17** (`open`): Wallet Script (a) (stateful SHRINCS with on-chain counter via `STATEVERIFY` + `ENFORCEOUTPUT` in MAST branch 0, stateless fallback in branch 1) verifies in ~260 B script, 564–4,631 B witness, and ~865–1,375 cu static cost (~100× cheaper than the 86,734 cu emulated WOTS baseline).
- **C18** (`open`): Wallet Script (b) (stateful SHRINCS without on-chain counter) verifies in ~210 B script, 548–4,615 B witness, and ~785–1,295 cu static cost.
- **C19** (`open`): Wallet Script (c) (full BIP 363 stateless fallback in script using Part A primitives) verifies in ~540 B script, 5,777 B witness, and ~7,250 cu static cost (0.73% of the 1,000,000 cu invocation cap), proving that future BIP 363 changes require no consensus change.
- **C20** (`open`): Wallet Script (d) (bare single-use one-time-key address) verifies in ~70 B script / 514 B witness / ~595 cu (WOTS+C) or ~45 B script / 2,144 B witness / ~2,140 cu (plain 67-chain WOTS, 40.5× cheaper than `raw-pq.mjs`).

### Group E: Wallet State Management & Lotus Hazard Model

- **C21** (`open`): On-chain counter covenants (Script (a)) MUST enforce a monotone floor `leaf_ctr >= on_chain_ctr` and write `next_on_chain_ctr = leaf_ctr + 1` (NOT exact equality `leaf_ctr == on_chain_ctr`), so a wallet that tracks an unconfirmed tx at leaf `n` can safely bump to `n+1` on its next spend without being trapped or forced into reuse.
- **C22** (`open`): Because Lotus has no RBF and no fee bumping, the sole single-device protocol-level reuse hazard is an unconfirmed tx that never confirms; wallets MUST persist `ctr → ctr + 1` before signing (store-then-sign), and may only re-broadcast the exact same tx (identical `SIGHASH`, safe under deterministic WOTS+C).
- **C23** (`open`): If two conflicting transactions signed with the *same* WOTS+C leaf reach the P2P network, the cryptographic key-reuse leak occurs immediately regardless of which transaction wins a Snowstorm pre-consensus vote; single-use keys per UTXO neutralize post-confirmation impact once the coin is drained to a fresh key, whereas reused keys remain exposed to forgery.
- **C24** (`open`): Concurrent stateful signing by two devices on one seed guarantees leaf reuse unless leaf/key spaces are disjointly partitioned or secondary devices are restricted to the stateless path.
- **C25** (`open`): A malicious or lagging remote Chronik indexer can withhold recent spends and report a stale counter; Script (a)'s `STATEVERIFY` prevents stale-counter acceptance for confirmed spends at consensus, while Script (b) wallets MUST use `max(local_durable_ctr, indexer_ctr + 1)` and never trust a remote indexer alone.
- **C26** (`open`): On seed restore when an unconfirmed or unbroadcast spend may exist, the recommended default is to spend via the stateless fallback path and sweep to fresh keys; if stateful continuation on a restored covenant key is required, the wallet MUST apply a skip-ahead margin `M >= 16` (`leaf_ctr = on_chain_ctr + M`).

### Group F: Part B Native BIP 363 Soft Fork & Tightening Proof

- **C27** (`open`): Part B assigns `0xfb` (`CHECKSHRINCS`, plain) and `0xfc` (`CHECKSHRINCSVERIFY`, VERIFY) with stack `sig msg ctx pubkey N(mode) → Boolean / empty`, matching BIP 363 v0.2.0 `shrincs_verify` byte-for-byte; malformed `pubkey` (`!= 48` B), `ctx` (`> 255` B), or `mode` (`∉ {0,1,2}`) is a script error in both forms, while invalid/wrong-length `sig` pushes `0` in `0xfb` and fails in `0xfc`, with no dependence on the following instruction.
- **C28** (`open`): Part B `SizePass` transfer pops 5 items and pushes `16` (`0xfb`) or nothing (`0xfc`), staying `Known`; `C_enforce` charges `10 + 2*(250 + depth_bound) + ceil(5*(msg_bound + ctx_bound)/1024)` (512–1,020 cu + `H_msg`) when `mode == 1` or (`mode == 0` and `sig_bound < 5,777`), and `5,594 + ceil(5*(msg_bound + ctx_bound)/1024)` otherwise, covering a batch of one for `CHECKSHRINCSVERIFY`.
- **C29** (`open`): Part B is a strict soft-fork tightening (`Valid_post ⊆ Valid_pre`): `C_account` remains frozen on `GenesisAssigned` (so `L(tx)`, `C_block`, fee floor, fee burn, coinbase claim, and `StateRoot` are identical pre- and post-activation), while `C_enforce(W) = structural(W) + instructions(W) >= structural(W) = C_account(W)` ensures any block passing `MAX_INVOCATION_COST` and block script-cost limits post-activation also passes pre-activation.
- **C30** (`open`): Part B activation is controlled by per-network `Consensus::Params::shrincsActivationHeight` (`std::nullopt` on mainnet and testnet; `0` on regtest), requires a $\ge$ 6-month advance release notice before mainnet activation, invalidates affected mempool/script caches at the activation boundary, and depends on the pre-genesis `RevealsReservedOpcode` relay-policy fix (`origin/feat/crypto-opcodes`).

### Group G: Non-Regression & Isolation

- **C31** (`open`): Part A and Part B introduce zero changes to existing opcode bytes, existing opcode semantics, existing static cost formulas, existing contract branch roots, or live testnet validity.
- **C32** (`open`): `WOTS_PK` and `TWEAK_MERKLE` are reflected identically across `lotusd` (`vm.cpp`, `vm_cost.inc`, `opcode_coverage.json`), `docs/lotus/tools/opcodes.json`, `docs/lotus/scripts.md`, `docs/lotus/costs-and-fees.md`, the Python reference model, `tools/lotus-compiler`, and `sdk/dart/lib/src/v2/vm_cost.dart`.

---

## 5. Iteration 0 Record (Handoff to Independent Revisers)

- **State:** 32 open claims (`C1`–`C32`), 0 locked, 0 disputed.
- **Next step:** Two independent IMPCD revisers on different models critique `C1`–`C32` across perspectives `P1`–`P8` (citing claim ID, severity `1–10`, evidence class `counterexample | argument | preference`, and smallest fix), then each produces an independent revised ledger for the Iteration 1 consensus step.
