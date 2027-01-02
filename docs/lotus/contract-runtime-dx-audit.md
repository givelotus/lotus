# Lotus Contract Runtime & Compiler DX Audit

> **Status:** Living pre-mainnet-freeze audit log initiated during **Phase 1 (`GiftClaim` + generic `lotus/contract-artifact/2` runtime)**.
> Subsequent phases (`sdk/dart`, Vase PWA, Dart Vase) append cross-platform runtime and wallet-integration findings here.

---

## 1. Executive Summary

Building a real, non-hardcoded `GiftClaim` contract (`tools/lotus-compiler/examples/gallery/gift_claim.lotus`) and wiring it for on-device wallet instantiation across TypeScript, Python, and Dart surfaced **seven concrete developer-experience (DX) and runtime-architecture friction points**. The highest-priority blocker — lack of on-device parameterized template instantiation — was resolved in Phase 1 via `templateSlots` and `instantiateContractArtifact`. The remaining items are documented below with concrete pre-freeze recommendations.

---

## 2. Phase 1 Findings (Compiler, Artifact Schema & Transaction Runtime)

### DX-01 (Critical — Resolved in Phase 1): No On-Device Parameterized Template Instantiation
- **Observed Friction:** `compileContract()` required every constructor parameter (`<claim_key, refund_key, refund_height>`) to be bound at compile time and baked the resulting constants directly into `methods[*].scriptHex` without recording patch offsets. Mobile (Dart Vase) and web (Vase PWA) wallets could not ship a single precompiled `lotus/contract-artifact/2` JSON and instantiate fresh per-gift keys and expiry heights on-device without bundling the full `.lotus` compiler.
- **Resolution Implemented:**
  - Added optional `templateSlots: { name, type, byteStart, byteEnd }[]` to `MethodArtifact` in `tools/lotus-compiler/artifact-v2.schema.json`.
  - Added `compileContractTemplate(source, { contract })` in `@givelotus/compiler/generic`, which compiles with distinct deterministic placeholders per parameter index and records exact P03 push-instruction byte spans for every constructor parameter occurrence.
  - Added pure, zero-compiler `instantiateContractArtifact(template, bindings)` in `@givelotus/compiler/template` (re-exported from `transaction-runtime`, `call-runtime`, and `generic`) and `instantiate_contract_artifact(template, bindings)` in `python/lotus_v2_call_runtime.py` / `python/lotus_v2_transaction_runtime.py`.
  - Instantiated artifacts are byte-for-byte identical to full `compileContract` output (including variable-width `Bytes(N)` push resizing, `sourceMap` shifting, `staticResources.scriptBytes`, leaf hashes, Merkle proofs, and `policy.root`).

### DX-02 (High): P01 Outer `lock` Bit-Packing Footgun (`(height << 8) | kind`)
- **Observed Friction:** In `.lotus` source, `check_lock(1, refund_height)` takes two separate `Int` arguments (`kind = 1` for absolute block height, `bound = refund_height`). However, `TransactionIntent.lock` in `transaction-runtime` expects the raw wire-packed 64-bit integer `(BigInt(refund_height) << 8n) | 1n` (low byte = lock kind `0|1|2`, upper 56 bits = lock value).
- **Silent Failure Hazard:** Passing a raw block height such as `lock: 850000n` either fails with `invalid P01 lock encoding` (when `height & 0xff > 2`) or **silently encodes the wrong block height** (`height >> 8`, e.g., `850177` encodes `kind = 1, height = 3321`)!
- **Pre-Freeze Recommendation:** Add a first-class helper `encodeAbsoluteLock({ kind: 'height' | 'time', value: bigint })` (or accept a typed union on `TransactionIntent.lock`) across TypeScript, Python, and Dart runtimes so callers never hand-shift lock bits.

### DX-03 (High): `assertContractArtifact` Couples TypeScript Runtime to the Full Compiler
- **Observed Friction:** In `tools/lotus-compiler/src/call-runtime.ts`, `assertContractArtifact` calls `verifyArtifactSource`, which invokes `compileContract` (parser, typechecker, Forth IR, optimizer) to recompile `artifact.source`. Consequently, importing `@givelotus/compiler/transaction-runtime` in a browser wallet (Vase PWA) pulls in the entire compiler bundle, whereas Python (`lotus_v2_call_runtime.py`) and Dart (`sdk/dart/lib/contract_runtime.dart`) perform structural + P02 Merkle verification without a compiler.
- **Resolved (2027-01-01):** `assertContractArtifact` checks the structure and recomputes the leaves, proofs and root, as Python and Dart do. `verifyArtifactSource` is for developers and CI. Recompiling proved nothing to a wallet: the coin commits to the scripts, and the source comes from the same site as the rest of the file.

