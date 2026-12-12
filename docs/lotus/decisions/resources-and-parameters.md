# Resource soundness and parameter selection

Decision packet P05. **Candidate cost algebra specified for D08** (unified Cost Units `cu`, transaction cost $C_{\text{tx}} = L(\text{tx})$, rolling integer `ema_block_cost` $E_n$, the consensus fee floor and the relay fee built on it); **the `cu` unit, primitive weights and shift constants ($w, E_{\min}, S_{\text{linear}}, S_{\text{quad}}$) are approved ([cost schedule](#cost-schedule)); a transaction's cost is its bytes and its scripts and nothing else ([linear base cost](#unified-cost-units-cu-and-transaction-linear-base-cost-ltexttx)); consensus burns half of a block's fees ([C16](../consensus.md)), enforces the token burn (C14a) and holds each transaction to a [fee floor](#5-consensus-fee-floor-and-coinbase-size) that rises with the block's fullness (owner decision 2026-12-11), with no burn owed by the block; what a node asks above the floor, four times it at recent fullness, is [relay policy](#4-relay-and-wallet-fee-policy-not-consensus); the floor's base rate is indexed by the square root of the subsidy per unit of work ([subsidy index](#3-the-subsidy-index)); the weights still need a ratio cross-check on a second machine before genesis freeze**. The cost schedule, the structural limits and the `ema_block_cost` update are consensus, even where their motivation is protection of a daemon, and no post-genesis vote or hardware benchmark may change them implicitly. The fee floor is consensus; the fee a node asks for relay is not, and this packet says which is which wherever both appear.

Monetary index convention: issuance step `n >= 0` means block height `n + 1`; genesis commits the initial state without advancing any recurrence. See P02's genesis/indexing rule.

## Static cost algebra

Apply P03's bounded instruction-boundary success scan first. An invocation containing an unassigned OP_SUCCESS_N pays a structural charge covering its complete script bytes and scan, and the transaction pays for its wire bytes as any other does; its suffix need not form an AST and no ordinary VM instructions run. The algebra and size pass below apply only when the scan finds no unassigned success opcode. Future assignments preserve the frozen accounting view and add execution restrictions as specified below.

Assign every primitive a positive integer upper-bound charge in **Cost Units (`cu`)** (1 `cu` is one reference hash and each wire byte is charged **2 `cu`**; see the [cost schedule](#cost-schedule)) covering its operands and memory behavior. A charge that grows with operand size is a nondecreasing function of a per-operand size bound; the bound comes from the size pass below, and is MAX_ELEMENT_BYTES wherever that pass has no better answer. Let `cost(node)` be:

```text
ordinary instruction: scheduled upper bound
sequence: sum(cost(child))
conditional: condition/control charge + max(cost(then),cost(else))
loop(bound,body): setup + bound*(iteration_control + cost(body))
```

The static bound of a loop is read from the instruction immediately before its `ENUMERATE` in the same sequence. After `TXINPUTCOUNT` it is the transaction's input count I, and after `TXOUTPUTCOUNT` its output count O; both are fixed before execution and at most 256 (C06). After a numeric literal in 0..256 it is that literal. Any other bound, including a loop that opens a sequence, is charged at 256. Each of these is at least the runtime bound, so the charge stays an upper bound. Charge BREAK and COND_BREAK as instructions but ignore their early termination when calculating the bound. The bound includes unexecuted arms and the complete loop syntax. No path-by-path symbolic execution is needed: the size pass below is a single traversal that merges paths. Use checked unsigned 128-bit arithmetic for every primitive charge and composed subexpression. Overflow of any such intermediate rejects before execution, including inside a zero-bound loop body. Compare MAX_INVOCATION_COST only against the complete invocation charge, structural bytes plus cost(script), after applying the loop bound and conditional max; a provisional body charge above that cap does not independently reject a zero-bound loop. The schedule must make all intermediate charge calculations well-defined before a narrowing conversion.

With nonnegative charges, structural induction proves monotonicity in bounds: sums, max, and multiplication by nonnegative bounds are monotone. An ordinary instruction's charged work is bounded by its schedule. A selected conditional arm is bounded by max; a loop executes no more than its captured bound and BREAK only removes work. Induction therefore establishes `actual abstract charge <= static charge`, **conditional on correct primitive upper bounds and control semantics**. It does not prove a nanosecond bound or a hardware-independent memory-latency bound.

Decode/charge syntax once per invocation, not once per expanded iteration. Nested I×O loops remain legal; I identical invocations still charge I²O inner work. No optimization discounts. Runtime memory/stack/range checks remain necessary even when static cost fits.

## Extension-safe accounting and enforcement

Freeze two views at genesis. `C_account` is the monetary accounting cost: evaluate the genesis opcode allocation, instruction-boundary success scan and cost schedule forever, even after assigning a success byte. An invocation that encounters a genesis-success byte keeps its genesis structural accounting charge for its complete script and outer work. This immutable view defines `L`, `C_tx`, `C_block` and the EMA committed in `MonetaryState`.

`C_enforce` is the current validation charge. Initially it equals `C_account`. After an extension activates, statically charge its actual execution under the activated rules, at least the genesis accounting charge for that invocation; retain all outer charges and sum them the same way. Enforce invocation limits using `C_enforce >= C_account`, but **update the EMA only from `C_account`**. No burn is required of a block for either cost (the development profile's frozen burn floor is the one rule that still reads `C_enforce`), so genesis-rule nodes and upgraded nodes accept the same coinbase claim and state root. New checks may reject more blocks; they must not change state transitions for blocks they accept. Each later activation must preserve all previous restrictions and must not lower the prior enforcement charge for an accepted invocation; comparison only to the genesis baseline is insufficient across multiple upgrades.

The genesis scan used for accounting is distinct from the activated execution scan: newly assigned instructions may execute, but remain success bytes in the immutable accounting view. Prefix/suffix execution costs, proof/wire work, the fixed size-pass algorithm and block-overhead costs must be covered. Future assignments cannot reinterpret transaction bytes, monetary recurrence inputs or output/state effects. Differential upgrade vectors must compare whole-block acceptance and exact post-state roots, not only script success. Increased enforcement cost is a restriction, never a new monetary-state value.

## Size-bounded charging

MAX_ELEMENT_BYTES has a working value of 8192, chosen so that a post-quantum signature or key (for example SLH-DSA at about 7.9 KB) fits in one stack item. A large limit must not raise the price of scripts that only handle small items, so size-dependent charges use a bound computed per operand, before execution, by one traversal of the decoded script.

The pass **never rejects a script and adds no validity rule**. It only chooses charges. Where it cannot follow the stack it falls back to the maximum, which is the rule this packet had before.

**State.** Either `Known(main, alt)`, two lists holding one byte-size bound per stack item, or `Unknown`. In `Unknown` every operand is charged at MAX_ELEMENT_BYTES (plus the worst-case quadratic limb surcharge `(max_limbs^2 - 1) * 16` with `max_limbs = ceil(min(MAX_ELEMENT_BYTES, 1024) / 16)` on `MUL`, `DIV`, `MOD`, `MUL128_WIDE`, `LOG` and `SQRT` when `max_limbs > 1`). The initial state is `Known`: the witness arguments at their actual lengths in wire order, then N-sized (16) for the mint delta in a mint invocation; `alt` is empty.

**Transfer rules.** An instruction that needs more items than a `Known` state holds moves the pass to `Unknown` (it would error if executed, but it may sit in an arm that never runs).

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
| CHECKLOCKTIMEVERIFY, CHECKSEQUENCEVERIFY | no result: both pop `N(kind)` and `N(bound)` and push nothing (P03), so the state stays `Known` |
| OUTPUTPATH, OUTPUTRECORD (reads of the transaction's own outputs) | with a constant index, that field's actual length in this transaction; otherwise the maximum of that field over all outputs |
| UTXOPATH, UTXOOUTPUT (reads of a spent coin) | MAX_ELEMENT_BYTES, whatever the coin holds: the charge is fixed before the coin is looked up ([linear base cost](#unified-cost-units-cu-and-transaction-linear-base-cost-ltexttx)) |
| NOP | no change |

**Conditional.** Pop the condition, analyze both arms from the same state. If both results are `Known` with equal `main` and `alt` heights, the result is the slot-by-slot maximum; otherwise `Unknown`. A missing ELSE is an empty arm.

**Loop.** Let `S0` be the state at loop entry, plus the 16-byte index the loop pushes for each iteration. Analyze the body once to get `S1`. Every `BREAK` or `COND_BREAK` reached in the body pops its depth operand, and a `COND_BREAK` then pops its condition; each is charged, like any operand, at the bound of the stack slot it is popped from; for each enclosing loop that the instruction may exit (only the inner loop if the depth is a constant 1 pushed by the immediately preceding instruction, otherwise every active enclosing loop), if the state at `BREAK` after popping is `Unknown` or differs in `main` or `alt` height from that loop's entry state before its index, the state after that loop is `Unknown`; otherwise merge that `BREAK` state slot-by-slot into `S1` and into the exited loop's post-loop state. A `COND_BREAK` with a false condition falls through, so the analysis of its sequence also continues from the state with both operands popped. If `S1` is `Known` with the same heights as `S0` before its index, set to MAX_ELEMENT_BYTES every slot whose bound grew, and analyze the body a second time from that widened state; if any slot still grows, or the heights differ, or either result is `Unknown`, the body is charged in `Unknown` and the state after the loop is `Unknown`. Otherwise the body's charges are those of the second analysis and the state after the loop is the slot-by-slot maximum of `S0`, the second result and any `BREAK` states that exit that loop. Each body is analyzed at most twice, so with nesting depth two the pass visits any instruction at most four times.

**Soundness obligation.** For every execution and every instruction reached, each operand's actual size is at most the bound the pass assigned at that instruction. With charges nondecreasing in the bound, `actual abstract charge <= static charge` continues to hold. `Unknown` reproduces the maximum-operand rule, so the pass can only lower a charge where it has a proof. Runtime element, count and total-byte checks are unchanged and still required; the pass is not a memory proof. Vectors must cover unequal conditional arms, computed PICK/ROLL indices, accumulating and non-accumulating loops, BREAK and COND_BREAK at equal and unequal heights, COND_BREAK falling through, and underflow inside an unexecuted arm.

## Unified Cost Units (`cu`) and transaction linear base cost $L(\text{tx})$

Every charge is in a single integer unit, the **Cost Unit (`cu`)**: 1 `cu` is one tagged BLAKE3 hash of a two-compression message ([cost schedule](#cost-schedule)). A transaction's linear base cost $L(\text{tx})$ (`u64`, a checked sum) has two terms. Both are read from the transaction itself, with no reference to the coins it spends:

```text
L(tx) = 2 · bytes(tx) + sum of the static charge of every script the transaction reveals
```

1. **Bytes.** `bytes(tx)` is the length of the transaction as it travels on the wire. Each byte is charged 2 `cu`. A coinbase is charged for its bytes like any other transaction.
2. **Scripts.** The static script charge is the charge of the algebra and the size pass above: 1 `cu` per byte of the script plus the bounded charge of its instructions, at the prices in the [cost schedule](#cost-schedule). It is computed for each witness of each spend input and each mint input, from the witness script and its arguments alone, before the spent coin is looked up.

Nothing else is charged. There is no charge for finding a spent coin, for the coin's bytes, for adding or removing entries in the UTXO set, for hashing the transaction or its parts, or for asset accounting. The two terms stand for all of that work. Anyone who holds a transaction's bytes can therefore compute its cost, and a node knows the cost, and the fee it will ask, before it reads a single coin. What the transaction actually pays is its inputs less its outputs, so comparing the two still needs the coins.

**Whether a script belongs to its coin is checked afterwards.** Whether the revealed script and sibling hashes match the root the coin commits to is checked when the coin is looked up and the script is executed. A transaction that reveals a script its coin does not commit to has a price and is then rejected at that check; it is never relayed or mined.

Three details make the script charge independent of the coins:

1. `UTXOPATH` (`0xdb`) and `UTXOOUTPUT` (`0xdc`) push a field of the spent coin. They are charged at the maximum element size (`MAX_ELEMENT_BYTES`, 8,192 bytes on the launch profiles), by the static pass and by the metered execution alike, instead of at the field's actual length. `OUTPUTPATH` (`0xe6`) and `OUTPUTRECORD` (`0xe7`), which read the transaction's own outputs, are still charged at actual length.
2. A spend witness whose script is empty, the form that spends a legacy pay-to-key-hash coin through the version-7 bridge ([P01](encoding-and-signatures.md)), is charged one signature check: 210 `cu`.
3. A witness script the VM cannot charge, because it is malformed, over a framing limit, or over the per-invocation cap, is charged 1 `cu` per byte of the script and nothing more. This is what the redeem script of a legacy pay-to-script-hash coin generally is. A native coin spent with such a script is rejected at execution.

A transaction in the inherited (legacy) format, that is, any version other than 7, runs no VM script; every input is charged one signature check, 210 `cu`. A coinbase has no script charge.

Input resolution never loads parent transactions into memory, and outputs carry no inline scripts or state blobs. With the hard consensus caps `MAX_OUTPUT_BRANCHES = 16` and `MAX_OUTPUT_PATHS = 16` ([P01](encoding-and-signatures.md)), every serialized `Output` is at most **812 bytes** (**844** with `HAS_STATE`; 45B native / 77B token for single-branch outputs) and every UTXO `Coin` record is at most **885 bytes** (**917** with `HAS_STATE`), including the 17-byte version and lifespan suffix every Coin carries (P02); `Bytes(Coin)` as a leaf hashes it adds a 3-byte `CS` length. Spending a transaction's maximum 256 inputs (C06) therefore needs at most 234,752 bytes (about 229 KiB) of `Coin` memory, eliminating Bitcoin's PrevTx and oversized-UTXO out-of-memory vectors by construction. Furthermore, each path is a subset of `0..15` stored in RAM as a single `uint16_t` bitmask (`uint16_t paths[16]`, 32 bytes per coin), making `UTXOREQUIRESBRANCH`, `OUTPUTREQUIRESBRANCH`, `OUTPUTEXCLUSIVEBRANCH` and `OUTPUTCONTINUESBRANCH` $O(1)$ bitmask operations.

Asset accumulation is not charged separately, so its algorithm must have a bounded worst case: a deterministic sort of at most I+O asset records, or another explicitly bounded procedure. Expected O(1) hash-table lookup is not a worst-case consensus argument. Storage I/O and peer submission limits remain operational obligations; consensus does not require the entire UTXO set in RAM.

## Cost schedule

**The unit.** One `cu` is one reference hash, $H_{\text{ref}}$: one tagged BLAKE3 hash (`BLAKE3(tag || 00 || x)`, C08) of a message that takes two compressions. That is the shape of every `UtxoRoot` node hash (P02's 99-byte node preimage). The unit names an operation, not a machine. Every measured weight is

```text
weight(op) = ceil(1.5 * max over measured machines of t(op) / t(H_ref))
```

A machine that is uniformly faster or slower changes no weight. Measuring another machine can only raise the weight of an operation whose ratio to $H_{\text{ref}}$ is worse on it. The margin 1.5 covers the ratio variance between machines and measurement noise. A wire byte is not measured: it is charged at a fixed design ratio of 2 `cu`. How many atoms a `cu` costs comes from the relay fee policy below, not from this schedule.

| Item | Charge (`cu`) |
| --- | --- |
| Wire byte | **2** per serialized byte, everywhere bytes are charged: every transaction byte, including the coinbase. Header, transaction-count and frame-prefix bytes are not charged |
| BIP340 Schnorr and ECDSA secp256k1 verification (`CHECKSIG`, `CHECKSIGVERIFY`, `CHECKDATASIG` profiles 0 and 3) | **210**, which also covers `CHECKSIG`'s fixed signing preimage |
| ECDSA P-256 verification (`CHECKDATASIG` profile 1) | **620** |
| Ed25519 verification (`CHECKDATASIG` profile 2) | **49,400**, the strict verifier as built |
| Script byte | **1** per byte of each revealed script (the structural charge) |
| VM opcodes | The per-operand-byte table in [the resource calibration](../research/plans/lotus-v2-resource-calibration.md#vm-opcodes); unmeasured opcodes keep its conservative defaults |
| `C_envelope` (header, transaction count, frame prefixes, transaction tree, state root, header hashes) | **0**: not charged (owner decision 2026-12-05; it was 286 + 2F + 7N) |
| $w$ | **10** |
| $E_0 = E_{\min}$ | **$2^{34}$** (17,179,869,184 `cu`) |
| $S_{\text{linear}}$, $S_{\text{quad}}$ | **32**, **32** |

For an opcode with per-KiB coefficients, sum the weighted operand and result
byte bounds, take one ceiling after division by 1,024, then add the base charge.
For `CHECKDATASIG`, a selector literal from 0 through 3 pushed by the immediately
preceding instruction in the same sequence selects the corresponding cost in
the table. Charge 49,400 cu when the selector cannot be established this way.
A proven selector still applies when the operand sizes require their fallback.

Each `MERKLEROOT_SORTED` or `MERKLEROOT_INDEXED` costs 3 cu plus 2 cu per
proof step for selectors 0 through 2, or 4 cu per step for selector 3 or an
unproven selector. Bound the maximum number of steps by the proof byte bound
divided by 32 and rounded down, capped at 64 sorted steps or 256 indexed
steps. Use `MAX_ELEMENT_BYTES` as the proof byte bound when its size is unknown.

With these values the standard 1-in/2-out payment, spending and paying the type-1 keyhash address ([addresses](../addresses.md): `DUP BLAKE3 PUSH32(keyhash) EQUALVERIFY CHECKSIG`, arguments signature and x-only key, a script charge of 256 `cu`), is 287 bytes and costs $L = 2 \cdot 287 + 256 = 830$ `cu`, and a block holding only a four-output coinbase costs 476 `cu`, twice that coinbase's 238 bytes. A bare-key script (`PUSH32(key) CHECKSIG`, not an address type; script charge 246 `cu`) gives 251 bytes and $L = 748$. On a quiet chain at $I = 1$ the relay fee prices a `cu` at 14.8 atoms ([section 4](#4-relay-and-wallet-fee-policy-not-consensus)), half of which is burned.

Before freeze: repeat the ratio measurements on a second machine of any architecture.

### How lotusd applies the schedule

The launch profiles (mainnet, testnet, and regtest with `-regtestlaunchissuance`) charge every transaction `L(tx)` under this schedule. The development profile keeps its stand-ins ([development profile](../development-profile.md)). The points below are what the node does where this packet leaves a choice. `L(tx)` is consensus on those networks in three ways: it decides whether a transaction has a cost at all (the invocation limit), it is what the [fee floor](#5-consensus-fee-floor-and-coinbase-size) charges, and it sums to the block cost that the committed `ema_block_cost` follows. What a node asks above the floor is relay policy.

- **The script term is static.** A script's charge in `L(tx)` is its structural charge of 1 `cu` per byte plus the size-pass charge of its instructions, computed from the script, the sizes of its arguments and the transaction's own outputs. Nothing is executed and no coin is read to price a transaction, so `L(tx)` is known before any signature is checked and is the same on every path that computes it: block validation, the mempool, block templates, and a node verifying history backwards from a snapshot. A script that always succeeds because it holds an unassigned opcode is charged its structural bytes only.
- **Every transaction that parses has a cost.** A script that is malformed, or whose static charge exceeds `MAX_INVOCATION_COST`, is charged its bytes ([above](#unified-cost-units-cu-and-transaction-linear-base-cost-ltexttx)) and fails when the node comes to run it: the mempool refuses the transaction and a block holding it is invalid. The one exception is the redeem script of a legacy coin, which the VM never runs.
- **`MAX_INVOCATION_COST` is 1,000,000 `cu`**, per invocation, in the node and in the reference model's approved profile (`resources.INVOCATION_CAP`). The `2^22` that the calibration first suggested was not adopted; the value is still an open parameter of this packet.
- **Transactions in the inherited serialization** (any version other than 7) run no VM script. They are charged 2 `cu` per byte of the serialization they actually travel in, plus 210 `cu`, one signature check, for every input.
- **A spend of a legacy coin runs no VM script**, whichever serialization spends it. This packet does not price the inherited interpreter. In a version-7 transaction a legacy pay-to-key-hash coin is spent by a witness with an empty script, charged **210 `cu`**, one BIP340 verification, and a legacy pay-to-script-hash coin by its redeem script, charged 1 `cu` per byte. **Open:** a legacy script with several signature checks is undercharged by this; either price the inherited interpreter's signature checks or bound them before genesis freeze.
- **The coinbase** is charged for its bytes like any transaction (it reveals no script), and its cost counts in the block's cost. It is bound by the same limits as every transaction, at most 256 outputs, and carries at most 8,192 bytes of coinbase data (100 bytes of `scriptSig` in the inherited serialization). A transaction has no size ceiling of its own; a coinbase is at most 10,000 bytes ([section 5](#5-consensus-fee-floor-and-coinbase-size)).

**A node that joined from a UTXO snapshot.** Block validation and block-template construction need only the parent state, so such a node validates blocks and builds templates as soon as it has its snapshot. The relay fee needs no more: it is priced from the `MonetaryState` of the chain tip and the sizes the last eight headers declare ([below](#4-relay-and-wallet-fee-policy-not-consensus)), which the node holds as soon as it follows the chain. It publishes the same rate and asks the same fee as a node that has the whole history. The earlier relay rule read a state `COINBASE_MATURITY` blocks below the tip, and a node that did not hold it accepted no transactions; that wait is gone with the rule.

## Relay fee and the coinbase claim

Here a “sat” means one native atom, `10^-6 XPI`; it does not mean `10^-8 XPI`. Consensus holds every transaction of a block to a **fee floor** that rises steeply as the block fills ([section 5](#5-consensus-fee-floor-and-coinbase-size), [C14b](../consensus.md)). What a node asks before it accepts or relays a transaction is **relay policy**: four times the floor at recent fullness, at one rate that the node computes per chain tip and publishes ([section 4](#4-relay-and-wallet-fee-policy-not-consensus)).

There is no separate byte fee. The earlier policy asked the larger of a cost price and an indexed fee per serialized byte, the second read from the state `COINBASE_MATURITY` blocks below the tip. The byte term never bound for any ordinary transaction, because every wire byte is already charged 2 `cu`, and it was the only part of the fee that needed a state other than the tip's. It is removed. `MIN_FEE_PER_KB = 1000` atoms per 1,000 bytes stays in the profile for the development rules and as the fixed floor of a node's mempool.

**What consensus requires of fees.** Four things, and nothing else:

1. **Conservation** ([C14](../consensus.md)): a transaction's native outputs do not exceed its native inputs. The difference, zero included, is its fee.
2. **The token burn** (C14a): the fee is at least twice the dust limit per token output created. That amount is burned in full.
3. **The fee floor** (C14b): beyond its token burn, the fee is at least the transaction's cost at the floor rate of the block that holds it ([section 5](#5-consensus-fee-floor-and-coinbase-size)).
4. **Half of the rest is burned** (C16). With `F` the block's total fees, `T_tok` its token burns, `G = F - T_tok`, `BurnedFees = ceil(G/2)` and actual coinbase output sum `C`:

```text
C <= S + floor(G/2)                    the coinbase entitlement (C16)
U  = S + floor(G/2) - C                the underclaim, burned
```

There is no required underclaim: `U_required = 0`. The coinbase has no fee-paying inputs and pays nothing for itself; the miner is not billed for the coinbase, the header, the transaction count, the transaction-frame prefixes, the transaction tree, the state root or the header hashes (owner decision 2026-12-05), and no burn follows the block's cost (owner decision 2026-12-06). The floor is owed by each transaction, never by the block or its coinbase, so a block with no transactions owes nothing. A miner may claim less than the entitlement, and whatever it leaves is burned. Explicit burn outputs are counted separately. Coinbase payout distribution, including Avalanche-selected payouts, divides the claim and never increases it. Genesis is a fixed manifest block with zero native issuance and is exempt from recurring fee/EMA rules; P02 defines that initialization boundary.

The earlier rules are retired on every profile that uses the subsidy index. They were a per-transaction byte-fee floor of one atom per serialized byte checked in the block, a coinbase byte charge `K` of one atom per byte of `len(coinbase) + 134 + 4 + frame prefixes`, and a required underclaim `U_required = max(K, max(0, R - BurnedFees))` against the block burn floor `R` of [section 2](#2-rolling-integer-ema_block_cost-e_n-and-what-bounds-a-block). The development profile is frozen with them ([development profile](../development-profile.md)).

## Transaction cost, block cost and what bounds a block

Structural framing bounds (C06's 256 inputs and 256 outputs, `MAX_OUTPUT_BRANCHES = 16`, `MAX_OUTPUT_PATHS = 16`, `MAX_ELEMENT_BYTES = 8192`, `MAX_SCRIPT_BYTES`, `MAX_ARGUMENTS`, `MAX_STACK_ITEMS`, etc.) are enforced before allocation so parsers never allocate unbounded buffers. A transaction's size is priced by its cost, which grows in proportion to its bytes and scripts. A block is bounded by the block size limit and the structural limits ([section 2](#2-rolling-integer-ema_block_cost-e_n-and-what-bounds-a-block)), and priced through its transactions: each owes the fee floor at the block's own fullness ([section 5](#5-consensus-fee-floor-and-coinbase-size)).

### 1. Transaction cost $C_{\text{tx}}$

A transaction's cost is its linear cost and nothing more:

$$C_{\text{tx}} = L(\text{tx}) = 2 \cdot \text{bytes}(\text{tx}) + \text{the static charge of every script it reveals}$$

There is no surcharge that grows with a transaction's size (owner decision 2026-12-11). An earlier form added $(L \cdot L) \gg S_{\text{tx\_knee}}$ with $S_{\text{tx\_knee}} = 18$, which was 2 `cu` on a standard payment and 14,626 `cu` (24%) on a 100-input keyhash consolidation; it charged a consolidation, which shrinks the coin set, more than the same inputs spent one by one. Examples: the standard 1-in/2-out keyhash payment costs 830 `cu`, a 2-in/2-out keyhash payment 1,448, and a 100-input keyhash consolidation 61,922; with bare-key scripts 748, 1,284 and 53,722. Each further keyhash input adds 618 `cu`. The profile record keeps a `tx_knee_shift` field, unused, because the profile digest encodes it.

### 2. Rolling integer `ema_block_cost` ($E_n$) and what bounds a block

Let $C_{\text{block}}$ be the sum of $C_{\text{tx}}$ over **all transactions, including coinbase**, at post-genesis step $n$ (no block-envelope work is charged), accumulated in checked `u128` arithmetic:

$$C_{\text{block}} = \sum_{\text{tx} \in \text{block}} C_{\text{tx}}$$

The canonical 100-byte `MonetaryState` record ([P02](commitments-and-state.md)) maintains a rolling integer exponential moving average $E_n$ (`ema_block_cost:u64`) of block cost units with smoothing shift $w = 10$ ($2^{10} = 1024\text{ blocks} \approx 34.1\text{ hours}$ at 2-minute blocks), updated after accepting issuance step $n$:

$$E_{n+1} = E_n - (E_n \gg 10) + (C_{\text{block}} \gg 10)$$

A block whose $E_{n+1}$ would exceed $2^{64}-1$ is invalid. This update is consensus and is unchanged: every block moves $E_n$ by its cost, whatever its transactions paid. On the launch profiles nothing reads $E_n$ any more: the fee floor reads the block's own cost and relay reads the sizes of the last eight blocks. The field stays in the record, where the development profile's frozen burn floor reads it and `getblockmonetarystate` reports it.

**No block burn floor (owner decision 2026-12-06).** Until that date consensus required each block to burn at least a Required Block Burn Floor,

```text
retired:   BurnedFees + U >= R_n = L_tx + Q
           L_tx = floor(X · √I_n),   X = (C_txs · max(E_n, E_min)) >> S_linear
           Q    = max( (C_block · C_block) >> S_quad ,  floor( S_n · max(0, C_block − E_min)² / E_min² ) )
```

and rejected a block whose entitlement could not cover the shortfall. It is removed on every profile that uses the subsidy index (mainnet, testnet and the launch rules on regtest), with the concentration term $Q$, the linear required burn, the required underclaim and the "insufficient entitlement" failure. The owner's reason: fees should not be enforced when a block is mined, only in the mempool, and there should be no fee that rises for blocks above a baseline. A floor on the whole block creates template-construction failures and liveness problems. A set of transactions that had each paid the relay fee could together owe more burn than the block's entitlement, because $Q$ grew with the square of the block's cost; then no coinbase made the block valid, the miner's template failed, and mining stopped. The [fee floor](#5-consensus-fee-floor-and-coinbase-size) that replaced it (owner decision 2026-12-11) is owed by each transaction, not by the block. A miner can always meet it by leaving transactions out, a block with none is valid, and the coinbase owes nothing, so a valid template always exists.

What consensus bounds beside the fee floor:

- **The size of a block.** A block may declare at most 4 times the median size of the previous 5,040 blocks on its own chain, and never less than **32,000,000 bytes** (C25 states the rule exactly: the window always has 5,040 slots and those before the genesis block count as size 0, so the limit cannot rise before height 2,521; the lower median; saturation). A header that declares more is refused before the block is fetched, and a block must have the size its header declares. The limit is computed from headers alone, so every node agrees on it; no node setting changes it. The signature-check limit follows it: one check per 141 bytes of the limit.
- **What a block's scripts cost.** The scripts of one block may be charged, in total, at most 2 `cu` for each byte of the block's size limit: 64,000,000 `cu` at 32,000,000 bytes. The total is the sum, over the block's transactions, of the script term of $L(\text{tx})$. It is tied to the block size limit in the same way as the signature-check limit (one check per 141 bytes), and like that limit it does not depend on the block's own size. Because a script's charge is read from the transaction before anything runs, a block over the budget is rejected without a coin being read or a script executed, and the block assembler counts the same total when it builds a block. The ratio is the byte charge: a block's scripts may be charged at most what a full block is charged for its bytes. A block at the size limit that does nothing but check signatures at the signature-check limit uses 210 / 141 = 1.49 `cu` per byte, so honest blocks fit with a third to spare; a standard payment uses 256 `cu` in 287 bytes, 0.89 per byte. Without the budget, a 32 MB block could hold some 300,000 small inputs each charged the per-script cap of 1,000,000 `cu`, about an hour of validation on one core at the measured 12 to 264 ms per million `cu`; with it, a block's scripts take at most about 17 seconds of one core. At 100,000 standard payments a second, a two-minute block is 3.4 GB, its scripts cost 3.1 billion `cu` and the budget is 6.9 billion: the budget grows with the block size limit, so the share an honest block uses, 45%, is the same at every size.
- **Each transaction.** C06's 256 inputs and 256 outputs, the output and witness framing limits and the coinbase limits. A transaction has no size ceiling of its own: it can never be larger than the block that holds it.
- **Each script.** `MAX_INVOCATION_COST` per invocation, and the VM's element, stack and byte limits.
- **The fee burn.** Half of the fees after the token burn (C16), which holds for every block, including one whose transactions are the miner's own.

$S_{\text{quad}}$ no longer enters any rule of these profiles; it remains in the profile record and in the development profile's frozen floor. After an opcode extension the EMA still uses the frozen `C_account`.

### 3. The subsidy index

$$I_n = \frac{S_n}{S_{\text{ref}}} \cdot \frac{\bar W_{n-1}}{W_{n-1}}$$

is the subsidy a block pays per unit of parent work, relative to the reference subsidy $S_{\text{ref}}$ per unit of **reference work** $\bar W$. Amounts in atoms are scaled by $\sqrt{I_n}$. It needs no new `MonetaryState` field: $S_n$, $W_{n-1}$ and $\bar W_{n-1}$ are all in the parent record, which for the next block is the state of the chain tip. Fees miners keep are not counted: there is no fee EMA and no clamp.

**The reference work moves** (owner decision 2026-12-11). $\bar W_{n-1} = \texttt{ref\_work\_acc} \gg k_{\text{ref}}$ is the carried average of per-block work over about $2^{k_{\text{ref}}}$ blocks (two years), the same number the tail is paid against. The tail is $T = T_g\sqrt{W/\bar W}$; the index contains the inverse ratio, $\sqrt{\bar W/W}$. When work jumps, the tail rises and indexed amounts fall by the same factor, and both return to their resting values as the average catches up. An earlier form measured work against a constant fixed at genesis; under it a permanent rise in mining efficiency lowered every indexed amount permanently, and nothing brought it back. The fixed anchor and the per-network anchor table are deleted.

**The index reads 1 at launch.** $S_{\text{ref}}$ is the subsidy of a network's first block under launch conditions: the first bootstrap payment $R_0 \gg k_{\text{boot}} = 10{,}013{,}580.322265$ XPI plus the genesis tail $T_g = 2{,}400{,}000$ XPI, that is $12{,}413{,}580.322265$ XPI or 12,413,580,322,265 atoms. It is derived from those constants, not stored. At genesis $\bar W = W_g$, so in block 1 of a chain mined at $W_g$ the index is exactly 1.

**One function.** With `x` an amount in atoms at launch:

```text
indexed(x, round) = isqrt or ceil_isqrt( floor( floor(x² · S · W̄ / W) / S_ref ) )      exact, u384
```

Three amounts are read through it, each from one named launch constant:

| Amount | Launch value | Rounding | Function |
| --- | --- | --- | --- |
| Base rate of the fee floor (consensus, section 5); the relay rate of a quiet chain is 4 times it (policy, section 4) | 3,700 atoms per 1,000 `cu` (`FEE_FLOOR_BASE_PER_KCU`); relay 14,800 | up, never 0 | `fee_floor_base_rate` / `FeeFloorBaseRate` |
| Dust limit (consensus, C14c) | 10,000 atoms (`DUST_LIMIT`) | up, never 0 | `indexed_dust_limit` / `IndexedDustLimit` |
| Coin rent per block per coin (consensus, C16b) | 1 atom (`RENT_ATOMS_PER_BLOCK`) | up, never 0 | `indexed_rent_per_block` / `IndexedRentPerBlock` |

Rent is carried as atoms times $2^{32}$ so that it does not round to zero or move in whole-atom steps when the index is below 1. The number of blocks an amount pays for is `floor(atoms · 2^32 / rent)`, rounded down (`indexed_rent_lifetime` / `IndexedRentLifetime`). All three are read from the committed `MonetaryState` of the parent of the block they apply to, so every node computes the same integers; that is what lets the fee floor, the dust limit and the rent be consensus rules. The fee floor adds a term for how full the block is (section 5); the dust limit and the rent do not.

*Launch dust limit.* The launch value of 10,000 atoms is the owner's decision. It is `dust_limit` in `LaunchMonetaryProfile` (`src/lotus_v2/monetary.cpp`) on the node branch `feat/consensus-fee-floor`; `staging/testnet-reset` still holds 546 until that branch is merged.

**Range.** The carried average includes the tip's own work, so $\bar W / W \ge 2^{-k_{\text{ref}}}$ and the tail is at most $T_g \cdot 2^{k_{\text{ref}}/2}$. With the bootstrap spent the index factor is therefore never below about 0.016 on mainnet: the base rate never falls under 61 (a relay rate of 244), the dust limit never under about 164 atoms.

**What a change in work does** (mainnet constants, quiet chain; relay fee of the standard payment / rent per coin per year / dust limit, in atoms; `docs/lotus/tools/index_sim.py` with the 10,000-atom dust limit):

| Work per block from block 1 | At once | 1 month | 6 months | 2 years | 5 years |
| --- | --- | --- | --- | --- | --- |
| Steady | 12,284 / 262,800 / 10,000 | 12,261 / 262,247 / 9,979 | 12,132 / 259,510 / 9,875 | 11,687 / 250,004 / 9,514 | 10,873 / 232,551 / 8,849 |
| × 100 | 2,036 / 43,504 / 1,656 | 3,563 / 76,155 / 2,898 | 6,408 / 137,062 / 5,216 | 9,575 / 204,814 / 7,794 | 10,478 / 224,144 / 8,530 |
| × 10 | 4,629 / 98,963 / 3,766 | 5,233 / 111,900 / 4,259 | 7,165 / 153,230 / 5,831 | 9,791 / 209,391 / 7,968 | 10,515 / 224,923 / 8,559 |
| ÷ 10 | 36,188 / 774,168 / 29,459 | 35,455 / 758,449 / 28,861 | 32,045 / 685,553 / 26,087 | 22,862 / 489,050 / 18,610 | 13,885 / 297,004 / 11,302 |

The slow fall under steady work is the bootstrap decaying.

**`index_tail` prices nothing.** The profile constant $T_{\text{idx}} = 7{,}000$ XPI (`index_tail`) was once the divisor of the index. It stays in the profile, unchanged, where it selects the rule set and is part of the profile's identity; its value enters no price.

**Testnet.** Each network's $W_g$ is the work of its own genesis target, and the chain parameters refuse to build a network where the two differ. Testnet starts from the target `0x1d050000` ($W_g = 858{,}993{,}459$) and follows the same difficulty rule as mainnet with no exception ([P04](header-and-mining.md)), so its index also reads 1 at its first block. (Pending in the node: `staging/testnet-reset` still has the earlier testnet, target `0x1d00ffff` with a minimum-difficulty exception; the change is on `fix/launch-parameters`, not yet merged.)

| Item | Indexed |
| --- | --- |
| The base rate of the fee floor (C14b), and with it the relay fee rate (policy) | by $\sqrt{I_n}$, from the parent's state; for relay, from the state of the chain tip |
| The fullness term of the fee floor | no: it is two subsidies spread over the block's capacity, so it follows the subsidy itself |
| The dust limit, for every native output, coinbase outputs included (C14c) | by $\sqrt{I_n}$, from the parent's state |
| Coin rent (C16b) | by $\sqrt{I_n}$, from the parent's state |
| Token burn (C14a) | twice the indexed dust limit (node branch `feat/consensus-fee-floor`; fixed at 1,092 atoms per token output on `staging/testnet-reset` until it is merged) |
| $E_n$, the `cu` schedule, the block's capacity | no (they measure capacity, not price) |

**Design goals.** With these rules:

- **G1, ordinary use stays cheap, stated in `cu`.** A transaction pays for its cost and nothing else. On a quiet chain the relay rate is $14{,}800\sqrt{I}$ atoms per 1,000 `cu`, so the standard 1-in/2-out keyhash payment (830 `cu`, 287 bytes) pays $12{,}284\sqrt{I}$ atoms: 12,284 atoms (0.012284 XPI) in mainnet block 1, where $I = 1$, and 5,402 atoms at steady work once the bootstrap is spent (`fee_vectors.json`, before any discount for coins spent). A bare-key payment (748 `cu`, 251 bytes) pays $11{,}071\sqrt{I}$. The fee rises with how full blocks are, and slowly at first: at 32 MB a block a quarter full, some 19,000 standard payments, asks 40% more than an empty one.
- **G2, block space has a price that rises with use.** The fee floor's rate grows with the ninth power of the block's fullness: negligible below a quarter, 200 times the base at a half at 32 MB, and two whole subsidies in fees for a full block ([section 5](#5-consensus-fee-floor-and-coinbase-size)). A miner pays it too: half of every fee burns, so a miner's own padding costs it half the floor.
- **G3, no block owes a burn and a valid block always exists.** The floor is owed by each transaction. A coinbase-only block owes nothing, and from any set of transactions a miner can take the best-paying ones up to the point where the next no longer covers the floor; that selection is one function, the same one validation uses. Liveness does not depend on the tail or on `ema_block_cost`.
- **Atom constants are not rescaled.** The tenfold issuance scale of 2026-12-05 leaves `MIN_FEE_PER_KB`, $E_{\min}$ and the price shifts as they were. The dust limit and the stake amounts were set afterwards (C14c, [P06](issuance-and-time.md)). They were sized for an XPI worth about 2 cents; the simulation puts XPI near 1 cent at a billion users on the accepted set, so the atom amounts already mean what they were designed to mean. The relay fee is not set by any of them: it is anchored by the reference subsidy, so that a payment costs about 0.012 XPI at launch ([above](#3-the-subsidy-index)), and the earlier question of a 700 or a 7,000 XPI `index_tail` no longer bears on what a payment costs.

### 4. Relay and wallet fee policy (not consensus)

This section is policy. It is what the reference node asks before it accepts a transaction into its mempool or relays it, what it publishes for wallets, and what its own wallet pays. It is built on the consensus fee floor of [section 5](#5-consensus-fee-floor-and-coinbase-size): relay asks four times the floor at recent fullness, so that a transaction a node accepted still clears the floor of the block that takes it when blocks are fuller than they were. A transaction that pays less than the relay fee, down to the floor of its block, is valid in a block, and a miner may include it.

**Recent fullness.** A node measures how full blocks have been from headers alone:

```text
R = 2 × floor( (sum of the sizes the last 8 headers declare, ending at the tip) / 8 )
```

in cost units, the 2 `cu` that every byte is charged. Blocks before genesis count as size 0. It is no new state: a node that joined from a snapshot has it as soon as it has eight headers.

**The rates.** Two integers per chain tip, in atoms per 1,000 `cu`, from the floor of section 5 evaluated for the next block at block cost `R` (`M` and `D` as defined there, with the tip as parent and the next block's size limit):

```text
rate       = max(1, floor(4000 · M / D))        the relay rate
floor_rate = ceil(1000 · M / D)                 the floor rate
```

On a quiet chain `R` is near 0, `floor_rate` is the base rate and `rate` is four times it: 3,700 and 14,800 at launch conditions, that is 14.8 atoms per `cu`, of which the burned half comes to 7.4.

**The fee.** A transaction owes its token burn, plus its cost at the relay rate, less a discount when it removes coins from the set, and never less than its cost at the floor rate, in exact integers:

```text
T_tok     = 2 × dust × n                                   n = token outputs created (C14a)
cost_fee  = ceil(C_tx · rate / 1000)
floor_fee = ceil(C_tx · floor_rate / 1000)
discount  = dust × max(0, coins_spent − coins_created)
fee       = T_tok + max(floor_fee, cost_fee − discount)
```

$C_{\text{tx}} = L(\text{tx})$ is the transaction's cost, and `dust` is the [indexed dust limit](#3-the-subsidy-index). `coins_spent` counts the inputs that spend a coin (kinds `01` and `04`; a coinbase input and a mint input spend none) and `coins_created` the outputs that are not burns. A payment that spends one coin and creates two gets no discount; a consolidation gets the dust limit back for every coin it removes, but never pays less than the floor, which is a quarter of its cost fee on a quiet chain. `T_tok` is burned in full, outside C16's 50% split, and is not discounted. A node refuses a transaction that pays one atom less. One rule is applied on every submission path: peers, `sendrawtransaction`, `testmempoolaccept`, the batch RPCs, the node's wallet and Chronik broadcast. The fee is checked for each transaction on its own fee: a child's fee does not pay for its parent, in the mempool or in a block.

At launch conditions the standard payment owes 12,284 atoms. A 100-input keyhash consolidation into one output costs 61,922 `cu`, a cost fee of 916,446 atoms; its discount of 990,000 atoms exceeds that, so it owes the floor, 229,112 atoms.

**The ten-tip window.** Each tip has one pair of rates. Over the last 10 blocks ending at the tip, a node publishes the highest of each and accepts the lowest. A fee computed from published rates therefore stays acceptable while the block it was computed on is among the last 10, on the same branch or one that forked from it inside the window: a wallet does not have to race the next block. The dust limit used in the discount is selected the other way, because a larger one lowers the fee: the node publishes the tip's and accepts the highest of the window. A node that holds fewer than 10 states (one that joined from a snapshot) uses the ones it holds.

**Publication.** A node publishes the rates with the height of the tip they were computed on:

- RPC `getfeerateinfo`: `indexed_feerate_per_kcu` (the relay rate to pay, the highest of the window), `floor_feerate_per_kcu` (the floor rate to use with it), `indexed_feerate_height`, `recent_block_cost` (`R`) and `block_cost_capacity` (`K` of section 5), with `dust_limit` and the rent (`rent_atoms_per_block_q32`, `rent_min_blocks`, `rent_max_blocks`) of the next block. `indexed_feerate_accepted_per_kcu`, `floor_feerate_accepted_per_kcu` and `indexed_dust_limit_accepted` report what the node itself accepts, for diagnosis.
- RPC `getblockmonetarystate`: `next_fee_floor_base_per_kcu`, the base rate of the block after the one named, and `next_subsidy`: with the capacity, everything a caller needs to compute a block's floor itself.
- Chronik `GET /status`: `fee_rate { atoms_per_kcu, height }`, absent when the node cannot price, with the dust limit, the rent and the coin lifespan beside it. It does not yet carry the floor rate; a client that needs the discount's lower bound reads it from the RPC.

The [client changes](../client-changes-testnet-reset.md) list every field. The fee RPCs report no other schedule: `estimatefee`, `estimatesmartfee` and `getmempoolinfo` report the mempool's own minimum.

A wallet reads the two rates and the dust limit, computes the fee and pays exactly that. A node that asks more refuses with `indexed-fee-too-low` and the debug text `required=<atoms> paid=<atoms> rate=<atoms per 1,000 cu>`.

**The cap on a broadcast.** A node that submits a transaction on a caller's behalf (Chronik `/broadcast-tx` and `/broadcast-txs`, RPC `sendrawtransaction` and `submitrawtxbatch` when the caller names no maximum, and the node wallet's own funding) accepts a fee up to 100 times the fee the node requires for that transaction and refuses a larger one as `max-fee-exceeded`. A caller that names its own maximum is held to it.

**What was removed.** The relay rate no longer reads `ema_block_cost`: the terms $\max(E, E_{\min})$ and $2^{S_{\text{linear}}}$ are gone from it, and so is the fixed one-quarter clamp on the discount, which is now the floor itself. The rate is four times an indexed base rate that is rounded up, so it moves in steps of 4.

**Residuals.** The accepted rates are the lowest of ten tips and `R` averages eight blocks, so relay follows a sudden rise in fullness slowly: one half-full block among quiet ones barely moves it. A transaction admitted at a quiet rate can therefore be below the floor of a fuller block; the block assembler leaves it out until blocks are emptier, and it stays in the mempool. A step in mining efficiency lowers $I$ and so every indexed amount, by up to the square root of the step, and the moving reference brings them back over about two years.

### 5. Consensus fee floor and coinbase size

Owner decisions of 2026-12-11. Both are consensus on every profile that uses the subsidy index (mainnet, testnet, and regtest with `-regtestlaunchissuance`). The development profile keeps its own rules ([development profile](../development-profile.md)).

**The floor.** Every transaction of a block other than the coinbase pays, beyond its token burn, at least its cost at a rate that the block's whole cost fixes:

```text
capacity      K = 2 cu × block size limit                 (C25; the same number as the script budget)
block cost    C = the sum of C_tx over the block's transactions other than the coinbase
fullness      f = C / K
floor rate      = base + (2 · S / K) · f^9                atoms per cu
```

`S` is the block's subsidy, read from the parent's state, and `base` is 3.7 atoms per `cu` at launch, scaled by the [index](#3-the-subsidy-index). The second term is negligible until a block is well filled. Summed over a block, the floor fees are `base · C + 2 · S · f^10`: a full block's transactions pay two subsidies between them.

**Exact integers.** With `base` in atoms per 1,000 `cu`:

```text
base = max(1, indexed(3700, up))                          FeeFloorBaseRate / fee_floor_base_rate
K    = 2 · block_size_limit
M    = base · K^10 + 2000 · S · C^9
D    = 1000 · K^10

a transaction of cost c and fee F, creating n token outputs, is valid in the block only if
    F − T_tok ≥ ceil(c · M / D)            equivalently   (F − T_tok) · D ≥ c · M
```

The arithmetic is in whole integers of unbounded width; nothing is rounded but the final quotient, which rounds up. There is no fixed-point step and no floating point. `block_size_limit` is the size limit of the block being checked (C25), which headers alone fix.

**What is counted.** `C` is the cost of the transactions that pay fees. The header, the coinbase and the block's framing are not counted, so a block with no transactions has `C = 0` and owes nothing, and a miner cannot be priced out of its own coinbase. Every other transaction counts and owes the floor, whatever it does: an ordinary spend, a token mint, and a spend of an expired coin (input kind `04`) alike. The floor is checked against each transaction's own fee, so a child's fee does not cover its parent's.

**Monotone.** `M` does not fall when `C` rises, and `D` does not depend on `C`. So what a given transaction owes never falls when a transaction is added to its block and never rises when one is removed. Two consequences are relied on. A block that is valid stays valid when its lowest-paying transaction is taken out. And from any set of transactions, sorted by `(F − T_tok) / c` from the highest, the prefixes that meet the floor are exactly those up to some length, because a longer prefix has both a higher floor and a lower-paying last member.

**One function.** The same function, `FeeFloorFor` in the node and `fee_floor` in the reference model, gives `M` and `D` to block validation, to the block assembler and to relay. The assembler takes the longest prefix, in that order, whose last member meets the floor at the prefix's cost (`SelectAtFeeFloor`), and then drops any transaction whose parent was dropped. Both of the node's template builders use it, so `getblocktemplate` and the built-in mining pool never offer a block that validation refuses, and a miner that has nothing paying the floor mines an empty block. The selection is not repeated after descendants are dropped, so a template can hold slightly fewer transactions than the most the floor allows.

**No way around it.** The floor is a block rule: a block that holds a transaction below it is invalid (`bad-txns-fee-below-floor`) whoever made it and however it reached the node. There is no exemption for a miner's own transactions. A transaction's fee is its inputs less its outputs, so fee priority set by `prioritisetransaction` does not count towards it.

**What it costs to fill a block.** $S = 12{,}413{,}580$ XPI and `base = 3,700`, the values of mainnet block 1; the standard payment costs 830 `cu`. "Relay fee" is what a node asks of that payment when recent blocks have been this full. Half of the block's fees burn, so the last column is also what a miner pays to fill a block with its own transactions.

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

`C` may exceed `K` when a block's scripts are costly, and the same formula applies there.

**Padding by a miner.** The steep exponent leaves a half-full block cheap. To raise the block size limit a miner must move the median of 5,040 blocks, which takes 2,521 blocks above the size it wants the median at, and the limit is 4 times the median. Holding blocks half full doubles the limit; at the floor that costs a miner 12,182 XPI a block at 32 MB, 13,973 at 1 GB and 18,413 at 3.4 GB, or 2.5, 2.8 and 3.7 subsidies over the 2,521 blocks. Holding them full, which quadruples the limit, costs one subsidy a block. A miner that leaves the 32 MB minimum only needs blocks above 8 MB, a quarter full, at 41 XPI a block. The floor therefore prices sustained full blocks heavily and half-full blocks lightly; what limits growth at up to a doubling every 2,521 blocks is the median rule (C25), and a miner needs most of the blocks to use it.

**A maximum coinbase size.** A coinbase pays no fee, so the floor cannot price its bytes; consensus caps its plain serialized size at **10,000 bytes** (`bad-cb-size`). It is one constant, `MAX_COINBASE_BYTES`, which also limits a sealed-header announcement, since that message carries the coinbase. A coinbase of 10,000 bytes holds about 200 native key outputs, so the size, not the 256-output limit, bounds the payouts of one block. `getblocktemplate` and the built-in mining pool refuse to build a larger coinbase and say so; a pool with more payouts than fit pays the rest in later blocks.

**Vectors.** `tools/lotus-v2-reference/vectors/fee_vectors.json` (schema `lotus/fee-vectors/8`; the node's copy, byte for byte, is `src/test/data/fee_vectors.json`) carries `fee_floor_vectors`: for each state, the block size limits 32 MB, 1 GB and 3.4 GB and a range of block costs, the integers `M`, `D`, the floor rate and what transactions of several costs owe. `rate_vectors` and `fee_rule_vectors` pin the relay rates and the relay fee, and `vectors` whole transactions. The reference model's `fee_floor`, `indexed_fee_rate`, `relay_floor_rate` and `relay_fee` and the node's `FeeFloorFor`, `IndexedRelayRates` and `IndexedRelayFee` are checked against each other row for row, and randomized blocks are run through both implementations of the block rule.

## Parameter manifest to freeze

| Family | Required named parameters / constraints |
| --- | --- |
| Wire framing | `MAX_INPUTS = MAX_OUTPUTS = 256` (frozen in C06; equal to the loop bound, carried in `u16` count fields), `MAX_BLOCK_TXS = 33,554,432`, `MAX_MINTS`, and the block size limit (4 times the median size of the previous 5,040 blocks, at least 32,000,000 bytes; C25 and [section 2](#2-rolling-integer-ema_block_cost-e_n-and-what-bounds-a-block)). No `MAX_TX_BYTES` exists: a transaction has no size ceiling of its own |
| Output/authorization | `MAX_OUTPUT_BRANCHES = 16`, `MAX_OUTPUT_PATHS = 16` (implied `MAX_PATH_BRANCHES = 16`, `MAX_OUTPUT_BYTES = 844`, `MAX_NATIVE_COIN_BYTES = 917`, both for a `HAS_STATE` output; 812 and 885 without state. `MAX_COIN_BYTES = 10,085` is P02's bound over all coins, including those holding a legacy output), `MAX_BRANCH_PROOF_DEPTH = 64` |
| VM | `MAX_SCRIPT_BYTES`, `MAX_ARGUMENTS`, `MAX_ELEMENT_BYTES` (working value 8192), `MAX_STACK_ITEMS`, `MAX_ALTSTACK_ITEMS`, `MAX_VM_BYTES`, `MAX_AST_DEPTH`; loop depth=2 and generic bound=256 |
| Cost | Frozen accounting schedule and extension enforcement schedule ([cost schedule](#cost-schedule): 1 `cu` = one reference hash, 2 `cu` per wire byte), `MIN_FEE_PER_KB = 1000` atoms per 1000 bytes (the development profile and the fixed floor of a node's mempool only), the fee floor's base rate of 3,700 atoms per 1,000 `cu`, its exponent 10, the relay multiple 4 (policy), `MAX_COINBASE_BYTES = 10,000`, `MAX_INVOCATION_COST`, shift parameters ($w = 10$, $E_{\min} = 2^{34}$, $S_{\text{linear}} = 32$, $S_{\text{quad}} = 32$) and initial $E_0 = 2^{34}$ |
| Time/chain | `COINBASE_MATURITY`, `POW_LIMIT`, ASERT anchor and half-life (working value 172800 s), timestamp/future-eligibility rules |
| Money | 100-byte `MonetaryState` initial values ($R_0 = M_{\text{boot}}$, $T_0$, $W_{-1}$, $E_0$), bootstrap shift ($k_{\text{boot}} = 22$), tail anchors ($T_g$, $W_g$, averaging shift $k_{\text{ref}} = 19$; no tail bounds), index anchor ($T_{\text{idx}}$), per-amount limit (`MAX_MONEY = 2^62` atoms, C16a), with values in the [issuance calibration](../research/plans/lotus-v2-issuance-calibration.md) ($k_{\text{boot}}$, $R_0$, $T_g$, $k_{\text{ref}}$ approved 2026-12-05 as starting values; $W_g$ and C16a recommended; $E_0$ approved in P05), `DUST_LIMIT` (10,000 atoms at launch, C14c), the token-output burn multiple (C14a), the coin lifespan (`min_blocks`, `max_blocks`, rent of 1 atom per block; C16b), zero genesis issuance; Avalanche payout profile (P06) |
| Identity | `ChainID`, header/transaction versions, exact genesis bytes/hash, network/address/seed/directory configuration |

Represent constants in a versioned machine-readable manifest, not scattered daemon defaults. Its byte grammar and digest must be fixed before freezing; a JSON file with unspecified number/string canonicalization is not yet a consensus hash preimage. An outer release manifest can hash the exact canonical parameter-file bytes without making its own digest part of those bytes.

Feasibility constraints matter as much as maxima: a useful two-level covenant must fit its invocation budget; every valid `Output` ($\le 844\text{ bytes}$) fits well inside `MAX_ELEMENT_BYTES` (8192) for `UTXOOUTPUT` / `OUTPUTRECORD` introspection; total stack memory must cover legal individual elements; and bounded parser allocations must prevent out-of-memory conditions on rejected inputs before block validation runs.

## Calibration procedure

Before freezing the numerical mainnet shift constants ($w, E_{\min}, S_{\text{linear}}, S_{\text{quad}}$) and primitive `cu` schedule, measure scalar worst permitted operands, including each crypto algorithm, wide math, LOG's fixed 64 rounds, hashing, copying and proof handling, as ratios to the reference hash. Fit integer weights by the rule in the [cost schedule](#cost-schedule), and validate the relay price shifts against economic and hardware stress simulations. How fast a validator must be is a separate requirement, checked by the design-load benchmark, not by the weights.

The measurements are in [Lotus resource calibration](../research/plans/lotus-v2-resource-calibration.md); the approved values, restated in the reference-hash unit, are in [Lotus resource pricing](../research/plans/lotus-v2-resource-pricing-research.md).

A separate named development profile may choose smaller values for fixtures. Its name and ChainID must differ from production, and passing it must not be represented as mainnet capacity qualification. No development value is adopted by this packet merely to make the checklist green.

Implementation can begin on the parameterized parser/evaluator, unified `cu` cost algebra, and the fee burn and relay fee before final constant calibration. Mainnet readiness cannot. This separates a real implementation dependency from a launch dependency without pretending either is complete.

**Liveness (G3).** Since 2026-12-06 no block owes a burn, so a valid coinbase exists for every block at every tail: the coinbase may claim anything from zero up to the subsidy plus the unburned half of the fees. Liveness is unconditional in this respect. The earlier analysis, which bounded $E_n$ by the decayed sum of past burns and gave the burn $D^*(T_n)$ below which a coinbase-only block could still pay its floor from the tail, applied to the retired burn floor and is kept only in the research notes ([resource pricing](../research/plans/lotus-v2-resource-pricing-research.md)). What remains true of the average is the update's own bound, $E_{n+1} \le \max(E_n, C_{\text{block}})$, so $E_n \le \max(E_0, \text{largest accepted } C_{\text{block}})$, and a block that would carry $E_{n+1}$ past `u64` is invalid. Coinbase output amounts use fixed-width encoding, so changing the claim does not change its serialized length.

---

## References

1. **[Chancellor 2026]** Shammah Chancellor, *"Adaptive PoW Monetary Policy Without Oracles: A Constructive Mechanism for Pseudo-Stability via Work-Coupled Tail Emission and Burn"*, Lotus Network Technical Paper, 2026.
2. **[Buterin et al. 2019]** Vitalik Buterin, Eric Conner, Rick Dudley, Matthew Slipper, Ian Norden, and Abdelhamid Bakhta, *"EIP-1559: Fee market change for ETH 1.0 chain"*, Ethereum Improvement Proposals, April 2019.
3. **[Roughgarden 2020]** Tim Roughgarden, *"Transaction Fee Mechanism Design for the Ethereum Blockchain: An Economic Analysis of EIP-1559"*, `arXiv:2012.00854`, December 2020.
4. **[Nakamoto 2008]** Satoshi Nakamoto, *"Bitcoin: A Peer-to-Peer Electronic Cash System"*, October 2008 (`https://bitcoin.org/bitcoin.pdf`).
5. **[Lombrozo, Lau, & Wuille 2015]** Eric Lombrozo, Johnson Lau, and Pieter Wuille, *"BIP 141: Segregated Witness (Consensus layer)"*, Bitcoin Improvement Proposals, December 2015.
