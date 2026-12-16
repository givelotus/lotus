# Hash-Based Post-Quantum Signatures in Lotus Script: Design Specification

**Status:** Draft for IMPCD v3 Review
**Date:** 2026-12-16
**Scope:**
- **Part A (pre-genesis, merge before 2026-12-21):** Two generic hash-based signature primitives (`WOTS_PK` at `0xb5`, `TWEAK_MERKLE` at `0xb6`) that make hash-based signatures—including both stateful and stateless BIP 363 (SHRINCS) paths and plain WOTS—affordable in Lotus Script without freezing an unstandardised scheme.
- **Part B (post-genesis soft fork, open PR only — DO NOT MERGE):** Two native BIP 363 verification opcodes (`CHECKSHRINCS` at `0xfb`, `CHECKSHRINCSVERIFY` at `0xfc`) reserved as unassigned single-byte `OP_SUCCESS_N` bytes at genesis (`OP_SUCCESS_251`, `OP_SUCCESS_252`) and activatable later via a height-gated soft fork.
- **Out of scope:** Standalone NIST SLH-DSA (FIPS-205) parameter sets are explicitly out of scope and are neither designed, implemented, nor vendored.

---

## 1. Pinned BIP 363 (SHRINCS) Specification & Primary Sources

### 1.1 Exact Pinned Revisions

