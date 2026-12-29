# Costs and fees

This page specifies what a transaction costs, what fee consensus requires of it, and what a node asks before it relays it. Costs are in one integer unit, the Cost Unit (`cu`). Every rule here is enforced by the node on mainnet, testnet and regtest, except where a section says it is relay policy.

## Summary

| Rule | Consensus or policy |
| --- | --- |
| A transaction's cost is $C_{\text{tx}} = L(\text{tx})$: 2 `cu` per wire byte plus the static charge of every script it reveals | consensus |
| Each transaction other than the coinbase pays at least the [fee floor](#consensus-fee-floor) of its block, which rises with the block's fullness | consensus |
| Half of a block's fees after token burns is burned; token burns are burned in full | consensus |
| The block owes no burn of its own | consensus |
| A block's scripts are charged at most 2 `cu` per byte of its size limit | consensus |
| The coinbase is at most 10,000 bytes | consensus |
| A node asks four times the floor at recent fullness before it relays | relay policy |
| The floor's base rate, the dust limit and the coin rent follow the [subsidy index](monetary.md#the-subsidy-index) | consensus |

The cost schedule and the structural limits are consensus, even where their motivation is protection of a node. No vote or hardware benchmark changes them. A "sat" on this page means one native atom, `10^-6 XPI`; it does not mean `10^-8 XPI`.

## Cost units

**The unit.** One `cu` is one reference hash, $H_{\text{ref}}$: one tagged BLAKE3 hash (`BLAKE3(tag || 00 || x)`) of a message that takes two compressions. That is the shape of every `UtxoRoot` node hash (the 99-byte node preimage in [serialization](serialization.md#coin-tree-hashes)). The unit names an operation, not a machine. Every measured weight is

```text
weight(op) = ceil(1.5 * max over measured machines of t(op) / t(H_ref))
```

- A machine that is uniformly faster or slower changes no weight.
- Measuring another machine can only raise the weight of an operation whose ratio to $H_{\text{ref}}$ is worse on it.
- The margin 1.5 covers the ratio variance between machines and measurement noise.
- A wire byte is not measured: it is charged at a fixed design ratio of 2 `cu`.
- How many atoms a `cu` costs comes from the fee rules below, not from the schedule.

## Transaction cost

A transaction's linear cost $L(\text{tx})$ (`u64`, a checked sum) has two terms. Both are read from the transaction itself, with no reference to the coins it spends:

```text
L(tx) = 2 · bytes(tx) + sum of the static charge of every script the transaction reveals
```

| Term | Rule |
| --- | --- |
| Bytes | `bytes(tx)` is the length of the transaction as it travels on the wire ([serialization](serialization.md#transaction)). Each byte is charged 2 `cu`. A coinbase is charged for its bytes like any other transaction. |
| Scripts | 1 `cu` per byte of the script plus the bounded charge of its instructions, at the prices in the [cost schedule](#cost-schedule). It is computed for each witness of each spend input and each mint input, from the witness script and its arguments alone, before the spent coin is looked up. |

A transaction's cost is $C_{\text{tx}} = L(\text{tx})$. There is no surcharge that grows with a transaction's size, so a consolidation, which shrinks the coin set, costs no more than the same inputs spent one by one. Charges are independent of caches, batch verification and execution ordering.

### What is not charged

- A read input is charged for its 41 bytes (82 `cu`) and nothing else: it reveals no script. Finding its coin is paid for by those bytes, as a spend's bytes pay for finding the coin it spends. The measured cost of a read is in [Rationale](rationale.md#read-inputs).
- There is no charge for finding a spent coin, for the coin's bytes, for adding or removing entries in the UTXO set, for hashing the transaction or its parts, or for asset accounting. The two terms stand for all of that work.
- Anyone who holds a transaction's bytes can therefore compute its cost, and a node knows the cost, and the fee it will ask, before it reads a single coin.
- What the transaction actually pays is its inputs less its outputs, so comparing the two still needs the coins.

### Script membership is checked afterwards

Whether the revealed script and sibling hashes match the root the coin commits to is checked when the coin is looked up and the script is executed. A transaction that reveals a script its coin does not commit to has a price and is then rejected at that check; it is never relayed or mined.

### Charges that do not depend on the coin

1. `UTXOPATH` (`0xdb`) and `UTXOOUTPUT` (`0xdc`) push a field of the spent coin. The consensus static pass charges them at the maximum element size (`MAX_ELEMENT_BYTES`, 8,192 bytes) instead of at the field's actual length, because the charge is fixed before the coin is looked up; informational metered execution charges the actual pushed byte length, so metered cost never exceeds the static bound. `READCOIN` (`0x86`) field 10, a read coin's output, follows the same split, and so does any `READCOIN` whose field is not a literal. `OUTPUTPATH` (`0xe6`) and `OUTPUTRECORD` (`0xe7`), which read the transaction's own outputs, are charged at actual length in both passes.
2. A spend witness whose script is empty is charged one signature check: 320 `cu`.
3. A witness script the VM cannot charge, because it is malformed, over a framing limit, or over the per-invocation cap, is charged 1 `cu` per byte of the script and nothing more. A coin spent with such a script is rejected at execution.

### Bounded coin memory

- Input resolution never loads parent transactions into memory, and outputs carry no inline scripts or state blobs.
- Consensus bounds every serialized `Output` and every native UTXO `Coin` record (45B native / 77B token for single-branch outputs), including the 17-byte version and lifespan suffix every Coin carries ([serialization](serialization.md#coin-record)). `Bytes(Coin)` as a leaf hashes it adds a 3-byte `CS` length.
- The largest native `Coin` is 298 bytes. Spending or reading a transaction's maximum 256 inputs therefore needs at most 76,288 bytes (256 × 298, about 75 KiB) of native `Coin` memory, eliminating Bitcoin's PrevTx and oversized-UTXO out-of-memory vectors by construction.
- Each path is a subset of `0..3`, which a node can hold in RAM as a 4-bit mask, making `UTXOREQUIRESBRANCH`, `OUTPUTREQUIRESBRANCH`, `OUTPUTEXCLUSIVEBRANCH` and `OUTPUTCONTINUESBRANCH` $O(1)$ bitmask operations.
- Asset accumulation is not charged separately, so its algorithm has a bounded worst case: a deterministic sort of at most I+O asset records, or another explicitly bounded procedure. Expected O(1) hash-table lookup is not a worst-case consensus argument.
- Storage I/O and peer submission limits are operational obligations; consensus does not require the entire UTXO set in RAM.

### Examples

| Transaction | Bytes | Cost (`cu`) |
| --- | --- | --- |
| Standard 1-in/2-out keyhash payment | 287 | 940 |
| 2-in/2-out keyhash payment | | 1,668 |
| 100-input keyhash consolidation | | 72,922 |
| Bare-key 1-in/2-out payment | 251 | 858 |
| Bare-key 2-in/2-out payment | | 1,504 |
| Bare-key 100-input consolidation | | 64,722 |
| Block holding only a four-output coinbase | 238 | 476 |

Each further keyhash input adds 728 `cu`.

## Cost schedule

| Item | Charge (`cu`) |
| --- | --- |
| Wire byte | **2** per serialized byte, everywhere bytes are charged: every transaction byte, including the coinbase. Header, transaction-count and frame-prefix bytes are not charged |
| BIP340 Schnorr verification, either form (`CHECKSIG`, `CHECKSIGVERIFY`; `CHECKDATASIG` and `CHECKDATASIGVERIFY` profile 0) | **320**, which also covers the fixed signing preimage of `CHECKSIG` and `CHECKSIGVERIFY` |
| `CHECKMULTISIG` and `CHECKMULTISIGVERIFY`, m signatures against m of n keys | **320 for each of the m signatures**, `320 · m`; nothing for the n keys beyond their pushes. 20,480 (64 signatures) when m and n are not constants |
| ECDSA P-256 verification, either form (`CHECKDATASIG` and `CHECKDATASIGVERIFY` profile 1) | **870** |
| Ed25519 verification (`CHECKDATASIG` profile 2) | **49,400**, the strict verifier as built |
| Ed25519 verification deferred to the batch (`CHECKDATASIGVERIFY` profile 2) | **41,000** |
| ECDSA secp256k1 verification, either form (`CHECKDATASIG` and `CHECKDATASIGVERIFY` profile 3) | **330** |
| ML-DSA-44 verification, either form (`CHECKDATASIG` and `CHECKDATASIGVERIFY` profile 4) | **730** |
| ML-DSA-65 verification, either form (`CHECKDATASIG` and `CHECKDATASIGVERIFY` profile 5) | **1,150** |
| ML-DSA-87 verification, either form (`CHECKDATASIG` and `CHECKDATASIGVERIFY` profile 6) | **2,000** |
| `CHECKDATAMULTISIG` and `CHECKDATAMULTISIGVERIFY`, m signatures of one message against m of n keys of one profile | **the profile's price above, for its form, for each of the m signatures**, `price · m`; nothing for the n keys or the message beyond their pushes. 64 signatures when m is not a constant; 64 signatures of the form's Ed25519 price (3,161,600 plain, 2,624,000 VERIFY) when the algorithm is not a constant |
| `BLS_G1_MSM`, k terms | **300 + 1,300 · k**; 83,500 (64 terms) when k is not a constant |
| `BLS_PAIRING_CHECK`, k pairs | **3,600 + 2,600 · k**; 45,200 (16 pairs) when k is not a constant |
| SHRINCS stateless verification, either form (`CHECKDATASIG` / `CHECKDATASIGVERIFY` profiles 7 and 9, `L ≥ 5,777`) | **8,000**, plus the message charge below |
| SHRINCS stateful verification, either form (`CHECKDATASIG` / `CHECKDATASIGVERIFY` profile 8, or profiles 7 and 9 with `L < 5,777`) | **800 + 2** per authentication-path level, plus the message charge below |
| Script byte | **1** per byte of each revealed script (the structural charge) |
| Other VM opcodes | The [opcode charges](#opcode-charges) below |
| Block envelope (header, transaction count, frame prefixes, transaction tree, state root, header hashes) | **0**: not charged |

A VERIFY form's check is deferred and may be batched ([signature results](scripts.md#signature-results)), but its price covers the costliest batch the charge can be checked in: a batch of one, since a block or a mempool acceptance may hold a single deferred signature. For BIP340 and the two ECDSA profiles that check costs what a plain one does, so the two forms have one price. Ed25519's batch equation is cheaper than its single check even for one signature, so its VERIFY form is priced below its plain form. ML-DSA has no batch: `CHECKDATASIGVERIFY` checks it inline, so its two forms have one price. The current schedule is verified across all 415 benchmark rows of `lotusd`'s `test_vm_cost_work` suite on an isolated `c2d-highcpu-32` host (AMD EPYC Milan, SMT off, cost unit 201.1 ns; TeamCity build 9439 on `lotusd` `08f0490df10f`): 415/415 rows pass with 0 `BELOW` and 0 `BELOW-WORST` (BIP340 320, secp256k1 ECDSA 330, P-256 870, ML-DSA-44 730, ML-DSA-65 1,150, ML-DSA-87 2,000, `BLS_PAIRING_CHECK` `3,600 + 2,600 · k`, `MODEXP` `8 · lm²`, `POPCOUNT` `{1, 6, 0}`, and `ROLL` `floor(depth / 32)`).

For an opcode with per-KiB coefficients, sum the weighted operand and result
byte bounds, take one ceiling after division by 1,024, then add the base charge.
For `CHECKDATASIG` and `CHECKDATASIGVERIFY`, a selector literal from 0 through 9
pushed by the immediately preceding instruction in the same sequence selects the
corresponding cost in the table (profiles 7 to 9 use the SHRINCS formula below). Charge the form's dearest profile, its
Ed25519 price, when the selector cannot be established this way.

For `CHECKMULTISIG` and `CHECKMULTISIGVERIFY`, how the counts are read and the charge when they cannot be are in [CHECKMULTISIG](scripts.md#checkmultisig).
For `CHECKDATAMULTISIG` and `CHECKDATAMULTISIGVERIFY`, the counts and the algorithm are read from the three instructions before the opcode, m first and the algorithm last ([CHECKDATAMULTISIG](scripts.md#checkdatamultisig)). Each signature is priced as one `CHECKDATASIG` or `CHECKDATASIGVERIFY` check of the profile, and the node's timing rows (`test_vm_cost_work datamultisig`) time each profile and form at m of 1 and 16 (ML-DSA-44 also at 17, ML-DSA-65 at 12 and ML-DSA-87 at 9, the most that fit the stack) against that charge.
For `BLS_G1_MSM` and `BLS_PAIRING_CHECK`, k is a count literal in range (1 to 64 terms, 1 to 16 pairs) pushed by the immediately preceding instruction in the same sequence; otherwise the charge is for the most terms or pairs. The operand bytes are not charged beyond their pushes.
A proven selector still applies when the operand sizes require their fallback.

For SHRINCS in `CHECKDATASIG(VERIFY)` and `CHECKDATAMULTISIG(VERIFY)` (algorithms 7, 8, and 9, with empty BIP 363 context), with L and m the size pass's bounds on the signature and message (8,192 for a bound it does not have; for `CHECKDATAMULTISIG`, `L = max_{i=1..m_sigs} bound(sig_i)`), and the algorithm a constant pushed by the immediately preceding instruction:

```text
stateless = algorithm ≠ 8 and L ≥ 5,777
V         = stateless ? 8,000 : 800 + 2 · min(255, L ≥ 532 ? ⌊(L − 532) / 16⌋ : 0)
cost      = V + ⌈5 · m / 1024⌉
```

An algorithm that is not such a constant keeps `CHECKDATASIG`'s Ed25519 fallback price (49,400 plain / 41,000 VERIFY). The stateful price follows the signature's length, which fixes the leaf's depth in the FXMSS tree: a 548-byte signature (the first leaf) is 802 `cu`, the deepest, 4,615 bytes, 1,310. Algorithm 8 caps a script at the stateful price whatever the bound; algorithm 9 and algorithm 7 with a signature that may be 5,777 bytes pay the stateless one. Plain forms are checked inline and VERIFY forms are deferred to the block's signature batch, one item per check verified in parallel; the price covers a batch of one, so both forms cost the same ([SHRINCS profiles](scripts.md#shrincs-profiles)). The four constants are calibrated by the lotusd test `test_vm_cost_work` (group `shrincs`).

Measurement: the `shrincs` group on lotusd at load average 12, each row timed as a ratio to the reference hash timed beside it (114 to 130 ns), each form 64 times, three runs. A price must be at least 1.5 × the row's time ÷ the hash time. The worst case is about 2,800 SHA-256 compressions on the stateless path and 510 + depth on the stateful one.

| Row | Measured | Priced (`cu`) |
| --- | --- | --- |
| Stateless | 2,292 to 3,190; 4,336 to 6,035 projected to the worst digits (5 × 510 chain steps) | 8,000 |
| Stateful, depth 255 | 785 to 937 | 1,310 |
| Stateful, depth 8, 8,192-byte message, 255-byte context | 623 to 636 | 858 |

### Opcode charges

An opcode's charge is its base plus ⌈(operand coefficient × Σ operand byte bounds + result coefficient × Σ result byte bounds) / 1,024⌉. The coefficients are cu per KiB, and a started KiB is charged whole. The limb surcharges of the numeric opcodes are added to their operand bytes first.

| Opcodes | Base | Operand cu/KiB | Result cu/KiB |
| --- | --- | --- | --- |
| Every opcode not listed below | 1 | 1 | 1 |
| `CAT`, `SLICE`, `SPLICE` | 1 | 0 | 1 |
| `POPCOUNT` | 1 | 6 | 0 |
| `RAWLEFTBITSHIFT` | 1 | 11 | 1 |
| `NUM2BIN` | 2 | 25 | 4 |
| `BIN2NUM` | 2 | 17 | 17 |
| `1ADD` `1SUB` `NEGATE` `ABS` `ADD` `SUB` `MIN` `MAX` | 2 | 20 | 20 |
| `NOT` `0NOTEQUAL` `BOOLAND` `BOOLOR` `NUMEQUAL` `NUMEQUALVERIFY` `NUMNOTEQUAL` `LESSTHAN` `GREATERTHAN` `LESSTHANOREQUAL` `GREATERTHANOREQUAL` `WITHIN` | 2 | 25 | 1 |
| `MUL` | 2 | 7 | 7 |
| `DIV`, `MOD` | 2 | 24 | 24 |
| `MULPOW2` | 2 | 25 | 25 |
| `ADDCARRY`, `SUBCARRY` | 2 | 9 | 9 |
| `MUL128_WIDE` | 2 | 8 | 8 |
| `LOG` | 3 | 175 | 1 |
| `SQRT` | 4 | 34 | 1 |
| `MULMOD`, `MODEXP` | 3 | 3 | 1 |
| `MODINV` | 3 | 4 | 1 |
| `SHA256` | 3 | 5 | 0 |
| `KECCAK256`, `SHA3_256` | 3 | 16 | 0 |
| `HASH256` | 4 | 5 | 0 |
| `BLAKE3`, `STATEHASH` | 2 | 11 | 0 |
| `LEAFHASH` | 2 | 14 | 0 |
| `NODEHASH` | 3 | 0 | 0 |
| `SIGHASH` | 4 | 0 | 1 |
| `ENFORCEOUTPUT` | 2, plus 1 per transaction output | 0 | 0 |
| `ROLL` | 1, plus `floor(depth / 32)` | 1 | 1 |

`ROLL` (`0x7e`) removes an item from the middle of the stack and shifts every item above it, so under the approved schedule it adds a linear depth surcharge `floor(depth / 32)` to its base charge: `depth` is the literal index when pushed in range by the immediately preceding instruction, `(remaining - 1)` when dynamic or out of range in a known stack state (0 if no item remains after popping the index), and `MAX_STACK_ITEMS` (`floor(1,000 / 32) = 31 cu`) in `Unknown` state or on underflow. With an in-range literal index, the static pass charges the selected item as both an operand and a result. For a computed index in a known stack, it charges the largest item bound as an operand and no result bytes. It assigns that bound to every remaining stack slot. `PICK` (`0x7d`) only copies one item and pays no depth surcharge. The signature opcodes and the Merkle-root opcodes are priced by the tables above and below, not by these coefficients.

### Merkle-root opcodes

| Selector | Charge |
| --- | --- |
| 0, 1 or 2 | 3 `cu` plus 2 `cu` per proof step |
| 3, or an unproven selector | 3 `cu` plus 4 `cu` per proof step |

The maximum number of steps is the proof byte bound divided by 32 and rounded down, capped at 64 sorted steps (`MERKLEROOT_SORTED`) or 256 indexed steps (`MERKLEROOT_INDEXED`). `MAX_ELEMENT_BYTES` is the proof byte bound when its size is unknown.

`SMT_ROOT` has a fixed charge of **515 `cu`** (`3 + 2 × 256`), independent of the number of supplied siblings.

### Hash-based signature primitives (`WOTS_PK` and `TWEAK_MERKLE`)

`WOTS_PK` (`0xb5`) and `TWEAK_MERKLE` (`0xb6`) are priced directly from their top `N(params)` operand when pushed as a valid constant by the immediately preceding instruction (`LiteralValue(previous)`), and fall back to their worst-case bound when `params` is absent or invalid (e.g., inside an unexecuted conditional arm). Per the proven-selector rule above, a valid preceding constant `params` still applies when `SizeState` is `Unknown`.

| Opcode | Valid constant `params` charge (`cu`) | Absent or invalid `params` fallback (`cu`) |
| --- | --- | --- |
| `WOTS_PK` (`0xb5`) | `4 + 2 · (S_max + c_T + grind)` where `S_max = L·(w−1) − target_sum` for WOTS+C (`mode == 1`, `grind = 1`) or `L·(w−1)` for WOTS-TW / plain WOTS (`grind = 0`), and `c_T = ceil((22 + L·n + 9) / 64)` | `17,380` (`4 + 2 · (34 · 255 + 18)`) |
| `TWEAK_MERKLE` (`0xb6`) | `3 + step_cost · (min(255, floor(proof_bound / n)) + hash_leaf)` where `step_cost = 2` for `n = 16` and `4` for `n = 32` (`proof_bound = MAX_ELEMENT_BYTES` when `SizeState` is `Unknown`) | `3 + 4 · (min(255, floor(proof_bound / 16)) + 1)` (`1,027` in `Unknown` state) |

Worked examples: BIP 363 WOTS+C (`n=16, b=4, L=32, S=240`) costs `504 cu`; BIP 363 WOTS-TW (`n=16, b=4, L=35`) costs `1,074 cu`; 67-chain plain WOTS (`n=32, b=4`) costs `2,082 cu`; `TWEAK_MERKLE` (`n=16`) costs `5 cu` for a 1-step UXMSS proof, `21 cu` for a 9-step XMSS proof, and `31 cu` for a 13-step FORS proof (`hash_leaf = 1`).

### Worked prices

- The standard 1-in/2-out payment, spending and paying the type-1 keyhash address ([addresses](addresses.md): `DUP BLAKE3 PUSH32(keyhash) EQUALVERIFY CHECKSIG`, arguments signature and x-only key, a script charge of 366 `cu`), is 287 bytes and costs $L = 2 \cdot 287 + 366 = 940$ `cu`.
- A block holding only a four-output coinbase costs 476 `cu`, twice that coinbase's 238 bytes.
- A bare-key script (`PUSH32(key) CHECKSIG`, not an address type; script charge 356 `cu`) gives 251 bytes and $L = 858$.
- On a quiet chain at $I = 1$ the relay fee prices a `cu` at 14.8 atoms ([relay policy](#relay-and-wallet-fee-policy)), half of which is burned.

### How the weights were measured

`POPCOUNT` uses portable 64-bit SWAR bit counting and is charged `{1, 6, 0}` (`6 cu` per operand KiB, `0` per result KiB), leaving more than 2× headroom on baseline x86-64 without `-mpopcnt` in the `c2d-highcpu-32` run (build 9439). `KECCAK256` and `SHA3_256` share the Keccak-f[1600] sponge (differing only in the final domain padding byte, `0x01` vs `0x06`) and measured 9.2 to 10.5 reference hashes per KiB (7.5 permutations per KiB), so both have coefficient 16 and base 3.

`BLS_G1_MSM` and `BLS_PAIRING_CHECK` were measured with `lotusd`'s `test_vm_cost_work` (`bls` group, blst 0.3.17's assembly) with every point decoded and checked to be in its subgroup across four shapes at each count (distinct points, one point repeated, a point beside its negation, one scalar repeated; repeated points are the slowest for the bucket method). The bucket method shares work across terms, so one term is the dearest per term and the per-term price is set by the small counts; the fixed charge covers decoding and the final exponentiation. On the clean `c2d-highcpu-32` host (AMD EPYC Milan, SMT off, cost unit 201.1 ns; TeamCity build 9439), `BLS_G1_MSM` stayed within `300 + 1,300 · k` and `BLS_PAIRING_CHECK` was raised to `3,600 + 2,600 · k`, leaving all 415 benchmark rows at or above 1.5× measured time.

`MULMOD`, `MODEXP` and `MODINV` are charged mostly through the modular surcharge, operand bytes added by the size pass ([Scripts](scripts.md#modular-surcharge)), so their per-KiB coefficients are small. They were measured with `test_vm_cost_work modular` at moduli of 16 to 1,024 bytes, all-ones exponents of 17 bits to the full width, Fibonacci pairs for the inverse, and operands up to 1,024 bytes under 16- to 64-byte moduli, against the same scripts with the opcode replaced by drops; the test fails any row whose 1.5 × time exceeds its charge. The rows also cover negative operands under wide moduli, small moduli in wide containers, `m = 1`, moduli whose top limb maximises the division's normalisation and `e = 0` at small sizes. On the `c2d-highcpu-32` host (build 9439), `MODEXP`'s quadratic limb factor was raised from `6 · lm²` to `8 · lm²` so every modular row passes with margin. Examples under the approved schedule: one field multiplication in a loop costs 38 `cu` at BN254, 43 `cu` at secp256k1 and BLS12-381 and 137 `cu` at RSA-2048 (against 43, 46, 49 and 325 with `MUL` then `MOD`), an RSA-2048 verification with e = 65537 costs 2,050 `cu` (5,625 before), and a secp256k1 field inverse costs 1,090 `cu` with `MODINV` or 2,139 with `MODEXP` to the power p − 2.

The weights are the ratios of each primitive's scalar worst permitted operands to the reference hash, including each crypto algorithm, wide math, LOG's fixed 64 rounds, hashing, copying and proof handling, fitted by the rule above. How fast a validator must be is a separate requirement, checked by the design-load benchmark, not by the weights.

## Static charging

A script's charge is computed from decoded syntax before anything runs. The pass traverses syntax, not expanded iterations.

### Success-opcode scripts

Apply the bounded instruction-boundary success scan of [scripts](scripts.md) first.

- An invocation containing an unassigned OP_SUCCESS_N pays a structural charge of its script bytes only.
- The transaction pays for its wire bytes as any other does.
- Its suffix need not form an AST and no ordinary VM instructions run.
- The algebra and size pass below apply only when the scan finds no unassigned success opcode.

### Charges

Every primitive has a positive integer upper-bound charge in `cu` covering its operands and memory behavior, including maximum permitted operand size, signature and curve work, hashing, copies, concatenation and memory use. A charge that grows with operand size is a nondecreasing function of a per-operand size bound. The bound comes from the [static size pass](scripts.md#static-size-pass), and is MAX_ELEMENT_BYTES wherever that pass has no better answer. `cost(node)` is:

```text
ordinary instruction: scheduled upper bound
sequence: sum(cost(child))
conditional: condition/control charge + max(cost(then),cost(else))
loop(bound,body): setup + bound*(iteration_control + cost(body))
```

### Loop bounds

The static bound of a loop is read from the instruction immediately before its `ENUMERATE` in the same sequence.

| Instruction before `ENUMERATE` | Static bound |
| --- | --- |
| `TXINPUTCOUNT` | the transaction's input count I (at most 256) |
| `TXOUTPUTCOUNT` | the transaction's output count O (at most 256) |
| a numeric literal in 0..256 | that literal |
| anything else, including a loop that opens a sequence | 256 |

- Each of these is at least the runtime bound, so the charge stays an upper bound, even when the runtime bound is smaller.
- BREAK and COND_BREAK are charged as instructions; their early termination is ignored when calculating the bound. False predicates do not lower the charge either.
- The bound includes unexecuted arms and the complete loop syntax.
- No path-by-path symbolic execution is needed: the size pass is a single traversal that merges paths.

### Arithmetic of the charge

- Every primitive charge and composed subexpression uses checked unsigned 128-bit arithmetic.
- Overflow of any such intermediate rejects before execution, including inside a zero-bound loop body.
- MAX_INVOCATION_COST is compared only against the complete invocation charge, structural bytes plus cost(script), after applying the loop bound and conditional max. A body charge above that cap, before the loop bound applies, does not independently reject a zero-bound loop.
- Syntax is decoded and charged once per invocation, not once per expanded iteration.
- Nested I×O loops are legal; I identical invocations still charge I²O inner work. There are no optimization discounts.
- Runtime memory, stack and range checks remain necessary even when the static cost fits.

### Soundness

With nonnegative charges, structural induction proves monotonicity in bounds: sums, max, and multiplication by nonnegative bounds are monotone. An ordinary instruction's charged work is bounded by its schedule; a selected conditional arm is bounded by max; a loop executes no more than its captured bound and BREAK only removes work. Induction therefore establishes `actual abstract charge <= static charge`, **conditional on correct primitive upper bounds and control semantics**. It does not prove a nanosecond bound or a hardware-independent memory-latency bound.

## Size pass

The per-operand bounds that size-dependent charges read come from the [static size pass](scripts.md#static-size-pass).

## How the node applies the schedule

Every network (mainnet, testnet and regtest) charges every transaction `L(tx)` under this schedule. Regtest keeps only the few values of its own that [network parameters](network-parameters.md) lists; a result on regtest is not mainnet capacity qualification.

`L(tx)` is consensus in three ways:

1. It decides whether a transaction has a cost at all (the invocation limit).
2. It is what the [fee floor](#consensus-fee-floor) charges.
3. It sums to the block cost that the fee floor reads.

### Rules

- **The script term is static.** A script's charge in `L(tx)` is its structural charge of 1 `cu` per byte plus the size-pass charge of its instructions, computed from the script, the sizes of its arguments and the transaction's own outputs. Nothing is executed and no coin is read to price a transaction, so `L(tx)` is known before any signature is checked. It is the same on every path that computes it: block validation, the mempool, block templates, and a node verifying history backwards from a snapshot.
- **A success-opcode script** is charged its structural bytes only.
- **Every transaction that parses has a cost.** A script that is malformed, or whose static charge exceeds `MAX_INVOCATION_COST`, is charged its bytes and fails when the node comes to run it: the mempool refuses the transaction and a block holding it is invalid.
- **`MAX_INVOCATION_COST` is 1,000,000 `cu`** per invocation, in the node and in the reference model's approved profile (`resources.INVOCATION_CAP`).
- **The coinbase** is charged for its bytes like any transaction (it reveals no script). It is bound by the same limits as every transaction, at most 256 outputs, and carries at most 8,192 bytes of coinbase data. A coinbase is at most 10,000 bytes ([coinbase size](#maximum-coinbase-size)).

### A node that joined from a UTXO snapshot

- Block validation and block-template construction need only the parent state, so such a node validates blocks and builds templates as soon as it has its snapshot.
- The relay fee needs no more: it is priced from the `MonetaryState` of the chain tip and the sizes the last eight headers declare ([relay policy](#relay-and-wallet-fee-policy)), which the node holds as soon as it follows the chain.
- It publishes the same rate and asks the same fee as a node that has the whole history.

## What consensus requires of fees

Consensus requires four things of fees, and nothing else:

1. **Conservation** ([transactions](transactions.md)): a transaction's native outputs do not exceed its native inputs. The difference, zero included, is its fee.
2. **The token burn**: the fee is at least twice the dust limit per token output created. That amount is burned in full.
3. **The fee floor**: beyond its token burn, the fee is at least the transaction's cost at the floor rate of the block that holds it ([fee floor](#consensus-fee-floor)).
4. **Half of the rest is burned**, and the coinbase may claim the other half ([coinbase claim](monetary.md#coinbase-claim)).

There is no separate byte fee. A node's mempool also applies its rolling minimum fee rate, which is 0 until the mempool is full; that is policy, not a block rule.

### Token output burn

- Let `n` be the number of token-bearing outputs (`HAS_TOKEN`, i.e. `flags` `0x01` or `0x03`) that an ordinary transaction creates.
- Require `F >= T_tok`, with `T_tok = 2 × dust × n` and `dust` the [dust limit](monetary.md#dust-limit) of the block that includes the transaction (`TokenOutputBurn`). A block holding a transaction below it is invalid (`bad-txns-fee-floor`).
- That amount is burned, and is never collectable by a coinbase, so a miner cannot create token outputs for free.
- A token output holds no native value, so this is a token-specific native burn, independent of any judgment of what the token is worth.
- It charges every token output created, including transfers, change and `0x03` commitment burns, not only minted ones.

### Fee burn

With `F` the block's total fees, `T_tok` its token burns and `G = F - T_tok` the remaining native fees, the mandatory burn is:

| Symbol | Meaning |
| --- | --- |
| $\text{BurnedFees}_n = G - \lfloor G/2 \rfloor = \lceil G/2 \rceil$ | Mandatory burned share of remaining fees |
| $B = T_{\text{tok}} + \text{BurnedFees}_n$ | Total mandatory fee burn |

- The burn of half the fees holds for every block, including one whose transactions are the miner's own, so a miner's own padding costs it half the floor.
- `T_tok` is burned in full, outside the 50% split.
- Value burned by a burn output is an output, not fee: it is not halved and buys no coin lifetime.

### What a fee buys

The whole fee, divided evenly among the coins a transaction creates, also sets how long they live: one year at least, and longer for a larger fee. [Coin expiry](monetary.md#coin-expiry) gives the formula and prices.

### No block burn floor

No block owes a burn, on every network. Fees are enforced on each transaction, not on the block when it is mined: the [fee floor](#consensus-fee-floor) each transaction owes rises with the fullness of the block that holds it. A floor on the whole block creates template-construction failures and liveness problems: a set of transactions that had each paid the relay fee could together owe more burn than the block's entitlement, so that no coinbase made the block valid. The [fee floor](#consensus-fee-floor) is owed by each transaction instead.

- A miner can always meet the floor by leaving transactions out, a block with none is valid, and the coinbase owes nothing, so a valid template always exists.
- There is therefore no required underclaim, no "insufficient entitlement" failure, and no dependence of block validation on the state `COINBASE_MATURITY` blocks back.
- A block is never invalid because its transactions cost much or paid little.
- Liveness is therefore unconditional in this respect: the coinbase may claim anything from zero up to the subsidy plus the unburned half of the fees, at every tail.

## Consensus fee floor

Consensus on every network: mainnet, testnet and regtest.

### The rule

Every transaction of a block other than the coinbase pays, beyond its token burn, at least its cost at a rate that the block's whole cost fixes:

```text
capacity      K = 2 cu × block size limit                 (the same number as the script budget)
block cost    C = the sum of C_tx over the block's transactions other than the coinbase
fullness      f = C / K
floor rate      = base + (2 · S / K) · f^9                atoms per cu
```

- `S` is the block's subsidy, read from the parent's state.
- `base` is 3.7 atoms per `cu` at launch, scaled by the [subsidy index](monetary.md#the-subsidy-index).
- The second term is negligible until a block is well filled.
- Summed over a block, the floor fees are `base · C + 2 · S · f^10`: a full block's transactions pay two subsidies between them.

### Exact integers

With `base` in atoms per 1,000 `cu`:

```text
base = max(1, indexed(3700, up))                          FeeFloorBaseRate / fee_floor_base_rate
K    = 2 · block_size_limit
M    = base · K^10 + 2000 · S · C^9
D    = 1000 · K^10

a transaction of cost c and fee F, creating n token outputs, is valid in the block only if
    F − T_tok ≥ ceil(c · M / D)            equivalently   (F − T_tok) · D ≥ c · M
```

- The arithmetic is in whole integers of unbounded width; nothing is rounded but the final quotient, which rounds up. There is no fixed-point step and no floating point.
- `block_size_limit` is the size limit of the block being checked, which headers alone fix ([block size limit](blocks.md#block-size-limit)).
- The exponent of `K` in `M` and `D` is 10 (`FEE_FLOOR_EXPONENT`).
- Block validation reads no state other than the parent's and the block's own size limit.

### What is counted

- `C` is the cost of the transactions that pay fees. The header, the coinbase and the block's framing are not counted, so a block with no transactions has `C = 0` and owes nothing, and a miner cannot be priced out of its own coinbase.
- Every other transaction counts and owes the floor, whatever it does: an ordinary spend, a token mint, and a spend of an expired coin (input kind `04`) alike.
- The floor is checked against each transaction's own fee, so a child's fee does not cover its parent's.
- `C` may exceed `K` when a block's scripts are costly, and the same formula applies there.

### Monotone

`M` does not fall when `C` rises, and `D` does not depend on `C`. So what a given transaction owes never falls when a transaction is added to its block and never rises when one is removed. Two consequences are relied on:

- A block that is valid stays valid when its lowest-paying transaction is taken out.
- From any set of transactions, sorted by `(F − T_tok) / c` from the highest, the prefixes that meet the floor are exactly those up to some length, because a longer prefix has both a higher floor and a lower-paying last member.

### One function

- The same function, `FeeFloorFor` in the node and `fee_floor` in the reference model, gives `M` and `D` to block validation, to the block assembler and to relay.
- The assembler takes the longest prefix, in that order, whose last member meets the floor at the prefix's cost (`SelectAtFeeFloor`), and then drops any transaction whose parent was dropped.
- Both of the node's template builders use it, so `getblocktemplate` and the built-in mining pool never offer a block that validation refuses, and a miner that has nothing paying the floor mines an empty block.
- The selection is not repeated after descendants are dropped, so a template can hold slightly fewer transactions than the most the floor allows.

### No way around it

The floor is a block rule: a block that holds a transaction below it is invalid (`bad-txns-fee-below-floor`) whoever made it and however it reached the node. There is no exemption for a miner's own transactions. A transaction's fee is its inputs less its outputs, so fee priority set by `prioritisetransaction` does not count towards it.

### What it costs to fill a block

$S = 12{,}413{,}580$ XPI and `base = 3,700`, the values of mainnet block 1; the standard payment costs 940 `cu`. "Relay fee" is what a node asks of that payment when recent blocks have been this full. Half of the block's fees burn, so the last column is also what a miner pays to fill a block with its own transactions.

Block size limit 32 MB (`K` = 64,000,000 `cu`):

| Fullness | Floor rate (atoms per 1,000 `cu`) | Floor fee of the payment (XPI) | Relay fee of the payment (XPI) | Block's fees at the floor (XPI) | In subsidies | Burned (XPI) |
| --- | --- | --- | --- | --- | --- | --- |
| 1% | 3,701 | 0.003479 | 0.013912 | 2.37 | 0.00000019 | 1.18 |
| 10% | 3,701 | 0.003479 | 0.013913 | 23.68 | 0.0000019 | 11.84 |
| 25% | 5,180 | 0.004870 | 0.019476 | 82.88 | 0.0000067 | 41.44 |
| 50% | 761,365 | 0.715683 | 2.862732 | 24,363.67 | 0.00196 | 12,181.84 |
| 75% | 29,130,881 | 27.383028 | 109.532112 | 1,398,282.28 | 0.1126 | 699,141.14 |
| 90% | 150,293,555 | 141.275942 | 565.103766 | 8,656,908.77 | 0.6974 | 4,328,454.38 |
| 100% | 387,928,086 | 364.652400 | 1,458.609600 | 24,827,397.44 | 2.0000 | 12,413,698.72 |

Block size limit 1 GB (`K` = 2,000,000,000 `cu`):

| Fullness | Floor rate (atoms per 1,000 `cu`) | Floor fee of the payment (XPI) | Relay fee of the payment (XPI) | Block's fees at the floor (XPI) | In subsidies | Burned (XPI) |
| --- | --- | --- | --- | --- | --- | --- |
| 1% | 3,701 | 0.003479 | 0.013912 | 74.00 | 0.0000060 | 37.00 |
| 10% | 3,701 | 0.003479 | 0.013912 | 740.00 | 0.000060 | 370.00 |
| 25% | 3,748 | 0.003523 | 0.014090 | 1,873.68 | 0.00015 | 936.84 |
| 50% | 27,946 | 0.026269 | 0.105075 | 27,945.27 | 0.00225 | 13,972.64 |
| 75% | 935,770 | 0.879624 | 3.518495 | 1,403,654.68 | 0.1131 | 701,827.34 |
| 90% | 4,812,976 | 4.524197 | 18.096787 | 8,663,355.65 | 0.6979 | 4,331,677.82 |
| 100% | 12,417,281 | 11.672244 | 46.688974 | 24,834,560.64 | 2.0006 | 12,417,280.32 |

Block size limit 3.4 GB (`K` = 6,800,000,000 `cu`):

| Fullness | Floor rate (atoms per 1,000 `cu`) | Floor fee of the payment (XPI) | Relay fee of the payment (XPI) | Block's fees at the floor (XPI) | In subsidies | Burned (XPI) |
| --- | --- | --- | --- | --- | --- | --- |
| 1% | 3,701 | 0.003479 | 0.013912 | 251.60 | 0.000020 | 125.80 |
| 10% | 3,701 | 0.003479 | 0.013912 | 2,516.00 | 0.00020 | 1,258.00 |
| 25% | 3,714 | 0.003492 | 0.013964 | 6,313.68 | 0.00051 | 3,156.84 |
| 50% | 10,831 | 0.010182 | 0.040724 | 36,825.27 | 0.00297 | 18,412.64 |
| 75% | 277,839 | 0.261168 | 1.044671 | 1,416,974.68 | 0.1141 | 708,487.34 |
| 90% | 1,418,193 | 1.333102 | 5.332405 | 8,679,339.65 | 0.6992 | 4,339,669.82 |
| 100% | 3,654,754 | 3.435468 | 13.741872 | 24,852,320.64 | 2.0020 | 12,426,160.32 |

### Padding by a miner

- The steep exponent leaves a half-full block cheap.
- To raise the block size limit a miner must move the median of 5,040 blocks, which takes 2,521 blocks above the size it wants the median at, and the limit is 4 times the median.
- Holding blocks half full doubles the limit; at the floor that costs a miner 12,182 XPI a block at 32 MB, 13,973 at 1 GB and 18,413 at 3.4 GB, or 2.5, 2.8 and 3.7 subsidies over the 2,521 blocks.
- Holding them full, which quadruples the limit, costs one subsidy a block.
- A miner that leaves the 32 MB minimum only needs blocks above 8 MB, a quarter full, at 41 XPI a block.

The floor therefore prices sustained full blocks heavily and half-full blocks lightly. What limits growth, at up to a doubling every 2,521 blocks, is the median rule, and a miner needs most of the blocks to use it.

### Maximum coinbase size

A coinbase pays no fee, so the floor cannot price its bytes. Its size is capped instead ([coinbase size](transactions.md#coinbase-size)).

### Vectors

- `tools/lotus-v2-reference/vectors/fee_vectors.json` (schema `lotus/fee-vectors/11`; the node's copy, byte for byte, is `src/test/data/fee_vectors.json`) carries `fee_floor_vectors`: for each state, the block size limits 32 MB, 1 GB and 3.4 GB and a range of block costs, the integers `M`, `D`, the floor rate and what transactions of several costs owe.
- `rate_vectors` and `fee_rule_vectors` pin the relay rates and the relay fee, and `vectors` whole transactions.
- The reference model's `fee_floor`, `indexed_fee_rate`, `relay_floor_rate` and `relay_fee` and the node's `FeeFloorFor`, `IndexedRelayRates` and `IndexedRelayFee` are checked against each other row for row, and randomized blocks are run through both implementations of the block rule.

## What bounds a block's cost

Structural framing bounds are enforced before allocation, so parsers never allocate unbounded buffers. A transaction's size is priced by its cost, which grows in proportion to its bytes and scripts. What bounds a block is its [size limit](blocks.md#block-size-limit) and the structural limits, not a price.

- $C_{\text{block}} = \sum_{\text{tx} \in \text{block}} C_{\text{tx}}$ over the block's transactions other than the coinbase, accumulated in checked `u128` arithmetic (`src/lotus_v2/monetary.cpp`). A block of the coinbase alone has no fee floor. No block-envelope work is charged.
- No average of block cost is kept. The 92-byte `MonetaryState` record ([state](state.md)) has no `ema_block_cost` field, and no block is invalid for an average. The fee floor reads the block's own cost and relay reads the declared sizes of the last eight blocks. A client that wants a record of load computes it from block sizes.
- Each script is limited to `MAX_INVOCATION_COST` per invocation, and to the VM's element, stack and byte limits ([scripts](scripts.md)).

### The script budget

The scripts of one block may be charged, in total, at most 2 `cu` for each byte of the block's size limit: 64,000,000 `cu` at 32,000,000 bytes. The total is the sum, over the block's transactions, of the script term of $L(\text{tx})$. A block over it is invalid (`bad-blk-script-cost`).

- The budget is tied to the block size limit in the same way as the signature-check limit (one check per 141 bytes), and like that limit it does not depend on the block's own size.
- Because a script's charge is read from the transaction before anything runs, a block over the budget is rejected without a coin being read or a script executed. The block assembler counts the same total when it builds a block.
- The ratio is the byte charge: a block's scripts may be charged at most what a full block is charged for its bytes.
- A standard payment uses 366 `cu` in 287 bytes, 1.28 `cu` per byte, so honest payment blocks fit well inside the 2 `cu` per byte budget; a signature-flood block at the 1-per-141-byte signature-check limit would need 320 / 141 = 2.27 `cu` per byte and is capped earlier by this script budget.
- Without the budget, a 32 MB block could hold some 300,000 small inputs each charged the per-script cap of 1,000,000 `cu`, about an hour of validation on one core at the measured 12 to 264 ms per million `cu`. With it, a block's scripts take at most about 17 seconds of one core.
- At 100,000 standard payments a second, a two-minute block is 3.4 GB, its scripts cost 4.4 billion `cu` and the budget is 6.9 billion. The budget grows with the block size limit, so the share an honest block uses, 64%, is the same at every size.

## Relay and wallet fee policy

This section is policy, not consensus. It is what the node asks before it accepts a transaction into its mempool or relays it, what it publishes for wallets, and what its own wallet pays. Relay asks four times the [fee floor](#consensus-fee-floor) at recent fullness (`RELAY_FLOOR_MULTIPLE = 4`), so that a transaction a node accepted still clears the floor of the block that takes it when blocks are fuller than they were. A transaction that pays less than the relay fee, down to the floor of its block, is valid in a block, and a miner may include it.

### Recent fullness

A node measures how full blocks have been from headers alone:

```text
R = 2 × floor( (sum of the sizes the last 8 headers declare, ending at the tip) / 8 )
```

- `R` is in cost units, the 2 `cu` that every byte is charged.
- Blocks before genesis count as size 0.
- It is no new state: a node that joined from a snapshot has it as soon as it has eight headers.

### The rates

Two integers per chain tip, in atoms per 1,000 `cu`, from the floor evaluated for the next block at block cost `R` (`M` and `D` as defined in the [fee floor](#exact-integers), with the tip as parent and the next block's size limit):

```text
rate       = max(1, floor(4000 · M / D))        the relay rate
floor_rate = ceil(1000 · M / D)                 the floor rate
```

On a quiet chain `R` is near 0, `floor_rate` is the base rate and `rate` is four times it: 3,700 and 14,800 at launch conditions, that is 14.8 atoms per `cu`, of which the burned half comes to 7.4. The rate is four times an indexed base rate that is rounded up, so it moves in steps of 4. There is no byte fee and no average of fees or block cost.

### The fee

A transaction owes its token burn, plus its cost at the relay rate, less a discount when it removes coins from the set, and never less than its cost at the floor rate, in exact integers:

```text
T_tok     = 2 × dust × n                                   n = token outputs created
cost_fee  = ceil(C_tx · rate / 1000)
floor_fee = ceil(C_tx · floor_rate / 1000)
discount  = dust × max(0, coins_spent − coins_created)
fee       = T_tok + max(floor_fee, cost_fee − discount)
```

- $C_{\text{tx}} = L(\text{tx})$ is the transaction's cost, and `dust` is the [indexed dust limit](monetary.md#dust-limit).
- `coins_spent` counts the inputs that spend a coin (kinds `01` and `04`; a coinbase input and a mint input spend none) and `coins_created` the outputs that are not burns.
- A payment that spends one coin and creates two gets no discount. A consolidation gets the dust limit back for every coin it removes, but never pays less than the floor, which is a quarter of its cost fee on a quiet chain.
- `T_tok` is not discounted.
- A node refuses a transaction that pays one atom less.
- One rule is applied on every submission path: peers, `sendrawtransaction`, `testmempoolaccept`, the batch RPCs, the node's wallet and Chronik broadcast.
- The fee is checked for each transaction on its own fee: a child's fee does not pay for its parent, in the mempool or in a block.

At launch conditions the standard payment owes 13,912 atoms. A 100-input keyhash consolidation into one output costs 72,922 `cu`, a cost fee of 1,079,246 atoms; after its discount of 990,000 atoms (89,246 atoms), it still owes the floor, 269,812 atoms.

### The ten-tip window

- Each tip has one pair of rates. Over the last 10 blocks ending at the tip, a node publishes the highest of each and accepts the lowest.
- A fee computed from published rates therefore stays acceptable while the block it was computed on is among the last 10, on the same branch or one that forked from it inside the window: a wallet does not have to race the next block.
- The dust limit used in the discount is selected the other way, because a larger one lowers the fee: the node publishes the tip's and accepts the highest of the window.
- A node that holds fewer than 10 states (one that joined from a snapshot) uses the ones it holds.

### Ranking and selection

- Transactions are ranked and filtered in the mempool by $\text{fee} / C_{\text{tx}}$.
- The block assembler takes transactions by fee per unit of cost and stops where the next would not meet the floor of the block so far, so every template it builds is valid ([one function](#one-function)).

### Publication

A node publishes the rates with the height of the tip they were computed on:

| Interface | Fields |
| --- | --- |
| RPC `getfeerateinfo` | `indexed_feerate_per_kcu` (the relay rate to pay, the highest of the window), `floor_feerate_per_kcu` (the floor rate to use with it), `indexed_feerate_height`, `recent_block_cost` (`R`) and `block_cost_capacity` (`K` of the fee floor), with `dust_limit` and the rent (`rent_atoms_per_block_q32`, `rent_min_blocks`, `rent_max_blocks`) of the next block. `indexed_feerate_accepted_per_kcu`, `floor_feerate_accepted_per_kcu` and `indexed_dust_limit_accepted` report what the node itself accepts, for diagnosis |
| RPC `getblockmonetarystate` | `next_fee_floor_base_per_kcu`, the base rate of the block after the one named, and `next_subsidy`: with the capacity, everything a caller needs to compute a block's floor itself |
| Chronik `GET /status` | `fee_rate { atoms_per_kcu, height, floor_atoms_per_kcu }`, absent when the node cannot price, with the dust limit, the rent and the coin lifespan beside it |

- The fee RPCs report no other schedule: `estimatefee`, `estimatesmartfee` and `getmempoolinfo` report the mempool's own minimum.
- A wallet reads the two rates and the dust limit, computes the fee and pays exactly that.
- A node that asks more refuses with `indexed-fee-too-low` and the debug text `required=<atoms> paid=<atoms> rate=<atoms per 1,000 cu>`.

### The cap on a broadcast

A node that submits a transaction on a caller's behalf (Chronik `/broadcast-tx` and `/broadcast-txs`, RPC `sendrawtransaction` and `submitrawtxbatch` when the caller names no maximum, and the node wallet's own funding) accepts a fee up to 100 times the fee the node requires for that transaction and refuses a larger one as `max-fee-exceeded`. A caller that names its own maximum is held to it.

### Residuals

- The accepted rates are the lowest of ten tips and `R` averages eight blocks, so relay follows a sudden rise in fullness slowly: one half-full block among quiet ones barely moves it.
- A transaction admitted at a quiet rate can therefore be below the floor of a fuller block. The block assembler leaves it out until blocks are emptier, and it stays in the mempool.
- A step in mining efficiency lowers $I$ and so every indexed amount, by up to the square root of the step, and the moving reference brings them back over about two years.

## Design goals

- **Ordinary use stays cheap, stated in `cu`.** A transaction pays for its cost and nothing else. On a quiet chain the relay rate is $14{,}800\sqrt{I}$ atoms per 1,000 `cu`, so the standard 1-in/2-out keyhash payment (940 `cu`, 287 bytes) pays $13{,}912\sqrt{I}$ atoms: 13,912 atoms (0.013912 XPI) in mainnet block 1, where $I = 1$, and 6,118 atoms at steady work once the bootstrap is spent (`fee_vectors.json`, before any discount for coins spent). A bare-key payment (858 `cu`, 251 bytes) pays $12{,}699\sqrt{I}$. The fee rises with how full blocks are, and slowly at first: at 32 MB a block a quarter full, some 17,000 standard payments, asks 40% more than an empty one.
- **Block space has a price that rises with use.** The fee floor's rate grows with the ninth power of the block's fullness: negligible below a quarter, 200 times the base at a half at 32 MB, and two whole subsidies in fees for a full block.
- **No block owes a burn and a valid block always exists.** The floor is owed by each transaction. A coinbase-only block owes nothing, and from any set of transactions a miner can take the best-paying ones up to the point where the next no longer covers the floor; that selection is one function, the same one validation uses. Liveness does not depend on the tail.
- **Indexing follows the cost of mining.** Every input of the relay rate is in the headers and the committed state, so every node prices from the same data. Indexing by the subsidy per unit of work moves fees about halfway with the real cost of mining, with no new constant. The price does not rise with the size of the block a transaction lands in.

## Constants

| Constant | Value |
| --- | --- |
| Reference hash | 1 `cu` |
| Wire byte | 2 `cu` |
| `MAX_INVOCATION_COST` | 1,000,000 `cu` |
| `FEE_FLOOR_BASE_PER_KCU` | 3,700 atoms per 1,000 `cu` at the launch index |
| `FEE_FLOOR_EXPONENT` | 10 |
| `RELAY_FLOOR_MULTIPLE` | 4 (policy) |
| Token-output burn | twice the dust limit per token output |
| Script cost per byte of the block size limit | 2 `cu` |
| Signature checks per byte of the block size limit | 1 per 141 bytes |
| Relay fee window | 10 tips (policy) |
| Recent fullness | last 8 headers (policy) |
| Broadcast fee cap | 100 times the required fee (policy) |

## References

1. **[Chancellor 2026]** Shammah Chancellor, *"Adaptive PoW Monetary Policy Without Oracles: A Constructive Mechanism for Pseudo-Stability via Work-Coupled Tail Emission and Burn"*, Lotus Network Technical Paper, 2026.
2. **[Buterin et al. 2019]** Vitalik Buterin, Eric Conner, Rick Dudley, Matthew Slipper, Ian Norden, and Abdelhamid Bakhta, *"EIP-1559: Fee market change for ETH 1.0 chain"*, Ethereum Improvement Proposals, April 2019.
3. **[Roughgarden 2020]** Tim Roughgarden, *"Transaction Fee Mechanism Design for the Ethereum Blockchain: An Economic Analysis of EIP-1559"*, `arXiv:2012.00854`, December 2020.