### DX-04 (Medium): Static `check_lock` / `check_sequence` Bounds Are Not Exported in `templateSlots`
- **Observed Friction:** At compile time, `lockProblem()` in `src/generic.ts` statically rejects out-of-range lock bounds (e.g., `refund_height < 0` or `refund_height > 0xffffffff` for `check_lock(1, refund_height)`). When instantiating on-device via `instantiateContractArtifact`, only the `Int` signed-128-bit range is enforced; an invalid height is only caught later by `verifyArtifactSource` (TS) or P03 VM execution.
- **Pre-Freeze Recommendation:** Extend `TemplateSlot` (or `constructor` metadata) with optional numeric domain bounds (`min`, `max`) derived from `check_lock` / `check_sequence` uses so all wallet runtimes fail fast before funding a gift UTXO.

### DX-05 (Medium): TypeScript vs. Python `transaction-runtime` API Asymmetry
- **Observed Friction:**
  - TypeScript exports `estimateTransactionCuAndFee`, `simulateFeeAndAdjustChange`, and `SPEC_FEE_PARAMETERS` directly from `@givelotus/compiler/transaction-runtime`.
  - Python (`python/lotus_v2_transaction_runtime.py`) does not expose `estimate_transaction_cu_and_fee`, keeps `SPEC_FEE_PARAMETERS` only in `lotus_v2_fees`, and mixes dataclass fields (`plan.fee_atoms`) with plain `dict` entries (`plan.requests[0]["digest"]`, `plan.fee_requirement["requiredFeeAtoms"]`).
- **Pre-Freeze Recommendation:** Align exported helper names and return shapes across TypeScript, Python, and Dart runtimes.

### DX-06 (Low — Resolved in Phase 1): Optimizer Unary Hash Folding Ignored `foldable: false`
- **Observed Friction:** In `tools/lotus-compiler/src/optimizer.ts`, `foldUnary` folded `SHA256`, `HASH256`, and `BLAKE3` even on pushes marked `foldable: false` (constructor constants). For a contract hashing a constructor parameter, that would have silently erased the template slot.
- **Resolution Implemented:** Guarded `foldUnary` with `if (a.templateParam) return undefined;` when emitting template slots.

### DX-07 (Low — Resolved in Phase 1): Identical Placeholder Keys Cause Duplicate Method Leaf Errors
- **Observed Friction:** Compiling a multi-method template where two branches differ only by constructor key (e.g., `claim_key` vs. `refund_key`) would fail `tree()` with `duplicate method leaf` if both parameters received the same placeholder public key.
- **Resolution Implemented:** `compileContractTemplate` assigns distinct deterministic valid placeholders per parameter index (`1*G`, `2*G`, `3*G`, … for `PublicKey`; `1`, `2`, … for `Int`/`Amount`).

---

## 3. Cross-Language Fixtures & Reference Artifacts

| Artifact / Fixture | Path | Purpose |
| --- | --- | --- |
| Reference contract | `tools/lotus-compiler/examples/gallery/gift_claim.lotus` | Canonical CABI-04 `GiftClaim` contract (`claim` + height-locked `refund`) |
| Precompiled template | `tools/lotus-compiler/fixtures/gift-claim-template.json` | Schema-2 `lotus/contract-artifact/2` template with `templateSlots` |
| Runtime test vectors | `tools/lotus-compiler/fixtures/gift-claim-runtime.json` | Byte-exact `claim` & `refund` intents, `cu-share` fees, sighash digests, signatures, wire bytes, TxIDs, and TxHashes |
| Fixture generator | `tools/lotus-compiler/examples/gallery/generate-gift-claim-fixtures.mjs` | Deterministic regeneration script |

---

## 4. Downstream Phase Findings (Appended)

### Phase 2 (`sdk/dart` — `@dart-contract-rt`)
- **DX-08 (`call-runtime.ts` vs. mobile runtimes):** Confirmed DX-03: the TS runtime recompiled `source.text` with the full compiler, which Dart/Python/mobile runtimes cannot do. Resolved with DX-03.
- **DX-09 (`fee_vectors.json` vs. `fees.ts` / `lotus_v2_fees.py`):** `tools/lotus-v2-reference/vectors/fee_vectors.json` uses `profile.index_tail` (rather than `genesis_tail`) and omits the `Q` concentration term from `cu_share.cu_share_atoms`, whereas `fees.ts` and `lotus_v2_fees.py` add `2 * (Q(block+C, up) - Q(block, down))` (+2 atoms at low cost).
- **DX-10 (Base schema template support):** Confirms DX-01 — base `lotus/contract-artifact/2` lacked a native constructor-parameter relocation/template table for on-device instantiation (now addressed via `templateSlots`).
- **DX-11 (Wire codec vs. C06 planner caps):** Minor bound divergence between `sdk/dart` wire codec (`maxScriptBytes = 10000`, `maxWitnessArguments = 65535`) and C06 planner caps (`8192`, `32`) until the network parameter manifest freezes.

### Phase 3–4 (Vase PWA & Dart Vase)
- *(reserved for `@pwa-rain-gift` and `@dart-rain-gift`)*
