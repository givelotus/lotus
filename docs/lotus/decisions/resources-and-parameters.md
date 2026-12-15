# Costs, fees and limits

This page specifies what a transaction costs, what fee consensus requires of it, what a node asks before it relays it, and the limits that bound a script, a transaction and a block. Costs are in one integer unit, the Cost Unit (`cu`). Every rule here is enforced by the node on mainnet, testnet and regtest, except where a section says it is relay policy.

Monetary index convention: issuance step `n >= 0` means block height `n + 1`; genesis commits the initial state without advancing any recurrence (see [commitments and state](commitments-and-state.md)).

## Summary

| Rule | Consensus or policy |
| --- | --- |
| A transaction's cost is $C_{\text{tx}} = L(\text{tx})$: 2 `cu` per wire byte plus the static charge of every script it reveals | consensus |
| Each transaction other than the coinbase pays at least the [fee floor](#consensus-fee-floor) of its block, which rises with the block's fullness | consensus (owner decision 2026-12-11) |
| Half of a block's fees after token burns is burned; token burns are burned in full | consensus |
| The block owes no burn of its own | consensus |
| A block's scripts are charged at most 2 `cu` per byte of its size limit | consensus |
| The coinbase is at most 10,000 bytes | consensus |
| A node asks four times the floor at recent fullness before it relays | relay policy |
| The floor's base rate, the dust limit and the coin rent follow the [subsidy index](#the-subsidy-index) | consensus |

The cost schedule and the structural limits are consensus, even where their motivation is protection of a node. No vote or hardware benchmark changes them.

## Static cost algebra

### Success-opcode scripts

Apply the bounded instruction-boundary success scan of [VM semantics](vm-semantics.md) first.

- An invocation containing an unassigned OP_SUCCESS_N pays a structural charge covering its complete script bytes and scan.
- The transaction pays for its wire bytes as any other does.
- Its suffix need not form an AST and no ordinary VM instructions run.
- The algebra and size pass below apply only when the scan finds no unassigned success opcode.

### Charges

Every primitive has a positive integer upper-bound charge in **Cost Units (`cu`)** covering its operands and memory behavior (1 `cu` is one reference hash and each wire byte is charged **2 `cu`**; see the [cost schedule](#cost-schedule)). A charge that grows with operand size is a nondecreasing function of a per-operand size bound. The bound comes from the [size pass](#size-bounded-charging), and is MAX_ELEMENT_BYTES wherever that pass has no better answer. `cost(node)` is:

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

- Each of these is at least the runtime bound, so the charge stays an upper bound.
- BREAK and COND_BREAK are charged as instructions; their early termination is ignored when calculating the bound.
- The bound includes unexecuted arms and the complete loop syntax.
- No path-by-path symbolic execution is needed: the size pass is a single traversal that merges paths.

### Arithmetic of the charge

- Every primitive charge and composed subexpression uses checked unsigned 128-bit arithmetic.
- Overflow of any such intermediate rejects before execution, including inside a zero-bound loop body.
- MAX_INVOCATION_COST is compared only against the complete invocation charge, structural bytes plus cost(script), after applying the loop bound and conditional max. A provisional body charge above that cap does not independently reject a zero-bound loop.
- Syntax is decoded and charged once per invocation, not once per expanded iteration.
- Nested I×O loops are legal; I identical invocations still charge I²O inner work. There are no optimization discounts.
- Runtime memory, stack and range checks remain necessary even when the static cost fits.

### Soundness

With nonnegative charges, structural induction proves monotonicity in bounds: sums, max, and multiplication by nonnegative bounds are monotone. An ordinary instruction's charged work is bounded by its schedule; a selected conditional arm is bounded by max; a loop executes no more than its captured bound and BREAK only removes work. Induction therefore establishes `actual abstract charge <= static charge`, **conditional on correct primitive upper bounds and control semantics**. It does not prove a nanosecond bound or a hardware-independent memory-latency bound.

## Opcode assignments after launch

A later node release may assign an unassigned success byte. Two cost views keep such an assignment from changing monetary state.

| View | Meaning |
| --- | --- |
| `C_account` | The monetary accounting cost. It always uses the launch opcode allocation, success scan and cost schedule, even after a success byte is assigned. An invocation that encounters a launch success byte keeps its launch structural charge for its complete script and outer work. This view defines `L`, `C_tx` and `C_block`, and the fee floor is charged on it. |
| `C_enforce` | The current validation charge. It equals `C_account` until an assignment activates. After that it statically charges the actual execution under the activated rules, at least the launch accounting charge for that invocation, with all outer charges summed the same way. Invocation limits are enforced on `C_enforce >= C_account`. |

- No burn is required of a block for either cost, so nodes before and after an assignment accept the same coinbase claim and state root.
- New checks may reject more blocks; they must not change state transitions for blocks they accept.
- Each later activation preserves all previous restrictions and does not lower the prior enforcement charge for an accepted invocation; comparison only to the launch baseline is insufficient across several upgrades.
- The accounting scan is distinct from the activated execution scan: newly assigned instructions may execute, but remain success bytes in the accounting view.
- Prefix/suffix execution costs, proof/wire work, the fixed size-pass algorithm and block-overhead costs must be covered.
- An assignment cannot reinterpret transaction bytes, monetary recurrence inputs or output/state effects. Increased enforcement cost is a restriction, never a new monetary-state value.
- Upgrade vectors compare whole-block acceptance and exact post-state roots, not only script success.

## Size-bounded charging

MAX_ELEMENT_BYTES is 8192, so that a post-quantum signature or key (for example SLH-DSA at about 7.9 KB) fits in one stack item. A large limit must not raise the price of scripts that only handle small items. Size-dependent charges therefore use a bound computed per operand, before execution, by one traversal of the decoded script.

The pass **never rejects a script and adds no validity rule**. It only chooses charges. Where it cannot follow the stack it falls back to the maximum.

### State of the pass

- The state is either `Known(main, alt)`, two lists holding one byte-size bound per stack item, or `Unknown`.
- In `Unknown` every operand is charged at MAX_ELEMENT_BYTES, plus the worst-case quadratic limb surcharge `(max_limbs^2 - 1) * 16` with `max_limbs = ceil(min(MAX_ELEMENT_BYTES, 1024) / 16)` on `MUL`, `DIV`, `MOD`, `MUL128_WIDE`, `LOG` and `SQRT` when `max_limbs > 1`.
- The initial state is `Known`: the witness arguments at their actual lengths in wire order, then N-sized (16) for the mint delta in a mint invocation; `alt` is empty.
- An instruction that needs more items than a `Known` state holds moves the pass to `Unknown` (it would error if executed, but it may sit in an arm that never runs).

### Transfer rules

| Instruction | Bound of each result |
| --- | --- |
| PUSH_n, PUSHDATA | exact data length |
| constants, comparisons, NOT, 0NOTEQUAL, BOOLAND, BOOLOR, WITHIN, LOG, OUTPUTCONTINUESBRANCH and every other Boolean result, DEPTH, SIZE, counts, indices, values | 16 |
| BIN2NUM, 1ADD, 1SUB, NEGATE, ABS, SQRT, MULPOW2 | `clamp(bound(a), 16, 1024)` (with quadratic limb surcharge `(limbs^2 - 1) * 16` operand bytes on `LOG` and `SQRT` when `limbs = ceil(min(bound(a), 1024) / 16) > 1`) |
| ADD, SUB, DIV, MOD, MIN, MAX | `max(clamp(bound(a), 16, 1024), clamp(bound(b), 16, 1024))` (with quadratic limb surcharge `(limbs_a * limbs_b - 1) * 16` operand bytes on `DIV` and `MOD` when `limbs_a * limbs_b > 1`) |
| MUL | `min(2048, clamp(bound(a), 16, 1024) + clamp(bound(b), 16, 1024))`: a product is as wide as it needs to be, up to the sum of its operands' widths, so two 16-byte operands give a bound of 32, and every later instruction is charged by that bound (with quadratic limb surcharge `(limbs_a * limbs_b - 1) * 16` operand bytes when `limbs_a * limbs_b > 1`) |
| ADDCARRY, SUBCARRY | low limb `clamp(max(bound(a), bound(b)), 16, 1024)`, carry/borrow `16` |
| MUL128_WIDE | both limbs `clamp(max(bound(a), bound(b)), 16, 1024)` (with quadratic limb surcharge `(limbs_a * limbs_b - 1) * 16` operand bytes when `limbs_a * limbs_b > 1`) |
| RAWLEFTBITSHIFT | the shifted operand's bound |
| hashes, LEAFHASH, NODEHASH, MERKLEROOT_SORTED, MERKLEROOT_INDEXED, TXID, OUTPOINTTXID, CHAINID, SIGHASH, BRANCHROOT, token IDs, branch roots | 32 |
| CAT | sum of both operand bounds, capped at MAX_ELEMENT_BYTES |
| SPLIT | each piece takes the source's bound |
| NUM2BIN | the width, if it is a constant in 0..MAX_ELEMENT_BYTES pushed by the immediately preceding instruction; otherwise MAX_ELEMENT_BYTES |
| INVERT, AND, OR, XOR | the larger operand bound |
| LESSSWAP | both results take the larger of the two operand bounds |
| DUP, OVER, SWAP, ROT, TUCK, NIP, DROP, alt-stack moves and the other fixed stack shuffles | bounds move with their items |
| PICK, ROLL | with an in-range index pushed as a constant by the immediately preceding instruction, the exact slot. Otherwise PICK yields the maximum bound on `main`, and ROLL sets every `main` slot to that maximum |
| ACTIVEBYTECODE | length of the running script |
| CHECKLOCKTIMEVERIFY, CHECKSEQUENCEVERIFY | no result: both pop `N(kind)` and `N(bound)` and push nothing, so the state stays `Known` |
| STATEVERIFY | no result: it pops its expected root, charged like any operand at the bound of the slot it is popped from (32 bytes when the root comes from STATEHASH or a 32-byte push), and pushes nothing, so the state stays `Known` and every later instruction keeps its bounds (owner decision 2026-12-14) |
| OUTPUTPATH, OUTPUTRECORD (reads of the transaction's own outputs) | with a constant index, that field's actual length in this transaction; otherwise the maximum of that field over all outputs |
| UTXOPATH, UTXOOUTPUT (reads of a spent coin) | MAX_ELEMENT_BYTES, whatever the coin holds: the charge is fixed before the coin is looked up ([transaction cost](#transaction-cost-ltexttx)) |
| NOP | no change |

Every assigned instruction has a rule in this table or in the control rules below. An instruction the pass did not follow would charge itself and everything after it at MAX_ELEMENT_BYTES, which is sound but prices ordinary scripts as if every item were the largest one. `EMITLOG` never runs on-chain and needs no rule.

### Conditionals

- Pop the condition and analyze both arms from the same state.
- If both results are `Known` with equal `main` and `alt` heights, the result is the slot-by-slot maximum; otherwise `Unknown`.
- A missing ELSE is an empty arm.

### Loops

1. Let `S0` be the state at loop entry, plus the 16-byte index the loop pushes for each iteration. Analyze the body once to get `S1`.
2. Every `BREAK` or `COND_BREAK` reached in the body pops its depth operand, and a `COND_BREAK` then pops its condition; each is charged, like any operand, at the bound of the stack slot it is popped from.
3. For each enclosing loop that the instruction may exit (only the inner loop if the depth is a constant 1 pushed by the immediately preceding instruction, otherwise every active enclosing loop): if the state at `BREAK` after popping is `Unknown` or differs in `main` or `alt` height from that loop's entry state before its index, the state after that loop is `Unknown`; otherwise merge that `BREAK` state slot-by-slot into `S1` and into the exited loop's post-loop state.
4. A `COND_BREAK` with a false condition falls through, so the analysis of its sequence also continues from the state with both operands popped.
5. If `S1` is `Known` with the same heights as `S0` before its index, set to MAX_ELEMENT_BYTES every slot whose bound grew, and analyze the body a second time from that widened state.
6. If any slot still grows, or the heights differ, or either result is `Unknown`, the body is charged in `Unknown` and the state after the loop is `Unknown`.
7. Otherwise the body's charges are those of the second analysis and the state after the loop is the slot-by-slot maximum of `S0`, the second result and any `BREAK` states that exit that loop.

Each body is analyzed at most twice, so with nesting depth two the pass visits any instruction at most four times.

### Soundness of the pass

- For every execution and every instruction reached, each operand's actual size is at most the bound the pass assigned at that instruction.
- With charges nondecreasing in the bound, `actual abstract charge <= static charge` continues to hold.
- `Unknown` reproduces the maximum-operand rule, so the pass can only lower a charge where it has a proof.
- Runtime element, count and total-byte checks are unchanged and still required; the pass is not a memory proof.
- Vectors cover unequal conditional arms, computed PICK/ROLL indices, accumulating and non-accumulating loops, BREAK and COND_BREAK at equal and unequal heights, COND_BREAK falling through, and underflow inside an unexecuted arm.

## Transaction cost $L(\text{tx})$

Every charge is in a single integer unit, the **Cost Unit (`cu`)**: 1 `cu` is one tagged BLAKE3 hash of a two-compression message ([cost schedule](#cost-schedule)). A transaction's linear cost $L(\text{tx})$ (`u64`, a checked sum) has two terms. Both are read from the transaction itself, with no reference to the coins it spends:

```text
L(tx) = 2 · bytes(tx) + sum of the static charge of every script the transaction reveals
```

| Term | Rule |
| --- | --- |
| Bytes | `bytes(tx)` is the length of the transaction as it travels on the wire ([serialization formats](../serialization.md)). Each byte is charged 2 `cu`. A coinbase is charged for its bytes like any other transaction. |
| Scripts | 1 `cu` per byte of the script plus the bounded charge of its instructions, at the prices in the [cost schedule](#cost-schedule). It is computed for each witness of each spend input and each mint input, from the witness script and its arguments alone, before the spent coin is looked up. |

A transaction's cost is $C_{\text{tx}} = L(\text{tx})$. There is no surcharge that grows with a transaction's size (owner decision 2026-12-11).

### What is not charged

- There is no charge for finding a spent coin, for the coin's bytes, for adding or removing entries in the UTXO set, for hashing the transaction or its parts, or for asset accounting. The two terms stand for all of that work.
- Anyone who holds a transaction's bytes can therefore compute its cost, and a node knows the cost, and the fee it will ask, before it reads a single coin.
- What the transaction actually pays is its inputs less its outputs, so comparing the two still needs the coins.

### Script membership is checked afterwards

Whether the revealed script and sibling hashes match the root the coin commits to is checked when the coin is looked up and the script is executed. A transaction that reveals a script its coin does not commit to has a price and is then rejected at that check; it is never relayed or mined.

### Charges that do not depend on the coin

1. `UTXOPATH` (`0xdb`) and `UTXOOUTPUT` (`0xdc`) push a field of the spent coin. They are charged at the maximum element size (`MAX_ELEMENT_BYTES`, 8,192 bytes), by the static pass and by the metered execution alike, instead of at the field's actual length. `OUTPUTPATH` (`0xe6`) and `OUTPUTRECORD` (`0xe7`), which read the transaction's own outputs, are still charged at actual length.
2. A spend witness whose script is empty, the form that spends a legacy pay-to-key-hash coin through the version-7 bridge ([P01](encoding-and-signatures.md)), is charged one signature check: 210 `cu`.
3. A witness script the VM cannot charge, because it is malformed, over a framing limit, or over the per-invocation cap, is charged 1 `cu` per byte of the script and nothing more. This is what the redeem script of a legacy pay-to-script-hash coin generally is. A native coin spent with such a script is rejected at execution.

A transaction in the inherited (legacy) format, that is, any version other than 7, runs no VM script; every input is charged one signature check, 210 `cu`. A coinbase has no script charge.

### Bounded coin memory

- Input resolution never loads parent transactions into memory, and outputs carry no inline scripts or state blobs.
- [Consensus](../consensus.md) bounds every serialized `Output` and every native UTXO `Coin` record (45B native / 77B token for single-branch outputs), including the 17-byte version and lifespan suffix every Coin carries ([commitments and state](commitments-and-state.md)). `Bytes(Coin)` as a leaf hashes it adds a 3-byte `CS` length.
- The largest native `Coin` is 298 bytes. Spending a transaction's maximum 256 inputs therefore needs at most 76,288 bytes (256 × 298, about 75 KiB) of native `Coin` memory, eliminating Bitcoin's PrevTx and oversized-UTXO out-of-memory vectors by construction.
- Each path is a subset of `0..3`, which a node can hold in RAM as a 4-bit mask, making `UTXOREQUIRESBRANCH`, `OUTPUTREQUIRESBRANCH`, `OUTPUTEXCLUSIVEBRANCH` and `OUTPUTCONTINUESBRANCH` $O(1)$ bitmask operations.
- Asset accumulation is not charged separately, so its algorithm has a bounded worst case: a deterministic sort of at most I+O asset records, or another explicitly bounded procedure. Expected O(1) hash-table lookup is not a worst-case consensus argument.
- Storage I/O and peer submission limits are operational obligations; consensus does not require the entire UTXO set in RAM.

### Examples

| Transaction | Bytes | Cost (`cu`) |
| --- | --- | --- |
| Standard 1-in/2-out keyhash payment | 287 | 830 |
| 2-in/2-out keyhash payment | | 1,448 |
| 100-input keyhash consolidation | | 61,922 |
| Bare-key 1-in/2-out payment | 251 | 748 |
| Bare-key 2-in/2-out payment | | 1,284 |
| Bare-key 100-input consolidation | | 53,722 |
| Block holding only a four-output coinbase | 238 | 476 |

Each further keyhash input adds 618 `cu`.

## Cost schedule

**The unit.** One `cu` is one reference hash, $H_{\text{ref}}$: one tagged BLAKE3 hash (`BLAKE3(tag || 00 || x)`) of a message that takes two compressions. That is the shape of every `UtxoRoot` node hash (the 99-byte node preimage of [commitments and state](commitments-and-state.md)). The unit names an operation, not a machine. Every measured weight is

```text
weight(op) = ceil(1.5 * max over measured machines of t(op) / t(H_ref))
```

- A machine that is uniformly faster or slower changes no weight.
- Measuring another machine can only raise the weight of an operation whose ratio to $H_{\text{ref}}$ is worse on it.
- The margin 1.5 covers the ratio variance between machines and measurement noise.
- A wire byte is not measured: it is charged at a fixed design ratio of 2 `cu`.
- How many atoms a `cu` costs comes from the fee rules below, not from this schedule.

| Item | Charge (`cu`) |
| --- | --- |
| Wire byte | **2** per serialized byte, everywhere bytes are charged: every transaction byte, including the coinbase. Header, transaction-count and frame-prefix bytes are not charged |
| BIP340 Schnorr and ECDSA secp256k1 verification (`CHECKSIG`, `CHECKDATASIG` profiles 0 and 3; `CHECKDATASIGVERIFY` profile 3) | **210**, which also covers `CHECKSIG`'s fixed signing preimage |
| BIP340 verification in a batch (`CHECKSIGVERIFY`, `CHECKDATASIGVERIFY` profile 0) | **150**, measured in block-scale batches (owner decision of 2026-12-15) |
| `CHECKMULTISIG`, m signatures against m of n keys | **210 for each of the m signatures**, `210 · m`; nothing for the n keys beyond their pushes. 13,440 (64 signatures) when m and n are not constants |
| `CHECKMULTISIGVERIFY` | **150 for each of the m signatures**, `150 · m`; 9,600 when m and n are not constants |
| ECDSA P-256 verification (`CHECKDATASIG` and `CHECKDATASIGVERIFY` profile 1) | **620** |
| Ed25519 verification (`CHECKDATASIG` profile 2) | **49,400**, the strict verifier as built |
| Ed25519 verification in a batch (`CHECKDATASIGVERIFY` profile 2) | **32,000** |
| Script byte | **1** per byte of each revealed script (the structural charge) |
| VM opcodes | The per-operand-byte table in [the resource calibration](../research/plans/lotus-v2-resource-calibration.md#vm-opcodes); unmeasured opcodes keep its conservative defaults |
| Block envelope (header, transaction count, frame prefixes, transaction tree, state root, header hashes) | **0**: not charged (owner decision 2026-12-05) |

For an opcode with per-KiB coefficients, sum the weighted operand and result
byte bounds, take one ceiling after division by 1,024, then add the base charge.
For `CHECKDATASIG` and `CHECKDATASIGVERIFY`, a selector literal from 0 through 3
pushed by the immediately preceding instruction in the same sequence selects the
corresponding cost in the table. Charge the form's dearest profile, 49,400 cu
or 32,000 cu, when the selector cannot be established this way.

For `CHECKMULTISIG`, the counts m and n are constants when the two instructions
immediately before it in the same sequence push them, first m and then n, each
by a constant opcode or a 16-byte push, with `1 ≤ m ≤ n ≤ 64`. The charge is
then `210 · m` cu. Charge `210 · 64 = 13,440` cu when the counts cannot be
established this way. The script `<key_1> ... <key_n> <m> <n> CHECKMULTISIG`
with counts up to 16 is charged `(33n + 3) + 2(n + 2) + 210m` cu: 532 for
2-of-3, 812 for 3-of-5 and 2,842 for 11-of-15. The rule, and a comparison with
one leaf per signer set, are in [P03](vm-semantics.md#checkmultisig).
A proven selector still applies when the operand sizes require their fallback.

### Merkle-root opcodes

| Selector | Charge |
| --- | --- |
| 0, 1 or 2 | 3 `cu` plus 2 `cu` per proof step |
| 3, or an unproven selector | 3 `cu` plus 4 `cu` per proof step |

The maximum number of steps is the proof byte bound divided by 32 and rounded down, capped at 64 sorted steps (`MERKLEROOT_SORTED`) or 256 indexed steps (`MERKLEROOT_INDEXED`). `MAX_ELEMENT_BYTES` is the proof byte bound when its size is unknown.

### Worked prices

- The standard 1-in/2-out payment, spending and paying the type-1 keyhash address ([addresses](../addresses.md): `DUP BLAKE3 PUSH32(keyhash) EQUALVERIFY CHECKSIG`, arguments signature and x-only key, a script charge of 256 `cu`), is 287 bytes and costs $L = 2 \cdot 287 + 256 = 830$ `cu`.
- A block holding only a four-output coinbase costs 476 `cu`, twice that coinbase's 238 bytes.
- A bare-key script (`PUSH32(key) CHECKSIG`, not an address type; script charge 246 `cu`) gives 251 bytes and $L = 748$.
- On a quiet chain at $I = 1$ the relay fee prices a `cu` at 14.8 atoms ([relay policy](#relay-and-wallet-fee-policy)), half of which is burned.

### How the weights were measured

The weights are the ratios of each primitive's scalar worst permitted operands to the reference hash, including each crypto algorithm, wide math, LOG's fixed 64 rounds, hashing, copying and proof handling, fitted by the rule above. How fast a validator must be is a separate requirement, checked by the design-load benchmark, not by the weights. The measurements are in [Lotus resource calibration](../research/plans/lotus-v2-resource-calibration.md); the values, restated in the reference-hash unit, are in [Lotus resource pricing](../research/plans/lotus-v2-resource-pricing-research.md).

## How the node applies the schedule

Every network (mainnet, testnet and regtest) charges every transaction `L(tx)` under this schedule. Regtest keeps only the few values of its own that [consensus](../consensus.md#what-regtest-keeps-different) lists; a result on regtest is not mainnet capacity qualification.

`L(tx)` is consensus in three ways:

1. It decides whether a transaction has a cost at all (the invocation limit).
2. It is what the [fee floor](#consensus-fee-floor) charges.
3. It sums to the block cost that the fee floor reads.

### Rules

- **The script term is static.** A script's charge in `L(tx)` is its structural charge of 1 `cu` per byte plus the size-pass charge of its instructions, computed from the script, the sizes of its arguments and the transaction's own outputs. Nothing is executed and no coin is read to price a transaction, so `L(tx)` is known before any signature is checked. It is the same on every path that computes it: block validation, the mempool, block templates, and a node verifying history backwards from a snapshot.
- **A success-opcode script** is charged its structural bytes only.
- **Every transaction that parses has a cost.** A script that is malformed, or whose static charge exceeds `MAX_INVOCATION_COST`, is charged its bytes and fails when the node comes to run it: the mempool refuses the transaction and a block holding it is invalid. The one exception is the redeem script of a legacy coin, which the VM never runs.
- **`MAX_INVOCATION_COST` is 1,000,000 `cu`** per invocation, in the node and in the reference model's approved profile (`resources.INVOCATION_CAP`).
- **Transactions in the inherited serialization** (any version other than 7) run no VM script. They are charged 2 `cu` per byte of the serialization they actually travel in, plus 210 `cu`, one signature check, for every input.
- **A spend of a legacy coin runs no VM script**, whichever serialization spends it. The inherited interpreter is not priced separately. In a version-7 transaction a legacy pay-to-key-hash coin is spent by a witness with an empty script, charged **210 `cu`**, one BIP340 verification, and a legacy pay-to-script-hash coin by its redeem script, charged 1 `cu` per byte.
- **The coinbase** is charged for its bytes like any transaction (it reveals no script), and its cost counts in the block's cost. It is bound by the same limits as every transaction, at most 256 outputs, and carries at most 8,192 bytes of coinbase data (2 to 100 bytes of `scriptSig` in the inherited serialization). A coinbase is at most 10,000 bytes ([coinbase size](#maximum-coinbase-size)).

### A node that joined from a UTXO snapshot

- Block validation and block-template construction need only the parent state, so such a node validates blocks and builds templates as soon as it has its snapshot.
- The relay fee needs no more: it is priced from the `MonetaryState` of the chain tip and the sizes the last eight headers declare ([relay policy](#relay-and-wallet-fee-policy)), which the node holds as soon as it follows the chain.
- It publishes the same rate and asks the same fee as a node that has the whole history.

## What consensus requires of fees

Here a "sat" means one native atom, `10^-6 XPI`; it does not mean `10^-8 XPI`. Consensus requires four things of fees, and nothing else:

1. **Conservation** ([consensus](../consensus.md)): a transaction's native outputs do not exceed its native inputs. The difference, zero included, is its fee.
2. **The token burn**: the fee is at least twice the dust limit per token output created. That amount is burned in full.
3. **The fee floor**: beyond its token burn, the fee is at least the transaction's cost at the floor rate of the block that holds it ([fee floor](#consensus-fee-floor)).
4. **Half of the rest is burned.** With `F` the block's total fees, `T_tok` its token burns, `G = F - T_tok`, `BurnedFees = ceil(G/2)` and actual coinbase output sum `C`:

```text
C <= S + floor(G/2)                    the coinbase entitlement
U  = S + floor(G/2) - C                the underclaim, burned
```

There is no separate byte fee. `MIN_FEE_PER_KB = 1000` atoms per 1,000 bytes is the fixed floor of a node's mempool, not a block rule.

### The coinbase claim

- There is no required underclaim: `U_required = 0`.
- The coinbase has no fee-paying inputs and pays nothing for itself. The miner is not billed for the coinbase, the header, the transaction count, the transaction-frame prefixes, the transaction tree, the state root or the header hashes (owner decision 2026-12-05).
- No burn follows the block's cost (owner decision 2026-12-06). The floor is owed by each transaction, never by the block or its coinbase, so a block with no transactions owes nothing.
- A miner may claim less than the entitlement, and whatever it leaves is burned.
- Explicit burn outputs are counted separately.
- Coinbase payout distribution, including Avalanche-selected payouts, divides the claim and never increases it.
- Genesis is a fixed manifest block with zero native issuance and is exempt from the recurring fee rules; [commitments and state](commitments-and-state.md) defines that initialization boundary.
- Coinbase output amounts use fixed-width encoding, so changing the claim does not change its serialized length.
- A coinbase output is spendable only once the spending block is at least `COINBASE_MATURITY` = 100 blocks above the coinbase's coin height (`bad-txns-premature-spend-of-coinbase`).

### No block burn floor

No block owes a burn (owner decision 2026-12-06). The owner's reason: fees are enforced on each transaction, not on the block when it is mined, and no fee rises for blocks above a baseline. A floor on the whole block creates template-construction failures and liveness problems: a set of transactions that had each paid the relay fee could together owe more burn than the block's entitlement, so that no coinbase made the block valid. The [fee floor](#consensus-fee-floor) is owed by each transaction instead. A miner can always meet it by leaving transactions out, a block with none is valid, and the coinbase owes nothing, so a valid template always exists.

Liveness is therefore unconditional in this respect: the coinbase may claim anything from zero up to the subsidy plus the unburned half of the fees, at every tail.

## What bounds a block

Structural framing bounds are enforced before allocation, so parsers never allocate unbounded buffers. A transaction's size is priced by its cost, which grows in proportion to its bytes and scripts.

Let $C_{\text{block}}$ be the sum of $C_{\text{tx}}$ over **all transactions, including coinbase** (no block-envelope work is charged), accumulated in checked `u128` arithmetic:

$$C_{\text{block}} = \sum_{\text{tx} \in \text{block}} C_{\text{tx}}$$

No average of block cost is kept. The 92-byte `MonetaryState` record ([commitments and state](commitments-and-state.md)) has no `ema_block_cost` field, the profile has no $w$, $E_{\min}$, $S_{\text{linear}}$ or $S_{\text{quad}}$, and no block is invalid for an average. The fee floor reads the block's own cost and relay reads the declared sizes of the last eight blocks. A client that wants a record of load computes it from block sizes.

| Bound | Rule | Reject reason |
| --- | --- | --- |
| Block size | At most 4 times the median size of the previous 5,040 blocks on its own chain, and never less than **32,000,000 bytes**. The window always has 5,040 slots and those before the genesis block count as size 0, so the limit cannot rise before height 2,521; the lower median; saturation ([consensus](../consensus.md)). A header that declares more is refused before the block is fetched, and a block must have the size its header declares. The limit is computed from headers alone, so every node agrees on it; no node setting changes it. | |
| Signature checks | One check per 141 bytes of the block size limit | |
| Script cost | The scripts of one block may be charged, in total, at most 2 `cu` for each byte of the block's size limit: 64,000,000 `cu` at 32,000,000 bytes. The total is the sum, over the block's transactions, of the script term of $L(\text{tx})$. | `bad-blk-script-cost` |
| Transactions per block | `MAX_BLOCK_TXS = 33,554,432` | |
| Transaction size | At most 33,554,432 bytes serialized (`MAX_TX_SIZE`, $2^{25}$) | `bad-txns-oversize` |
| Inputs and outputs | 256 inputs and 256 outputs per transaction, and the output and witness framing limits | `bad-txns-too-many-inputs`, `bad-txns-too-many-outputs` |
| Coinbase | At most 10,000 bytes ([below](#maximum-coinbase-size)) | `bad-cb-size` |
| Each script | `MAX_INVOCATION_COST` per invocation, and the VM's element, stack and byte limits | |
| Fee burn | Half of the fees after the token burn, which holds for every block, including one whose transactions are the miner's own | |

### The script budget

- The budget is tied to the block size limit in the same way as the signature-check limit (one check per 141 bytes), and like that limit it does not depend on the block's own size.
- Because a script's charge is read from the transaction before anything runs, a block over the budget is rejected without a coin being read or a script executed. The block assembler counts the same total when it builds a block.
- The ratio is the byte charge: a block's scripts may be charged at most what a full block is charged for its bytes.
- A block at the size limit that does nothing but check signatures at the signature-check limit uses 210 / 141 = 1.49 `cu` per byte, so honest blocks fit with a third to spare; a standard payment uses 256 `cu` in 287 bytes, 0.89 per byte.
- Without the budget, a 32 MB block could hold some 300,000 small inputs each charged the per-script cap of 1,000,000 `cu`, about an hour of validation on one core at the measured 12 to 264 ms per million `cu`. With it, a block's scripts take at most about 17 seconds of one core.
- At 100,000 standard payments a second, a two-minute block is 3.4 GB, its scripts cost 3.1 billion `cu` and the budget is 6.9 billion. The budget grows with the block size limit, so the share an honest block uses, 45%, is the same at every size.

## The subsidy index

$$I_n = \frac{S_n}{S_{\text{ref}}} \cdot \frac{\bar W_{n-1}}{W_{n-1}}$$

is the subsidy a block pays per unit of parent work, relative to the reference subsidy $S_{\text{ref}}$ per unit of **reference work** $\bar W$. Amounts in atoms are scaled by $\sqrt{I_n}$.

- It needs no new `MonetaryState` field: $S_n$, $W_{n-1}$ and $\bar W_{n-1}$ are all in the parent record, which for the next block is the state of the chain tip.
- Fees miners keep are not counted: there is no fee EMA and no clamp.

### The reference work moves

$\bar W_{n-1} = \texttt{ref\_work\_acc} \gg k_{\text{ref}}$ is the carried average of per-block work over about $2^{k_{\text{ref}}}$ blocks (two years), the same number the tail is paid against (owner decision 2026-12-11). The tail is $T = T_g\sqrt{W/\bar W}$; the index contains the inverse ratio, $\sqrt{\bar W/W}$. When work jumps, the tail rises and indexed amounts fall by the same factor, and both return to their resting values as the average catches up.

### The index reads 1 at launch

$S_{\text{ref}}$ is the subsidy of a network's first block under launch conditions: the first bootstrap payment $R_0 \gg k_{\text{boot}} = 10{,}013{,}580.322265$ XPI plus the genesis tail $T_g = 2{,}400{,}000$ XPI, that is $12{,}413{,}580.322265$ XPI or 12,413,580,322,265 atoms. It is derived from those constants, not stored. At genesis $\bar W = W_g$, so in block 1 of a chain mined at $W_g$ the index is exactly 1.

### One function

With `x` an amount in atoms at launch:

```text
indexed(x, round) = isqrt or ceil_isqrt( floor( floor(x² · S · W̄ / W) / S_ref ) )      exact, u384
```

Three amounts are read through it, each from one named launch constant:

| Amount | Launch value | Rounding | Function |
| --- | --- | --- | --- |
| Base rate of the fee floor (consensus); the relay rate of a quiet chain is 4 times it (policy) | 3,700 atoms per 1,000 `cu` (`FEE_FLOOR_BASE_PER_KCU`); relay 14,800 | up, never 0 | `fee_floor_base_rate` / `FeeFloorBaseRate` |
| Dust limit (consensus) | 10,000 atoms (`DUST_LIMIT`) | up, never 0 | `indexed_dust_limit` / `IndexedDustLimit` |
| Coin rent per block per coin (consensus) | 1 atom (`RENT_ATOMS_PER_BLOCK`) | up, never 0 | `indexed_rent_per_block` / `IndexedRentPerBlock` |

- Rent is carried as atoms times $2^{32}$ so that it does not round to zero or move in whole-atom steps when the index is below 1.
- The number of blocks an amount pays for is `floor(atoms · 2^32 / rent)`, rounded down (`indexed_rent_lifetime` / `IndexedRentLifetime`).
- All three are read from the committed `MonetaryState` of the parent of the block they apply to, so every node computes the same integers; that is what lets the fee floor, the dust limit and the rent be consensus rules.
- The fee floor adds a term for how full the block is; the dust limit and the rent do not.
- The launch dust limit of 10,000 atoms, 0.01 XPI, is the owner's decision. It is `dust_limit` in `LaunchMonetaryProfile` (`src/lotus_v2/monetary.cpp`).

### What is indexed

| Item | Indexed |
| --- | --- |
| The base rate of the fee floor, and with it the relay fee rate (policy) | by $\sqrt{I_n}$, from the parent's state; for relay, from the state of the chain tip |
| The fullness term of the fee floor | no: it is two subsidies spread over the block's capacity, so it follows the subsidy itself |
| The dust limit, for every native output, coinbase outputs included | by $\sqrt{I_n}$, from the parent's state |
| Coin rent | by $\sqrt{I_n}$, from the parent's state |
| Token burn | twice the indexed dust limit (`TokenOutputBurn`, `src/lotus_v2/monetary.h`) |
| The `cu` schedule, the block's capacity | no (they measure capacity, not price) |

### Range

The carried average includes the tip's own work, so $\bar W / W \ge 2^{-k_{\text{ref}}}$ and the tail is at most $T_g \cdot 2^{k_{\text{ref}}/2}$. With the bootstrap spent the index factor is therefore never below about 0.016 on mainnet: the base rate never falls under 61 (a relay rate of 244), the dust limit never under about 164 atoms.

### What a change in work does

Mainnet constants, quiet chain; relay fee of the standard payment / rent per coin per year / dust limit, in atoms (`docs/lotus/tools/index_sim.py` with the 10,000-atom dust limit):

| Work per block from block 1 | At once | 1 month | 6 months | 2 years | 5 years |
| --- | --- | --- | --- | --- | --- |
| Steady | 12,284 / 262,800 / 10,000 | 12,261 / 262,247 / 9,979 | 12,132 / 259,510 / 9,875 | 11,687 / 250,004 / 9,514 | 10,873 / 232,551 / 8,849 |
| × 100 | 2,036 / 43,504 / 1,656 | 3,563 / 76,155 / 2,898 | 6,408 / 137,062 / 5,216 | 9,575 / 204,814 / 7,794 | 10,478 / 224,144 / 8,530 |
| × 10 | 4,629 / 98,963 / 3,766 | 5,233 / 111,900 / 4,259 | 7,165 / 153,230 / 5,831 | 9,791 / 209,391 / 7,968 | 10,515 / 224,923 / 8,559 |
| ÷ 10 | 36,188 / 774,168 / 29,459 | 35,455 / 758,449 / 28,861 | 32,045 / 685,553 / 26,087 | 22,862 / 489,050 / 18,610 | 13,885 / 297,004 / 11,302 |

The slow fall under steady work is the bootstrap decaying.

### `index_tail` prices nothing

The profile constant $T_{\text{idx}} = 7{,}000$ XPI (`index_tail`) is positive and its value enters no price.

### Testnet

Each network's $W_g$ is the work of its own genesis target, and the chain parameters refuse to build a network where the two differ. Testnet starts from the target `0x1d050000` ($W_g = 858{,}993{,}459$) and follows the same difficulty rule as mainnet with no exception ([header and mining](header-and-mining.md)), so its index also reads 1 at its first block.

### Design goals

- **G1, ordinary use stays cheap, stated in `cu`.** A transaction pays for its cost and nothing else. On a quiet chain the relay rate is $14{,}800\sqrt{I}$ atoms per 1,000 `cu`, so the standard 1-in/2-out keyhash payment (830 `cu`, 287 bytes) pays $12{,}284\sqrt{I}$ atoms: 12,284 atoms (0.012284 XPI) in mainnet block 1, where $I = 1$, and 5,402 atoms at steady work once the bootstrap is spent (`fee_vectors.json`, before any discount for coins spent). A bare-key payment (748 `cu`, 251 bytes) pays $11{,}071\sqrt{I}$. The fee rises with how full blocks are, and slowly at first: at 32 MB a block a quarter full, some 19,000 standard payments, asks 40% more than an empty one.
- **G2, block space has a price that rises with use.** The fee floor's rate grows with the ninth power of the block's fullness: negligible below a quarter, 200 times the base at a half at 32 MB, and two whole subsidies in fees for a full block ([fee floor](#consensus-fee-floor)). A miner pays it too: half of every fee burns, so a miner's own padding costs it half the floor.
- **G3, no block owes a burn and a valid block always exists.** The floor is owed by each transaction. A coinbase-only block owes nothing, and from any set of transactions a miner can take the best-paying ones up to the point where the next no longer covers the floor; that selection is one function, the same one validation uses. Liveness does not depend on the tail.
- **Atom constants are not rescaled.** The tenfold issuance scale of 2026-12-05 leaves `MIN_FEE_PER_KB` as it was. The dust limit and the stake amounts ([issuance and time](issuance-and-time.md)) were sized for an XPI worth about 2 cents; the simulation puts XPI near 1 cent at a billion users on the accepted set, so the atom amounts mean what they were designed to mean. The relay fee is not set by any of them: it is anchored by the reference subsidy, so that a payment costs about 0.012 XPI at launch.

## Consensus fee floor

Owner decision of 2026-12-11. Consensus on every network: mainnet, testnet and regtest.

### The rule

Every transaction of a block other than the coinbase pays, beyond its token burn, at least its cost at a rate that the block's whole cost fixes:

```text
capacity      K = 2 cu × block size limit                 (the same number as the script budget)
block cost    C = the sum of C_tx over the block's transactions other than the coinbase
fullness      f = C / K
floor rate      = base + (2 · S / K) · f^9                atoms per cu
```

- `S` is the block's subsidy, read from the parent's state.
- `base` is 3.7 atoms per `cu` at launch, scaled by the [index](#the-subsidy-index).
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
- `block_size_limit` is the size limit of the block being checked, which headers alone fix.
- The exponent of `K` in `M` and `D` is 10 (`FEE_FLOOR_EXPONENT`).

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

$S = 12{,}413{,}580$ XPI and `base = 3,700`, the values of mainnet block 1; the standard payment costs 830 `cu`. "Relay fee" is what a node asks of that payment when recent blocks have been this full. Half of the block's fees burn, so the last column is also what a miner pays to fill a block with its own transactions.

Block size limit 32 MB (`K` = 64,000,000 `cu`):

| Fullness | Floor rate (atoms per 1,000 `cu`) | Floor fee of the payment (XPI) | Relay fee of the payment (XPI) | Block's fees at the floor (XPI) | In subsidies | Burned (XPI) |
| --- | --- | --- | --- | --- | --- | --- |
| 1% | 3,701 | 0.003072 | 0.012284 | 2.37 | 0.00000019 | 1.18 |
| 10% | 3,701 | 0.003072 | 0.012285 | 23.68 | 0.0000019 | 11.84 |
| 25% | 5,180 | 0.004300 | 0.017197 | 82.88 | 0.0000067 | 41.44 |
| 50% | 761,365 | 0.631933 | 2.527731 | 24,363.67 | 0.00196 | 12,181.84 |
| 75% | 29,130,881 | 24.178632 | 96.714525 | 1,398,282.28 | 0.1126 | 699,141.14 |
| 90% | 150,293,555 | 124.743651 | 498.974602 | 8,656,908.77 | 0.6974 | 4,328,454.38 |
| 100% | 387,928,086 | 321.980311 | 1,287.921243 | 24,827,397.44 | 2.0000 | 12,413,698.72 |

Block size limit 1 GB (`K` = 2,000,000,000 `cu`):

| Fullness | Floor rate (atoms per 1,000 `cu`) | Floor fee of the payment (XPI) | Relay fee of the payment (XPI) | Block's fees at the floor (XPI) | In subsidies | Burned (XPI) |
| --- | --- | --- | --- | --- | --- | --- |
| 1% | 3,701 | 0.003072 | 0.012284 | 74.00 | 0.0000060 | 37.00 |
| 10% | 3,701 | 0.003072 | 0.012284 | 740.00 | 0.000060 | 370.00 |
| 25% | 3,748 | 0.003111 | 0.012441 | 1,873.68 | 0.00015 | 936.84 |
| 50% | 27,946 | 0.023195 | 0.092779 | 27,945.27 | 0.00225 | 13,972.64 |
| 75% | 935,770 | 0.776689 | 3.106756 | 1,403,654.68 | 0.1131 | 701,827.34 |
| 90% | 4,812,976 | 3.994770 | 15.979078 | 8,663,355.65 | 0.6979 | 4,331,677.82 |
| 100% | 12,417,281 | 10.306343 | 41.225371 | 24,834,560.64 | 2.0006 | 12,417,280.32 |

Block size limit 3.4 GB (`K` = 6,800,000,000 `cu`):

| Fullness | Floor rate (atoms per 1,000 `cu`) | Floor fee of the payment (XPI) | Relay fee of the payment (XPI) | Block's fees at the floor (XPI) | In subsidies | Burned (XPI) |
| --- | --- | --- | --- | --- | --- | --- |
| 1% | 3,701 | 0.003072 | 0.012284 | 251.60 | 0.000020 | 125.80 |
| 10% | 3,701 | 0.003072 | 0.012284 | 2,516.00 | 0.00020 | 1,258.00 |
| 25% | 3,714 | 0.003083 | 0.012330 | 6,313.68 | 0.00051 | 3,156.84 |
| 50% | 10,831 | 0.008990 | 0.035959 | 36,825.27 | 0.00297 | 18,412.64 |
| 75% | 277,839 | 0.230606 | 0.922423 | 1,416,974.68 | 0.1141 | 708,487.34 |
| 90% | 1,418,193 | 1.177100 | 4.708400 | 8,679,339.65 | 0.6992 | 4,339,669.82 |
| 100% | 3,654,754 | 3.033446 | 12.133780 | 24,852,320.64 | 2.0020 | 12,426,160.32 |

### Padding by a miner

- The steep exponent leaves a half-full block cheap.
- To raise the block size limit a miner must move the median of 5,040 blocks, which takes 2,521 blocks above the size it wants the median at, and the limit is 4 times the median.
- Holding blocks half full doubles the limit; at the floor that costs a miner 12,182 XPI a block at 32 MB, 13,973 at 1 GB and 18,413 at 3.4 GB, or 2.5, 2.8 and 3.7 subsidies over the 2,521 blocks.
- Holding them full, which quadruples the limit, costs one subsidy a block.
- A miner that leaves the 32 MB minimum only needs blocks above 8 MB, a quarter full, at 41 XPI a block.

The floor therefore prices sustained full blocks heavily and half-full blocks lightly. What limits growth, at up to a doubling every 2,521 blocks, is the median rule, and a miner needs most of the blocks to use it.

### Maximum coinbase size

- A coinbase pays no fee, so the floor cannot price its bytes; consensus caps its plain serialized size at **10,000 bytes** (`bad-cb-size`).
- It is one constant, `MAX_COINBASE_BYTES`, which also limits a sealed-header announcement, since that message carries the coinbase.
- A coinbase of 10,000 bytes holds about 200 native key outputs, so the size, not the 256-output limit, bounds the payouts of one block.
- `getblocktemplate` and the built-in mining pool refuse to build a larger coinbase and say so; a pool with more payouts than fit pays the rest in later blocks.

### Vectors

- `tools/lotus-v2-reference/vectors/fee_vectors.json` (schema `lotus/fee-vectors/11`; the node's copy, byte for byte, is `src/test/data/fee_vectors.json`) carries `fee_floor_vectors`: for each state, the block size limits 32 MB, 1 GB and 3.4 GB and a range of block costs, the integers `M`, `D`, the floor rate and what transactions of several costs owe.
- `rate_vectors` and `fee_rule_vectors` pin the relay rates and the relay fee, and `vectors` whole transactions.
- The reference model's `fee_floor`, `indexed_fee_rate`, `relay_floor_rate` and `relay_fee` and the node's `FeeFloorFor`, `IndexedRelayRates` and `IndexedRelayFee` are checked against each other row for row, and randomized blocks are run through both implementations of the block rule.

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

On a quiet chain `R` is near 0, `floor_rate` is the base rate and `rate` is four times it: 3,700 and 14,800 at launch conditions, that is 14.8 atoms per `cu`, of which the burned half comes to 7.4. The rate is four times an indexed base rate that is rounded up, so it moves in steps of 4.

### The fee

A transaction owes its token burn, plus its cost at the relay rate, less a discount when it removes coins from the set, and never less than its cost at the floor rate, in exact integers:

```text
T_tok     = 2 × dust × n                                   n = token outputs created
cost_fee  = ceil(C_tx · rate / 1000)
floor_fee = ceil(C_tx · floor_rate / 1000)
discount  = dust × max(0, coins_spent − coins_created)
fee       = T_tok + max(floor_fee, cost_fee − discount)
```

- $C_{\text{tx}} = L(\text{tx})$ is the transaction's cost, and `dust` is the [indexed dust limit](#the-subsidy-index).
- `coins_spent` counts the inputs that spend a coin (kinds `01` and `04`; a coinbase input and a mint input spend none) and `coins_created` the outputs that are not burns.
- A payment that spends one coin and creates two gets no discount. A consolidation gets the dust limit back for every coin it removes, but never pays less than the floor, which is a quarter of its cost fee on a quiet chain.
- `T_tok` is burned in full, outside the 50% split, and is not discounted.
- A node refuses a transaction that pays one atom less.
- One rule is applied on every submission path: peers, `sendrawtransaction`, `testmempoolaccept`, the batch RPCs, the node's wallet and Chronik broadcast.
- The fee is checked for each transaction on its own fee: a child's fee does not pay for its parent, in the mempool or in a block.

At launch conditions the standard payment owes 12,284 atoms. A 100-input keyhash consolidation into one output costs 61,922 `cu`, a cost fee of 916,446 atoms; its discount of 990,000 atoms exceeds that, so it owes the floor, 229,112 atoms.

### The ten-tip window

- Each tip has one pair of rates. Over the last 10 blocks ending at the tip, a node publishes the highest of each and accepts the lowest.
- A fee computed from published rates therefore stays acceptable while the block it was computed on is among the last 10, on the same branch or one that forked from it inside the window: a wallet does not have to race the next block.
- The dust limit used in the discount is selected the other way, because a larger one lowers the fee: the node publishes the tip's and accepts the highest of the window.
- A node that holds fewer than 10 states (one that joined from a snapshot) uses the ones it holds.

### Publication

A node publishes the rates with the height of the tip they were computed on:

| Interface | Fields |
| --- | --- |
| RPC `getfeerateinfo` | `indexed_feerate_per_kcu` (the relay rate to pay, the highest of the window), `floor_feerate_per_kcu` (the floor rate to use with it), `indexed_feerate_height`, `recent_block_cost` (`R`) and `block_cost_capacity` (`K` of the fee floor), with `dust_limit` and the rent (`rent_atoms_per_block_q32`, `rent_min_blocks`, `rent_max_blocks`) of the next block. `indexed_feerate_accepted_per_kcu`, `floor_feerate_accepted_per_kcu` and `indexed_dust_limit_accepted` report what the node itself accepts, for diagnosis |
| RPC `getblockmonetarystate` | `next_fee_floor_base_per_kcu`, the base rate of the block after the one named, and `next_subsidy`: with the capacity, everything a caller needs to compute a block's floor itself |
| Chronik `GET /status` | `fee_rate { atoms_per_kcu, height, floor_atoms_per_kcu }`, absent when the node cannot price, with the dust limit, the rent and the coin lifespan beside it |

- The [client changes](../client-changes-testnet-reset.md) list every field.
- The fee RPCs report no other schedule: `estimatefee`, `estimatesmartfee` and `getmempoolinfo` report the mempool's own minimum.
- A wallet reads the two rates and the dust limit, computes the fee and pays exactly that.
- A node that asks more refuses with `indexed-fee-too-low` and the debug text `required=<atoms> paid=<atoms> rate=<atoms per 1,000 cu>`.

### The cap on a broadcast

A node that submits a transaction on a caller's behalf (Chronik `/broadcast-tx` and `/broadcast-txs`, RPC `sendrawtransaction` and `submitrawtxbatch` when the caller names no maximum, and the node wallet's own funding) accepts a fee up to 100 times the fee the node requires for that transaction and refuses a larger one as `max-fee-exceeded`. A caller that names its own maximum is held to it.

### Residuals

- The accepted rates are the lowest of ten tips and `R` averages eight blocks, so relay follows a sudden rise in fullness slowly: one half-full block among quiet ones barely moves it.
- A transaction admitted at a quiet rate can therefore be below the floor of a fuller block. The block assembler leaves it out until blocks are emptier, and it stays in the mempool.
- A step in mining efficiency lowers $I$ and so every indexed amount, by up to the square root of the step, and the moving reference brings them back over about two years.

## Parameters

### Transaction and block limits

| Constant | Value |
| --- | --- |
| `MAX_INPUTS` = `MAX_OUTPUTS` | 256 (equal to the loop bound, carried in `u16` count fields) |
| `MAX_MINTS` | 256 |
| `MAX_TX_SIZE` | 33,554,432 bytes |
| `MAX_BLOCK_TXS` | 33,554,432 |
| Block size limit | 4 times the median size of the previous 5,040 blocks, at least 32,000,000 bytes |
| `MAX_COINBASE_BYTES` | 10,000 |
| Coinbase data (version 7) | at most 8,192 bytes |
| `COINBASE_MATURITY` | 100 blocks |

### Output and authorization limits

| Constant | Value |
| --- | --- |
| `MAX_OUTPUT_BRANCHES` | 4 |
| `MAX_OUTPUT_PATHS` | 6 |
| `MAX_OUTPUT_BYTES` | 227 |
| Largest native `Coin` | 298 bytes |
| `MAX_COIN_BYTES` | 10,085 (the bound over all coins, including those holding a legacy output) |
| `MAX_BRANCH_PROOF_DEPTH` | 64 |

### VM limits

| Constant | Value |
| --- | --- |
| `MAX_SCRIPT_BYTES` | 10,000 |
| `MAX_ARGUMENTS` | 65,535 |
| `MAX_ELEMENT_BYTES` | 8,192 (also the largest witness argument) |
| `MAX_STACK_ITEMS` | 1,000 |
| `MAX_ALTSTACK_ITEMS` | 1,000 |
| `MAX_VM_BYTES` | 65,536 |
| `MAX_AST_DEPTH` | 64 |
| Loop nesting depth | 2 |
| Generic loop bound | 256 |
| `MAX_INVOCATION_COST` | 1,000,000 `cu` |

### Cost and fee constants

| Constant | Value |
| --- | --- |
| Reference hash | 1 `cu` |
| Wire byte | 2 `cu` |
| `MIN_FEE_PER_KB` | 1000 atoms per 1000 bytes (the fixed floor of a node's mempool only) |
| `FEE_FLOOR_BASE_PER_KCU` | 3,700 atoms per 1,000 `cu` at the launch index |
| `FEE_FLOOR_EXPONENT` | 10 |
| `RELAY_FLOOR_MULTIPLE` | 4 (policy) |
| Script cost per byte of the block size limit | 2 `cu` |
| Signature checks per byte of the block size limit | 1 per 141 bytes |
| Relay fee window | 10 tips (policy) |
| Recent fullness | last 8 headers (policy) |
| Broadcast fee cap | 100 times the required fee (policy) |

### Monetary constants

| Constant | Value |
| --- | --- |
| `DUST_LIMIT` | 10,000 atoms at launch |
| Token-output burn | twice the dust limit per token output |
| Coin rent | 1 atom per block per coin at launch, with the coin lifespan bounds `min_blocks` and `max_blocks` |
| Per-amount limit | `MAX_MONEY = 2^62` atoms |
| Genesis issuance | zero |
| Bootstrap shift $k_{\text{boot}}$ | 22 |
| Averaging shift $k_{\text{ref}}$ | 19 |
| Tail anchor $T_g$ | 2,400,000 XPI |
| Index anchor $T_{\text{idx}}$ | 7,000 XPI |

The 92-byte `MonetaryState` initial values ($R_0 = M_{\text{boot}}$, $T_0$, $W_{-1}$, $\text{acc}_{-1} = W_g \ll k_{\text{ref}}$), the genesis work $W_g$ of each network, the tail rule (no tail bounds), the coin lifespan and the Avalanche payouts are specified in [issuance and time](issuance-and-time.md); the values come from the [issuance calibration](../research/plans/lotus-v2-issuance-calibration.md).

### Time and chain

| Constant | Value |
| --- | --- |
| ASERT half-life | 172800 s (two days) |
| `POW_LIMIT`, ASERT anchor, timestamp rules | [header and mining](header-and-mining.md) |
| `ChainID`, header/transaction versions, genesis bytes, network/address/seed/directory configuration | [header and mining](header-and-mining.md), [consensus](../consensus.md) |

### Feasibility

- A useful two-level covenant fits its invocation budget.
- Every valid `Output` (at most `MAX_OUTPUT_BYTES`) fits well inside `MAX_ELEMENT_BYTES` (8192) for `UTXOOUTPUT` / `OUTPUTRECORD` introspection.
- Total stack memory covers legal individual elements.
- Bounded parser allocations prevent out-of-memory conditions on rejected inputs before block validation runs.

---

## References

1. **[Chancellor 2026]** Shammah Chancellor, *"Adaptive PoW Monetary Policy Without Oracles: A Constructive Mechanism for Pseudo-Stability via Work-Coupled Tail Emission and Burn"*, Lotus Network Technical Paper, 2026.
2. **[Buterin et al. 2019]** Vitalik Buterin, Eric Conner, Rick Dudley, Matthew Slipper, Ian Norden, and Abdelhamid Bakhta, *"EIP-1559: Fee market change for ETH 1.0 chain"*, Ethereum Improvement Proposals, April 2019.
3. **[Roughgarden 2020]** Tim Roughgarden, *"Transaction Fee Mechanism Design for the Ethereum Blockchain: An Economic Analysis of EIP-1559"*, `arXiv:2012.00854`, December 2020.
4. **[Nakamoto 2008]** Satoshi Nakamoto, *"Bitcoin: A Peer-to-Peer Electronic Cash System"*, October 2008 (`https://bitcoin.org/bitcoin.pdf`).
5. **[Lombrozo, Lau, & Wuille 2015]** Eric Lombrozo, Johnson Lau, and Pieter Wuille, *"BIP 141: Segregated Witness (Consensus layer)"*, Bitcoin Improvement Proposals, December 2015.
