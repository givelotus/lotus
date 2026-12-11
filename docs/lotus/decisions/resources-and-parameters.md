# Resource soundness and parameter selection

Decision packet P05. **Candidate cost algebra specified for D08** (unified Cost Units `cu`, transaction cost $C_{\text{tx}} = L(\text{tx})$, rolling integer `ema_block_cost` $E_n$, and a relay fee priced from them); **the `cu` unit, primitive weights and shift constants ($w, E_{\min}, S_{\text{linear}}, S_{\text{quad}}$) are approved ([cost schedule](#cost-schedule)); a transaction's cost is its bytes and its scripts and nothing else ([linear base cost](#unified-cost-units-cu-and-transaction-linear-base-cost-ltexttx)); fees are a mempool matter (owner decision 2026-12-06): consensus burns half of a block's fees ([C16](../consensus.md)) and enforces the token burn (C14a), and the price of a transaction's cost, indexed by the square root of the subsidy per unit of work ([subsidy index](#3-the-subsidy-index)), is [relay policy](#4-relay-and-wallet-fee-policy-not-consensus), with no block burn floor; the weights still need a ratio cross-check on a second machine before genesis freeze**. The cost schedule, the structural limits and the `ema_block_cost` update are consensus, even where their motivation is protection of a daemon, and no post-genesis vote or hardware benchmark may change them implicitly. The fee a node asks for relay is not consensus, and this packet says which is which wherever both appear.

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

The launch profiles (mainnet, testnet, and regtest with `-regtestlaunchissuance`) charge every transaction `L(tx)` under this schedule. The development profile keeps its stand-ins ([development profile](../development-profile.md)). The points below are what the node does where this packet leaves a choice. `L(tx)` is consensus on those networks in two ways: it decides whether a transaction has a cost at all (the invocation limit), and it sums to the block cost that the committed `ema_block_cost` follows. What a transaction must pay for that cost is relay policy.

- **The script term is static.** A script's charge in `L(tx)` is its structural charge of 1 `cu` per byte plus the size-pass charge of its instructions, computed from the script, the sizes of its arguments and the transaction's own outputs. Nothing is executed and no coin is read to price a transaction, so `L(tx)` is known before any signature is checked and is the same on every path that computes it: block validation, the mempool, block templates, and a node verifying history backwards from a snapshot. A script that always succeeds because it holds an unassigned opcode is charged its structural bytes only.
- **Every transaction that parses has a cost.** A script that is malformed, or whose static charge exceeds `MAX_INVOCATION_COST`, is charged its bytes ([above](#unified-cost-units-cu-and-transaction-linear-base-cost-ltexttx)) and fails when the node comes to run it: the mempool refuses the transaction and a block holding it is invalid. The one exception is the redeem script of a legacy coin, which the VM never runs.
- **`MAX_INVOCATION_COST` is 1,000,000 `cu`**, per invocation, in the node and in the reference model's approved profile (`resources.INVOCATION_CAP`). The `2^22` that the calibration first suggested was not adopted; the value is still an open parameter of this packet.
- **Transactions in the inherited serialization** (any version other than 7) run no VM script. They are charged 2 `cu` per byte of the serialization they actually travel in, plus 210 `cu`, one signature check, for every input.
- **A spend of a legacy coin runs no VM script**, whichever serialization spends it. This packet does not price the inherited interpreter. In a version-7 transaction a legacy pay-to-key-hash coin is spent by a witness with an empty script, charged **210 `cu`**, one BIP340 verification, and a legacy pay-to-script-hash coin by its redeem script, charged 1 `cu` per byte. **Open:** a legacy script with several signature checks is undercharged by this; either price the inherited interpreter's signature checks or bound them before genesis freeze.
- **The coinbase** is charged for its bytes like any transaction (it reveals no script), and its cost counts in the block's cost. It is bound by the same limits as every transaction: at most 256 outputs, at most 1 MB serialized, and at most 8,192 bytes of coinbase data (100 bytes of `scriptSig` in the inherited serialization).

**A node that joined from a UTXO snapshot.** Block validation and block-template construction need only the parent state, so such a node validates blocks and builds templates as soon as it has its snapshot. The relay fee needs no more: it is priced from the `MonetaryState` of the chain tip alone ([below](#4-relay-and-wallet-fee-policy-not-consensus)), which the node holds as soon as it follows the chain. It publishes the same rate and asks the same fee as a node that has the whole history. The earlier relay rule read a state `COINBASE_MATURITY` blocks below the tip, and a node that did not hold it accepted no transactions; that wait is gone with the rule.

## Relay fee and the coinbase claim

Here a “sat” means one native atom, `10^-6 XPI`; it does not mean `10^-8 XPI`. What a node asks before it accepts or relays a transaction is **relay policy, not consensus** (owner decision 2026-12-06): a node may ask more, and a block is valid whatever its transactions paid ([C14b](../consensus.md)). The fee is the transaction's cost at one rate that the node computes per chain tip and publishes ([section 4](#4-relay-and-wallet-fee-policy-not-consensus)).

There is no separate byte fee. The earlier policy asked the larger of a cost price and an indexed fee per serialized byte, the second read from the state `COINBASE_MATURITY` blocks below the tip. The byte term never bound for any ordinary transaction, because every wire byte is already charged 2 `cu`, and it was the only part of the fee that needed a state other than the tip's. It is removed. `MIN_FEE_PER_KB = 1000` atoms per 1,000 bytes stays in the profile for the development rules and as the fixed floor of a node's mempool.

**What consensus requires of fees.** Three things, and nothing else:

1. **Conservation** ([C14](../consensus.md)): a transaction's native outputs do not exceed its native inputs. The difference, zero included, is its fee.
2. **The token burn** (C14a): the fee is at least `2 × DUST_LIMIT` per token output created. That amount is burned in full.
3. **Half of the rest is burned** (C16). With `F` the block's total fees, `T_tok` its token burns, `G = F - T_tok`, expiry bounty `Bounty` from [C16](../consensus.md#expiry-sweep), `BurnedFees = ceil(G/2) - Bounty` and actual coinbase output sum `C`:

```text
C <= S + floor(G/2) + Bounty
U  = S + floor(G/2) + Bounty - C        the underclaim, burned
```

There is no required underclaim: `U_required = 0`. The coinbase has no fee-paying inputs and pays nothing for itself; the miner is not billed for the coinbase, the header, the transaction count, the transaction-frame prefixes, the transaction tree, the state root or the header hashes (owner decision 2026-12-05), and no burn follows the block's cost (owner decision 2026-12-06). A miner may claim less than the entitlement, and whatever it leaves is burned. Explicit burn outputs are counted separately. Coinbase payout distribution, including Avalanche-selected payouts, divides the claim and never increases it. Genesis is a fixed manifest block with zero native issuance and is exempt from recurring fee/EMA rules; P02 defines that initialization boundary.

The earlier rules are retired on every profile that uses the subsidy index. They were a per-transaction byte-fee floor of one atom per serialized byte checked in the block, a coinbase byte charge `K` of one atom per byte of `len(coinbase) + 134 + 4 + frame prefixes`, and a required underclaim `U_required = max(K, max(0, R - BurnedFees))` against the block burn floor `R` of [section 2](#2-rolling-integer-ema_block_cost-e_n-and-what-bounds-a-block). The development profile is frozen with them ([development profile](../development-profile.md)).

## Transaction cost, block cost and what bounds a block

Structural framing bounds (C06's 256 inputs and 256 outputs, `MAX_OUTPUT_BRANCHES = 16`, `MAX_OUTPUT_PATHS = 16`, `MAX_ELEMENT_BYTES = 8192`, `MAX_SCRIPT_BYTES`, `MAX_ARGUMENTS`, `MAX_STACK_ITEMS`, etc.) are enforced before allocation so parsers never allocate unbounded buffers. A transaction's size is priced, for relay, by its cost, which grows in proportion to its bytes and scripts. A block is not priced by consensus at all: it is bounded by the maximum block size and the structural limits ([section 2](#2-rolling-integer-ema_block_cost-e_n-and-what-bounds-a-block)), and its cost only feeds the rolling average that relay policy reads.

### 1. Transaction cost $C_{\text{tx}}$

A transaction's cost is its linear cost and nothing more:

$$C_{\text{tx}} = L(\text{tx}) = 2 \cdot \text{bytes}(\text{tx}) + \text{the static charge of every script it reveals}$$

There is no surcharge that grows with a transaction's size (owner decision 2026-12-11). An earlier form added $(L \cdot L) \gg S_{\text{tx\_knee}}$ with $S_{\text{tx\_knee}} = 18$, which was 2 `cu` on a standard payment and 14,626 `cu` (24%) on a 100-input keyhash consolidation; it charged a consolidation, which shrinks the coin set, more than the same inputs spent one by one. Examples: the standard 1-in/2-out keyhash payment costs 830 `cu`, a 2-in/2-out keyhash payment 1,448, and a 100-input keyhash consolidation 61,922; with bare-key scripts 748, 1,284 and 53,722. Each further keyhash input adds 618 `cu`. The profile record keeps a `tx_knee_shift` field, unused, because the profile digest encodes it.

### 2. Rolling integer `ema_block_cost` ($E_n$) and what bounds a block

Let $C_{\text{block}}$ be the sum of $C_{\text{tx}}$ over **all transactions, including coinbase**, at post-genesis step $n$ (no block-envelope work is charged), accumulated in checked `u128` arithmetic:

$$C_{\text{block}} = \sum_{\text{tx} \in \text{block}} C_{\text{tx}}$$

The canonical 100-byte `MonetaryState` record ([P02](commitments-and-state.md)) maintains a rolling integer exponential moving average $E_n$ (`ema_block_cost:u64`) of block cost units with smoothing shift $w = 10$ ($2^{10} = 1024\text{ blocks} \approx 34.1\text{ hours}$ at 2-minute blocks), updated after accepting issuance step $n$:

$$E_{n+1} = E_n - (E_n \gg 10) + (C_{\text{block}} \gg 10)$$

A block whose $E_{n+1}$ would exceed $2^{64}-1$ is invalid. This update is consensus and is unchanged: every block moves $E_n$ by its cost, whatever its transactions paid. $E_n$ is used by relay policy, which prices a `cu` at $\max(E_n, E_{\min})$, so sustained load raises the fee nodes ask; no consensus rule compares a block with it.

**No block burn floor (owner decision 2026-12-06).** Until that date consensus required each block to burn at least a Required Block Burn Floor,

```text
retired:   BurnedFees + U >= R_n = L_tx + Q
           L_tx = floor(X · √I_n),   X = (C_txs · max(E_n, E_min)) >> S_linear
           Q    = max( (C_block · C_block) >> S_quad ,  floor( S_n · max(0, C_block − E_min)² / E_min² ) )
```

and rejected a block whose entitlement could not cover the shortfall. It is removed on every profile that uses the subsidy index (mainnet, testnet and the launch rules on regtest), with the concentration term $Q$, the linear required burn, the required underclaim and the "insufficient entitlement" failure. The owner's reason: fees should not be enforced when a block is mined, only in the mempool, and there should be no fee that rises for blocks above a baseline. A floor on the whole block creates template-construction failures and liveness problems. A set of transactions that had each paid the relay fee could together owe more burn than the block's entitlement, because $Q$ grew with the square of the block's cost; then no coinbase made the block valid, the miner's template failed, and mining stopped. Fees are a mempool matter. Consensus only forces the burn of half the fees.

What consensus still bounds, with nothing priced:

- **The size of a block.** A block is at most the node's maximum block size, and a header whose declared `size` exceeds it is rejected. This is the limit the node inherits, **32,000,000 bytes** by default (`excessiveblocksize`); by default the node's adaptive block-size setting can raise its own limit above that, to at most 1,000,000,000 bytes. The node's inherited signature-check limits apply with it. **Open:** it is a node setting, not yet a constant of this packet, and it must be frozen as a consensus parameter before genesis: two nodes with different settings would disagree on validity.
- **What a block's scripts cost.** The scripts of one block may be charged, in total, at most 2 `cu` for each byte of the maximum block size: 64,000,000 `cu` at 32,000,000 bytes. The total is the sum, over the block's transactions, of the script term of $L(\text{tx})$. It is tied to the maximum block size in the same way as the signature-check limit (one check per 141 bytes), and like that limit it does not depend on the block's own size. Because a script's charge is read from the transaction before anything runs, a block over the budget is rejected without a coin being read or a script executed, and the block assembler counts the same total when it builds a block. The ratio is the byte charge: a block's scripts may be charged at most what a full block is charged for its bytes. A block of the maximum size that does nothing but check signatures at the signature-check limit uses 210 / 141 = 1.49 `cu` per byte, so honest blocks fit with a third to spare; a standard payment uses 256 `cu` in 287 bytes, 0.89 per byte. Without the budget, a 32 MB block could hold some 300,000 small inputs each charged the per-script cap of 1,000,000 `cu`, about an hour of validation on one core at the measured 12 to 264 ms per million `cu`; with it, a block's scripts take at most about 17 seconds of one core. At 100,000 standard payments a second, a two-minute block is 3.4 GB, its scripts cost 3.1 billion `cu` and the budget is 6.9 billion: the budget grows with the maximum block size, so the share an honest block uses, 45%, is the same at every size.
- **Each transaction.** C06's 256 inputs and 256 outputs, the output and witness framing limits, the coinbase limits, and the node's transaction size limit of 1,000,000 serialized bytes.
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
| Relay fee rate | 14,800 atoms per 1,000 `cu` at $E = E_{\min}$ | up, never 0 | `indexed_fee_rate` / `IndexedFeeRatePerKcu` |
| Dust limit | 10,000 atoms, 0.01 XPI (`RELAY_DUST_LIMIT`) | up, never 0 | `indexed_dust_limit` / `IndexedDustLimit` |
| Coin rent per block per output | 1 atom (`RENT_ATOMS_PER_BLOCK`) | up, never 0 | `indexed_rent_per_block` / `IndexedRentPerBlock` |

Rent is carried as atoms times $2^{32}$ so that it does not round to zero or move in whole-atom steps when the index is below 1. The number of blocks an amount pays for is `floor(atoms · 2^32 / rent)`, rounded down (`indexed_rent_lifetime` / `IndexedRentLifetime`). The fee rate prices relay. The dust limit is relay and wallet policy: it is what each coin spent takes off the relay fee under [variant A](#4-relay-and-wallet-fee-policy-not-consensus) and the smallest output the node's wallet creates; the node does not refuse a transaction for a smaller output. The rent function is provided for the rule that will call it.

`RELAY_DUST_LIMIT` is a constant of its own, beside the relay rate scale, and is in no profile (owner decision 2026-12-11: 10,000 atoms at launch on every network, replacing 546). The profile's `DUST_LIMIT` field stays 546. It is a consensus quantity with two uses, neither of which moves with the index: the token burn, `2 × DUST_LIMIT` per token output (C14a), and the reference model's minimum for a native output (C14c). Whether either should follow the new dust limit is open.

**Range.** The carried average includes the tip's own work, so $\bar W / W \ge 2^{-k_{\text{ref}}}$ and the tail is at most $T_g \cdot 2^{k_{\text{ref}}/2}$. With the bootstrap spent the index factor is therefore never below about 0.016 on mainnet: the rate never falls under 242, the dust limit never under 164 atoms. That floor needs work per block to be $2^{19}$ times its own average; at steady work with the bootstrap spent the factor is 0.44, the rate 6,508 and the dust limit 4,398 atoms.

**What a change in work does** (mainnet constants, quiet chain; fee of the standard payment / rent per output per year / dust limit, in atoms; `docs/lotus/tools/index_sim.py`):

| Scenario | Reference | At once | 1 month | 6 months | 2 years | 5 years |
| --- | --- | --- | --- | --- | --- | --- |
| Steady work | either | 12,284 / 262,800 / 10,000 | 12,259 / 262,247 / 9,979 | 12,131 / 259,510 / 9,875 | 11,687 / 250,004 / 9,514 | 10,871 / 232,551 / 8,849 |
| Work × 100 | moving | 2,034 / 43,504 / 1,656 | 3,560 / 76,155 / 2,898 | 6,407 / 137,062 / 5,216 | 9,575 / 204,814 / 7,794 | 10,478 / 224,144 / 8,530 |
| | fixed (deleted) | 2,034 / 43,500 / 1,656 | 1,585 / 33,888 / 1,290 | 1,338 / 28,612 / 1,089 | 1,201 / 25,668 / 977 | 1,094 / 23,378 / 890 |
| Work × 10 | moving | 4,627 / 98,963 / 3,766 | 5,231 / 111,900 / 4,259 | 7,163 / 153,230 / 5,831 | 9,789 / 209,391 / 7,968 | 10,514 / 224,923 / 8,559 |
| | fixed (deleted) | 4,627 / 98,962 / 3,766 | 4,473 / 95,666 / 3,641 | 4,140 / 88,539 / 3,370 | 3,783 / 80,911 / 3,079 | 3,455 / 73,891 / 2,812 |
| Work ÷ 10 | moving | 36,188 / 774,168 / 29,459 | 35,453 / 758,449 / 28,861 | 32,045 / 685,553 / 26,087 | 22,860 / 489,050 / 18,610 | 13,884 / 297,004 / 11,302 |
| | fixed (deleted) | 36,188 / 774,169 / 29,459 | 36,125 / 772,810 / 29,407 | 35,817 / 766,240 / 29,157 | 34,851 / 745,566 / 28,371 | 33,338 / 713,211 / 27,139 |

The slow fall under steady work is the bootstrap decaying, the same under both forms.

**`index_tail` prices nothing.** The profile constant $T_{\text{idx}} = 7{,}000$ XPI (`index_tail`) was once the divisor of the index. It stays in the profile, unchanged, where it selects the rule set and is part of the profile's identity; its value enters no price.

**Testnet (open).** The testnet profile keeps mainnet's $W_g$ (4,295,032,833 for its genesis target) but its blocks are mined at the proof-of-work limit, 131,072. The moving reference starts at $W_g$, so $\bar W / W \approx 32{,}768$ at the start: the tail is far below $T_g$ and indexed amounts are about 160 times their launch values (rate 2,407,521, a standard payment about 2 XPI, dust 88,818 atoms at height 115) until the two-year average comes down. Setting the testnet profile's `genesis_work` to the work its blocks are mined at removes this; it changes the testnet profile digest and is not done here.

| Item | Indexed |
| --- | --- |
| Relay fee rate, including the congestion premium (policy) | by $\sqrt{I_n}$, the index of the block the transaction is priced for, from the state of the chain tip |
| The coinbase-output dust limit | no (liveness) |
| $E_{\min}$, $E_n$, the shifts, the `cu` schedule | no (they measure capacity, not price) |
| Ordinary-output dust (C14c) | Indexing is approved. The formula remains open. |
| Token burn (C14a), lifespan rent, the cleaning-crew bounty | Fixed atoms in the current schedule. |

**Ordinary-output dust.** The minimum must follow the cost to spend a coin.
The [sweep pricing study](../research/plans/lotus-v2-dust-and-sweep-pricing.md)
models one derivation using the indexed fee for a standard spend. The current
output rule stays at its fixed threshold until a derivation is specified and
implemented. Coinbase dust stays fixed. Indexing token burn, lifespan rent or
the cleaning-crew bounty remains open.

**Design goals.** With these rules:

- **G1, ordinary use stays cheap, stated in `cu`.** A transaction pays for its cost and nothing else. On a quiet chain the rate is $14{,}800\sqrt{I}$ atoms per 1,000 `cu`, so the standard 1-in/2-out keyhash payment (830 `cu`, 287 bytes) pays $12{,}284\sqrt{I}$ atoms: 12,284 atoms (0.012284 XPI) in mainnet block 1, where $I = 1$, and 5,402 atoms at steady work once the bootstrap is spent (`fee_vectors.json`, before any discount for coins spent). A bare-key payment (748 `cu`, 251 bytes) pays $11{,}071\sqrt{I}$. The fee does not depend on how full the block is. Sustained load moves it only through $E_n$, and only once the average block costs more than $E_{\min} = 2^{34}$ `cu`, the cost of about 20.7 million standard payments. A 32 MiB block of standard payments holds about 116,900 of them and costs $9.7 \times 10^7$ `cu`, about 0.6% of $E_{\min}$, so the congestion premium does not engage at 32 MB.
- **G2, no fee rises with the size of a block.** The earlier goal, that a large block should cost more than it is worth, was the concentration term $Q$ and is withdrawn with it. A block is bounded by its maximum size, not by a price, and a transaction's fee is the same whether it lands in an empty block or a full one.
- **G3, no block owes a burn.** A coinbase-only block burns nothing, and so does any other block beyond half of the fees its transactions happened to pay. A valid coinbase therefore always exists, at any tail and any `ema_block_cost`: liveness no longer depends on the tail being large enough to fund a floor. Indexing the coinbase dust limit would break liveness at low work, which is why it stays fixed.
- **Atom constants are not rescaled.** The tenfold issuance scale of 2026-12-05 leaves `MIN_FEE_PER_KB`, `DUST_LIMIT`, $E_{\min}$, the price shifts and the stake minimums as they were. They were sized for an XPI worth about 2 cents; the simulation puts XPI near 1 cent at a billion users on the accepted set, so the atom amounts already mean what they were designed to mean. The relay fee is not set by any of them: it is anchored by the relay reference subsidy, so that a payment costs about 0.012 XPI at launch ([above](#3-the-subsidy-index)), and the earlier question of a 700 or a 7,000 XPI `index_tail` no longer bears on what a payment costs.

### 4. Relay and wallet fee policy (not consensus)

This section is policy. It is what the reference node asks before it accepts a transaction into its mempool or relays it, what it publishes for wallets, and what its own wallet pays. It changes no block's validity: a transaction that pays less, down to its token burn, is valid in a block, and a miner may include it.

**The fee.** A transaction owes its token burn plus its cost at the node's current rate, in exact integers, rounded up once:

```text
T_tok = 2 × DUST_LIMIT × n                    n = token outputs created (C14a)
fee   = T_tok + ceil(C_tx · rate / 1000)
```

$C_{\text{tx}} = L(\text{tx})$ is the transaction's cost under the frozen schedule and the size pass above. `rate` is in atoms per 1,000 `cu`. `T_tok` is burned in full, outside C16's 50% split, so the cost is paid from the rest of the fee: hence the sum. A node refuses a transaction that pays one atom less, and the fee does not depend on the other transactions in the mempool or in the block.

**The rate.** One integer per chain tip. With $E$ the tip's `ema_block_cost`, $S$ the subsidy of the next block $W$ the tip's own work and $\bar W$ the tip's reference work (all read from the tip's `MonetaryState`), and $S_{\text{ref}}$ the [reference subsidy](#3-the-subsidy-index):

```text
K    = 3700 · max(E, E_min)
N    = floor( floor(K² · S · W̄ / W) / S_ref )         exact, u384
root = r + (r² < N ? 1 : 0),   r = isqrt(N)
rate = max(1, ceil(root / 2^S_linear))
```

This is $3700 \cdot \max(E, E_{\min}) \cdot \sqrt{I} / 2^{S_{\text{linear}}}$ rounded up: at $E = E_{\min}$ and $I = 1$ it is exactly 14,800, that is 14.8 atoms per `cu`, of which the burned half of the fee comes to 7.4. The constant 3,700 is chosen so that the standard payment costs about 0.0123 XPI at launch. The rate is never 0. Every transaction entering the next block is priced at the same rate, and the rate changes only when the tip does.

The rate replaces a rule that priced each transaction with its own square root, $2 \lceil\sqrt{\lfloor X^2 I \rfloor}\rceil$ with $X = \lceil C_{\text{tx}} \max(E, E_{\min}) / 2^{S_{\text{linear}}} \rceil$. At the same index that rule gave the same fee to within rounding, but a wallet could compute it only with 384-bit arithmetic and the monetary state of the tip. With one published rate a wallet multiplies, divides by 1,000 and rounds up.

**Publication.** A node publishes the rate with the height of the tip it was computed on:

- RPC `getfeerateinfo`: `indexed_feerate_per_kcu` and `indexed_feerate_height`. These are the only fee rates the RPC reports: the separate fee schedule once applied to RPC submissions (an admission rate, a lower peer rate and a recommended rate) is deleted, and a transaction is held to the same fee whether it arrives from a peer, by RPC, from the wallet or through Chronik.
- Chronik `GET /status`: `fee_rate { atoms_per_kcu, height }`, absent when the node cannot price.

A wallet reads the rate, computes the fee and pays exactly that. If the tip changes before the transaction arrives, the rate may have moved by a few parts in a million; a node that asks more refuses with `indexed-fee-too-low` and the debug text `required=<atoms> paid=<atoms> rate=<atoms per 1,000 cu>`, which is everything the wallet needs to pay the right fee.

**The cap on a broadcast.** A node that submits a transaction on a caller's behalf (Chronik `/broadcast-tx` and `/broadcast-txs`, RPC `sendrawtransaction` and `submitrawtxbatch` when the caller names no maximum, and the node wallet's own funding) accepts a fee up to 100 times the fee the node requires for that transaction and refuses a larger one as `max-fee-exceeded`. The earlier caps were fixed amounts per kilobyte, sized for a fixed fee of one atom per byte, and were below the indexed fee of a payment. A caller that names its own maximum is held to it.

The shared vectors in `tools/lotus-v2-reference/vectors/fee_vectors.json` pin the rate and the fee, including rows where the earlier two-step rounding differed by an atom, and are labelled as relay policy; the reference model's `indexed_fee_rate` and `relay_fee` and the node's `IndexedFeeRatePerKcu` and `IndexedRelayFee` are checked against each other row for row.

**Residuals.** Consensus puts no price on block space. A miner can fill a block, up to the maximum block size, with transactions that pay nothing, its own included, and what stops other people's cheap transactions is only that nodes will not relay them. The size limit and the structural limits are therefore the whole of the protection against large blocks, which is why the maximum block size has to be frozen as a consensus constant. A block's cost still raises $E_n$, so a miner that stuffs blocks raises the relay fee everyone is asked for about the averaging period (1,024 blocks), without paying for it. A step in mining efficiency lowers $I$ and so every indexed amount, by up to the square root of the step, and the moving reference brings them back over about two years.

### 5. Discount for spending coins (awaiting decision)

The owner intends a third term in what a transaction pays: a reward for transactions that reduce the number of coins. The form of that reward has not been chosen. Two variants are on the table, and neither is the rule today; until one is chosen the fee is the two-part form of [section 4](#4-relay-and-wallet-fee-policy-not-consensus).

**Variant A, a smaller relay fee.** The cost part of the relay fee is reduced by the dust limit for every coin the transaction spends, never below zero:

```text
fee = 2 × DUST_LIMIT × token_outputs + max(0, ceil(C_tx · rate / 1000) − dust × coins_spent)
```

`dust` is the [indexed dust limit](#3-the-subsidy-index) of the tip the rate is read from (10,000 atoms at launch), passed to the fee function as one parameter. The token burn keeps the profile's fixed `DUST_LIMIT`.

At a dust limit of 10,000 the discount is larger than what an input costs. At the launch rate a keyhash input adds 618 `cu`, 9,147 atoms; a bare-key input and the output it pays together add 626 `cu`, 9,265 atoms. Each is less than the 10,000 atoms the input takes off, so beyond the first input or two a transaction owes nothing for its cost (`fee_vectors.json`, launch conditions):

| Transaction | Bytes | Cost at the rate | Variant A fee |
| --- | --- | --- | --- |
| Keyhash payment, 1 in / 2 out | 287 | 12,284 | 2,284 |
| Keyhash payment, 2 in / 2 out | 468 | 21,431 | 1,431 |
| Bare-key payment, 1 in / 2 out | 251 | 11,071 | 1,071 |
| Bare-key payment, 2 in / 2 out | 396 | 19,004 | 0 |
| Keyhash consolidation, 10 in / 1 out | 1,871 | 93,270 | 0 |
| Keyhash consolidation, 100 in / 1 out | 18,161 | 916,446 | 0 |
| Bare-key batch, 256 in / 256 out | 48,656 | 2,372,263 | 0 |

The last row removes no coin from the set and is relayed for nothing. With the discount at the dust limit and the dust limit at 10,000, the relay fee no longer prices bytes for any transaction with several inputs; the two do not fit together as they stand (open: drop the discount, or make it smaller than the cost of the input that earns it). Under load the rate rises and the dust limit does not, so the discount shrinks relative to the fee: at $E = 4E_{\min}$ the standard payment owes 39,136 of 49,136 atoms.

The node carries this variant as a separate change that can be dropped without touching anything else.

**Variant B, no change to the fee.** The discount is simply that the value locked in a coin, including the minimum the dust rule forces into it, comes back to the spender when the coin is spent. This is already how the node behaves: a spent coin's whole value funds the transaction's outputs and fee, and nothing is withheld. Two things do not come back. The extension of a coin's lifespan beyond the minimum 131,400 blocks was bought by the fee of the transaction that created the coin, at 1 atom per block, and is not refunded. And a coin that expires unspent is swept: its value is burned, and the miner earns a bounty of 2,000 atoms per swept coin, capped by the block's fees ([C16](../consensus.md#expiry-sweep)).

## Parameter manifest to freeze

| Family | Required named parameters / constraints |
| --- | --- |
| Wire framing | `MAX_INPUTS = MAX_OUTPUTS = 256` (frozen in C06; equal to the loop bound, carried in `u16` count fields), `MAX_BLOCK_TXS`, `MAX_MINTS`, and the maximum block size (the node's inherited limit, 32,000,000 bytes by default and a node setting today; to be frozen, see [section 2](#2-rolling-integer-ema_block_cost-e_n-and-what-bounds-a-block)). No `MAX_TX_BYTES` is named here; the node keeps its inherited 1,000,000-byte transaction limit |
| Output/authorization | `MAX_OUTPUT_BRANCHES = 16`, `MAX_OUTPUT_PATHS = 16` (implied `MAX_PATH_BRANCHES = 16`, `MAX_OUTPUT_BYTES = 844`, `MAX_NATIVE_COIN_BYTES = 917`, both for a `HAS_STATE` output; 812 and 885 without state. `MAX_COIN_BYTES = 10,085` is P02's bound over all coins, including those holding a legacy output), `MAX_BRANCH_PROOF_DEPTH = 64` |
| VM | `MAX_SCRIPT_BYTES`, `MAX_ARGUMENTS`, `MAX_ELEMENT_BYTES` (working value 8192), `MAX_STACK_ITEMS`, `MAX_ALTSTACK_ITEMS`, `MAX_VM_BYTES`, `MAX_AST_DEPTH`; loop depth=2 and generic bound=256 |
| Cost | Frozen accounting schedule and extension enforcement schedule ([cost schedule](#cost-schedule): 1 `cu` = one reference hash, 2 `cu` per wire byte), `MIN_FEE_PER_KB = 1000` atoms per 1000 bytes (relay policy; indexed by $\sqrt{I}$ for ordinary transactions, read `COINBASE_MATURITY` blocks back), `MAX_INVOCATION_COST`, shift parameters ($w = 10$, $E_{\min} = 2^{34}$, $S_{\text{linear}} = 32$, $S_{\text{quad}} = 32$) and initial $E_0 = 2^{34}$ |
| Time/chain | `COINBASE_MATURITY`, `POW_LIMIT`, ASERT anchor and half-life (working value 172800 s), timestamp/future-eligibility rules |
| Money | 100-byte `MonetaryState` initial values ($R_0 = M_{\text{boot}}$, $T_0$, $W_{-1}$, $E_0$), bootstrap shift ($k_{\text{boot}} = 22$), tail anchors ($T_g$, $W_g$, averaging shift $k_{\text{ref}} = 19$; no tail bounds), index anchor ($T_{\text{idx}}$), per-amount limit (`MAX_MONEY = 2^62` atoms, C16a), with values in the [issuance calibration](../research/plans/lotus-v2-issuance-calibration.md) ($k_{\text{boot}}$, $R_0$, $T_g$, $k_{\text{ref}}$ approved 2026-12-05 as starting values; $W_g$ and C16a recommended; $E_0$ approved in P05), `DUST_LIMIT` and the token-output burn multiple (`C14a`), zero genesis issuance; Avalanche payout profile (P06) |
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