| Source | Repository / Identifier | Pinned Commit / Version | Date | Role |
|---|---|---|---|---|
| **BIP 363 PR** (normative pin) | `bitcoin/bips` PR #2407 (`bip-0363.md`, `bip-0363/impl/shrincs.py`, `bip-0363/docs/state.md`) | `0e04c857ad30c1fd26f7875e1981f64cf35f0c91` (Version `0.2.0`) | 2026-12-15 | Normative algorithms and Python executable spec |
| **SHRINCS staging repo** | `github.com/SHRINCS/shrincs-bip` | `c0cccc61c02ab0973f7e33aa88db2a12091b5439` | 2026-12-15 | Upstream staging repo (PR #180 assigned BIP 363; PR #167 set 32-bit FXMSS leaf index) |
| **Formal C reference** | `github.com/SHRINCS/libshrincs` | `e33b4a62a686330f68b043e1c75ff70deeb8db71` | 2026-12-08 | C implementation & Clight/Coq formal verification |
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
| Verify SHA-256 compressions | `255` – `509` | `240` (`F`) + `1` (`H_grind`) + `9..10` (`T_sf`) + `2..4` (`H_msg_sf`) + `1..255` (`H`) |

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

### 1.5 What Is Still Unsettled in BIP 363

1. **Draft 0.2.0 status:** Major version `0` explicitly permits breaking changes before `1.0.0`.
2. **Test vectors incomplete:** BIP 363 §Reference Implementation marks comprehensive test vectors as `TODO` (required to advance from Draft to Complete).
3. **Security proof WIP:** `SHRINCS/Security-Analysis` is still in progress; `FXMSS_INDEX_BITS` was tightened from 64 to 32 bits on 2026-12-15.
4. **No consensus BIP / context string:** BIP 363 defines only the standalone cryptographic primitive; Bitcoin's consensus integration and transaction `ctx` string are not yet specified.
5. **Custom FXMSS shapes (`2..255`)** remain reserved.

Because BIP 363 is still moving, Lotus MUST NOT freeze BIP 363 into genesis consensus. Instead, **Part A** ships two generic, scheme-agnostic hash-based primitives before genesis so that BIP 363 (and any revision of it) can be verified cheaply in Lotus Script with zero future consensus changes, while **Part B** reserves two `OP_SUCCESS_N` bytes for an eventual native soft fork once BIP 363 reaches Complete status.

---

## 2. Opcode Allocation & Conflict Check

Checked against `docs/lotus/tools/opcodes.json` (`origin/main`), `givelotus/lotus` PR #774 (`SLICE` `0x95`, `SPLICE` `0x96`, `SMT_ROOT` `0xc7`), and `givelotus/lotusd` branch `origin/feat/crypto-opcodes` (`POPCOUNT` `0x97`, `KECCAK256` `0xb7`, relay-policy fix).

Remaining unassigned single-byte `OP_SUCCESS_N` slots (22 total): `0x5e–0x5f`, `0x67–0x68`, `0x6e–0x6f`, `0x82–0x87`, `0xb5–0xb6`, `0xf7–0xfe`.

| Byte | Name | Part | Genesis Status | Group / Rationale |
|---|---|---|---|---|
| **`0xb5`** | `WOTS_PK` | **Part A** | Assigned at genesis | Adjacent to cryptography block (`0xb7`–`0xc7`) |
| **`0xb6`** | `TWEAK_MERKLE` | **Part A** | Assigned at genesis | Adjacent to cryptography block (`0xb7`–`0xc7`) |
| **`0xfb`** | `CHECKSHRINCS` (reserved) | **Part B** | **Unassigned** (`OP_SUCCESS_251`) | High unassigned block (`0xf7–0xfe`), leaving `0xf7–0xfa` for introspection |
| **`0xfc`** | `CHECKSHRINCSVERIFY` (reserved) | **Part B** | **Unassigned** (`OP_SUCCESS_252`) | Paired with `0xfb` for plain + VERIFY convention |

*(If another pre-genesis PR claims `0xb5` or `0xb6`, Part A can relocate cleanly to `0xf9`/`0xfa` with zero semantic change.)*

---

## 3. Part A: Generic Hash-Based Signature Primitives (Pre-Genesis)

### 3.1 Minimalism Justification: Why Exactly Two Opcodes (and No `FORS_PK`)

1. **Why `WOTS_PK` (`0xb5`) is required:** Emulating one 67-chain WOTS verification in Lotus Script via nested `ENUMERATE` loops costs **86,734 cu** (`docs/lotus/research/contract-gap-review-2026-12-15.md`, `raw-pq.mjs`). Five WOTS-TW layers in a stateless SHRINCS signature would cost ~226,000 cu in WOTS alone. A single generic WOTS public-key recovery opcode reduces BIP 363 WOTS+C to **506 cu** and WOTS-TW to **1,074 cu** (~100–170× cheaper).
2. **Why `TWEAK_MERKLE` (`0xb6`) is required:** Existing Merkle opcodes (`MERKLEROOT_SORTED` `0xc0`, `MERKLEROOT_INDEXED` `0xc1`, `SMT_ROOT` `0xc7`) cannot match BIP 363's node hash `H(pk_seed, ADRS, left \|\| right)[:16]`: they enforce 32-byte nodes, have no `pk_seed` midstate, and have no 22-byte advancing `ADRS`. Without `TWEAK_MERKLE`, a variable-depth FXMSS authentication path in script requires an `ENUMERATE` loop whose non-constant bound charges **256 iterations (~16,640 cu)** even for a 1-step UXMSS signature. With `TWEAK_MERKLE`, the static size pass bounds steps directly from the `auth_path` argument's byte length (`proof_bound / n`), charging **5 cu** for a 1-step UXMSS proof!
3. **Why NO `FORS_PK` opcode is needed:** With `TWEAK_MERKLE` (supporting optional leaf preimage hashing `hash_leaf = 1`), BIP 363's FORS verification (10 trees of height 13) executes in a single depth-1 `10 ENUMERATE` loop calling `TWEAK_MERKLE` + `SPLICE` + one `SHA256` (`T_k`) for **~915 cu** total. Omitting `FORS_PK` keeps Part A minimal and avoids freezing FORS when alternatives like FORS+C or PORS+FP exist.

### 3.2 `WOTS_PK` (`0xb5`) Specification

**Stack (bottom to top, `N(params)` on top so `SizePass` reads `LiteralValue(previous)`):**
```text
sig  msg  pk_seed  adrs_base  N(params)  →  pk_out
```

**Parameter bitfield `N(params)` (unsigned integer in `[0, 2^25 - 1]`; bits `25..127` MUST be `0`):**

| Bits | Field | Values | Justification |
|---|---|---|---|
| `0..1` | `hash_alg` | `0` = SHA-256, `1` = BLAKE3, `2..3` = reserved (error) | Covers BIP 363 (SHA-256) and Lotus-native BLAKE3 |
| `2` | `n_code` | `0` = `16` bytes, `1` = `32` bytes | Covers NIST Cat 1 (BIP 363, `n=16`) and 256-bit WOTS (`n=32`) |
| `3..4` | `w_code` | `0` = `b=2` ($w=4$), `1` = `b=4` ($w=16$), `2` = `b=6` ($w=64$), `3` = `b=8` ($w=256$) | Covers BIP 363 (`b=4`) plus tighter/wider Winternitz tuning |
| `5..6` | `mode` | `0` = WOTS-TW (checksum), `1` = WOTS+C (constant-sum), `2` = Plain untweaked WOTS (checksum), `3` = reserved (error) | Covers BIP 363 stateless, BIP 363 stateful, and standalone WOTS |
| `7..8` | `adrs_mode` | `0` = untweaked (valid iff `mode == 2`), `1` = BIP 363 tweaked (`pk_type = hash_type + 1`, `grind_type = hash_type + 6`), `2..3` = reserved (error) | Covers `SL_WOTS_TW` (`0`/`1`), `SF_WOTS_C` (`16`/`17`/`22`), and any future domain-separated ADRS type |
| `9..24` | `target_sum` | If `mode == 1`: unsigned integer in `[1, L*(w-1) - 1]`; otherwise MUST be `0` | Allows exact static step count `L*(w-1) - target_sum` and survives future `WOTS_C_CONSTANT_SUM` changes |

**Derived chain counts:**
- `len1 = ceil(8 * n / b)`.
- If `mode == 1` (WOTS+C): `L = len1`.
- If `mode == 0` or `mode == 2` (WOTS-TW / Plain WOTS): `max_cs = len1 * (w - 1)`, `len2 = ceil(bit_length(max_cs) / b)`, `L = len1 + len2`.

**Canonical input validation (any violation is a script error):**
1. `params` is a valid non-negative VM numeric value with no reserved bits set; `adrs_mode == 0` iff `mode == 2`; `target_sum == 0` if `mode != 1`; `1 <= target_sum <= L*(w-1) - 1` if `mode == 1`.
2. **Untweaked (`mode == 2`)**: `pk_seed` MUST be empty (`0` B), `adrs_base` MUST be empty (`0` B), `len(msg) == n`, `len(sig) == L * n`.
3. **Tweaked WOTS-TW (`mode == 0`)**: `len(pk_seed) == n`, `len(adrs_base) == 22`, `adrs_base[14..21]` MUST be `0^8`, `adrs_base[9] <= 254` (so `pk_type = adrs_base[9] + 1` fits in `u8`), `len(msg) == n`, `len(sig) == L * n`.
4. **Tweaked WOTS+C (`mode == 1`)**: `len(pk_seed) == n`, `len(adrs_base) == 22`, `adrs_base[14..21]` MUST be `0^8`, `adrs_base[9] <= 249` (so `pk_type = hash_type + 1` and `grind_type = hash_type + 6` fit in `u8`), `len(msg) == 32`, `len(sig) == 2 + L * n`.

**Execution:**
- Let `H_n(x)` be `sha256(x)[:n]` (`hash_alg == 0`) or `blake3(x)[:n]` (`hash_alg == 1`), and `seed_pad = pk_seed \|\| 0^(64 - n)` (SHA-256 midstate cached once per instruction).
- **Index derivation:**
  - `mode == 0` or `2`: `msg_idx = base_2b(msg, b, len1)`, `cs = max_cs - sum(msg_idx)`, `cs_idx[len2 - 1 - i] = (cs >> (b * i)) & (w - 1)`, `indexes = msg_idx + cs_idx` (identical to BIP 363 `wots_tw_message_to_indexes`).
  - `mode == 1`: `counter = be16(sig[0:2])`; `grind_adrs_prefix = adrs_base[0..8] \|\| u8(adrs_base[9] + 6)`; `hashed = H_n(seed_pad \|\| grind_adrs_prefix \|\| msg \|\| 0^8 \|\| sig[0:2])`; `indexes = base_2b(hashed, b, L)`. If `sum(indexes) != target_sum`, **fail with script error**.
- **Chain iteration** (for `i in 0..L-1`, starting from `sig_chunk_i`):
  - For `j in indexes[i] .. (w - 1) - 1`:
    - Untweaked: `node = H_n(node)`.
    - Tweaked: set `adrs[14..17] = be32(i)`, `adrs[18..21] = be32(j)`, `node = H_n(seed_pad \|\| adrs \|\| node)`.
- **Public key compression:**
  - Untweaked: `pk_out = H_n(tip_0 \|\| ... \|\| tip_{L-1})`.
  - Tweaked: set `adrs[9] = adrs_base[9] + 1`, `adrs[14..21] = 0^8`, `pk_out = H_n(seed_pad \|\| adrs \|\| tip_0 \|\| ... \|\| tip_{L-1})`.
- Push `pk_out` (`n` bytes).

**Exact Static Cost Formula & `SizePass` Transfer Rule (`WOTS_PK`):**
- **SizePass transfer:** Pop 5 items (`params`, `adrs_base`, `pk_seed`, `msg`, `sig`). Push `16` if `LiteralValue(previous)` is valid with `n_code == 0`, else push `32`. State remains `Known`.
- **Static cu formula:**
  - Let `c_step = 2` cu for `n = 16` (1 SHA-256/BLAKE3 compression with cached `pk_seed` midstate, matching `APPROVED_MERKLE_STEP[1..2] = 2`), and `c_step = 2` for `n = 32` (single-block: `22 + 32 = 54 B` fits in 1 SHA-256 compression after the 64-byte `seed_pad` midstate! Both `n=16` and `n=32` take **1** compression per `F` step!).
  - Compression count for `T`: `c_T = ceil((22 + L * n + 9) / 64)` (plus 1 for `H_grind` when `mode == 1`).
  - Chain step bound `S_max`:
    - If `mode == 1` (WOTS+C): `S_max = L * (w - 1) - target_sum` (exact: `240` for BIP 363).
    - If `mode == 0` or `2`: `S_max = L * (w - 1)` (conservative upper bound: `525` for BIP 363 WOTS-TW, `1,005` for 67-chain plain WOTS).
  - **Charge:** `4 + 2 * (S_max + c_T + (mode == 1 ? 1 : 0))` cu.
  - **Non-constant `params` fallback:** `4 + 2 * (34 * 255 + 18) = 17,380` cu (strict upper bound over all valid parameter combinations; maximum possible `sig` is `4,256` B $\le$ `MAX_ELEMENT_BYTES`).
  - **Key values:**
    - BIP 363 WOTS+C (`n=16, b=4, L=32, S=240`): `4 + 2 * (240 + 9 + 1) = 504` cu.
    - BIP 363 WOTS-TW (`n=16, b=4, L=35`): `4 + 2 * (525 + 10) = 1,074` cu.
    - Plain WOTS (`n=32, b=4, L=67`): `4 + 2 * (1,005 + 34) = 2,082` cu.

### 3.3 `TWEAK_MERKLE` (`0xb6`) Specification

**Stack (bottom to top, `N(params)` on top):**
```text
leaf  auth_path  pk_seed  adrs_base  N(params)  →  root
```

**Parameter bitfield `N(params)` (unsigned integer in `[0, 31]`; bits `5..127` MUST be `0`):**

| Bits | Field | Values | Justification |
|---|---|---|---|
| `0..1` | `hash_alg` | `0` = SHA-256, `1` = BLAKE3, `2..3` = reserved (error) | Matches `WOTS_PK` |
| `2` | `n_code` | `0` = `16` bytes, `1` = `32` bytes | Matches `WOTS_PK` |
| `3` | `adrs_mode` | `0` = prefix-update (`byte[0]` height, `bytes[1..8]` u64 index — FXMSS), `1` = payload-update (`bytes[14..17]` u32 height, `bytes[18..21]` u32 index — XMSS & FORS) | Covers all 3 BIP 363 Merkle trees in one bit |
| `4` | `hash_leaf` | `0` = `leaf` is already a node hash (XMSS, FXMSS), `1` = first compute `F(pk_seed, adrs_base, leaf)` (FORS leaf preimage) | Eliminates per-tree leaf-hashing glue in FORS |

**Canonical input validation (any violation is a script error):**
1. `params` in `[0, 31]` with `hash_alg in {0, 1}`.
2. `len(leaf) == n`, `len(pk_seed) == n`, `len(adrs_base) == 22`.
3. `len(auth_path) % n == 0`, and `k = len(auth_path) / n <= 255`.
4. Height overflow check:
   - `adrs_mode == 0`: `adrs_base[0] + k <= 255`.
   - `adrs_mode == 1`: `be32(adrs_base[14..17]) + k <= UINT32_MAX`.

**Execution:**
- Let `seed_pad = pk_seed \|\| 0^(64 - n)` (cached SHA-256 midstate), `node = leaf`, `adrs = adrs_base`.
- If `hash_leaf == 1`: `node = H_n(seed_pad \|\| adrs \|\| node)`.
- For `j in 0..k-1`:
  - `sibling = auth_path[j*n : (j+1)*n]`.
  - If `adrs_mode == 0`: `right = ((start_index >> j) & 1) == 1`; `adrs[0] = start_height + j + 1`; `adrs[1..8] = be64(start_index >> (j + 1))`.
  - If `adrs_mode == 1`: `right = ((start_index >> j) & 1) == 1`; `adrs[14..17] = be32(start_height + j + 1)`; `adrs[18..21] = be32(start_index >> (j + 1))`.
  - `node = H_n(seed_pad \|\| adrs \|\| (right ? sibling \|\| node : node \|\| sibling))`.
- Push `node` (`n` bytes).

**Exact Static Cost Formula & `SizePass` Transfer Rule (`TWEAK_MERKLE`):**
- **SizePass transfer:** Pop 5 items (`params`, `adrs_base`, `pk_seed`, `auth_path`, `leaf`), capturing `proof_bound = bound(auth_path)`. Push `16` if `params` is constant with `n_code == 0`, else push `32`. State remains `Known`.
- **Static cu formula:**
  - If `params` is constant: `n = n_code ? 32 : 16`, `step_cost = (n == 32 ? 4 : 2)` (for `n=16`, `22 + 32 = 54 B` is 1 compression = `2 cu`; for `n=32`, `22 + 64 = 86 B` is 2 compressions = `4 cu`), `steps = min(255, proof_bound / n) + hash_leaf`.
    - **Charge:** `3 + step_cost * steps` cu.
  - If `params` is non-constant: `3 + 4 * (min(255, proof_bound / 16) + 1)` cu (sound upper bound over all valid `params`).
  - **Key values:**
    - UXMSS 1-step (`n=16, k=1`): `3 + 2 * 1 = 5` cu.
    - UXMSS 255-step (`n=16, k=255`): `3 + 2 * 255 = 513` cu.
    - XMSS 9-step (`n=16, k=9`): `3 + 2 * 9 = 21` cu.
    - FORS 13-step (`n=16, k=13, hash_leaf=1`): `3 + 2 * 14 = 31` cu.

---

## 4. Proof-of-Sufficiency: Four Wallet Scripts Built from Part A

All four scripts fit well inside Lotus VM limits (`10,000` B script, `8,192` B element, `1,000,000` cu invocation cap) and drastically beat the `86,734` cu emulated WOTS baseline:

| Wallet Script | Description | Script Bytes | Witness Bytes | Static VM Cost (`cu`) | % of 1M Cap | Speedup vs. 86,734 cu Baseline |
|---|---|---:|---:|---:|---:|---:|
| **(a) Stateful SHRINCS + on-chain counter** | `STATEVERIFY` enforces `leaf_ctr >= on_chain_ctr`; `ENFORCEOUTPUT` advances `on_chain_ctr = leaf_ctr + 1` on change/continuation (monotone floor, never traps dropped txs). Separate MAST branch holds (c). | ~260 B | 564 B (UXMSS #0) – 4,631 B (depth 255) | **~865 cu** (#0) – **~1,375 cu** (depth 255) | 0.09% – 0.14% | **100×** (#0) |
| **(b) Stateful SHRINCS without on-chain counter** | Stateless UTXO script; wallet tracks `n` locally and consults indexer (`max(local_n, indexed_n) + 1`). Separate MAST branch holds (c). | ~210 B | 548 B (#0) – 4,615 B (depth 255) | **~785 cu** (#0) – **~1,295 cu** (depth 255) | 0.08% – 0.13% | **110×** (#0) |
| **(c) Stateless BIP 363 fallback in script** | Full `slh_dsa_verify` (`H_msg_sl` + `10 ENUMERATE` FORS via `TWEAK_MERKLE` + `T_k` + `5 ENUMERATE` Hypertree via `WOTS_PK` + `TWEAK_MERKLE`), byte-for-byte compatible with BIP 363 v0.2.0. | ~540 B | 5,777 B | **~7,250 cu** | 0.73% | **12×** |
| **(d) Bare one-time-key address** | Single-use WOTS+C (`n=16, L=32`) or plain WOTS (`n=32, L=67`) with no Merkle tree or state. | ~70 B (WOTS+C) / ~45 B (plain) | 514 B (WOTS+C) / 2,144 B (plain) | **~595 cu** (WOTS+C) / **~2,140 cu** (plain) | 0.06% / 0.21% | **146×** / **40.5×** |

**Key design detail for Script (a) — Monotone Floor (`leaf_ctr >= on_chain_ctr`):**
A naive on-chain counter enforcing exact equality (`leaf_ctr == on_chain_ctr`) creates a trap: if a transaction signed with `leaf_ctr = n` fails to confirm, the coin's on-chain state remains `n`, preventing the wallet from bumping to `n+1` on retry. Enforcing **`leaf_ctr >= on_chain_ctr`** and writing **`next_on_chain_ctr = leaf_ctr + 1`** into the successor's `STATEHASH` preserves on-chain anti-replay/recovery while allowing the wallet to bump `n → n+1` after any unconfirmed spend.

**MAST Branch Separation:** On Lotus, placing Script (a) or (b) in Branch 0 and Script (c) in Branch 1 of a 2-branch MAST output means ordinary stateful spends reveal only ~210–260 bytes of script (never paying wire or structural cost for the 540-byte stateless fallback script unless recovery is actually needed).

---

## 5. Concrete Hazard Analysis (Lotus-Specific)

1. **Key reuse leak (WOTS+C / WOTS-TW):** Signing two distinct messages $m_1 \neq m_2$ with the same leaf exposes chain values at $\min(d_1[i], d_2[i])$ for all 32 chains, dropping the minimum sum from 240 to ~180 on average and enabling an attacker to grind a forged third signature (~$2^{50}$–$2^{60}$ hashes for 2 signatures; trivial after 3+).
2. **The only protocol-level reuse case on Lotus (unconfirmed tx + Snowstorm conflict):**
   - Lotus has **no RBF and no fee bumping**. A single well-behaved device never re-signs a replacement for a live tx.
   - The only reuse case is an **unconfirmed tx that never confirms** (mempool eviction, network partition, or conflicting spend). If the wallet signs a *different* tx for the same coin, it MUST have persisted `ctr → ctr + 1` **before** signing (store-then-sign), so the retry uses `n+1` (allowed by Script (a)'s `leaf_ctr >= on_chain_ctr`). Re-broadcasting the *identical* tx (`SIGHASH` unchanged) is safe because WOTS+C signing is deterministic.
   - **Snowstorm conflict:** If two conflicting transactions $T_1, T_2$ spending the same UTXO are broadcast with the **same** leaf $n$, Snowstorm resolves pre-consensus agreement on one of $\{T_1, T_2\}$, **but the cryptographic leak has already occurred on the wire regardless of which tx wins**. If the SHRINCS key is reused (account-style or multiple UTXOs under one key), remaining funds under that key are immediately at risk of forgery. If the key is **single-use per UTXO** and the winning tx drains it to a fresh key, the leak is economically neutralized once confirmed (and grinding a forgery from a single reuse takes far longer than Lotus's 2-minute block interval).
3. **Two devices on one seed:** Concurrent stateful signing from two devices without synchronized durable state guarantees leaf reuse. Mitigation: derive disjoint per-device keys/accounts, or restrict secondary/restored devices to the stateless path (BIP 363 `state.md`).
4. **Wallet trusting a remote indexer (Chronik):** A malicious or lagging remote indexer can omit recent spends and report a stale counter $n' < n$, tricking a script-(b) wallet into reusing a leaf. Mitigation:
   - Script (a) (`STATEVERIFY`) eliminates indexer trust for confirmed spends because `on_chain_ctr` is consensus-enforced in the UTXO `state_root`.
   - Script (b) wallets MUST take `max(local_durable_ctr, indexer_ctr + 1)` and never rely solely on an unauthenticated remote indexer.
5. **Restore with an unconfirmed spend (skip-ahead margin):** Neither the chain nor an indexer observes a locally signed, unbroadcast tx (and an indexer may miss an unconfirmed mempool tx). Mitigation:
   - **Default (recommended):** On any seed restore, sign with the **stateless fallback path** and sweep to freshly generated keys.
   - **Continuation fallback (long-lived BXMSS covenant):** Apply a skip-ahead margin $M$ (e.g., `leaf_ctr = on_chain_ctr + M`, $M \ge 16$) using Script (a)'s monotone-floor rule.

---

## 6. Part B: Native BIP 363 Soft-Fork Opcodes (Open PR Only — DO NOT MERGE)

### 6.1 Opcode Pair & Semantics

| Byte | Name | Pre-Activation | Post-Activation Stack | Behavior on Invalid Sig | Behavior on Malformed Non-Sig Operand |
|---|---|---|---|---|---|
| **`0xfb`** | `CHECKSHRINCS` | `OP_SUCCESS_251` | `sig msg ctx pubkey N(mode) → Boolean` | Pushes `0` (false), inline | Script error |
| **`0xfc`** | `CHECKSHRINCSVERIFY` | `OP_SUCCESS_252` | `sig msg ctx pubkey N(mode) → empty` | Fails script; deferred/parallel eligible | Script error |

- **No dependency on following instruction** (`scripts.md` §Signature results).
- **Operands:**
  - `N(mode)` on top (`LiteralValue(previous)` readable by `SizePass`): `0` = stateful or stateless (standard BIP 363), `1` = stateful-only (rejects `indicator == 0xff`), `2` = stateless-only (rejects `indicator < 0xff`); any other value = script error.
  - `pubkey`: exactly `48` bytes (`pk_seed \|\| sl_root \|\| sf_root`); any other length = script error.
  - `ctx`: `0..255` bytes; `len(ctx) > 255` = script error.
  - `msg`: `0..8,192` bytes (`MAX_ELEMENT_BYTES` $\ll 2^{61} - 384$).
  - `sig`: arbitrary bytes (wrong length, empty, or failing `shrincs_verify(msg, sig, ctx, pubkey)` -> `0` for `0xfb`, script failure for `0xfc`).
- **Verification:** Calls `shrincs_verify(msg, sig, ctx, pubkey)` matching BIP 363 v0.2.0 (`0e04c857ad30`) byte-for-byte.

### 6.2 Exact Static Cost Formula & `SizePass` Transfer Rule (Part B)

- **SizePass transfer:** Pop 5 items (`mode`, `pubkey`, `ctx`, `msg`, `sig`), capturing `sig_bound = bound(sig)`, `msg_bound = bound(msg)`, `ctx_bound = bound(ctx)`. Push `16` for `0xfb`, nothing for `0xfc`. State stays `Known`.
- **Static cu formula (`C_enforce`):**
  - Message-hash surcharge: `h_msg_cu = ceil(5 * (msg_bound + ctx_bound) / 1024)` (matches `SHA256` per-KiB rate of `5 cu/KiB`).
  - Core verification cost `v_cu` (at `2 cu` per SHA-256 compression, matching `APPROVED_MERKLE_STEP[2]`):
    - If `mode == 1` (constant) OR (`mode == 0` and `sig_bound < 5,777`):
      - Stateful path only! `depth_bound = min(255, sig_bound > 532 ? (sig_bound - 532) / 16 : 0)`.
      - `v_cu = 10 + 2 * (250 + depth_bound)` (ranges from **512 cu** for 548 B UXMSS #0 to **1,020 cu** for depth 255).
    - Otherwise (`mode == 2`, non-constant `mode`, `Unknown` state, or `sig_bound >= 5,777`):
      - Stateless worst case: `v_cu = 10 + 2 * 2,792 = 5,594` cu.
  - **Total:** `v_cu + h_msg_cu` cu (covers a batch of one for `CHECKSHRINCSVERIFY` as required by `costs-and-fees.md`).

### 6.3 Soft-Fork Tightening Proof

Verified against `lotusd/src/lotus_v2/vm.cpp` (lines 67–151, 3464–3495, 3639–3677), `lotusd/src/validation.cpp` (lines 1349–1360, 1999–2005, 6444–6503), and `docs/lotus/scripts.md` (§Soft-fork contract & §Opcode assignments after launch):

1. **Pre-activation (`height < shrincsActivationHeight` or unset):**
   - `0xfb` and `0xfc` are NOT in `GenesisAssigned(op)`.
   - `Scan(...)` returns `true` upon encountering `0xfb`/`0xfc` outside push data (unless an earlier `EMITLOG` `0x6c` or malformed push rejects first).
   - `EvaluateVmImpl` returns `VmStatus::AutomaticSuccess` (accepted in `validation.cpp:6450-6452, 6496-6498`) and charges ONLY `C_account = structural = script.size() * 1 cu`.
   - Relay policy (`RevealsReservedOpcode` in `src/validation.cpp`, `origin/feat/crypto-opcodes` commit `80dbe5e5ba`, **prerequisite**) refuses mempool/relay of transactions revealing `0xfb`/`0xfc`, protecting unupgraded coins from confiscation before activation.
2. **Post-activation (`height >= shrincsActivationHeight`):**
   - **`C_account` (frozen genesis view):** `Scan(..., genesis=true)` STILL treats `0xfb`/`0xfc` as `OP_SUCCESS_N`, so `L(tx)`, `C_block`, fee floor, mandatory fee burn, coinbase claim, and `StateRoot` are **bit-for-bit identical** between unupgraded and upgraded nodes.
   - **`C_enforce` (activated validation view):** `Assigned(op)` adds `0xfb` and `0xfc`. `Scan(..., genesis=false)` continues through the full script, `Structure` validates control flow, `SizePass` computes $C_{\text{enforce}}(W) = \text{structural}(W) + \text{instructions}(W)$, `MAX_INVOCATION_COST` and the block script-cost cap are checked on $C_{\text{enforce}}$, and `Machine::Run()` executes full BIP 363 verification.
3. **Tightening invariant (`Valid_post ⊆ Valid_pre`):**
   - For any witness $W$ accepted post-activation:
     - If $W$ contains neither `0xfb` nor `0xfc` (or has an earlier unassigned success byte), pre- and post-activation behavior and costs are identical.
     - If $W$'s first unassigned-at-genesis byte is `0xfb` or `0xfc`, post-activation `Scan` proved no preceding `EMITLOG` or malformed push exists, so pre-activation `Scan` returns `AutomaticSuccess`.
     - Because every assigned opcode has strictly positive cost ($\ge 1$ cu), $C_{\text{enforce}}(W) \ge \text{structural}(W) = C_{\text{account}}(W)$. Thus $C_{\text{enforce}}(W) \le 1{,}000{,}000 \implies C_{\text{account}}(W) \le 1{,}000{,}000$, and $\sum C_{\text{enforce}} \le 2 \cdot \text{block\_size\_limit} \implies \sum C_{\text{account}} \le 2 \cdot \text{block\_size\_limit}$.
     - Because monetary accounting uses frozen `C_account`, every post-activation valid block is accepted by pre-activation nodes with the **exact same** `StateRoot`. **Q.E.D.**

### 6.4 Activation Parameters & Upgrade Hygiene

- `Consensus::Params::shrincsActivationHeight` (`std::optional<int>`):
  - **Mainnet:** `std::nullopt` (UNSET — requires a future release with $\ge$ 6 months' notice per `scripts.md:1026`).
  - **Testnet:** `std::nullopt` (UNSET until BIP 363 reaches Complete status and activation is scheduled).
  - **Regtest:** `0` (active by default for automated test suites, overridable via `-shrincsactivationheight`).
- At activation boundary, mempool entries and script caches referencing `0xfb`/`0xfc` MUST be invalidated/rechecked (`scripts.md:1071`).
- **Part B prerequisite:** Depends on `RevealsReservedOpcode` relay-policy enforcement (`origin/feat/crypto-opcodes`) being merged before genesis.
