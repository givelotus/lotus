# Hash-Based Post-Quantum Signatures in Lotus Script: Design Specification

**Status:** IMPCD v3 Converged (`Converged` Stop Rule — Iteration 2 Verified)
**Date:** 2026-12-16
**Scope:**
- **Part A (pre-genesis, merge before 2026-12-21):** Two generic hash-based signature primitives (`WOTS_PK` at `0xb5`, `TWEAK_MERKLE` at `0xb6`) that make hash-based signatures—including both stateful and stateless BIP 363 (SHRINCS) paths and plain WOTS—affordable in Lotus Script without freezing an unstandardised scheme.
- **Part B (active at genesis; owner decision 2026-12-15):** Two native BIP 363 verification opcodes, `CHECKSHRINCS` at `0xfb` and `CHECKSHRINCSVERIFY` at `0xfc`, assigned at genesis. They were first designed as reserved `OP_SUCCESS_N` bytes for a later height-gated soft fork; that plan is superseded (§6).
- **Out of scope:** Standalone NIST SLH-DSA (FIPS-205) parameter sets are explicitly out of scope and are neither designed, implemented, nor vendored.

---

## 1. Pinned BIP 363 (SHRINCS) Specification & Primary Sources

### 1.1 Exact Pinned Revisions

| Source | Repository / Identifier | Pinned Commit / Version | Date | Role |
|---|---|---|---|---|
| **BIP 363 PR** (normative pin) | `bitcoin/bips` PR #2407 (`bip-0363.md`, `bip-0363/impl/shrincs.py`, `bip-0363/docs/state.md`) | `0e04c857ad30c1fd26f7875e1981f64cf35f0c91` (Version `0.2.0`) | 2026-12-15 | Normative algorithms and Python executable spec |
| **SHRINCS staging repo** | `github.com/SHRINCS/shrincs-bip` | `c0cccc61c02ab0973f7e33aa88db2a12091b5439` | 2026-12-15 | Upstream staging repo (PR #180 assigned BIP 363; PR #167 set 32-bit FXMSS leaf index) |
| **Formal C reference** | `github.com/SHRINCS/libshrincs` | `e33b4a62a686330f68b043e1c75ff70deeb8db71` | 2026-12-08 | Formally verified C WOTS+C reference (note: predates 32-bit `FXMSS_INDEX_BITS`; `shrincs.py` at `0e04c857ad30` is normative) |
| **Original paper** | IACR ePrint `2025/2203` ("Hash-based Signature Schemes for Bitcoin", Kudinov & Nick) | Published 2025 | 2025 | Composite stateful/stateless construction origin |
| **Parameter search** | Blockstream Research ("Searching for SHRINCS Parameters") & `conduition/slh-experiments` | `d0c56b173a2b1ecacaf9222aafa6868b1b7df504` | 2026 | Sweep of 25,935 stateless parameter sets for $2^{40}$ budget |
| **Elements / Liquid prototype** | Blockstream Simplicity contract on Liquid mainnet | Prototype (pre-BIP-363) | 2026 | Demonstrated earlier 324-byte stateful prototype; superseded by BIP 363 v0.2.0 |

**Why BIP 363 v0.2.0 (`0e04c857ad30`) is pinned:** It is the current numbered BIP draft submitted to `bitcoin/bips` (PR #2407) by the SHRINCS authors (`conduition`, Ethan Heilman, Mikhail Kudinov, Oleksandr Kurbatov, Jonas Nick, `remix7531`) and includes an executable Python specification (`bip-0363/impl/shrincs.py`).

### 1.2 Parameter Movement (Early Prototype vs. BIP 363 v0.2.0)

| Property | Early ePrint / Blog / Liquid Prototype | BIP 363 v0.2.0 (`0e04c857ad30`) | Reason for Change |
|---|---|---|---|
| Public key size | 32 bytes | **48 bytes** (`pk_seed(16) \|\| sl_root(16) \|\| sf_root(16)`) | Slicing off the last 16 bytes yields a standard 32-byte SLH-DSA public key; avoids extra hash/witness overhead to reveal the unused root. |
| Stateful min signature | 324 bytes | **548 bytes** (max **4,615 bytes** at depth 255) | `WOTS_C_CHAIN_BITS` set to `4` (32 chains × 16 B = 512 B) so worst-case stateful verify work per byte (`0.465` C/B) stays below stateless (`0.483` C/B) and keygen/signing stay practical on hardware wallets. |
| Stateless signature | ~4.4–5.8 KB | **5,777 bytes** (`1 + 16 + 2,240 + 3,520`) | Uses FIPS-205 SLH-DSA algorithms with custom parameter set (`d=5, h'=9, a=13, k=10`) for a $2^{40}$ budget, reusing SLH-DSA security analysis and code. |
| FXMSS leaf index width | 64-bit | **32-bit** (`FXMSS_INDEX_BITS = 32`, encoded in 1–4 B in sig, 8 B in ADRS) | Bounds maximum indexable leaf surface ($\approx 2^{38.81}$) to tighten the stateful security proof (PR #167, 2026-12-15). |

### 1.3 BIP 363 v0.2.0 Parameter Table

#### Stateful Component (FXMSS + WOTS+C)

| Parameter / Constant | Value | Meaning |
|---|---|---|
| Hash function / output width `n` | SHA-256 truncated to `16` bytes | NIST Category 1 (128-bit classical / 64-bit quantum) |
| `WOTS_C_CHAIN_BITS` ($b$) | `4` ($w = 16$, chain indices $0..15$) | Bits per Winternitz chain |
| `WOTS_C_CHAIN_COUNT` ($L$) | `32` | Number of WOTS+C chains (`WOTS_C_CHAINS_SIZE = 512` B) |
| `WOTS_C_CONSTANT_SUM` ($S$) | `240` | Required sum of the 32 4-bit chain indices (`32*15 - 240 = 240` verify steps) |
| `FXMSS_HEIGHT` | `255` | Fixed root height; maximum leaf depth (`leaf_height` $\in [0, 254]$) |
| `BXMSS_MAX_DEPTH` | `32` | Maximum balanced tree depth |
| `FXMSS_INDEX_BITS` | `32` | Max width of `leaf_index` in signature (`1..4` bytes = `ceil(min(depth, 32)/8)`) |
| `SHRINCS_SF_SIGNATURE_SIZE` | `548` – `4,615` bytes | `indicator(1) + R(16) + leaf_index(1..4) + counter(2) + chains(512) + auth(16*depth)` |
| Verify SHA-256 compressions | `255` – `509` (32 B msg, empty ctx) | `240` (`F`) + `1` (`H_grind`) + `9` (`T_sf`, with cached midstate; 10 uncached) + `>= 4` (`H_msg_sf`: `75+m+c` B inner $\ge 2$ blocks + `73` B outer $= 2$ blocks) + `1..255` (`H`) |

#### Stateless Component (Custom-Parameter SLH-DSA: FORS + Hypertree XMSS + WOTS-TW)

| Parameter / Constant | FIPS-205 Name | Value | Meaning |
|---|---|---|---|
| Security parameter | `n` | `16` | Hash output length in bytes |
| `WOTS_TW_CHAIN_BITS` | `lg_w` | `4` | Bits per Winternitz chain ($w = 16$) |
| `WOTS_TW_CHAIN_COUNT1` / `COUNT2` / `COUNT` | `len1` / `len2` / `len` | `32` / `3` / `35` | 32 message chains + 3 checksum chains (`560` B) |
| `SPHX_LAYER_COUNT` | `d` | `5` | Hypertree XMSS layers |
| `SPHX_XMSS_HEIGHT` | `h'` | `9` | Height per XMSS layer ($h = 45$, `704` B/layer, `3,520` B hypertree) |
| `SPHX_FORS_HEIGHT` | `a` | `13` | Height per FORS tree |
| `SPHX_FORS_COUNT` | `k` | `10` | Number of FORS trees (`17` B digest, `2,240` B FORS sig) |
| `SHRINCS_SL_SIGNATURE_SIZE` | — | `5,777` bytes | `indicator=0xff(1) + R(16) + FORS(2,240) + Hypertree(3,520)` |
| Verify SHA-256 compressions | — | `467` – `2,792` | Worst-case `0.483` compressions/byte |

### 1.4 Tweakable Hash Functions, ADRS Layout, and Domain Separation

All verification hashes in BIP 363 are built on SHA-256. The 22-byte `ADRS` is:
`byte[0] = layer / node_height`, `bytes[1..8] = big-endian u64 tree_address / node_index`, `byte[9] = type`, `bytes[10..13] = word1`, `bytes[14..17] = word2`, `bytes[18..21] = word3`.

| Function | Exact Definition | ADRS Type(s) |
|---|---|---|
| `F(pk_seed, ADRS, M_1)` | `sha256(pk_seed \|\| 0^48 \|\| ADRS(22) \|\| M_1(16))[:16]` | `0` (`SL_WOTS_TW_HASH`), `16` (`SF_WOTS_C_HASH`), `3` (`SL_FORS_TREE` leaf) |
| `H(pk_seed, ADRS, M_2)` | `sha256(pk_seed \|\| 0^48 \|\| ADRS(22) \|\| M_2(32))[:16]` | `2` (`SL_XMSS_TREE`), `3` (`SL_FORS_TREE`), `18` (`SF_FXMSS_TREE`) |
| `T_sl(pk_seed, ADRS, M_l)` | `sha256(pk_seed \|\| 0^48 \|\| ADRS(22) \|\| M_l(560))[:16]` | `1` (`SL_WOTS_TW_PK`) |
| `T_sf(pk_seed, ADRS, M_l)` | `sha256(pk_seed \|\| 0^48 \|\| ADRS(22) \|\| M_l(512))[:16]` | `17` (`SF_WOTS_C_PK`) |
| `T_k(pk_seed, ADRS, M_k)` | `sha256(pk_seed \|\| 0^48 \|\| ADRS(22) \|\| M_k(160))[:16]` | `4` (`SL_FORS_ROOTS`) |
| `H_grind(pk_seed, ADRS, digest, ctr)` | `sha256(pk_seed \|\| 0^48 \|\| ADRS[:10] \|\| digest(32) \|\| 0^8 \|\| be16(ctr))[:16]` | `22` (`SF_WOTS_C_GRIND`) |
| `H_msg_sl(R, pk_seed, sl_root, M)` | `sha256(R \|\| pk_seed \|\| sha256(R \|\| pk_seed \|\| sl_root \|\| M) \|\| 0^4)` | Stateless message digest (`24` B prefix used) |
| `H_msg_sf(R, pk_seed, sf_root, h, i, M)` | `sha256(R \|\| pk_seed \|\| sha256(R \|\| pk_seed \|\| sf_root \|\| leaf \|\| M) \|\| leaf)` where `leaf = u8(h) \|\| be64(i)` | Stateful message digest (`32` B) |

**Cross-path binding:**
- Stateless path passes `sf_root \|\| message` into `slh_dsa_verify` with `contextualized_msg = 0x00 \|\| u8(len(ctx)) \|\| ctx \|\| sf_root \|\| message`.
- Stateful path computes `bound_message = 0x00 \|\| u8(len(ctx)) \|\| ctx \|\| sl_root \|\| message` before `H_msg_sf`.

**Lotus Transaction Signing Convention:** For Lotus transaction spends, SHRINCS wallet scripts (Part A Scripts (a)–(c) and Part B `CHECKSHRINCS`/`CHECKSHRINCSVERIFY` spends) sign `msg = SIGHASH(sighash_mode)` (32 B, which already commits to `ChainID`, `sighash_mode`, `input_index`, `branch_index`, and `Leaf(script)`) with default `ctx = b""`. Part B's explicit `ctx` stack operand also verifies arbitrary Bitcoin BIP 363 `ctx` strings and off-chain data signatures.

### 1.5 What Is Still Unsettled in BIP 363

1. **Draft 0.2.0 status:** Major version `0` explicitly permits breaking changes before `1.0.0`.
2. **Test vectors incomplete:** BIP 363 §Reference Implementation marks comprehensive test vectors as `TODO` (required to advance from Draft to Complete).
3. **Security proof WIP:** `SHRINCS/Security-Analysis` is still in progress; `FXMSS_INDEX_BITS` was tightened from 64 to 32 bits on 2026-12-15.
4. **No consensus BIP / context string:** BIP 363 defines only the standalone cryptographic primitive; Bitcoin's consensus integration and transaction `ctx` string are not yet specified.
5. **Custom FXMSS shapes (`2..255`)** remain reserved.

Because BIP 363 is still moving, Lotus MUST NOT freeze BIP 363 into genesis consensus. Instead, **Part A** ships two generic, scheme-agnostic hash-based primitives before genesis so that BIP 363 (and any revision of it) can be verified cheaply in Lotus Script with zero future consensus changes, while **Part B** reserves two `OP_SUCCESS_N` bytes for an eventual native soft fork once BIP 363 reaches Complete status.

---

## 2. Opcode Allocation & Conflict Check

Checked against:
- `docs/lotus/tools/opcodes.json` (`origin/main`)
- `givelotus/lotus` PR #774 (`SLICE` `0x95`, `SPLICE` `0x96`, `SMT_ROOT` `0xc7` — **pre-genesis dependency** for Part A wallet scripts (a)–(c))
- `givelotus/lotusd` `origin/feat/crypto-opcodes` (`POPCOUNT` `0x97`, `KECCAK256` `0xb7`, `RevealsReservedOpcode` relay-policy fix — **pre-genesis prerequisite** for Part B)
- `givelotus/lotusd` `origin/feat/bls-opcodes` (`BLS_G1_MSM` `0xf7`, `BLS_PAIRING_CHECK` `0xf8`)
- `givelotus/lotusd` `origin/feat/pq-selectors` (`CHECKDATASIG` profiles 4–5 on `0xbd`/`0xc6`)

Remaining unassigned single-byte `OP_SUCCESS_N` slots: **20** before Part A (`0x5e–0x5f`, `0x67–0x68`, `0x6e–0x6f`, `0x82–0x87`, `0xb5–0xb6`, `0xf9–0xfe`), **18** after Part A (`0xf9–0xfa` free for introspection, `0xfb–0xfc` reserved for Part B, `0xfd–0xfe` free before `0xff`).

| Byte | Name | Part | Genesis Status | Group / Rationale |
|---|---|---|---|---|
| **`0xb5`** | `WOTS_PK` | **Part A** | Assigned at genesis | Adjacent to cryptography block (`0xb7`–`0xc7`) |
| **`0xb6`** | `TWEAK_MERKLE` | **Part A** | Assigned at genesis | Adjacent to cryptography block (`0xb7`–`0xc7`) |
| **`0xfb`** | `CHECKSHRINCS` | **Part B** | **Assigned at genesis** (formerly reserved as `OP_SUCCESS_251`) | High unassigned block (`0xf9–0xfe`), leaving `0xf9–0xfa` free |
| **`0xfc`** | `CHECKSHRINCSVERIFY` | **Part B** | **Assigned at genesis** (formerly reserved as `OP_SUCCESS_252`) | Paired with `0xfb` for plain + VERIFY convention |

**`opcodes.json` reservation rule:** `lotusd/src/lotus_v2/vm_test/check_opcode_coverage.py`, `docs-reference.mjs`, the Python reference model, and compiler tests treat `opcodes.json["opcodes"]` as the exact `GenesisAssigned` set. Therefore, Part A adds `0xb5` and `0xb6` to `opcodes.json["opcodes"]`, and records `0xfb` and `0xfc` ONLY in a separate top-level `"reserved"` array in `opcodes.json` (and in `docs/lotus/scripts.md` §Unassigned bytes)—**never** inside `opcodes.json["opcodes"]` at genesis.

---

## 3. Part A: Generic Hash-Based Signature Primitives (Pre-Genesis)

### 3.1 Minimalism Justification: Why Exactly Two Opcodes (and No `FORS_PK`)

1. **Why `WOTS_PK` (`0xb5`) is required:** Emulating one 67-chain WOTS verification in Lotus Script via nested `ENUMERATE` loops costs **86,734 cu** (`docs/lotus/research/contract-gap-review-2026-12-15.md`, `raw-pq.mjs`). Five WOTS-TW layers in a stateless SHRINCS signature would cost ~226,000 cu in WOTS alone. A single generic WOTS public-key recovery opcode reduces BIP 363 WOTS+C to **504 cu** and WOTS-TW to **1,074 cu** (~100–170× cheaper).
2. **Why `TWEAK_MERKLE` (`0xb6`) is required:** Existing Merkle opcodes (`MERKLEROOT_SORTED` `0xc0`, `MERKLEROOT_INDEXED` `0xc1`, `SMT_ROOT` `0xc7`) cannot match BIP 363's node hash `H(pk_seed, ADRS, left \|\| right)[:16]`: they enforce 32-byte nodes, have no `pk_seed` midstate, and have no 22-byte advancing `ADRS`. Without `TWEAK_MERKLE`, a variable-depth FXMSS authentication path in script requires an `ENUMERATE` loop whose non-constant bound charges **256 iterations (~16,640 cu)** even for a 1-step UXMSS signature. With `TWEAK_MERKLE`, the static size pass bounds steps directly from the `auth_path` argument's byte length (`proof_bound / n`), charging **5 cu** for a 1-step UXMSS proof.
3. **Why NO `FORS_PK` opcode is needed:** With `TWEAK_MERKLE` (supporting optional leaf preimage hashing `hash_leaf = 1`) together with PR #774's `SLICE` (`0x95`) and `SPLICE` (`0x96`), BIP 363's FORS verification (10 trees of height 13) executes in a single depth-1 `10 ENUMERATE` loop for **~1,400–1,600 cu** total (including inline 4-byte little-to-big-endian reversal for `be32(tree_index)` in `ADRS` and one final `SHA256` for `T_k`). Omitting `FORS_PK` keeps Part A minimal and avoids freezing FORS when alternatives like FORS+C or PORS+FP exist.

### 3.2 `WOTS_PK` (`0xb5`) Specification

**Stack (bottom to top, `N(params)` on top so `SizePass` reads `LiteralValue(previous)`):**
```text
sig  msg  pk_seed  adrs_base  N(params)  →  pk_out
```
*Encoding note:* Because `LiteralValue(previous)` (`vm_cost.inc`) recognizes single-byte literals (`0x00`, `0x4d..0x5d`) and exact 16-byte pushes (`VM_MIN_NUMERIC_BYTES = 16`), any `N(params) > 16` MUST be emitted as a 16-byte literal push (`PUSH_16`) to receive exact static pricing.

**Parameter bitfield `N(params)`:** Decoded via canonical Lotus VM `Numeric(params)` (`16..1,024` B little-endian two's complement, non-negative, bits `25..127` MUST be `0`; any violation is a script error):

| Bits | Field | Values | Justification |
|---|---|---|---|
| `0..1` | `hash_alg` | `0` = SHA-256, `1` = BLAKE3, `2..3` = reserved (error) | Covers BIP 363 (SHA-256) and Lotus-native BLAKE3 |
| `2` | `n_code` | `0` = `16` bytes, `1` = `32` bytes | Covers NIST Cat 1 (BIP 363, `n=16`) and 256-bit WOTS (`n=32`) |
| `3..4` | `w_code` | `0` = `b=2` ($w=4$), `1` = `b=4` ($w=16$), `2` = `b=8` ($w=256$), `3` = reserved (error) | `b \| 8` always holds (`(8*n) % b == 0`), eliminating fractional `base_2b` padding and unspendable `target_sum` values |
| `5..6` | `mode` | `0` = WOTS-TW (checksum), `1` = WOTS+C (constant-sum), `2` = Plain untweaked WOTS (checksum; requires `n_code == 1`), `3` = reserved (error) | Covers BIP 363 stateless, BIP 363 stateful, and standalone 256-bit WOTS; forbids insecure 16 B untweaked WOTS ($2^{64}$ classical collision break) |
| `7..8` | `adrs_mode` | `0` = untweaked (valid iff `mode == 2`), `1` = BIP 363 tweaked (`pk_type = hash_type + 1`, `grind_type = hash_type + 6`), `2..3` = reserved (error) | Covers `SL_WOTS_TW` (`0`/`1`), `SF_WOTS_C` (`16`/`17`/`22`), and future domain-separated ADRS types |
| `9..24` | `target_sum` | If `mode == 1`: unsigned integer in `[1, L*(w-1) - 1]`; otherwise MUST be `0` | Allows exact static step count `L*(w-1) - target_sum` and survives future `WOTS_C_CONSTANT_SUM` changes |

**Derived chain counts:**
- `len1 = (8 * n) / b` (always exact since `b ∈ {2, 4, 8}`).
- If `mode == 1` (WOTS+C): `L = len1`.
- If `mode == 0` or `mode == 2` (WOTS-TW / Plain WOTS): `max_cs = len1 * (w - 1)`, `len2 = ceil(bit_length(max_cs) / b)`, `L = len1 + len2`.

**`base_2b(x, b, out_len)` definition (matching BIP 363 `shrincs.py`):** Decomposes byte string `x` MSB-first into `out_len` unsigned `b`-bit integers in `[0, 2^b)`: for `b = 2` (4 digits/byte, shifts `6, 4, 2, 0`), `b = 4` (2 digits/byte, high nibble then low nibble), `b = 8` (1 digit/byte). Since `out_len * b == 8 * len(x)` for all valid `WOTS_PK` parameters, every input bit is consumed with zero padding ambiguity.

**Canonical input validation (any violation is a consensus script error):**
1. `params` is a valid canonical VM numeric value in `[0, 2^25 - 1]` with `hash_alg ∈ {0, 1}`, `w_code ∈ {0, 1, 2}`, `mode ∈ {0, 1, 2}`, `adrs_mode ∈ {0, 1}`.
2. `adrs_mode == 0` iff `mode == 2`; if `mode == 2`, `n_code` MUST be `1` (`n = 32`); `target_sum == 0` if `mode != 1`; `1 <= target_sum <= L*(w-1) - 1` if `mode == 1`.
3. **Untweaked (`mode == 2`)**: `pk_seed` MUST be empty (`0` B), `adrs_base` MUST be empty (`0` B), `len(msg) == 32`, `len(sig) == L * 32`.
4. **Tweaked WOTS-TW (`mode == 0`)**: `len(pk_seed) == n`, `len(adrs_base) == 22`, `adrs_base[14..21]` MUST be `0^8`, `adrs_base[9] <= 254`, `len(msg) == n`, `len(sig) == L * n`.
5. **Tweaked WOTS+C (`mode == 1`)**: `len(pk_seed) == n`, `len(adrs_base) == 22`, `adrs_base[14..21]` MUST be `0^8`, `adrs_base[9] <= 249`, `len(msg) == 32`, `len(sig) == 2 + L * n`.

**Execution:**
- Let `H_n(x)` be `sha256(x)[:n]` (`hash_alg == 0`) or `blake3(x)[:n]` (`hash_alg == 1`), and `seed_pad = pk_seed \|\| 0^(64 - n)` (identical 64-byte prefix for both SHA-256 and BLAKE3).
  - *Implementation requirement:* For SHA-256, absorb `seed_pad` (64 B) into a cached midstate once. For BLAKE3, `blake3.c:135` only compresses a 64-byte block when `input_len > 64`; implementations MUST pre-compress Block 0 (e.g., compressing `seed_pad` directly into `cv` or absorbing `>= 65` bytes including the fixed `adrs_base[0..9]` prefix) so Block 0 is never re-compressed per step.
- **Index derivation:**
  - `mode == 0` or `2`: `msg_idx = base_2b(msg, b, len1)`, `cs = max_cs - sum(msg_idx)`, `cs_idx[len2 - 1 - i] = (cs >> (b * i)) & (w - 1)`, `indexes = msg_idx + cs_idx` (identical to BIP 363 `wots_tw_message_to_indexes`).
  - `mode == 1`: `counter = be16(sig[0:2])`; `grind_adrs_prefix = adrs_base[0..8] \|\| u8(adrs_base[9] + 6)` (`adrs_base[10..13]` omitted, matching BIP 363 `H_grind`); `hashed = H_n(seed_pad \|\| grind_adrs_prefix \|\| msg \|\| 0^8 \|\| sig[0:2])`; `indexes = base_2b(hashed, b, L)`. If `sum(indexes) != target_sum`, **fail with consensus script error**.
- **Chain iteration** (for `i in 0..L-1`, starting from `sig_chunk_i`; `adrs_base[10..13]` (`word1`) preserved verbatim):
  - For `j in indexes[i] .. (w - 1) - 1`:
    - Untweaked: `node = H_n(node)`.
    - Tweaked: set `adrs[14..17] = be32(i)`, `adrs[18..21] = be32(j)`, `node = H_n(seed_pad \|\| adrs \|\| node)`.
- **Public key compression** (`adrs_base[10..13]` preserved verbatim):
  - Untweaked: `pk_out = H_n(tip_0 \|\| ... \|\| tip_{L-1})`.
  - Tweaked: set `adrs[9] = adrs_base[9] + 1`, `adrs[14..21] = 0^8`, `pk_out = H_n(seed_pad \|\| adrs \|\| tip_0 \|\| ... \|\| tip_{L-1})`.
- Push `pk_out` (`n` bytes).

**Exact Static Cost Formula & `SizePass` Transfer Rule (`WOTS_PK`):**
- **SizePass transfer:** Pop 5 items (`params`, `adrs_base`, `pk_seed`, `msg`, `sig`). Validate `LiteralValue(previous)` against all `params` validity rules above.
  - If `LiteralValue(previous)` is a **valid** `WOTS_PK` `params`: push `16` (`n_code == 0`) or `32` (`n_code == 1`) and charge the exact constant-`params` formula below. Per `costs-and-fees.md:112` and `vm_cost.inc:296`, a valid preceding constant `params` applies even when `SizeState` is `Unknown` (because `WOTS_PK` work depends solely on `params`).
  - If `LiteralValue(previous)` is **absent or invalid** (e.g., an invalid literal inside an unexecuted `IF` arm): push `32` and charge the global fallback `17,380` cu (preventing unsigned underflow on bad `target_sum`).
  - `SizeState` stays `Known` whenever entry state is `Known`.
- **Static cu formula (approved pricing):**
  - `c_T = ceil((22 + L * n + 9) / 64)` (SHA-256 midstate compression count; for BLAKE3's largest `T` at `4,342` B, `2 * c_T = 134` cu soundly upper-bounds BLAKE3's `11 cu/KiB` rate of `49` cu).
  - `S_max = L * (w - 1) - target_sum` if `mode == 1`, else `L * (w - 1)`.
  - **Charge:** `4 + 2 * (S_max + c_T + (mode == 1 ? 1 : 0))` cu (both `n = 16` and `n = 32` fit in 1 compression per `F` step after the 64 B `seed_pad` midstate: `22 + 32 = 54 <= 55` B).
  - **Fallback (absent/invalid `params`):** `4 + 2 * (34 * 255 + 18) = 17,380` cu (strict upper bound over all valid parameter combinations; max `len(sig) = 4,256` B $\le$ `MAX_ELEMENT_BYTES`).
  - **Key values:** BIP 363 WOTS+C = **504 cu**; BIP 363 WOTS-TW = **1,074 cu**; 67-chain plain WOTS (`n=32, b=4`) = **2,082 cu**.
- **`CheckCostProfile` & `Machine::Execute`:** `ApprovedVmCostProfile` registers `c.opcode[0xb5] = {4, 0, 0}` (base 4). Under `approved_pricing == false` (draft/differential profiles), `WOTS_PK` charges `OpCost(0xb5, ...)` plus `(S_max + c_T + grind) * hash_step_cost` where `hash_step_cost` is derived from `OpCost(0xb8/0xba, {64}, {32}, schedule)`, preserving `executed_cost <= charged_cost` across all `VmCostProfile`s.

### 3.3 `TWEAK_MERKLE` (`0xb6`) Specification

**Stack (bottom to top, `N(params)` on top):**
```text
leaf  auth_path  pk_seed  adrs_base  N(params)  →  root
```

**Parameter bitfield `N(params)`:** Canonical VM `Numeric(params)` in `[0, 31]` (bits `5..127` MUST be `0`; values `> 16` pushed via `PUSH_16`):

| Bits | Field | Values | Justification |
|---|---|---|---|
| `0..1` | `hash_alg` | `0` = SHA-256, `1` = BLAKE3, `2..3` = reserved (error) | Matches `WOTS_PK` |
| `2` | `n_code` | `0` = `16` bytes, `1` = `32` bytes | Matches `WOTS_PK` |
| `3` | `adrs_mode` | `0` = prefix-update (FXMSS), `1` = payload-update (XMSS & FORS) | Covers all 3 BIP 363 Merkle trees in one bit |
| `4` | `hash_leaf` | `0` = `leaf` is already a node hash (XMSS, FXMSS), `1` = first compute `F(pk_seed, adrs_base, leaf)` (FORS leaf preimage) | Eliminates per-tree leaf-hashing glue in FORS |

**`start_height` and `start_index` extraction from `adrs_base` (22 B):**
- `adrs_mode == 0` (FXMSS): `start_height = u8(adrs_base[0])`, `start_index = be64(adrs_base[1..8])`.
- `adrs_mode == 1` (XMSS / FORS): `start_height = be32(adrs_base[14..17])`, `start_index = be32(adrs_base[18..21])`.

**Canonical input validation (any violation is a consensus script error):**
1. `params` in `[0, 31]` with `hash_alg ∈ {0, 1}`.
2. `len(leaf) == n`, `len(pk_seed) == n`, `len(adrs_base) == 22`.
3. `len(auth_path) % n == 0`, and `k = len(auth_path) / n <= 255`.
4. Height overflow check: `start_height + k <= 255` (`adrs_mode == 0`) or `start_height + k <= UINT32_MAX` (`adrs_mode == 1`).

**Execution:**
- Let `seed_pad = pk_seed \|\| 0^(64 - n)` (cached midstate / pre-compressed BLAKE3 Block 0), `node = leaf`, `adrs = adrs_base`.
- If `hash_leaf == 1`: `node = H_n(seed_pad \|\| adrs \|\| node)`.
- If `k == 0` (`auth_path` empty): the loop executes zero iterations and pushes `node` (`leaf` if `hash_leaf == 0`, or `F(pk_seed, adrs_base, leaf)` if `hash_leaf == 1`).
- For `j in 0..k-1`:
  - `sibling = auth_path[j*n : (j+1)*n]`.
  - `right = ((start_index >> j) & 1) == 1`.
  - If `adrs_mode == 0`: `adrs[0] = start_height + j + 1`; `adrs[1..8] = be64(start_index >> (j + 1))`.
  - If `adrs_mode == 1`: `adrs[14..17] = be32(start_height + j + 1)`; `adrs[18..21] = be32(start_index >> (j + 1))`.
  - `node = H_n(seed_pad \|\| adrs \|\| (right ? sibling \|\| node : node \|\| sibling))`.
- Push `node` (`n` bytes).

**Exact Static Cost Formula & `SizePass` Transfer Rule (`TWEAK_MERKLE`):**
- **SizePass transfer:** Pop 5 items (`params`, `adrs_base`, `pk_seed`, `auth_path`, `leaf`), capturing `proof_bound = bound(auth_path)`. Validate `LiteralValue(previous)`.
  - If `LiteralValue(previous)` is a **valid** `TWEAK_MERKLE` `params`: push `16` (`n_code == 0`) or `32` (`n_code == 1`); `step_cost = (n == 32 ? 4 : 2)` (`22 + 32 = 54 B` is 1 compression = `2 cu`; `22 + 64 = 86 B` is 2 compressions = `4 cu`), `steps = min(255, proof_bound / n) + hash_leaf`, charge **`3 + step_cost * steps` cu** (in `Unknown` state, `proof_bound = MAX_ELEMENT_BYTES`, so `steps = 255 + hash_leaf`).
  - If `LiteralValue(previous)` is **absent or invalid**: push `32` and charge **`3 + 4 * (min(255, proof_bound / 16) + 1)` cu** (`1,027` cu in `Unknown` state).
  - `SizeState` stays `Known` whenever entry state is `Known`.
- **`CheckCostProfile` & `Machine::Execute`:** `ApprovedVmCostProfile` registers `c.opcode[0xb6] = {3, 0, 0}`, and `Machine::Execute` charges `RawMul(step_cost, k + hash_leaf)` mirroring `0xc0`/`0xc1` (`vm.cpp:2029`). Under `approved_pricing == false`, `step_cost` uses `OpCost(0xb8/0xba, {64 or 128}, {32}, schedule)`.
- **Key values:** UXMSS 1-step = **5 cu**; UXMSS 255-step = **513 cu**; XMSS 9-step = **21 cu**; FORS 13-step (`hash_leaf=1`) = **31 cu**.

---

## 4. Proof-of-Sufficiency: Four Wallet Scripts Built from Part A

All four scripts fit comfortably inside Lotus VM limits (`10,000` B script, `8,192` B element, `1,000,000` cu invocation cap) and rely on PR #774's `SLICE` (`0x95`) / `SPLICE` (`0x96`) to keep `SizePass` bounds exact:

| Wallet Script | Description | Script Bytes | Witness Bytes | Static Script Cost (`cu`) | % of 1M Cap | Speedup vs. 86,734 cu Baseline |
|---|---|---:|---:|---:|---:|---:|
| **(a) Stateful SHRINCS + on-chain counter** | Self-initialized single-lineage stateful vault/anchor UTXO. `STATEVERIFY` enforces monotone floor `ord >= on_chain_ord`; `ENFORCEOUTPUT` advances `next_on_chain_ord = ord + 1` on continuation. Separate MAST branch holds (c). | ~280 B | 564 B (UXMSS #0) – 4,631 B (depth 255) | **~890 cu** (#0) – **~1,400 cu** (depth 255) | 0.09% – 0.14% | **97×** (#0) |
| **(b) Stateful SHRINCS without on-chain counter** | Stateless UTXO script; wallet tracks `next_ctr` locally and consults indexer (`max(local_next_ctr, indexer_max_used_ctr + 1)`). Uses constant-length `SPLICE` (`514 SPLICE`, `18 SPLICE`) for tight `auth_path` bound. Separate MAST branch holds (c). | ~210 B | 548 B (#0) – 4,615 B (depth 255) | **~785 cu** (#0) – **~1,295 cu** (depth 255) | 0.08% – 0.13% | **110×** (#0) |
| **(c) Stateless BIP 363 fallback in script** | Full `slh_dsa_verify` (`H_msg_sl` + `10 ENUMERATE` FORS via `TWEAK_MERKLE` + `T_k` + `5 ENUMERATE` Hypertree via `WOTS_PK` + `TWEAK_MERKLE`), byte-for-byte compatible with BIP 363 v0.2.0 (`L(tx)` incl. 2× wire bytes ~21.5k cu). | ~560 B | 5,777 B | **~8,500–9,500 cu** | 0.90% | **9–10×** |
| **(d) Bare one-time-key address** | Single-use WOTS+C (`n=16, L=32`), tweaked WOTS-TW (`n=32, L=67`, 256-bit classical / 128-bit quantum), or plain WOTS (`n=32, L=67`). | ~70 B (WOTS+C) / ~45 B (plain) | 514 B (WOTS+C) / 2,144 B (32 B) | **~595 cu** (WOTS+C) / **~2,140–2,150 cu** (32 B) | 0.06% / 0.21% | **146×** / **40×** |

### 4.1 Critical Consensus & Tree-Shape Rules for Script (a)

1. **Self-initialized single-lineage stateful vault/anchor UTXO:** External senders using standard `CHECKSIG` wallets do NOT execute `ENFORCEOUTPUT` and therefore cannot attach `HAS_STATE` to outputs (`state-output-unauthorized`, `scripts.md:881`), while unconditional `STATEVERIFY` fails on coins lacking `HAS_STATE` (`vm.cpp:2639`). Moreover, per-UTXO `state_root` orders spends only along **one continuing UTXO lineage**. Accordingly, Script (a) is initialized by the owner's own covenant transaction (or branches on `INPUTINDEX UTXOFLAGS 4 AND` for initial `on_chain_ord = 0` entry into a single continuing lineage) and MUST NOT share its SHRINCS key across multiple independent UTXOs unless also backed by a shared durable local counter.
2. **Exact tree-shape-specific leaf ordinal `ord`:** BIP 363 signatures encode `(leaf_height, leaf_index)`, not `state_ctr`. In UXMSS (`shrincs_sf_leaf_select`), `leaf_index == 1` for spends `0..d-1` and `leaf_index == 0` for spend `d`! Script (a) commits to the key's tree shape `(UXMSS depth d)` or `(BXMSS depth d)` and computes a strictly-increasing ordinal `ord`:
   - **UXMSS (depth `d`):** require `leaf_index <= 1`, `1 <= 255 - leaf_height <= d`, and `ord = ((255 - leaf_height) << 1) - leaf_index` (yielding `1, 3, ..., 2d-1` for `leaf_index = 1` and `2d` for `leaf_index = 0`).
   - **BXMSS (depth `d`):** require `leaf_height == 255 - d`, `leaf_index < 2^d`, and `ord = leaf_index`.
3. **Monotone floor & terminal drain:** Script (a) enforces **`ord >= on_chain_ord`** (NOT `==`), writing `next_on_chain_ord = ord + 1` into the successor output via `ENFORCEOUTPUT`. This lets a wallet that tracked an unconfirmed tx at `ord` safely bump to `ord + 1` (or `ord + 2` for UXMSS) on retry without trapping the coin. On terminal full drain, the owner either keeps a dust state-anchor continuation output or permanently retires the key.
4. **Tight `SizePass` extraction:** Script (a) and (b) strip the fixed header and 514 B WOTS+C body using constant-length `SPLICE` (`514 SPLICE`, `18 SPLICE`), NOT `SPLIT`, so `SizePass` preserves the exact `bound(auth_path) = 16 * leaf_depth` (5 cu at UXMSS #0 instead of 71 cu).
5. **MAST branch separation:** Placing Script (a)/(b) in Branch 0 and Script (c) in Branch 1 means normal stateful spends reveal only ~210–280 B of script.

---

## 5. Concrete Hazard Analysis (Lotus-Specific)

1. **Key reuse leak (WOTS+C exact security bound):** Signing two distinct messages $m_1 \neq m_2$ with the same WOTS+C leaf (`w=16, L=32, S=240`) reveals chain values at $\min(d_1[i], d_2[i])$ for all 32 chains. Exact dynamic programming over constant-sum-240 vectors shows $\mathbb{E}[\sum \min(d_1, d_2)] \approx 155.5$, and the attacker's `H_grind` forgery cost (searching for a third message/counter with $z_i \ge \min(d_1[i], d_2[i])$ and $\sum z_i = 240$) has **median $2^{38.6}$ SHA-256 hashes (5th percentile $2^{31.7}$, 1-in-500 $2^{26.9}$)**—requiring only **0.15 to 18.5 seconds on a single RTX 4090 GPU (~1.1 s on 16 GPUs)**. This is **6–800× faster than Lotus's 2-minute PoW block interval**. **Any single leaf reuse on an unspent UTXO must be treated as immediately exploitable.**
2. **The only protocol-level reuse case on Lotus (unconfirmed tx + Snowstorm conflict):**
   - Lotus has **no RBF and no fee bumping**. A single well-behaved device never signs a replacement for a live tx.
   - The only reuse case is an **unconfirmed tx that never confirms** (mempool eviction, network partition, or conflicting spend). Wallets MUST persist `next_ctr → next_ctr + 1` (`fsync`/durable rollback-resistant storage) **before** signing (store-then-sign; note VM/disk snapshot rollback remains a single-device hazard per BIP 363 `state.md`).
   - **Re-broadcast rule:** Re-broadcasting an unconfirmed tx MUST re-send the **persisted raw signed transaction bytes**—NEVER rebuild and re-sign at an already-committed counter (e.g., an updated anti-fee-sniping `tx.lock` changes `SIGHASH` and leaks the leaf!).
   - **Snowstorm conflict:** If two conflicting transactions signed with the *same* leaf hit the P2P network, the cryptographic leak occurs **immediately on the wire regardless of which transaction wins a Snowstorm vote** (and Snowstorm is pre-consensus agreement, not PoW finality). Because a single GPU can forge in seconds, even a single-use-per-UTXO key is exposed to a pre-confirmation theft race until a PoW block confirms and drains the coin; reused keys remain permanently compromised.
3. **Two devices on one seed:** Concurrent stateful signing from two devices without synchronized durable state guarantees leaf reuse. Mitigation: derive disjoint per-device keys/accounts, or restrict secondary/restored devices to the stateless path (BIP 363 `state.md`).
4. **Wallet trusting a remote indexer (Chronik):** A malicious or lagging remote indexer can omit recent confirmed or unconfirmed spends and report a stale counter, tricking a wallet into reusing a leaf. Note that even in Script (a), `STATEVERIFY` rejects a stale counter *at node validation*, **after** the tricked wallet has already broadcast the reused-leaf signature! Mitigation:
   - Script (a) wallets reading `on_chain_ord` from a remote indexer MUST verify the UTXO Merkle inclusion proof against PoW header `utxo_root` (`StateRoot`) (or use local durable state / stateless sweep).
   - Script (b) wallets MUST compute `next_ctr = max(local_next_ctr, indexer_max_used_ctr + 1)` and never rely solely on an unauthenticated remote indexer.
5. **Restore with an unconfirmed spend (skip-ahead margin):** Neither the chain nor an indexer observes a locally signed, unbroadcast tx (and an indexer may miss an unconfirmed mempool tx). Mitigation:
   - **Default (recommended):** On any seed restore, sign with the **stateless fallback path** and sweep to freshly generated keys.
   - **Continuation fallback (long-lived covenant):** Apply a skip-ahead margin $M \ge 16$ (`ord = on_chain_ord + M` for BXMSS; `ord = on_chain_ord + 2*M` for UXMSS, noting UXMSS skip-ahead permanently adds `16*M` B to future signatures whereas BXMSS adds `0` B).

---

## 6. Part B: Native BIP 363 Opcodes

**Status (owner decision 2026-12-15):** active at genesis. `0xfb` and `0xfc` are assigned in `docs/lotus/tools/opcodes.json`; there is no activation height and no pre-activation `OP_SUCCESS` behaviour. The normative rule is [CHECKSHRINCS](../scripts.md#checkshrincs) and the price is the [cost schedule](../costs-and-fees.md#cost-schedule): `CHECKSHRINCS` is checked inline and `CHECKSHRINCSVERIFY` is deferred to the block's signature batch (one item per check, verified in parallel), priced as a batch of one. The static formula there (stateless 8,000, stateful 800 + 2 per level, 5 per KiB of message and context; calibrated by lotusd `test_vm_cost_work`, group `shrincs`) replaces §6.2. §6.3 and §6.4 describe the abandoned soft-fork plan and are kept as history.

### 6.1 Opcode Pair & Semantics

| Byte | Name | Before the 2026-12-15 decision | Stack | Behavior on Non-Verifying Sig | Behavior on Malformed Non-Sig Operand |
|---|---|---|---|---|---|
| **`0xfb`** | `CHECKSHRINCS` | `OP_SUCCESS_251` | `sig msg ctx pubkey N(mode) → Boolean` | Pushes `N(0)` (false), inline | Script error |
| **`0xfc`** | `CHECKSHRINCSVERIFY` | `OP_SUCCESS_252` | `sig msg ctx pubkey N(mode) → empty` | Fails script; deferred/parallel eligible | Script error |

- **No dependency on following instruction** (`scripts.md` §Signature results).
- **Exact validation order (matching `CHECKDATASIG`):**
  1. Check non-signature operands first (script error in both `0xfb` and `0xfc`): `mode ∈ {0, 1, 2}` (canonical VM numeric), `len(pubkey) == 48`, `len(ctx) <= 255`.
  2. Check signature operand (non-verifying -> push `N(0)` in `0xfb`, fail script in `0xfc`, matching `scripts.md:760`): empty `sig`, wrong length, mode-vs-indicator mismatch (`mode == 1 && indicator == 0xff`, or `mode == 2 && indicator < 0xff`), or `shrincs_verify(msg, sig, ctx, pubkey) == False`.
- **Simulation:** Under `EvaluateVmSimulated` with `AssumeSignatures()`, both opcodes still enforce step 1 (non-sig operand checks) and accept simulated signatures, matching `CHECKSIG`/`CHECKDATASIG`.

### 6.2 Exact Static Cost Formula & `SizePass` Transfer Rule (Part B)

- **SizePass transfer:** Pop 5 items (`mode`, `pubkey`, `ctx`, `msg`, `sig`), capturing `sig_bound = bound(sig)`, `msg_bound = bound(msg)`, `ctx_bound = bound(ctx)`. Push `16` for `0xfb`, nothing for `0xfc`. `SizeState` stays `Known`.
- **Static cu formula (`C_enforce`):**
  - Message-hash surcharge: `h_msg_cu = ceil(5 * (msg_bound + ctx_bound) / 1024)` (matches `SHA256` per-KiB rate of `5 cu/KiB`).
  - Core verification cost `v_cu` (at `2 cu` per SHA-256 compression, matching `APPROVED_MERKLE_STEP[2]`):
    - Let `m = LiteralValue(previous)` if it is a valid mode in `{0, 1, 2}`, else absent.
    - If `m == 1` (even in `Unknown` state, per `costs-and-fees.md:112`, using `sig_bound = 8,192 -> depth_bound = 255`) OR (`m == 0` and `sig_bound < 5,777`):
      - Stateful path only: `depth_bound = min(255, sig_bound > 532 ? (sig_bound - 532) / 16 : 0)`.
      - `v_cu = 10 + 2 * (254 + depth_bound)` (explicitly including the 4 fixed `H_msg_sf` compressions -> `255..509` compressions, **520 cu** at UXMSS #0 to **1,028 cu** at depth 255).
    - Otherwise (`m == 2`, absent/invalid `mode`, or `m == 0` with `sig_bound >= 5,777` / `Unknown` state):
      - Stateless worst case: `v_cu = 10 + 2 * 2,792 = 5,594` cu.
  - **Total:** `v_cu + h_msg_cu` cu (covers a batch of one for `CHECKSHRINCSVERIFY` as required by `costs-and-fees.md`).

### 6.3 Soft-Fork Tightening Proof & Required `lotusd` Plumbing

1. **Pre-activation (`height < shrincsActivationHeight` or unset):**
   - `0xfb` and `0xfc` are NOT in `GenesisAssigned(op)`. `Scan` returns `true` -> `VmStatus::AutomaticSuccess` (`validation.cpp:6450-6452, 6496-6498`), charging `C_account = structural = script.size() * 1 cu`.
   - Relay policy (`RevealsReservedOpcode`, `origin/feat/crypto-opcodes` `80dbe5e5ba`, **prerequisite**) refuses mempool/relay of txs revealing `0xfb`/`0xfc` when `require_standard` is true.
2. **Required `lotusd` Part B separation (not yet present in `staging/testnet-reset`):**
   - `TransactionStaticInvocationCost` (`vm.cpp:3270`) and `V2TransactionLinearCost` (`primitives/block.cpp:740`, `g_v2_tx_cost_cache`) MUST be pinned to `Scan(..., /*genesis=*/true, false)` so `C_account`, `L(tx)`, `FeeFloorFor`, mandatory fee burn, coinbase claim, and `StateRoot` remain **permanently frozen** on genesis rules.
   - Active fork flags (`SCRIPT_VERIFY_SHRINCS`, set by `GetNextBlockScriptFlags` when `height >= shrincsActivationHeight`) MUST be threaded into `EvaluateVmCharged` (enforcing `MAX_INVOCATION_COST` on `C_enforce`), into a separate post-activation `C_enforce` block script-cost budget check (`sum C_enforce <= 2 * max_block_size`) in `V2BlockScriptCostWithinBudget` (without polluting `g_v2_tx_cost_cache`), into `ScriptCacheKey` (guaranteeing reorg-safe cache isolation across `shrincsActivationHeight`), and into `VmScriptRevealsReservedOpcode` (refusing `0xfb`/`0xfc` before activation and relaying them after).
3. **Tightening invariant (`Valid_post ⊆ Valid_pre`):**
   - For any witness $W$ accepted post-activation:
     - If $W$ contains neither `0xfb` nor `0xfc` (or has an earlier unassigned success byte), pre- and post-activation behavior and costs are identical.
     - If $W$'s first unassigned-at-genesis byte is `0xfb` or `0xfc`, post-activation `Scan` proved no preceding `EMITLOG` or malformed push exists, so pre-activation `Scan` returns `AutomaticSuccess`.
     - Because every assigned opcode has strictly positive cost ($\ge 1$ cu), $C_{\text{enforce}}(W) = \text{structural}(W) + \text{instructions}(W) \ge \text{structural}(W) = C_{\text{account}}(W)$. Thus $C_{\text{enforce}}(W) \le 1{,}000{,}000 \implies C_{\text{account}}(W) \le 1{,}000{,}000$, and $\sum C_{\text{enforce}} \le 2 \cdot \text{block\_size\_limit} \implies \sum C_{\text{account}} \le 2 \cdot \text{block\_size\_limit}$.
     - Because monetary accounting (`L(tx)`, `C_block`, `FeeFloorFor`, burns, coinbase claim, `StateRoot`) uses frozen `C_account`, every post-activation valid block is accepted by pre-activation nodes with the **exact same** `StateRoot`. **Q.E.D.**

### 6.4 Activation Parameters & Upgrade Hygiene

- `Consensus::Params::shrincsActivationHeight` (`std::optional<int>`):
  - **Mainnet:** `std::nullopt` (UNSET — requires a future release with $\ge$ 6 months' notice per `scripts.md:1026`).
  - **Testnet:** `std::nullopt` (UNSET until BIP 363 reaches Complete status and activation is scheduled; note testnet has `fRequireStandard = false` in `chainparams.cpp:410`, so wallets MUST never create unguarded `0xfb`/`0xfc` outputs on testnet before testnet activation).
  - **Regtest:** `0` (active by default for automated test suites, overridable via `-shrincsactivationheight`; standalone pre-activation `test_vm.cpp` `OP_SUCCESS` vectors keep passing when `SCRIPT_VERIFY_SHRINCS` is unset).
- **Part B prerequisite:** Depends on `RevealsReservedOpcode` relay-policy enforcement (`origin/feat/crypto-opcodes`) being merged before genesis.
