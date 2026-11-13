# Lotus V2 resource calibration

Status: **recommended, awaiting owner sign-off** (2026-11-12). This note proposes numbers for D08 (P05): the primitive cost-unit (cu) schedule, the transaction cost L(tx), the block envelope cost, the EMA and the block burn floor. It does not freeze them, and it changes no normative file. Every number below can be rebuilt with one command (see [Reproduce](#reproduce)). The measurements come from one machine, an Apple M5 Max. Before freeze, the same harness should be run on a real x86 server of the reference class.

## The recommendation

| Constant | Recommended | Development profile | lotusd toy values | Section |
| --- | --- | --- | --- | --- |
| What 1 cu is worth | 1 wire byte = 100 ns of one M5 Max core; every weight is ⌈1.5 × measured time ÷ 100 ns⌉ | uncalibrated test weights | none | [1](#1-what-one-cu-is-worth) |
| `CHECKSIG`, `CHECKSIGVERIFY`, `CHECKDATASIG` BIP340 (0) and ECDSA secp256k1 (3) | **210 cu** | 50,000 | | [3](#3-the-primitive-schedule) |
| `CHECKDATASIG` ECDSA P-256 (1) | **620 cu** | 50,000 | | 3 |
| `CHECKDATASIG` Ed25519 (2) | **1,700 cu**, if the verifier is replaced before genesis; 49,200 cu for the verifier as built | 50,000 | | 3 |
| Hash opcodes | BLAKE3 2 + 11/KiB; SHA256 3 + 5/KiB; HASH256 4 + 5/KiB; LEAFHASH 2 + 14/KiB; NODEHASH 3; MERKLEROOT 3 + 2 per step (4 for HASH256) | 64 + 1/byte | | 3 |
| Other VM opcodes | per-opcode table in `resources.py`; default 1 + 1 per KiB of result; size terms per KiB, not per byte | 1 + 1/byte | | 3 |
| Per invocation | **6 cu** setup, plus the unchanged 1 cu per script byte | 1 cu per script byte | | 3 |
| Outer hashing | **1 cu per 64-byte block**, 64 bytes reserved for the tag | 1 + 1 per byte, 64 reserved | | 4 |
| Storage | **64 cu** per resolved coin and per state-key update, plus 1 cu per resolved coin byte | 1 per coin byte | | 4 |
| L(tx) of a 1-in/2-out payment | **1,179 cu** (251 wire bytes) | 65,029 cu | 443 cu (stand-in `bytes + 64·(in+out)`) | 4 |
| `C_envelope` for N transactions | **148 + F + 7N cu** (F = frame-prefix bytes) | 138 + F + N² + N + 131(2N−1) + 702 | 138 + 64N | 4 |
| `S_tx_knee` | **18** (2^18 = 262,144 cu) | 17 | 16 | [5](#5-the-transaction-knee) |
| `w` | **10** (1,024 blocks, 34 hours) | 10 | 2 | [7](#7-the-ema-w-and-e_0) |
| `E_min` | **2^34 = 17,179,869,184 cu** | 65,536 | 4 | [6](#6-the-block-burn-floor) |
| `E_0` | **= E_min** | = E_min | 4 | 7 |
| `S_linear` | **32** | 64 | 32 | 6 |
| `S_quad` | **32** | 32 | 60 | 6 |
| `MAX_INVOCATION_COST` (not in the brief; suggested) | **2^22 = 4,194,304 cu** | 100,000,000 | | [8](#8-integer-safety) |

What these numbers do, in one paragraph. A payment costs 1,179 cu, about 4.7 cu per byte. At the recommended fee floor of 100,000 atoms/kB, users pay only the byte fee (25,100 atoms, a twentieth of a cent at 2 cents per XPI) at every load up to the 100,000 tx/s design target; the burn floor then reaches about 70% of the burned half of those fees. Above the target, fees rise linearly with load. A single block twice the design size, made on a quiet chain, has to burn 305,000 XPI, two launch block subsidies. Sustaining that for a day burns 220 million XPI. A miner who gives up a whole launch subsidy can make one block 1.27 times the design size, no more. A coinbase-only block stays affordable from the smallest tail subsidy at every EMA that could be reached by burning all the money that can exist. Every product fits in u128 once blocks of 2^64 cu or more are rejected; such blocks cannot be paid for anyway.

## Inputs

| Input | Value | Source |
| --- | --- | --- |
| Measurement machine | Apple M5 Max, 18 cores (6 super, 12 performance), 48 GiB, macOS 26.6; one core per measurement | `daemon/docs/evidence/resource-calibration/bench_cu.tsv` |
| Code measured | `src/lotus_v2` of lotusd **080ad66f2c**, exported read-only, built `-O2 -DNDEBUG` as the daemon's RelWithDebInfo build; libsecp256k1 and the Bitcoin crypto libraries from `daemon/.build/v2`; OpenSSL 4.0.3 | `harness/` in the evidence directory |
| Issuance | Set A: block 1 pays 150,378 XPI; the end of year 4 about 55,384 XPI; the genesis tail 378 XPI; the tail floor 94.5 XPI | [issuance calibration](lotus-v2-issuance-calibration.md) |
| Fee floors simulated | 100,000 atoms/kB (recommended by the issuance note) and 1,000 atoms/kB (the spec today); 1 XPI = 10^6 atoms | owner has not chosen |
| Prices | 0.002, 0.02 and 0.2 dollars per XPI | brief |
| Design load | 100,000 tx/s of 1-in/2-out payments: 12,000,000 per 120-second block | brief, D11 |
| Typical transaction | 1-in/2-out native payment from a type-1 address: script `PUSH32(key) CHECKSIG`, one 64-byte signature, two 45-byte outputs; 251 bytes | P01 grammar; matches the issuance note's 250-byte payment |

## 1. What one cu is worth

P05 fixes **1 wire byte = 1 cu** and leaves open how much computation a cu buys. That exchange rate is the anchor for every other weight, so it must come from a stated machine, not from the measurements alone.

**The reference validator** is a modest server: 8 cores, a 1 Gbit/s link and local NVMe storage. Its cores are assumed to run these kernels at half the speed of an M5 Max super core (an estimate: libsecp256k1 verifies in about 11 µs here and roughly 20–25 µs on current x86 server cores; not measured). Each of its three budgets is turned into cu per second the same way, so that a block which fills any one of them has the same cu:

| Resource | Reference budget | cu per second | So one unit costs |
| --- | --- | --- | --- |
| Bandwidth | 40 MB/s of new chain data (a third of 125 MB/s; the rest relays to peers) | 40,000,000 | 1 byte = 1 cu (P05's definition) |
| CPU | 8 cores × ½ M5 speed = 4 M5-core-seconds per second | 40,000,000 | 1 cu = **100 ns** of M5 Max core time |
| Storage reads | 625,000 random reads per second from local NVMe | 40,000,000 | 1 read = **64 cu** |

Every CPU weight is then `⌈1.5 × measured M5 time ÷ 100 ns⌉`. The factor 1.5 is the margin P05 asks for. It covers measurement noise (the gap between median and fastest trial is under 2% here), differences between ARM and x86 in individual kernels, and operands the benchmark did not hit.

**Check: the design load fits the reference validator.** A payment takes about 30 µs of M5 time: 13.5 µs for its signature, 14.4 µs for three state-tree updates, and about 2 µs for the rest. On the reference validator that is 60 µs. At 100,000 tx/s the reference validator would be about 75% busy on CPU (6 of 8 cores), 64% on storage (four reads per payment) and 63% on bandwidth (25 MB/s). The weights are balanced: no one resource is priced far below the others at the design load. Schnorr batch verification (6.7 µs per signature in batches of 8,192, measured) is extra headroom. It is not priced in, because a failed batch falls back to single checks.

**Alternatives.** At 50 ns per cu every CPU weight doubles, and CPU-heavy scripts pay twice as much relative to bytes. At 200 ns they halve. Either choice moves only the CPU weights; the shifts in section 6 are set against block cost in cu and would be refitted in the same way.

## 2. What was measured

All times are medians of seven trials on one M5 Max core. The full rows are in `bench_cu.tsv` and `bench_mdbx.tsv`. A second run of the hash, signature and VM rows was queued behind the shared build lock; if it finishes it lands in `bench_cu-repeat.tsv` beside them.

| Operation | Time | Note |
| --- | --- | --- |
| BIP340 verify, libsecp256k1, parsed key | 11.3 µs | 13.3 µs with key parsing |
| `CHECKDATASIG` BIP340 through the VM | 13.9 µs | the whole `EvaluateVm` call |
| `CHECKDATASIG` ECDSA secp256k1 | 13.6 µs | |
| `CHECKDATASIG` ECDSA P-256 (OpenSSL EVP, as the VM calls it) | 41.3 µs | |
| `CHECKDATASIG` Ed25519 (the VM's strict verifier) | **3,276 µs** | OpenSSL's plain Ed25519 verify takes 36 µs |
| BIP340 batch, per signature | 10.7 / 7.7 / 6.7 µs | batches of 64 / 1,024 / 8,192, one thread |
| `EvaluateVm`, one argument, `DROP ONE` | 337 ns | the fixed cost of an invocation |
| Loop iteration (`ENUMERATE` index and `DROP`) | 17 ns | 65,536 iterations |
| Tagged BLAKE3, 0 / 67 / 130 bytes | 57 / 100 / 143 ns | about 43 ns per 64-byte compression |
| BLAKE3 / SHA256, 8 KiB | 3.1 / 2.4 µs | 2.6 and 3.4 GB/s |
| Sparse UTXO tree, one insert or erase with its share of the root | 3.0 µs at 1M keys, 3.6 µs at 4M | `IncrementalUtxoSet`, in memory; about 4.8 µs extrapolated to 10^8 |
| MDBX point read, file in page cache | 0.40 µs at 1M coins, 0.64 µs at 10M | the vendored libmdbx; not a cold read |
| `MUL` 1024 × 1024 bytes | 15 µs | |
| `LOG` 1,024 bytes | **709 µs** | 64 rounds, quadratic in limbs |
| `SQRT` 1,024 bytes | 62 µs | |
| `RAWLEFTBITSHIFT` 8 KiB | 6.0 µs | |

Two results need the owner's attention.

**Ed25519 is 91 times slower than it needs to be.** The VM's strict Ed25519 verifier (P03 profile 2) builds every field operation on OpenSSL `BIGNUM`, with heap allocation and generic modular arithmetic, and runs three scalar multiplications for the two subgroup checks. It takes 3.3 ms, 237 times a BIP340 check. Priced honestly, one Ed25519 check costs 49,200 cu, as much as 49 KB of data. The schedule is frozen at genesis, so that price would stay forever, long after the code is replaced. A verifier built on a dedicated curve25519 field implementation should take about 100 µs: OpenSSL's cofactorless verify takes 36 µs, and each of the two `[L]P` subgroup checks costs about one more scalar multiplication. **Recommendation: replace the verifier before genesis and price profile 2 at 1,700 cu** (a budget of 113 µs on the M5 Max). If it is not replaced, the price must be 49,200 cu.

**`LOG` on large operands is expensive but correctly bounded.** 709 µs for a 1,024-byte operand is about 10,600 cu. P05's limb surcharge already makes the static charge quadratic, so the schedule covers it with 175 cu per KiB of surcharged operand. No change is needed beyond the coefficient.

Cold storage was not measured. macOS cannot drop the page cache without root, and the 40-million-coin MDBX run hit the 12 GiB memory guard. The 64 cu per read comes from the NVMe budget above, not from this machine.

## 3. The primitive schedule

### Signatures

| Check | Measured | ⌈1.5 × t ÷ 100 ns⌉ | Recommended |
| --- | --- | --- | --- |
| BIP340 (`CHECKSIG`, `CHECKSIGVERIFY`, `CHECKDATASIG` 0) | 13.5 µs | 203 | **210**, including the signing preimage (at most four BLAKE3 blocks) |
| ECDSA secp256k1 (`CHECKDATASIG` 3) | 13.3 µs | 200 | **210** |
| ECDSA P-256 (`CHECKDATASIG` 1) | 40.9 µs | 614 | **620** |
| Ed25519 (`CHECKDATASIG` 2) | 3,275 µs as built; about 100 µs possible | 49,130 | **1,700** after replacement; 49,200 as built |

The VM rows subtract the 337 ns invocation overhead, which is charged separately.

`CHECKDATASIG` should be charged by its selector when the instruction just before it pushes a constant 0..3, and at the most expensive profile otherwise. P03 already says a nonconstant selector pays the maximum. The size pass already reads the preceding constant for `NUM2BIN`, `PICK` and loop bounds, so this is the same mechanism. Without it, every BIP340 `CHECKDATASIG` would pay the Ed25519 price.

### VM opcodes

Size-dependent charges are counted **per KiB**, not per byte:

```text
charge = base + ceil((operand_kib × Σ operand bounds + result_kib × Σ result bounds) / 1024)
```

At 100 ns per cu, an integer coefficient of 1 cu per byte would price copying 8 KiB at 8,192 cu, when it takes 230 ns (4 cu). Per-KiB coefficients keep integers and stay within a few times of the measured cost. The charge is still a nondecreasing function of each operand bound, which is all P05 requires. P05's limb surcharges (`(limbs_a·limbs_b − 1) × 16` bytes on `MUL`, `DIV`, `MOD`, `MUL128_WIDE`; `(limbs² − 1) × 16` on `LOG` and `SQRT`) are added to the operand bytes first, unchanged.

The C++ `VmOpcodeCost` has `per_operand_byte` and `per_result_byte`; they would become per-KiB coefficients with one rounding at the end. That is the only structural change this schedule needs.

| Opcodes | base | operand cu/KiB | result cu/KiB | Fitted against |
| --- | --- | --- | --- | --- |
| Default (stack moves, pushes, introspection, control) | 1 | 0 | 1 | dispatch 8–17 ns; DUP of 8 KiB 230 ns |
| `CAT`; `INVERT AND OR XOR`; `EQUAL(VERIFY)`; `LESSSWAP` | 1 | 0 / 1 | 1 | XOR 8 KiB 450 ns |
| `RAWLEFTBITSHIFT` | 1 | 11 | 1 | 6.0 µs at 8 KiB |
| `NUM2BIN` / `BIN2NUM` | 2 | 25 / 17 | 4 / 17 | 2.0 µs at 8 KiB / 2.0 µs at 1 KiB |
| `1ADD 1SUB NEGATE ABS ADD SUB MIN MAX` | 2 | 20 | 20 | ADD 1 KiB 3.7 µs |
| Comparisons and Boolean numerics (`NOT` … `WITHIN`) | 2 | 25 | 1 | LESSTHAN 1 KiB 3.3 µs |
| `MUL` | 2 | 7 | 7 | 15 µs at 1 KiB, surcharge included |
| `DIV`, `MOD` | 2 | 22 | 22 | 3.3 µs for 1 KiB ÷ 16 B |
| `MULPOW2` | 2 | 25 | 25 | not measured; numeric decode rate |
| `ADDCARRY`, `SUBCARRY` / `MUL128_WIDE` | 2 | 9 / 8 | 9 / 8 | 0.9 µs / 15 µs at 1 KiB |
| `LOG` | 3 | 175 | 1 | 709 µs at 1 KiB |
| `SQRT` | 3 | 34 | 1 | 62 µs at 1 KiB, 2.5 µs at 128 B |
| `SHA256` / `HASH256` | 3 / 4 | 5 | 0 | 2.5 / 2.6 µs at 8 KiB |
| `BLAKE3` / `LEAFHASH` / `STATEHASH` | 2 | 11 / 14 / 11 | 0 | 3.2 / 5.0 µs at 8 KiB |
| `NODEHASH` | 3 | 0 | 0 | 165 ns |
| `SIGHASH` | 4 | 0 | 1 | four BLAKE3 blocks |
| `MERKLEROOT_SORTED`, `_INDEXED` | 3 + per step: 2 (selectors 0–2), 4 (selector 3, HASH256), 4 if nonconstant | | | 68–234 ns per step |

`fit_opcodes()` in `resources.py` checks 46 measured cases against this table. Every one is covered; the tightest are BIP340 (203 needed, 210 charged), P-256 (614, 620), `LOG` at 128 bytes (192, 198) and `HASH256` at 1 KiB (9, 9). Some are overcharged by design: `DIV` of 1 KiB by 1 KiB costs 62 cu and is charged 1,476, because P05's quadratic surcharge assumes the worst divisor shape.

**Not measured, flagged for later:** `ENFORCEOUTPUT`'s per-output charge, `TXTOKENBALANCE`, `STATEVERIFY`, the introspection reads and the success-scan path. They keep the default (1 + 1 per KiB of result) with the development profile's per-output field for `ENFORCEOUTPUT`, and should be timed before freeze.

### Per invocation

Each invocation pays **6 cu** of setup (the 337 ns of `EvaluateVm` overhead), plus P05's structural charge of 1 cu per script byte, unchanged. Script bytes are therefore paid twice, once as wire bytes and once as the structural scan. That is conservative and matches the P05 text.

## 4. L(tx) and C_envelope

The recipe keeps the structure of the development profile's `conservative-block-cost-1`, which both the reference (`block_cost.py`) and lotusd (`block_cost.cpp`) already implement, and changes its weights. Writing `h(n) = ⌈(n + 64) / 64⌉` for a hash of `n` payload bytes (one cu per 64-byte block, 64 bytes reserved for the domain tag), and `CS(n)` for a CompactSize width:

```text
L = wire bytes + Σ invocation charges + 2·h(112)
  + per input:    h(InputCore) + h(InputFull)
  + per witness:  6 + h(1 + CS(script) + script) + siblings·h(65)
  + per spend:    64 + coin_bytes + h(CS(out)+out) + h(core+CS(out)+out) + 2 + key(coin)
  + per mint:     h(0) + 2
  + trees:        (A·max(I,1) + 2·max(O,1))·h(66),  A = 4 for coinbase, 6 otherwise
  + per output:   h(CS(out)+out) + key(coin) if spendable
  + assets:       (I + O + spends) × 1
key(n) = h(36) + h(33 + CS(n) + n) + 27·h(67) + 64

C_envelope = 134 + 4 + F + N + (2N − 1)·h(65) + h(37) + h(130) + h(116) + h(50) + h(64)
           = 148 + F + 7N
```

What changed from the development recipe, and why:

| Item | Development | Recommended | Reason |
| --- | --- | --- | --- |
| Hash charge | 1 + (n + 64) cu | ⌈(n + 64)/64⌉ cu | A 67-byte tagged hash takes 100 ns: 1.5 cu needed, 3 charged. The development charge of 132 cu is 88 times the cost. |
| Coin resolution | coin bytes | 64 + coin bytes | One storage read, priced from the NVMe budget. The warm read measured 0.64 µs, well inside. |
| State key | 27 hashes, 1 cu per byte | 27 hashes per block + 64 | The CPU part (87 cu) covers the 4.8 µs extrapolated update; the 64 is one storage read for the cold tree path. |
| Path matching per spend | 256 cu | 2 cu | The paths are `uint16_t` bitmasks bounded by 16 × 16 (P05). |
| Asset aggregation | r² + r + spends | r + spends | P05 asks for a sort or another bounded procedure. Sorting r ≤ 512 records takes under 15 µs; 1 cu per record covers it. The quadratic charge alone was 262,656 cu for the largest transaction, more than the knee. |
| Duplicate-ID check | N² + N | N | P02 orders transactions by TxID (CTOR), so duplicates are adjacent: one comparison per transaction. With N² a 12,000,000-transaction block would cost 1.44 × 10^14 cu and need a burn of about 4.8 × 10^12 XPI, so the design load could never be mined. |

Resulting costs. The quadratic column uses the recommended knee, 18.

| Transaction | Wire bytes | L | C_tx | Stand-in `bytes + 64(in+out)` | Development L |
| --- | --- | --- | --- | --- | --- |
| 1-in/2-out payment | 251 | **1,179** | 1,184 | 443 | 65,029 |
| 2-in/2-out payment | 396 | 1,926 | 1,940 | 652 | |
| 10-input consolidation | 1,511 | 7,697 | 7,922 | 2,215 | |
| 100-input consolidation | 14,561 | 74,927 | 96,342 | 21,025 | |
| 256-input consolidation | 37,181 | 191,459 | 331,292 | 53,629 | |
| Token transfer (2 in, 3 out) | 505 | 2,231 | 2,249 | 825 | |
| Covenant spend (state coin, 2 branches, ~2,000 cu VM) | 973 | 4,376 | 4,449 | 1,229 | |
| CPU-dense spend (256 signature checks in a loop) | 265 | 56,373 | 68,495 | 393 | |
| Coinbase, 1 / 4 outputs | 103 / 238 | 286 / 901 | 286 / 904 | 231 / 558 | 5,437 / |

Where a payment's 1,179 cu go: 251 wire bytes, 252 for the script and signature (with the 6 cu setup), 256 for four storage reads (one coin, three tree keys), 99 for the resolved coin's bytes, 261 for the 81 tree hashes of three keys, and about 60 for the transaction's own hashes. The stand-in undercounts it by 2.7 times, mainly by missing the signature and the state tree.

With the UTXO set in RAM (no storage reads) a payment would cost 923 cu; with four times the reads, 1,947 cu.

`C_envelope` for one transaction is 158 cu, against 993 in the development profile and 202 for the stand-in; for 12,000,000 transactions it is 1.2 × 10^8 cu, under 1% of the block.

## 5. The transaction knee

`C_tx = L + (L² >> S_tx_knee)`. P05 sized the candidate knee of 17 for a payment of about 500 cu and a 100-input consolidation of about 32,000 cu, aiming at a surcharge of about 1.24 times for the latter. With measured weights both are about 2.3 times larger, so the knee moves up by one.

| Knee | Payment | 10 inputs | 100 inputs | 256 inputs |
| --- | --- | --- | --- | --- |
| 16 | 1.8% | 11.7% | 114% | 292% |
| 17 (P05 candidate) | 0.8% | 5.9% | 57% | 146% |
| **18** | **0.4%** | **2.9%** | **29%** | **73%** |
| 19 | 0.2% | 1.5% | 14% | 37% |

**Recommend 18.** It restores P05's intended shape: payments flat, a 100-input consolidation about 1.29 times its linear cost, and a mega-transaction strongly super-additive (L = 2^22, about 4 million cu, pays 17 times its linear cost). 17 would make ordinary wallet consolidations pay 57% extra. 19 makes the knee too weak to discourage merging batches.

## 6. The block burn floor

```text
R = (C_block · max(E_n, E_min)) >> S_linear  +  (C_block²) >> S_quad
```

Two observations shape the choice.

1. **`E_min / 2^S_linear` is a minimum price per cu.** On a quiet chain every block must burn at least that many atoms per cu. Recommended: 2^34 / 2^32 = **4 atoms per cu**. A payment's share is 1,184 × 4 = 4,736 atoms, below the 12,550 atoms the 100,000 atoms/kB byte fee already burns. So payments pay only the byte fee, while a CPU-heavy transaction, which has few bytes, pays per cu as a payment does.
2. **At steady load, E ≈ C_block**, so the floor is C² (2^−S_linear + 2^−S_quad): quadratic in sustained load, with the quadratic term alone guarding a sudden block on a quiet chain.

The shifts were chosen against four goals:

- **G1, ordinary use stays cheap.** Up to the 100,000 tx/s design load, the floor stays below the burned half of the minimum byte fees, so users pay only the byte fee.
- **G2, a large block costs more than it is worth.** A block twice the design size, on a quiet chain, burns more than a launch block subsidy (150,378 XPI). The miner's whole reward is then not enough to make one.
- **G3, honest miners are never pushed below zero.** A coinbase-only block remains affordable from `T_min` at every EMA that can ever be reached (section 8).
- **G4, integer safety** (section 8).

With `E_min = 2^34` sitting about 1.2 times above the design block (1.43 × 10^10 cu), the EMA term stays at its floor up to the design load and only rises above it. **`S_linear = S_quad = 32`** meets G1 with 30% to spare and G2 twice over. `S_quad = 32` is also the largest shift for which the u64 precheck of section 8 holds.

### Fees and revenue under load

Three cases are shown, because the owner has not chosen the fee floor:

- **A** is the recommendation: `MIN_FEE_PER_KB = 100,000`, `E_min = 2^34`.
- **B** keeps the recommended shifts and uses the spec's current 1,000 atoms/kB.
- **C** also uses 1,000 atoms/kB, but lowers `E_min` to 2^28 so that payments again pay only the byte fee on a quiet chain.

Each case gives the fee per payment that users must pay for the block to fund R, the required burn R, and the whole coinbase payout (miner, stakers and treasury; the miner's share is about half). All values assume steady load, with the EMA at its steady state.

| Load | Case | Fee per payment (atoms) | at $0.002 / $0.02 / $0.2 | R per block (XPI) | Payout at launch / on the tail (XPI) |
| --- | --- | --- | --- | --- | --- |
| 1 tx/s | A | 25,100 | $0.00005 / $0.0005 / $0.005 | 0.58 | 150,379 / 379 |
| | B | 9,607 | $0.00002 / $0.0002 / $0.0019 | 0.58 | 150,379 / 379 |
| | C | 251 | $0.0000005 / $0.000005 / $0.00005 | 0.009 | 150,378 / 378 |
| 1,000 tx/s | A | 25,100 | $0.00005 / $0.0005 / $0.005 | 577 | 151,872 / 1,872 |
| | B | 9,616 | $0.00002 / $0.0002 / $0.0019 | 577 | 150,955 / 955 |
| | C | 251 | $0.0000005 / $0.000005 / $0.00005 | 13.7 | 150,393 / 393 |
| 10,000 tx/s | A | 25,100 | $0.00005 / $0.0005 / $0.005 | 6,198 | 165,318 / 15,318 |
| | B | 10,330 | $0.00002 / $0.0002 / $0.0021 | 6,198 | 156,575 / 6,575 |
| | C | 1,588 | $0.000003 / $0.00003 / $0.0003 | 953 | 151,330 / 1,330 |
| **100,000 tx/s** | **A** | **25,100** | **$0.00005 / $0.0005 / $0.005** | **104,854** | **299,778 / 149,778** |
| | B | 17,476 | $0.00003 / $0.0003 / $0.0035 | 104,854 | 255,222 / 105,222 |
| | C | 15,880 | $0.00003 / $0.0003 / $0.0032 | 95,276 | 245,646 / 95,646 |
| 200,000 tx/s | A | 31,759 | $0.00006 / $0.0006 / $0.0064 | 381,105 | 529,086 / 379,086 |
| | B, C | 31,759 | $0.00006 / $0.0006 / $0.0064 | 381,105 | about 531,000 / 381,000 |

What the table shows:

- **In case A, users pay exactly the byte fee up to the design load.** Above it, the floor takes over and fees rise in proportion to load, 27% more at twice the design load. Even then a payment costs well under a cent at 20 cents per XPI.
- **At the design load the three cases converge** on 16,000–25,000 atoms per payment. Near capacity the burn floor, not the byte fee, sets the price.
- **In case B the byte fee is decorative.** With 1,000 atoms/kB and the recommended `E_min`, the cu floor sets every payment's fee at about 9,600 atoms, 38 times the byte fee. Wallets would have to price by cu.
- **Case C makes payments nearly free on a quiet chain** but cuts the cost of CPU-heavy spam 64 times (below).
- **The payout never goes below zero** when users pay what the floor needs (`test_honest_payout_is_positive`). In case A this holds even if every payment pays only the minimum, up to twice the design load. In cases B and C a block of minimum-fee payments can need more burn than the coinbase can give. Consensus rejects such a block rather than letting the payout go negative, so an honest miner includes only transactions whose fee covers their share of R. Mempool and wallet policy has to price by cu for that, as the daemon's per-kcu fee code already does.

### Spam, spikes and self-dealing

| Attack | Recommended (A) | Notes |
| --- | --- | --- |
| One block at 1× / 2× / 10× the design size, quiet chain | burns 104,854 / 304,985 / 5,335,978 XPI | G2: 2× costs two launch subsidies |
| A day at 2× the design size, from a quiet chain | burns 219.6 million XPI: $0.44M / $4.4M / $44M at $0.002 / $0.02 / $0.2 | E rises from 1.6 × 10^5 to 1.4 × 10^10; an honest payment's marginal burn reaches 20,508 atoms by the end of the day |
| A miner giving up one launch subsidy (150,378 XPI) | can make one block of at most 1.82 × 10^10 cu, 1.27× the design size | On the tail (378 XPI) the limit is 9.4 × 10^7 cu, 0.7% of design |
| CPU-dense spends filling the reference validator's CPU | 138,680 transactions per block at 547,960 atoms each: 54.7 million XPI a day | Case C: 8,560 atoms each, 0.85 million XPI a day, 64 times cheaper |

Without the burn floor, CPU-dense spam would cost only the byte fee: 26,500 atoms each at 100,000 atoms/kB, or 265 at 1,000. The cu floor is what prices CPU and storage work that has few bytes.

**A known limit.** A design-size block made entirely of CPU-dense spends would take the reference validator about 181 seconds, one and a half block intervals. A 1.27× block, the most one launch subsidy can buy, would take about 230 seconds. This is the price of balancing all resources in one unit: a block that spends its whole cu budget on the most CPU-intensive work overloads CPU by about the 1.5 margin. Such a block costs more than a block reward on a quiet chain, and the cost rises quickly as the EMA follows it. Lowering both shifts to 30 (the "stronger" alternative below) would cut the affordable block to about 0.67 times the design size, but would double fees at the design load.

### Alternatives considered

| Shifts (S_linear, S_quad), E_min | 1× / 2× / 10× spike from quiet (XPI) | Effect |
| --- | --- | --- |
| **(32, 32), 2^34 — recommended** | 104,854 / 304,985 / 5,335,978 | meets G1–G4 |
| (30, 30), 2^32 | 247,769 / 876,643 / 19,627,431 | stronger spike guard; at the design load users pay about 3 times the byte fee |
| (33, 34), 2^35 | 69,126 / 162,070 / 1,763,114 | softer; a 2× spike costs about one launch subsidy, so G2 only just holds; `S_quad = 34` breaks the u64 precheck |
| (31, 34), 2^33 | 69,126 / 162,070 / 1,763,114 | cheaper bursts with the same sustained price; same precheck problem |
| (64, 32), 65,536 — development | 48,039 / 192,155 / 4,803,867 | no EMA term and no cu floor: CPU spam pays only the byte fee |
| (32, 60), E_min 4, w 2 — lotusd toy | 0.0002 / 0.0008 / 0.018 | no spike guard at all; fails liveness |

## 7. The EMA: w and E_0

`E_{n+1} = E_n − (E_n >> w) + (C_block >> w)`. Exact integer simulation of the recommended profile, with E in cu at the end of days 1, 2, 3, 5 and 10:

| Sequence | Day 1 | Day 2 | Day 3 | Day 5 | Day 10 |
| --- | --- | --- | --- | --- | --- |
| Empty chain (coinbase only) | 8.5 × 10^9 | 4.2 × 10^9 | 2.1 × 10^9 | 5.1 × 10^8 | 1.5 × 10^7 |
| Steady 1 tx/s | 8.5 × 10^9 | 4.2 × 10^9 | 2.1 × 10^9 | 5.1 × 10^8 | 1.5 × 10^7 |
| Steady 10,000 tx/s | 9.2 × 10^9 | 5.3 × 10^9 | 3.3 × 10^9 | 1.9 × 10^9 | 1.4 × 10^9 |
| 100,000 tx/s from genesis | 1.57 × 10^10 | 1.50 × 10^10 | 1.46 × 10^10 | 1.44 × 10^10 | 1.43 × 10^10 |
| One 10× design block on day 2 | 8.5 × 10^9 | 4.3 × 10^9 | 2.1 × 10^9 | 5.2 × 10^8 | 1.6 × 10^7 |
| Attacker at 2× design through day 2 | 8.5 × 10^9 | 1.87 × 10^10 | 9.2 × 10^9 | 2.3 × 10^9 | 6.7 × 10^7 |

- **E_0 = E_min is safe at genesis.** The floor uses `max(E, E_min)`, so any `E_0 ≤ E_min` prices the first blocks identically. On an empty chain E decays from E_0 (half-life 710 blocks, 24 hours) and the floor stays at 4 atoms/cu. The first block's floor is 4,252 atoms against a 150,378 XPI entitlement. A larger E_0 would only make launch blocks dearer, and a zero E_0 changes nothing, so `E_0 = E_min` keeps one number and matches the development profile.
- **A single spike barely moves E.** A 10× block adds C/1024 = 1.4 × 10^8 to E, under 1% of `E_min`. The quadratic term prices spikes; the EMA prices only sustained load.
- **Sustained load is tracked within a day or two.** A day of attack at twice the design size raises E above `E_min`. The linear term then grows with it, and the effect fades with a 24-hour half-life once the attack stops.

| w | Window | E after a 2× design attack day | Burned that day (XPI) | Reachable E bound |
| --- | --- | --- | --- | --- |
| 8 | 8.5 h | 2.7 × 10^10 | 240.0 million | 2^44 |
| **10** | **34.1 h** | **1.4 × 10^10** | **219.6 million** | **2^43** |
| 12 | 136.5 h | 5.0 × 10^9 | 219.6 million | 2^42 |

**Recommend w = 10,** P05's candidate. With w = 8, eight hours of honest heavy use would raise everyone's price. With w = 12, an attacker can fill blocks for most of a week before the linear term notices. The u64 bounds hold for all three.

## 8. Integer safety

All quantities are exact integers. The bounds below are checked in `tests/test_resources.py`.

**L and C_tx fit u64.** The largest transaction P05's framing allows has 256 spends, each with 16 witnesses of an 8,192-byte script, 64 siblings and 64 arguments of 8,192 bytes, and 256 maximal outputs (844 bytes each). That is 2.19 GB of wire. With `MAX_INVOCATION_COST = 2^22` its L is under 2^35 and its `C_tx` under 2^51. With the development cap of 10^8, L is under 2^39 and `C_tx` under 2^60. Both fit u64; the u128 square in `C_tx` has room to spare. A smaller invocation cap matters for verification time, not for overflow: 10^8 cu is about 6.7 seconds of M5 time in one invocation, while 2^22 is about 0.28 seconds and still covers 65,536 loop iterations of 64 cu each.

**A block of 2^64 cu or more can never be paid for.** The floor needs `BurnedFees + U ≥ R`, and both are bounded by what the block can hold:

```text
BurnedFees + U ≤ S + G ≤ (2^64 − 1) + 2^62 · (2^32 − 1) < 2^95
    (u64 subsidy; at most 2^32 − 1 transactions, each fee ≤ MAX_MONEY = 2^62, C16a)
C_block ≥ 2^64  ⇒  R ≥ C_block² >> 32 ≥ 2^96 > 2^95
```

So a validator may reject any block with `C_block ≥ 2^64` before computing R. For every other block, `C_block · max(E, E_min) ≤ (2^64 − 1)² < 2^128` and `C_block² < 2^128`: the whole floor fits u128. P05 says to compute the products "exactly (at least 256-bit intermediates)". The precheck gives the same answer for every block, so 256-bit arithmetic stays correct but is not needed. This needs `S_quad ≤ 33`.

**The EMA never overflows u64.** With `E ≤ 2^64 − 1` and `C < 2^64`, `E − (E >> 10) + (C >> 10) ≤ 2^64 − 1` exactly. P05's rule that "a block whose E_{n+1} would exceed 2^64−1 is invalid" can therefore never fire after the precheck. It stays as defence in depth.

**The EMA cannot get far.** Let `a = 2^−w`. The integer update gives `E' ≤ (1 − a)E + aC + 1`, so after n blocks

```text
E_n ≤ E_0 + a · Σ d_k C_k + 2^w,            d_k = (1 − a)^(n−1−k)
Σ d_k C_k ≤ sqrt(Σ d_k²) · sqrt(Σ C_k²)      (Cauchy–Schwarz)
Σ d_k² ≤ 1 / (a(2 − a)) ≤ 1/a
Σ C_k² ≤ 2^S_quad · (B + n)                  (each block burns ≥ C_k² >> S_quad ≥ C_k²/2^S_quad − 1)
⇒  E_n ≤ E_0 + sqrt(2^(S_quad − w) · (B + n)) + 2^w
```

where B is the total ever burned. With B = 2^62 (more than all the money that can exist for 1,400 years, by the issuance note's worst-case bound) and n = 2^32 blocks (about 16,000 years), **E ≤ 2^43** for the recommended profile. The test checks this bound against greedy attackers that spend a budget over 1, 64, 1,024 and 4,000 blocks.

**Liveness at every reachable EMA (G3).** A coinbase-only block with four outputs costs 1,062 cu. At E = 2^43 its floor is 1,089,680 atoms (about 1.09 XPI). The tail floor `T_min` is 94.5 XPI, so the coinbase can still pay 93.4 XPI after the byte charge, enough for four outputs above the recommended 54,600-atom `DUST_LIMIT`. This is weaker than the development profile's "every representable u64 EMA" bound. That stronger bound needs `S_linear ≥ 48`, which would switch the EMA term off at any realistic load. The money-bounded statement is the one that matters: no amount of burning that can actually happen can stall coinbase-only blocks. The lotusd toy values fail this test: their reachable E is 2^61, and the floor of a coinbase-only block is then 287,000 XPI.

## 9. Differences from the development profile and the lotusd toy values

The [development profile](../../development-profile.md) sets `E_0 = E_min = 65,536 cu`, `S_tx_knee = 17`, `w = 10`, `S_linear = 64`, `S_quad = 32`, and the exact `conservative-block-cost-1` schedule. Those are fixture values for a separate network. Where the mainnet recommendation differs:

| Item | Development | Mainnet recommendation | Why |
| --- | --- | --- | --- |
| Signature charge | 50,000 cu | 210 cu (BIP340) | measured: 50,000 is 240 times the cost at 100 ns per cu |
| Hash charge | 1 + (n + 64) per byte | per 64-byte block | measured: about 88 times too high |
| Storage | coin bytes only | 64 cu per coin and per key | storage reads are the scarcest resource at the design load |
| Path matching, assets, duplicates | 256 per spend; r²; N² | 2; r; N | bounded linear procedures exist (bitmasks, sorting, CTOR order). N² alone makes the design load unminable. |
| `S_tx_knee` | 17 | 18 | measured L is 2.3 times P05's estimate |
| `S_linear` | 64 | 32 | 64 switches the EMA term off. The development profile chose it to prove affordability at every u64 EMA; the mainnet proof uses the money bound instead (section 8). |
| `E_min`, `E_0` | 65,536 | 2^34 | 65,536 cu gives a cu floor of 0 at `S_linear = 64`; 2^34 at 32 is the 4 atoms/cu floor |
| `S_quad`, `w` | 32, 10 | 32, 10 | unchanged |

The lotusd constants at 080ad66f2c (`kDefaultMonetaryProfile` in `mempool_overlay.cpp`, and `DEFAULT_BURN_*` in `fee_hysteresis.h`) are knee 16, w 2, `E_min` 4, `S_linear` 32, `S_quad` 60, `E_0` 4. They are placeholders: w = 2 averages four blocks, so a spike reprices the next blocks at once; `S_quad = 60` charges nothing for spikes; `E_min = 4` gives no cu floor. They should be replaced by the profile's values, not tuned. The daemon's L stand-in, `bytes + 64·(in+out)`, undercounts a payment 2.7 times and a CPU-dense spend 143 times. Its envelope stand-in, `138 + 64·N`, overcounts by about 9 times. This lane did not edit lotusd.

## 10. Where P05 needed reading

- **Rounding of size-dependent charges.** P05: *"A charge that grows with operand size is a nondecreasing function of a per-operand size bound."* It does not require a per-byte linear form. I read that as allowing `base + ⌈(a·Σ + b·Σ)/1024⌉`. The C++ and Python schedules use per-byte coefficients today, so the meaning of those two fields changes.
- **`CHECKDATASIG` by selector.** P03: *"CHECKDATASIG with a nonconstant selector is charged at the most expensive defined profile."* I read this as allowing a constant selector to be charged at its own profile, found the same way the size pass finds a constant `NUM2BIN` width: from the instruction immediately before. A sentence in P05's transfer rules would make it explicit.
- **Exact 256-bit floor arithmetic.** P05: *"The burn-floor terms below are computed exactly (at least 256-bit intermediates)."* The precheck in section 8 shows u128 gives the same result for every block. This is an implementation equivalence, not a rule change.
- **Storage in consensus cost.** P05: *"Storage I/O and peer submission limits remain operational obligations; consensus does not require the entire UTXO set in RAM."* I still price one storage read per resolved coin and per state key. The schedule is frozen and storage is the scarcest resource at the design load, so leaving it out would underprice spends and outputs for good. This is a pricing choice, not a requirement that nodes keep anything in RAM or on disk.
- **The duplicate-transaction check in `C_envelope`.** P05 lists *"block transaction-tree hashing and other block-only work"*. I read the CTOR order (P02) as making the duplicate check linear.
- **`MIN_FEE_PER_KB`.** P05 and C14b state 1,000 atoms/kB; the issuance note recommends 100,000. Both are simulated. The recommended `E_min` depends on which is chosen.

## 11. Open questions for the owner

1. **Fee floor.** *Recommend 100,000 atoms/kB (case A).* At 1,000 atoms/kB, keep `E_min = 2^34` (case B) rather than lowering it to 2^28 (case C): case C makes CPU-heavy spam 64 times cheaper, and case B already makes the byte fee irrelevant.
2. **Ed25519.** *Recommend replacing the `BIGNUM` verifier before genesis and pricing profile 2 at 1,700 cu.* The alternative is to freeze 49,200 cu.
3. **The reference validator and the 100 ns anchor.** *Recommend accepting the 8-core, 1 Gbit/s, local-NVMe reference and running this harness on such a machine before freeze.* The factor of 2 between an M5 Max core and a server core is an estimate.
4. **Pricing storage reads (64 cu per coin and per key).** *Recommend keeping them.* Without them a payment costs 923 cu instead of 1,179, and outputs that bloat the UTXO set are underpriced forever.
5. **Per-KiB VM coefficients and selector-priced `CHECKDATASIG`.** *Recommend both.* Each needs a small change to the C++ cost structure and a sentence in P05.
6. **`S_tx_knee = 18` instead of P05's 17.** *Recommend 18.*
7. **`MAX_INVOCATION_COST`.** *Suggest 2^22 cu* (about 0.28 s of M5 time), down from the development value of 10^8 (about 6.7 s). It was not in this lane's brief.
8. **The DoS margin.** At the lowest price ($0.002 per XPI), giving up one launch subsidy ($300) buys one valid block that keeps the reference validator busy for up to 230 seconds. *Recommend accepting this.* The alternative, shifts (30, 30), roughly halves that block but triples fees at the design load.
9. **Linear asset and duplicate charges in place of the development profile's quadratic ones.** *Recommend linear.* The development schedule would have to be revised for mainnet anyway.

## 12. What this does not establish

- No x86 measurement. The reference validator's speed is the M5 Max's divided by an estimated factor of 2.
- No cold-storage measurement. 64 cu per read is derived from an assumed NVMe budget of 625,000 reads per second.
- No timing for `ENFORCEOUTPUT`, `TXTOKENBALANCE`, `STATEVERIFY`, the introspection reads or the success scan. They keep default charges.
- No measurement of a full block's validation in lotusd. The design-load check adds up per-primitive timings.
- No price, demand or mempool model. Fees are what the floor requires at steady load; real fees depend on wallet and miner policy.
- Nothing here changes lotusd or a normative spec file.

## Reproduce

From the repository root, with the standard library only (well under a second):

```sh
PYTHONPATH=tools/lotus-v2-reference python3 -m lotus_v2_reference.resources
PYTHONPATH=tools/lotus-v2-reference python3 -m unittest tools/lotus-v2-reference/tests/test_resources.py
```

The module is `tools/lotus-v2-reference/lotus_v2_reference/resources.py`; its output is saved as `daemon/docs/evidence/resource-calibration/resources-report.txt`. The timings it uses are copied from `bench_cu.tsv` into `MEASURED_NS`. To remeasure, build the harness in `daemon/docs/evidence/resource-calibration/harness/` (`build.sh` gives the `git archive` command for the lotusd sources) and run `run.sh` under the shared heavy-build lock while nothing else heavy runs.
