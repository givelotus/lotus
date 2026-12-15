# Lotus consensus rules

This page states the rules a Lotus node applies to decide whether a transaction or a block is valid: encoding, identities, branch commitments, coin resolution, accounting, issuance, coin expiry, execution, costs, block limits and time. The byte layouts are collected in [Serialization formats](serialization.md); the detailed algorithms are in the decision pages this page links to. A short section at the end describes relay and mempool policy, which is not consensus.

Issuance step `n >= 0` means block height `n + 1`. Genesis commits the initial state without advancing any recurrence ([commitments and state](decisions/commitments-and-state.md)).

## Validity

### Scalar semantics
<!-- C01 -->

- Block validity is defined by deterministic parsing, contextual checks, script evaluation, accounting and the state transition.
- Caches, batch signatures, threads, databases, indexing, mempool policy and transport MUST preserve this result.
- Consensus limits do not depend on machine speed, cache warmth or local configuration.

### Unknown data and extension points
<!-- C02 -->

- Every opcode byte not assigned an instruction by [VM semantics](decisions/vm-semantics.md) is `OP_SUCCESS_N`, with N its unsigned decimal byte value.
- 229 opcode bytes are assigned and 27 are `OP_SUCCESS_N`.
- Encountering an unassigned success opcode during the instruction-boundary scan unconditionally succeeds for that invocation, including in skipped code. Pushed data bytes do not count.
- The success bypasses that invocation's VM execution, structured decoding and final-stack checks. It does not bypass witness framing and limits, membership proofs, other required branches, accounting, locks or enclosing budgets.
- Unknown transaction/header versions, flags, lock kinds, signing modes and signature algorithms MUST reject; CHECKDATASIG defines only selectors 0..3.
- An assignment may only narrow transaction or block validity. Monetary accounting costs are frozen; stricter execution charges are permitted without changing committed state ([resources and parameters](decisions/resources-and-parameters.md)). After an opcode extension, invocation limits use `C_enforce`.
- No other field has success-on-unknown behavior, and no vote implicitly gives one.
- Network feature negotiation does not change block validity.

### Validation state
<!-- C03 -->

The validation state has two parts, both committed by the header's `state_root` ([commitments and state](decisions/commitments-and-state.md#full-state-root-and-canonical-monetarystate)):

| Part | Contents |
| --- | --- |
| `UtxoRoot` | Every unspent coin: complete output bytes, creation height, creation parent MTP, coinbase status, and lifespan provenance (`fee_per_output:u64`, `expiration_height:u64`, always present in the one canonical Coin encoding) |
| `MonetaryState` | The canonical monetary record |

- `StateRoot` commits the coin tree's root (`UtxoRoot`), the monetary record and the root of the header history tree over all prior block IDs.
- The root is hashed in two steps, so that the history root opens from a header with 32 bytes.
- Every node of the history tree carries the work and the median time past of the blocks under it ([header history tree](header-history-tree.md)).
- One state-transition function produces the state for every path that needs it: connecting a block, the `SnapBlock` fast path, building a block template and loading a snapshot.
- Header proof of work is necessary but not sufficient for block validity.

## Encoding

The byte layouts are in [Serialization formats](serialization.md) and [encoding and signatures](decisions/encoding-and-signatures.md).

### Integers, hashes and byte order
<!-- C04 -->

- Fixed-width transaction integers are little-endian.
- Hashes (`h32`) are 32 bytes in digest order, on the wire and in display.
- Every Lotus interface shows an `h32` value as the hex of its 32 bytes in digest order, with no byte reversal. This covers JSON-RPC, REST, Chronik, wallets, block explorers, URIs and logs, and every hash they show, including TxIDs, TxHashes, block IDs, token IDs and roots.
- The same form is accepted as input, so the hex a user copies is the hex of the wire bytes.
- Wherever consensus orders two hashes or byte strings (branch-tree nodes, `LESSSWAP`, proof of work) it reads them as unsigned little-endian integers.

### Amount widths

| Quantity | Width and limit |
| --- | --- |
| Every amount, native XPI or token | `u64`, at most `MAX_MONEY = 2^62` ([per-amount limit](#per-amount-limit)), so it also fits a signed 64-bit integer |
| Input values of one asset in one transaction, and separately its output values | Total at most `MAX_MONEY` ([accounting](#accounting)) |
| Totals over more than one transaction (a block's fees, the coinbase entitlement, supply) | Checked unsigned 128-bit or equivalently bounded integers |
| Bootstrap reserve | `u128`; the only amount wider than 64 bits that the state stores |

- Consensus does not bound a token's total supply across mints; indexers sum supply with unbounded integers.
- Token units are never interchangeable with native atoms.

### CompactSize and framing

| Notation | Encoding |
| --- | --- |
| `CS(n)` | Shortest CompactSize: one byte for 0..252; `fd` plus u16 for 253..65535; `fe` plus u32 through 2^32−1; otherwise `ff` plus u64 |
| `Bytes(x)` | `CS(len(x)) \|\| x` |
| `Vec(xs)` | `CS(count(xs)) \|\| encode(each item in order)` |

- Larger-than-needed CompactSize encodings reject.
- Truncation and trailing bytes reject.
- Count and cumulative-byte limits MUST be checked before allocation, indexing, or multiplication.

### Framing limits

The node decodes every transaction under one set of limits (`DefaultTxProfile`):

| Limit | Value |
| --- | --- |
| Inputs per transaction (`MAX_INPUTS`) | 256 |
| Outputs per transaction (`MAX_OUTPUTS`) | 256 |
| Mint inputs per transaction | at most the input limit, 256 |
| Script bytes per branch witness | 10,000 |
| Siblings in one branch membership proof | 64 |
| Arguments per branch witness | 65,535 |
| Bytes per witness argument | 8,192 |
| Coinbase data element (`MAX_ELEMENT_BYTES`) | 8,192 bytes |
| VM operand (`MAX_ELEMENT_BYTES`) | 8,192 bytes |

### Outputs
<!-- C05 -->

An output is `flags:u8 || value:u64 || token_id? || state_root? || branches || paths`.

| Field | Type | Bytes | Meaning |
| --- | --- | --- | --- |
| `flags` | u8 | 1 | Output flags, below |
| `value` | u64 | 8 | Native atoms, or the token amount when `HAS_TOKEN` is set |
| `token_id` | h32 | 32 iff `HAS_TOKEN` | Nonzero token ID |
| `state_root` | h32 | 32 iff `HAS_STATE` | Nonzero contract state root |
| `branches` | `Vec(hash32)` | 1 + 32 each | Branch roots, or commitment words on a burn |
| `paths` | `Vec(Vec(CS(branch_index)))` | variable | Spend paths; empty on a burn |

| Bit | Value | Name | Meaning |
| --- | --- | --- | --- |
| 0 | `0x01` | `HAS_TOKEN` | The output carries a token |
| 1 | `0x02` | `IS_BURN` | Provably unspendable burn / commitment output, analogous to `OP_RETURN` |
| 2 | `0x04` | `HAS_STATE` | Commits a 32-byte contract `state_root`, verified on inputs via `STATEVERIFY` `0xed` and authorized on outputs via `ENFORCEOUTPUT` `0xeb` under the [deferred checks](deferred-checks.md) |
| 3..7 | `0xf8` | — | Unassigned; MUST be zero |

- `HAS_STATE` with `IS_BURN` rejects: a burn is pruned and never enters `UtxoRoot`, so state on it is meaningless. Valid `flags` values are therefore `0x00..0x05`.
- A coinbase output MUST NOT set `HAS_TOKEN` or `HAS_STATE`. Coinbase outputs are native-only, because a coinbase runs no script and so can neither mint nor authorize state.
- Token ID is exactly 32 bytes iff `HAS_TOKEN` (`(flags & 0x01) != 0`) and MUST be nonzero. Native XPI has no token-ID field. Zero is reserved exclusively for native identity in introspection and accounting.
- State root (`state_root:h32`) is present, 32 bytes immediately following `token_id?`, iff `HAS_STATE` (`(flags & 0x04) != 0`), and MUST be nonzero.
- Every transaction output with `HAS_STATE` set MUST be explicitly authorized by at least one successful input or mint `ENFORCEOUTPUT` (`0xeb`) invocation with a state-constraining template.
- The [output authorization structure](#output-authorization-structure) gives the invariants of `branches` and `paths` for spendable outputs (`(flags & 0x02) == 0`) and burn/commitment outputs (`(flags & 0x02) != 0`).
- There is no token-operation field. An object or API supplying a nonzero token operation without a token-bearing output is invalid input to the encoder, not a native transfer.
- Unexpected wire data rejects under the complete grammar.

| Output | Bytes |
| --- | --- |
| One-branch, one-path native output | 45 |
| One-branch, one-path token output | 77 |
| One-branch native `IS_BURN` output with `paths = []` | 43 |
| One-branch token `IS_BURN` output with `paths = []` | 75 |

- Every coin record carries a 17-byte lifespan suffix, `encoding_version:u8 (=2) || fee_per_output:u64 || expiration_height:u64` ([commitments and state](decisions/commitments-and-state.md)).
- The [output authorization structure](#output-authorization-structure) bounds every serialized `Output` and every native `Coin` record.
- Regtest alone also accepts transaction versions 1 and 2. A coin such a transaction creates holds a legacy output, `80 || value:u64 || Bytes(scriptPubKey)`, and is at most `10,085` bytes as a `Coin`. A version 7 input spends it as [encoding and signatures](decisions/encoding-and-signatures.md) "Spending a legacy coin" specifies.
- No size here guarantees cache-line alignment.

### Transactions
<!-- C06 -->

[Encoding and signatures](decisions/encoding-and-signatures.md) owns the exact ordinary and coinbase grammar. Its fixed prefix is 16 bytes:

| Field | Type | Bytes | Meaning |
| --- | --- | --- | --- |
| `version` | u32 | 4 | 7 |
| `lock` | u64 | 8 | Lock word: `lock_kind` in the low 8 bits, a 56-bit `lock_value` above it |
| `input_count` | u16 | 2 | Number of inputs |
| `output_count` | u16 | 2 | Number of outputs |
| inputs | — | variable | Each input in order |
| outputs | — | variable | Each output in order |

Nothing follows the outputs.

| Lock kind | Meaning |
| --- | --- |
| 0 | No lock; the whole lock word is zero |
| 1 | Final once the candidate block's height reaches `lock_value` |
| 2 | Final once the parent's median time past reaches `lock_value` |

Any other lock kind rejects. Input sequences never disable the lock.

| Input flags | Kind |
| --- | --- |
| `01` | Spend |
| `02` | Coinbase |
| `03` | Mint |
| `04` | Expired spend ([coin expiry](#coin-expiry)) |

Version rules:

- Outside regtest every transaction in a block, the coinbase included, is version 7 (`bad-txns-version`).
- Regtest alone also accepts the inherited versions 1 and 2, for its inherited tests.
- Unknown version or flags reject.

Input and output rules:

- There are no read-only inputs. Every input of an ordinary transaction either spends a coin (as its owner, or as an expired spend) or is a mint.
- Ordinary transactions require a consuming input.
- Every transaction, ordinary or coinbase, has at least one output. A transaction with zero outputs is invalid (`bad-txns-vout-empty`).
- A transaction that carries nothing forward, so that its whole input value is fee or burn, uses an `IS_BURN` output, whose value may be zero.
- A transaction has at most 256 inputs, spends and mints together, and at most 256 outputs (`MAX_INPUTS = MAX_OUTPUTS = 256`). The u16 count fields carry these values; a larger set is expressed as chained transactions.

Coinbase rules:

- A coinbase is the transaction whose single input has flags `02` and carries the parent BlockID and the derived height (u32, with overflow rejection). It has no other inputs.
- A coinbase's lock word is zero.
- Its authorization is `CoinbaseData = Vec(Bytes(data))`, with count zero or one. If present, the element is nonempty and at most `MAX_ELEMENT_BYTES = 8192` bytes.
- Count zero is canonical absence.
- The data is opaque vanity/extranonce material with no script, proof or authorization meaning and no `OP_SUCCESS_N` scan. Its bytes and hashing are charged as wire bytes.

Mint rules:

- A mint is an input with flags `03` whose `prev_txid` holds the token ID.
- Its authorization is one branch witness revealing a mint script, its membership proof and arguments.
- Mint inputs are unique per token and exactly cover positive deltas.

### Identities and the block commitment
<!-- C07 -->

[Encoding and signatures](decisions/encoding-and-signatures.md) and [commitments and state](decisions/commitments-and-state.md) define the Merkleized core and complete transaction identities (`101-implement-malfix.patch` provenance).

| Item | Definition |
| --- | --- |
| `InputCore(i)` | Input `i` retaining `CS(path_index)` and `Vec(CoreWitness)`, with `CoreWitness = Bytes(script) \|\| Vec(h32 sibling)` for spends and mints; it omits only the spend/mint `Vec(Bytes(arg))`. A coinbase retains all of `CoinbaseData` |
| `InputCoreLeaf(i)` | `H_inputcore(InputCore(i))` |
| `InputFullLeaf(i)` | `H_inputfull(Input(i))` |
| `OutputLeaf(j)` | `H_output(Bytes(Output[j]))` |
| `InputsRoot`, `FullInputsRoot`, `OutputsRoot` | Bottom-up indexed binary Merkle roots (`IndexedTreeRoot`) of those leaves |
| `TxHeaderCore` | `version:u32 \|\| lock:u64 \|\| input_count:u16 \|\| output_count:u16` |
| `TxID` | `H_txid(ChainID \|\| TxHeaderCore \|\| InputsRoot \|\| OutputsRoot)` |
| `TxHash` | `H_txhash(ChainID \|\| TxHeaderCore \|\| FullInputsRoot \|\| OutputsRoot)` |

- Each identity hashes an exact 112-byte preimage.
- Mutating coinbase data changes both identities.
- Spend and mint witness arguments are outside `TxID` and the signature message but inside `TxHash`. No general claim of argument-byte immutability follows.

The block commits to the coinbase and the ordinary transaction set through a two-branch Merklix commitment:

| Item | Definition |
| --- | --- |
| `TransactionsRoot` | `H_txroot(0x03 \|\| CoinbaseLeaf \|\| SubtreeA)` |
| `CoinbaseLeaf` | `H_txroot(0x00 \|\| cb.TxID \|\| cb.TxHash)` |
| `SubtreeA` | Single-leaf-collapsed 256-bit radix Merklix tree keyed by `TxID` over all ordinary transactions, with branch subtree counts |
| `TxLeaf(tx)` | `H_txroot(0x01 \|\| tx.TxID \|\| tx.TxHash)` |

- Ordinary transactions in a serialized block body MUST appear in strict ascending `TxID` order, comparing `TxID`s as unsigned little-endian 256-bit integers (Canonical Transaction Ordering, CTOR).
- Duplicate `TxID`s within a block reject.
- Any attempted overwrite of an existing outpoint rejects, including a coinbase outpoint. No BIP30 exception applies.
- Parent and height separate coinbase identities along one chain. Identical coinbases on competing siblings are allowed if valid against their respective states; no global duplicate-coinbase ban applies.

Signature messages:

- Signature mode FULL commits to `TxID`, `CoinsRoot = IndexedTreeRoot(CoinLeaf[0 .. input_count - 1])` and the active spend/mint selector ([invocation](#invocation-context)).
- The two partial modes commit to `OwnInputHash(i)` and either `OutputsRoot` or `OutputLeaf(i)`.
- Every sighash preimage is fixed-size ($O(1)$ per invocation).

## Hashes and branch commitments

### Tagged hashes
<!-- C08 -->

[Commitments and state](decisions/commitments-and-state.md) owns the application domain registry and the exact branch, bottom-up indexed-Merkle (`IndexedTreeRoot`), ordered-transaction, prefix-compressed UTXO and full-state-envelope algorithms. The tag list is in [Serialization formats](serialization.md).

- `H_name(x)=BLAKE3(ASCII(tag) || 00 || x)` with 32-byte output.
- Domain separation is an ordinary ASCII byte prefix before unkeyed `BLAKE3`. Any script can therefore construct and verify any `H_name` digest (`H_txid`, `H_inputcore`, `H_output`, `H_coinentry`, `H_merkleidx`, etc.) in three instructions (`<"Lotus/...\x00"> SWAP CAT BLAKE3`), without a dedicated opcode per domain tag.
- Combined with `MERKLEROOT_INDEXED` (`0xc1`, `hash_alg = 0`), a script can prove any input or output of a parent or injected transaction (`OUTPOINTTXID(i)`) in $O(\log N)$ space.
- Leaf and node type bytes are application-level inputs, independent of BLAKE3's internal flags.
- Header hash groups and their additional domains are in [header and mining](decisions/header-and-mining.md).
- A branch-membership proof is not reused as an ordered-vector or keyed-map proof.

### Output authorization structure
<!-- C09 -->

This section states the output bounds; other pages refer to it.

| Constant | Value |
| --- | --- |
| `MAX_OUTPUT_BRANCHES` | 4 |
| `MAX_OUTPUT_PATHS` | 6 |
| `MAX_OUTPUT_BYTES` | 227 |

Branches:

- Every output MUST have `1 <= branch_count <= MAX_OUTPUT_BRANCHES`.
- The 32-byte entries in `branches` are pairwise distinct, in committed wire order. An output that lists the same 32-byte entry twice rejects.

Spendable output (`(flags & 0x02) == 0`, i.e. `0x00`, `0x01`, `0x04` or `0x05`):

- `path_count` MUST be in `1..MAX_OUTPUT_PATHS`.
- Every path MUST contain at least one in-range index (`0..branch_count-1`).
- Indices in a path are strictly increasing.
- Paths are strictly lexicographically increasing integer vectors, with a proper prefix ordered first. Duplicate paths reject.
- Each branch root has a unique index in `0..3`, and each path is a subset of `0..3`, at most 4 indices.

Burn / commitment output (`(flags & 0x02) != 0`, i.e. `0x02` native burn or `0x03` token burn):

- `path_count` MUST be `0` (`paths` is the empty vector `00`).
- `branches` carries `1..MAX_OUTPUT_BRANCHES` pairwise distinct 32-byte commitment words, Merkle roots or hashes (up to 128 payload bytes).
- `path_count == 0` is valid **if and only if** `(flags & 0x02) != 0`. There is no ambiguity between zero paths and an unrestricted spend.

Size:

- A serialized `Output` is at most `MAX_OUTPUT_BYTES = 227` bytes, and a decoder rejects a longer frame.
- Output well-formedness is checked on creation and on imported state, not deferred to its first spend.

227 is the largest output the branch and path bounds allow:

| Part | Bytes |
| --- | --- |
| `flags` | 1 |
| `value` | 8 |
| `token_id` | 32 |
| `state_root` | 32 |
| Branch count | 1 |
| Four branches | 128 |
| Path count | 1 |
| Paths | 24 |
| **Total** | 1 + 8 + 32 + 32 + 1 + 128 + 1 + 24 = 227 |

The 24 bytes are six distinct sorted paths over four branches, each a length byte and its indices: one of 4 indices (5 bytes), four of 3 (16 bytes) and one of 2 (3 bytes).

| Largest record | Bytes |
| --- | --- |
| Output | 227 |
| Output without the state root | 195 |
| Native output without the state root | 163 |
| Burn with a token | 171 |
| Burn without a token | 139 |
| Native `Coin` record: outpoint 36, output length 1, output 227, metadata 34 (creation height 8, parent MTP 8, coinbase 1, the 17-byte suffix) | 298 |
| Native `Coin` record without a state root | 266 |
| Any `Coin`, a regtest legacy coin included | 10,085 |

### Positional witnesses
<!-- C10 -->

- A consuming input MUST have `0 <= path_index < path_count` before dereferencing it.
- Its witness count MUST equal the selected path length.
- Witness `j` proves and invokes branch `paths[path_index][j]`.
- No spare, missing or wildcard witnesses exist.
- Every required branch must succeed, and even an `OP_SUCCESS_N` invocation requires a valid membership proof.

### Branch inclusion
<!-- C11 -->

- Start with `r=Leaf(script)`; for each supplied sibling in bottom-up order set `r=Node(r,sibling)`; require `r == expected_branch_root`.
- Zero siblings is the one-leaf case, using exactly the same leaf hash.
- Proof length is bounded and all supplied hashes are charged.
- This is unordered membership: there is no leaf index, direction mask or claim about method position.
- A branch commits to an owner's binary tree, not a numbered method table. It does not prove leaf count or uniqueness of hidden leaves.
- Wallets may use a deterministic construction convention, but validators cannot enforce hidden-tree properties from one inclusion proof.
- Adding a method generally changes the branch root and address. Domain separation does not preserve addresses across contract refactors.
- Distinct tags remove structural ambiguity in hash inputs under the hash security assumptions; they do not make hash collisions mathematically impossible.
- Transaction order and state-key direction MUST NOT use this sorted-child operation. An ordered transaction vector and an authenticated key/value map have different proof obligations from branch membership.

## Coin resolution and conservation

### Two-phase outputs-then-inputs resolution
<!-- C12 -->

Ordinary transactions in a block are committed in strict ascending `TxID` order. A child transaction's `TxID` may sort before its parent's within the same block, so block UTXO resolution uses two-phase outputs-then-inputs set semantics ([commitments and state](decisions/commitments-and-state.md)).

**Phase 1: coinbase insertion and intra-block output registration.**

- For block height $h \ge 1$, insert the spendable coinbase outputs (`(flags & 0x02) == 0`) of parent block $h-1$ into the candidate UTXO view. At $h = 1$ nothing is inserted: the genesis coinbase creates no coins ([genesis](#atomicity-genesis-and-coinbase-insertion)).
- Register all spendable outputs (`(flags & 0x02) == 0`) created by block $h$'s ordinary transactions into the block-created output map, rejecting any duplicate `TxID` or outpoint collision.

**Phase 2: input resolution, deletion and context evaluation.**

- Resolve and consume every ordinary transaction's spending inputs against `PreBlockUTXOSet ∪ BlockCreatedOutputs`.
- Reject any missing outpoint, any duplicate spend of the same outpoint within or across transactions, any immature coinbase spend, and any expired-spend input naming a coin that has not expired at $h$.
- Mint inputs (flags `03`) resolve and consume no coin. Their `(token_id, 0)` field never enters the spent-outpoint set or any block, mempool or Snowstorm conflict check, so two transactions minting the same token do not conflict through their mint inputs.
- Every spending input commits to its parent's `TxID` inside `InputsRoot`, so any dependency cycle among intra-block transactions would require a 256-bit BLAKE3 cycle and is cryptographically impossible.
- Resolution fetches only the compact `Coin` record (at most 298 bytes for a native coin), never the full parent transaction.
- Each transaction then evaluates its scripts and deferred checks in parallel against its immutable resolved `Coin` vector.

### Deferred transaction checks
<!-- C12a -->

- Input invocations may run in parallel, but successful script execution alone does not accept a transaction.
- Invocation records are collected only on success. After every required input succeeds, transaction-wide state-output authorization and joint `ENFORCEOUTPUT` claim feasibility are enforced.
- Failed, incomplete or abandoned runs MUST NOT enter the accepted mempool or committed chain state.
- All validation paths preserve these rules, including cache hits and speculative admission.
- [Deferred checks](deferred-checks.md) defines record lifetime, the 4096 claim-pair bound, finalization and conformance cases.

### No read-only inputs
<!-- C13 -->

- A transaction cannot read a coin without spending it.
- The input kinds are `01` spend, `02` coinbase, `03` mint and `04` expired spend; every other flags value rejects. There is no read-only reference kind.
- Every coin a script can inspect is one the transaction consumes. Each such coin has been authorized by its own policy, so a coin's data cannot be used by a transaction its owner did not approve.
- Shared data that many transactions need is carried by spending the coin that holds it and recreating it in the same transaction.

### Coinbase maturity

| Constant | Value |
| --- | --- |
| `COINBASE_MATURITY` | 100 blocks, on every network |

- A coinbase coin may be spent only in a block at least `COINBASE_MATURITY` blocks above the coin's height (`bad-txns-premature-spend-of-coinbase`).

### Accounting
<!-- C14 -->

Let `I_a` be the sum of consuming-input values for asset `a`, and `O_a` the sum of all output values for asset `a`, including `IS_BURN` outputs with `flags` `0x02` or `0x03`. An asset is native XPI or one token ID.

- Sums use checked arithmetic.
- Require $I_a \le$ `MAX_MONEY` and $O_a \le$ `MAX_MONEY` $= 2^{62}$ for every asset. A transaction in which the inputs of one asset, or the outputs of one asset, total more than $2^{62}$ is invalid.
- `O_a` counts every output of the asset, so burn outputs and any amount a mint creates are inside the limit.
- Conservation is checked asset by asset by summing. With each total at most $2^{62}$, every sum and difference in the check fits a signed 64-bit integer, so the check cannot overflow or wrap.
- The limit is per transaction and per asset only. A block's total fees and the supply of any asset are not limited and are held in wider integers.

Native XPI:

- Ordinary transactions require `I_native >= O_native`. The transaction fee is `F = I_native - O_native`.
- `O_native` includes `0x02` (`IS_BURN`) outputs, so 100% of the `value` placed on a native `IS_BURN` output is permanently and provably burned rather than included in `F` or claimable by miners.
- `value = 0` is valid for zero-value data commitments.
- Tokens never pay native fees.

Tokens:

- If `O_a <= I_a`, the difference, along with any `value` placed on a `0x03` token `IS_BURN` output, is burned.
- If `O_a > I_a`, [minting](#minting) must authorize precisely the positive delta, which is at most $2^{62}$ because `O_a` is.

Spending still requires every branch ([positional witnesses](#positional-witnesses)), regardless of whether accounting balances.

### Token output burn
<!-- C14a -->

- Let `n` be the number of token-bearing outputs (`HAS_TOKEN`, i.e. `flags` `0x01` or `0x03`) that an ordinary transaction creates.
- Require `F >= T_tok`, with `T_tok = 2 × dust × n` and `dust` the [dust limit](#dust-limit) of the block that includes the transaction. A block holding a transaction below it is invalid (`bad-txns-fee-floor`).
- That amount is burned. It is part of `B` in [issuance](#issuance-and-the-fee-burn) and is never collectable by a coinbase, so a miner cannot create token outputs for free.
- A token output holds no native value, so this is a token-specific native burn, independent of any judgment of what the token is worth.
- It charges every token output created, including transfers, change and `0x03` commitment burns, not only minted ones.
- With the [fee floor](#fee-floor), it is one of the two lower bounds consensus places on an ordinary transaction's fee.

### Fee floor
<!-- C14b -->

Every transaction of a block other than the coinbase pays, beyond its token burn, at least its cost at the floor rate of that block (owner decision 2026-12-11).

| Symbol | Meaning |
| --- | --- |
| `K` | `2 × block size limit` |
| `C` | Sum of $C_{\text{tx}}$ over the block's transactions other than the coinbase |
| `S` | The block's subsidy, read from the parent's state |
| `base` | The indexed base rate, read from the parent's state: 3,700 atoms per 1,000 `cu` at launch |

```text
M = base · K^10 + 2000 · S · C^9
D = 1000 · K^10
require, for each transaction of cost c and fee F:   F − T_tok ≥ ceil(c · M / D)
```

- The arithmetic is in exact integers of unbounded width.
- A block holding a transaction below the floor is invalid (`bad-txns-fee-below-floor`).
- The rate is `base + (2·S/K)·f^9` per unit of cost at fullness `f = C/K`: flat while a block is mostly empty, and two subsidies in total fees for a full block.
- A block with no transactions owes nothing.
- The coinbase pays no fee and is not counted in `C`. Its size is capped instead, at 10,000 bytes (`MAX_COINBASE_BYTES`, `bad-cb-size`).
- What a transaction owes never falls when another is added to its block.
- Block validation reads no state other than the parent's and the block's own size limit.
- [Resources and parameters, section 5](decisions/resources-and-parameters.md#5-consensus-fee-floor-and-coinbase-size) states the rule in full, with tables and vectors. [The index](decisions/resources-and-parameters.md#3-the-subsidy-index) gives what the base rate, the dust limit and the coin rent all follow.

### Dust limit
<!-- C14c -->

| Constant | Value |
| --- | --- |
| `DUST_LIMIT` | 10,000 atoms (0.01 XPI) |

- A spendable native output (`flags` `0x00` or `0x04`) of a version 7 transaction holds at least the dust limit of the block that includes it. A transaction with a smaller one is invalid (`bad-txns-vout-dust`).
- The dust limit of a block is `max(1, indexed(DUST_LIMIT))`, rounded up, read through [the subsidy index](decisions/resources-and-parameters.md#3-the-subsidy-index) from the `MonetaryState` its parent committed. Under launch conditions it is `DUST_LIMIT` itself.
- One check is made in two places. Every transaction of a block, the coinbase included, is checked against that block's limit when the block is connected. A transaction entering the mempool is checked against the limit of the next block.
- The limit can rise from one block to the next. When it does, the mempool removes every transaction with an output below the new limit, with its descendants, so a block template is never refused for dust.
- A wallet that wants an output to stay valid while it waits gives it more than the published limit.
- A native burn output may carry zero, and a token output pays the token burn instead.
- A coinbase share too small to make an output (a staking reward, a treasury output, a pool payout) is not paid as one and stays with the miner ([issuance and time](decisions/issuance-and-time.md)).

### Minting
<!-- C15 -->

- A token ID is `mint_root`, a branch root ([branch inclusion](#branch-inclusion)) over the token's mint scripts, used directly. Zero is forbidden.
- Exactly one matching mint input executes for each positive delta, in a dedicated mint context binding that asset and delta.
- No native mint input exists.
- Program-derived identity allows the same policy to authorize later mints; it is not intrinsically unique issuance.
- A one-time policy requires a uniquely consumed anchor.
- Supply caps, revocation and circulating-supply claims need explicit authenticated state or conserved authority. Consensus does not assume that an off-chain certificate disappears when replaced.

### Issuance and the fee burn
<!-- C16 -->

The coinbase is the only native issuance (native denomination `1 XPI = 10^6 atoms`; [issuance and time](decisions/issuance-and-time.md)). From Block 1, the block subsidy $S_n$ (`u64` atoms) is the **additive** sum of the telescoping bootstrap issuance $B_n$ and the work-responsive tail $T_n$. The tail is derived from authenticated parent work, the carried average of work and immutable genesis anchors, with a checked cache in the parent's 92-byte `MonetaryState` ($R_n, T_n, W_{n-1}, \text{acc}_{n-1}$; [commitments and state](decisions/commitments-and-state.md)).

$$S_n = B_n + T_n, \qquad B_n = \begin{cases} 0 & \text{if } R_n = 0 \\ \max\!\big(1,\, R_n \gg k_{\text{boot}}\big) & \text{if } R_n > 0 \end{cases}, \qquad R_{n+1} = R_n - B_n$$

| Constant | Value |
| --- | --- |
| $k_{\text{boot}}$ (decay shift) | 22 |
| $R_0$ (bootstrap reserve, `u128`) | $42{,}000{,}000{,}000{,}000\text{ XPI} = 4.2 \times 10^{19}\text{ atoms}$ |
| $B_0 = R_0 \gg 22$ | $10{,}013{,}580.322265\text{ XPI}$ |
| $T_g$ (base tail) | $2{,}400{,}000\text{ XPI}$ |
| $k_{\text{ref}}$ (averaging shift) | 19 (524,288 blocks, about two years) |
| $W_g$ (mainnet genesis work) | $1{,}800{,}000{,}641{,}450{,}944$ (target bits `0x1a280830`) |

The values were set by owner decision on 2026-12-05, after the [monetary simulation](research/plans/lotus-monetary-simulation.md), section 4c ([launch plan](../../daemon/audit/launch-plan.md)).

Bootstrap and tail:

- $\sum_{n=0}^{\infty} B_n = R_0$ to the exact atom.
- After issuance step $n$ with per-block work $W_n$, the carried average advances: $\text{acc}_n = \text{acc}_{n-1} + W_n - (\text{acc}_{n-1} \gg k_{\text{ref}})$, with $\text{acc}_{-1} = W_g \ll k_{\text{ref}}$.
- $T_{n+1} = \text{isqrt}(\lfloor T_g^2 W_n / (\text{acc}_n \gg k_{\text{ref}}) \rfloor)$, computed exactly ([issuance and time](decisions/issuance-and-time.md)).
- Steady work pays $T_g$. The tail has no floor and no clip, and cannot exceed $T_g\,2^{k_{\text{ref}}/2} = 724\,T_g$.
- `T_g=genesis_tail`, `W_g=genesis_work` with `0 < W_g < 2^128`, `k_ref=ref_shift` and formula version 2 are immutable profile inputs.
- A block pays the parent state's tail. It rejects a parent whose cached tail is not `isqrt(T_g^2 * prev_work // (ref_work_acc >> k_ref))` or whose `prev_work` is not the authenticated parent work. It advances `ref_work_acc` with the current work and stores the next tail. Rounding, the bound and explicit profile migration are in [issuance and time](decisions/issuance-and-time.md).

Fees and the coinbase entitlement:

| Symbol | Meaning |
| --- | --- |
| $F$ | Total native fees of issuance step $n$'s ordinary transactions |
| $T_{\text{tok}}$ | Mandatory token-output burn |
| $G = F - T_{\text{tok}}$ | Remaining native fees |
| $\text{BurnedFees}_n = G - \lfloor G/2 \rfloor$ | Mandatory burned share of remaining fees |
| $B = T_{\text{tok}} + \text{BurnedFees}_n$ | Total mandatory fee burn |
| $C$ | Actual coinbase output sum |
| $U = S_n + F - B - C \ge 0$ | Underclaim |

- The coinbase entitlement is $S_n + \lfloor G/2 \rfloor$: the subsidy plus the half of the fees that does not burn, the fees counted after each transaction's token burn is taken out of them, and nothing else.
- The entitlement has one definition, which the block rule, a block template's claim and the coinbase split all use.
- The coinbase payout is at most `S_n + floor(G/2)`; one atom more rejects (`bad-cb-amount`).
- The burn of half the fees is all that consensus requires of a block's fees (owner decision 2026-12-06). There is no byte charge on the coinbase, no burn floor that follows the block's cost and no required underclaim: `U_required = 0`.
- A block is never invalid because its transactions cost much or paid little.
- A miner may claim less than the entitlement; whatever is unclaimed is burned.
- Explicit burn outputs are counted separately and are not underclaim. Let `Burn_explicit` be the sum of `value` across all native `IS_BURN` outputs in the block.
- The net spendable native supply change is $C - F - \text{Burn}_{\text{explicit}} = S_n - B - U - \text{Burn}_{\text{explicit}}$.
- Value burned by a burn output is an output, not fee: it is not halved and buys no coin lifetime.

Distribution of the coinbase:

- How the coinbase is split among the miner, staking rewards and the treasury is set by Avalanche-controlled block construction using the upstream staking-reward coordination policy ([issuance and time](decisions/issuance-and-time.md)). It is not a consensus validity rule.
- There is no treasury contract or faucet state.
- Distribution never increases the entitlement.

### Coin expiry
<!-- C16b -->

Coins expire, and anyone may spend an expired coin. Every coin's record carries a fixed `expiration_height` ([commitments and state](decisions/commitments-and-state.md)), set when the coin is created and never changed afterwards.

| Network | `min_blocks` | `max_blocks` |
| --- | --- | --- |
| Mainnet and testnet | 262,980 (one year, 365.25 days of 120-second blocks) | 21,024,000 (29,200 days, about 80 years) |
| Regtest | 1,000 | 21,024,000 |

**Lifetime.**

- A transaction with fee $F$ that creates $k$ coins (its outputs that are not burns) gives each of them the fee share $\lfloor F / k \rfloor$.
- A coin created at height $h$ expires at $h + \min(\texttt{max\_blocks},\ \texttt{min\_blocks} + \lfloor \text{share} \cdot 2^{32} / \text{rent} \rfloor)$.
- `rent` is the rent of the block that creates the coin: the atoms one coin pays for one block of lifetime, times $2^{32}$, read through [the subsidy index](decisions/resources-and-parameters.md#3-the-subsidy-index) from the parent's committed state. It is 1 atom per block under launch conditions.
- The lifetime is rounded down, and later rent rates do not move it.
- A coinbase pays no fee and its coins live `max_blocks`.
- $F$ excludes burned value, so a burn buys no lifetime.

**The owner.** A spend that satisfies the coin's own paths (input kind `01`) is valid at any height for as long as the coin is unspent, before and after its expiry.

**Anyone, after expiry.** In a block of height $h \ge$ `expiration_height` the coin may also be spent by an **expired spend**, input kind `04`:

| Field | Type | Bytes | Meaning |
| --- | --- | --- | --- |
| `prev_txid` | h32 | 32 | Transaction that created the coin |
| `prev_index` | u32 | 4 | Output index |
| `sequence` | u32 | 4 | `0xffffffff` |
| `flags` | u8 | 1 | `04` |

- The input is 41 bytes, with nothing after the flags byte: no path index, no witness, and no script runs.
- An expired spend of a coin that has not expired is invalid (`bad-txns-input-not-expired`).
- The coin's native value and token amount enter the transaction as any spent coin's do, so whoever spends it receives its full value.
- The `TxID` commits to every input's kind, so a signed input cannot be turned into an expired spend or back.

**Nothing else happens at expiry.** No block removes coins on its own, nothing is burned, and no payment is made for removing a coin. An expired coin stays in `UtxoRoot` until a transaction spends it.

### Per-amount limit
<!-- C16a -->

| Constant | Value |
| --- | --- |
| `MAX_MONEY` | `2^62` atoms (4,611,686,018,427,387,904 atoms, about 4.61 trillion XPI) |

- `MAX_MONEY` replaces the inherited Bitcoin ABC limit of `21000000 * COIN` (owner decision 2026-12-05).
- `MoneyRange(v)` holds when `0 <= v <= MAX_MONEY`.
- A native output (spendable or `IS_BURN`) with `value` outside `MoneyRange` is invalid before any input is resolved, because its value counts in the transaction's checked output sum.
- Every native fee and stake amount must also be in `MoneyRange`.
- Every token amount in an output or mint is limited the same way, and an amount outside `MoneyRange` is invalid (owner decision 2026-11-19: 2^62 is enough for any token, and one limit for every amount keeps implementations simple).
- This limits amounts, not supply. Consensus keeps no supply total for any asset and never caps or clips issuance.
- Every sum of native amounts (transaction inputs and outputs, block fees, coinbase entitlement and payouts, stake totals) uses checked arithmetic and rejects on overflow. Two amounts of `MAX_MONEY` already add to one past the signed 64-bit range.
- Every monetary profile satisfies `max(1, R_0 >> k_boot) + 724 T_g <= 2^62`: the largest bootstrap payment plus the tail's ceiling. A block subsidy therefore always fits `MAX_MONEY`. The coinbase entitlement, which adds half of the block's fees, is computed in 128-bit integers.

No parameter bounds total issuance, because the tail is paid forever:

- With nothing burned, gross issuance after $Y$ years is at most $R_0 + 262{,}980 \cdot Y \cdot T(W_{\max})$, where $T(W_{\max})$ is the tail at the largest per-block work in that time.
- The bootstrap reserve alone is 91% of `MAX_MONEY`, so the total issued passes `MAX_MONEY` within about a decade of an adopted chain and within 1,000 years at any work above about 5 times the genesis work ([issuance and time](decisions/issuance-and-time.md); the [issuance calibration](research/plans/lotus-v2-issuance-calibration.md) gives the numbers).

### Atomicity, genesis and coinbase insertion
<!-- C17 -->

Atomicity:

- All required branches, mints, conservation and contextual rules are validated before a transaction or block is committed.
- Block roots and total budgets are validated before a block is committed. Failure leaves no consensus state changes.
- Disconnect MUST restore coins and all monetary metadata exactly.
- State import MUST reproduce the same rules and root. A matching root is not evidence that unverified history was executed.

Genesis:

- At genesis ($h = 0$) the UTXO set is empty: the genesis `UtxoRoot` is the root of the empty tree.
- Block 0's coinbase outputs are never inserted, whatever their flags. The genesis block's transactions are not connected, so its coinbase is unspendable and genesis creates no coins, in agreement with its zero native issuance.
- This holds on every network. The first coins are the coinbase outputs of block 1, which enter `UtxoRoot` at block 2.

Coinbase insertion is pipelined by one block ($h \to h+1$) for every block $h \ge 1$ ([commitments and state](decisions/commitments-and-state.md)):

- Block $h$'s `UtxoRoot` inserts the spendable coinbase outputs of parent block $h-1$ (`height = h - 1`, `coinbase = 1`), together with block $h$'s ordinary transaction outputs, minus block $h$'s spent inputs.
- Block $h$'s own coinbase outputs enter `UtxoRoot` at block $h + 1$.
- `UtxoRoot` at height $h$ can therefore be computed from the parent state and the ordinary transaction set before mining or adjusting the coinbase payout.

Burn outputs:

- Burn/commitment outputs (`(flags & 0x02) != 0`, which have `path_count == 0`) MUST NOT be inserted into `UtxoRoot` in any block, genesis or not. They are permanently unspendable and occupy no UTXO state.

## Execution

### Invocation context
<!-- C18 -->

Every execution has an immutable context:

- the core transaction, and complete witnesses if introspection exposes them;
- resolved coin records in input order;
- the chain domain;
- the invocation kind (spend or mint);
- the index of the input the script is running for;
- its path and branch indices in a spend, or its token ID and delta in a mint;
- the active leaf bytes and hash;
- the arguments.

Rules:

- No block-context field is available to opcodes ([monotone script validity](#monotone-script-validity)).
- Undefined context reads reject.
- A mint script runs for its own mint input: INPUTINDEX returns that input's index and CHECKSIG uses the mint selector, never a spending input's context.

### Signature message

[Encoding and signatures](decisions/encoding-and-signatures.md) defines the exact messages:

- FULL: ChainID, mode, TxID, CoinsRoot and a typed spend/mint selector, binding `input_index`, `branch_index` and `Leaf(script)` in a spend.
- Two spend-only partial modes, selected by a 65-byte signature, use 32-byte per-input (`OwnInputHash(i)`) and per-output (`OutputsRoot` or `OutputLeaf(i)`) digests.
- Every signature check hashes at most 4 BLAKE3 blocks, in $O(1)$ time.
- Resolved output policies and all selected scripts and membership proofs are committed through `InputsRoot` (`TxID`) and `CoinsRoot`.
- Confirmation metadata, the current block hash and time, and witness argument bytes (including signatures) are excluded. Contextual locks and maturity still validate separately.
- BIP340 verification uses that message without replacing its internal hash algorithm.

### Scalar execution
<!-- C19 -->

- The success scan runs after the outer witness and proof checks. If it returns unconditional success, no VM stack is initialized or executed.
- Otherwise arguments initialize a fresh stack in wire order, last argument at top.
- In a mint invocation the node then pushes the positive delta. It is a validator-supplied value, not witness data. The token ID is read with BRANCHROOT.
- The alternate stack starts empty. Branch invocations share no mutable VM state.
- Values are byte strings. Numerical operands are signed two's-complement little-endian of `16..1024` bytes (128-bit `int128` baseline up to 8,192-bit big-ints), with automatic zero-padding of shorter operands in bitwise and unsigned limb operations. Booleans are canonical 16-byte values ([script ABI](script-abi.md)).
- Ordinary executions finish with exactly one true value and an empty alternate stack.
- Arithmetic overflow, invalid operand encoding, invalid index and stack underflow reject.
- [VM semantics](decisions/vm-semantics.md) gives the assigned instructions, generic success bytes, control and arithmetic semantics and the crypto profiles.

### Cache equivalence
<!-- C20 -->

- Reference validation executes each invocation.
- An implementation may reuse a result only when all observable context and invocation inputs are equivalent and all proof and well-formedness checks still occur.
- The cache identity includes at least the actual leaf identity, the canonical argument vector, the invocation context, the resolved coins, the rule set and all observable transaction and block data.
- Hashing concatenated arguments without lengths is not a unique vector encoding. A root alone does not identify an executed MAST leaf, and TxID omits witness arguments.
- Invocation kinds carry unambiguous tags; input index zero is not a "pure" sentinel.
- The absence of OP_INPUTINDEX is not a purity proof: CHECKSIG, relative locks, implicit spent-coin fields, the active script, the mint context and introspection may depend on the invocation.
- Results are not reused across inputs: no closed opcode dependency analysis establishes that two invocations are equivalent.
- Cache identity and invalidation are daemon details, not a consensus hash formula.
- Static charges never shrink on hits.

### Covenant aggregation
<!-- C21 -->

- A companion must not treat another coin's branch commitment as proof that its invariant ran.
- An optimization of this kind would have to establish a consuming designated master, its selected path and executed leaf, a noncircular obligation to perform the invariant, and coverage of every companion and relevant output. The introspection surface does not give that proof, and Lotus has no Master/Companion shortcut.
- Repeated independent checks are valid.
- An output's covenant is preserved only if its spending program enforces the required successor policy; conservation alone does not preserve governance.

### Loops
<!-- C22 -->

- Only structurally matched enumeration loops are allowed, at lexical nesting depth at most two. All combinations, including inputs × outputs, are allowed.
- Every loop's bound is a runtime integer 0..256.
- A loop over inputs or outputs takes the transaction's count as its bound (`TXINPUTCOUNT ENUMERATE`, `TXOUTPUTCOUNT ENUMERATE`). Both counts are capped at 256, so one loop always covers the whole transaction.
- Each iteration pushes a fresh index from zero upward. Zero iterations execute no body.
- Code without an unassigned success opcode is decoded once, including skipped regions. Pushed data is not decoded as instructions.
- No dynamic jumps, recursion, or script-generated executable code exist.

Breaking out of a loop:

- `depth OP_BREAK` requires an integer in `[1, active_loop_depth]`. It exits the named enclosing loop and any inner loops, landing after its matching end. It does not roll back stack effects.
- `cond depth OP_COND_BREAK` checks the same depth, then exits likewise when the canonical Boolean `cond` is true and continues when it is false.
- Conditional and loop frames crossed by the jump unwind consistently.
- [VM semantics](decisions/vm-semantics.md) defines structured ExitLoops propagation, canonical Boolean conditions and decoding of unexecuted regions. Those semantics are not replaced by assumptions about C++ pointer arithmetic.

### Monotone script validity
<!-- C22a -->

- Advancing the chain does not change script evaluation.
- Minimum locks, relative locks and coinbase maturity remain satisfied on chain extensions.
- A transaction can become unspendable when a block consumes one of its inputs or a reorganization removes its creating block.
- Reaching a coin's `expiration_height` invalidates nothing. The owner's spend stays valid, and an expired spend of the coin becomes valid and stays so on every extension.
- Admission checks whether the inputs are spendable at the next block height.
- The dust limit is the one contextual rule that can turn against a waiting transaction.
- A new block does not by itself call for script re-execution. Template builders still check inputs and aggregate fees against the candidate block's context, and assigning an extension point requires a script re-check.
- Block-dependent script operations (`OP_BLOCKHEIGHT`, `OP_BLOCKTIME`, `OP_BLOCKHASH`) and historical-state proof opcodes (`OP_UTXOPROOFVERIFY`) do not exist. The [rationale](rationale.md#rejected-opcodes-and-consensus-features-and-how-to-build-those-contracts-instead) shows how time-sensitive contracts are built without them.

### Static bound
<!-- C23 -->

- Invocations accepted by the success scan pay the structural scan and byte charge; they have no execution charge.
- For other invocations, a conservative deterministic upper bound is computed from decoded syntax before execution.
- Sequence costs add.
- A conditional includes its condition and control cost and the maximum of both arms.
- A loop with bound `b` costs setup plus `b × (iteration_control + body_bound)`.
- `b` is read from the instruction immediately before `ENUMERATE` in the same sequence: the input or output count after `TXINPUTCOUNT` or `TXOUTPUTCOUNT`, the value of a numeric literal in 0..256, and otherwise 256, even when the runtime bound is smaller.
- Early termination, false predicates and BREAK do not lower the charge.
- Arithmetic is checked; overflow or excess budget rejects.
- The pass traverses syntax, not expanded iterations.
- Size-dependent charges use the per-operand bounds of the size pass ([resources and parameters](decisions/resources-and-parameters.md)). It tracks an upper bound on each stack item's size through the same traversal and falls back to `MAX_ELEMENT_BYTES` (8192) wherever the stack's shape is not determined by the syntax. That pass selects charges only; it rejects nothing.

### Transaction cost
<!-- C24 -->

- One `cu` is one tagged BLAKE3 hash of a two-compression message. Every other weight is $\lceil 1.5 \times$ its worst measured ratio to that hash$\rceil$ ([resources and parameters](decisions/resources-and-parameters.md)).
- Each transaction, including the coinbase, has a linear base cost $L(\text{tx})$ (`u64`) in unified integer **Cost Units (`cu`)** with two terms: 2 `cu` for each byte of the transaction as it travels on the wire, plus the static charge of every script the transaction reveals.
- Both terms are read from the transaction alone, with no reference to the coins it spends, so the cost is known before any coin is looked up. Whether a revealed script is the one its coin commits to is checked afterwards, when the script is executed.
- An I×O scan repeated by I spending invocations has I²O body work.
- Charges are independent of caches, batch verification and execution ordering.
- A transaction's cost is its linear cost, with no surcharge for size (owner decision 2026-12-11):

$$C_{\text{tx}} = L(\text{tx})$$

## Blocks

### Structural limits
<!-- C25 -->

- Every operation requires a conservative `cu` charge covering maximum permitted operand size, signature/curve work, hashing, copies, concatenation and memory use.
- Structural framing limits bound counts, proof depth, syntax depth, operand bytes, script bytes, stack and altstack entries and total VM bytes before allocation.
- Each script invocation is limited to `MAX_INVOCATION_COST` ([resources and parameters](decisions/resources-and-parameters.md)).

| Limit | Value | Reject reason |
| --- | --- | --- |
| Inputs per transaction | 256 | `bad-txns-too-many-inputs` |
| Outputs per transaction | 256 | `bad-txns-too-many-outputs` |
| Largest serialized transaction (`MAX_TX_SIZE`) | 33,554,432 bytes (2^25) | `bad-txns-oversize` |
| Smallest serialized transaction (`MIN_TX_SIZE`) | 100 bytes | `bad-txns-undersize` |
| Signature checks per transaction (`MAX_TX_SIGCHECKS`) | 3,000 | `too-many-sigchecks` |
| Signature checks per block | one per 141 bytes of the block size limit | `too-many-sigchecks` |
| Script charge per block | 2 `cu` per byte of the block size limit (64,000,000 `cu` at 32,000,000 bytes) | `bad-blk-script-cost` |
| Transactions per block (`MAX_BLOCK_TRANSACTIONS`) | 33,554,432 | the block cannot be decoded |
| Coinbase size (`MAX_COINBASE_BYTES`) | 10,000 bytes | `bad-cb-size` |
| Operand bytes (`MAX_ELEMENT_BYTES`) | 8,192 | script error |

- $C_{\text{block}} = \sum_{\text{tx} \in \text{block}} C_{\text{tx}}$ over all transactions, the coinbase included.
- There is no envelope charge: the header, transaction count, frame prefixes, transaction tree, state root and header hashes are not charged (owner decision 2026-12-05).
- No average of block cost is kept: the 92-byte `MonetaryState` record has no such field and no rule reads one.
- The script budget is checked from the transactions before any script runs.

### No block burn floor

- No burn is owed by a block for its cost (owner decision 2026-12-06), on every network.
- There is no per-transaction byte fee as a block rule; the [fee floor](#fee-floor) is the only per-transaction rate a block must meet.
- Consensus forces the burn of half the fees and holds each transaction to the fee floor, which a miner can always meet by leaving transactions out. There is therefore no required underclaim, no "insufficient entitlement" failure, and no dependence of block validation on the state `COINBASE_MATURITY` blocks back.
- What bounds a block is its size and the structural limits above, not a price.

### Block size limit

A block may declare at most

$$\text{limit} = \max(32{,}000{,}000,\ 4 \times \text{median})$$

bytes, where `median` is the median of 5,040 values: the sizes declared by the headers of the previous 5,040 blocks on the block's own chain.

| Parameter | Mainnet and testnet |
| --- | --- |
| Floor | 32,000,000 bytes |
| Multiplier | 4 |
| Window | 5,040 blocks |

The window:

- The window of the block at height $h$ always has 5,040 slots, for heights $h - 5040$ to $h - 1$ on its own chain.
- A slot for a height below 0, before the genesis block, counts as size 0. So the limit of the genesis block is 32,000,000.
- While $h \le 2520$ more than half of the slots are before the genesis block, the median is 0 and the limit is 32,000,000 however large the blocks are.
- The limit can first rise at height 2,521, where the median is the smallest of the 2,521 blocks there are. Without this, the first miner of a chain could multiply the limit by 4 with the first block, and again at heights 3, 7, 15 and so on.

The median:

- The median of the 5,040 values sorted ascending is the one at index $\lfloor (5040 - 1) / 2 \rfloor = 2519$, counting from zero: the lower of the two middle ones.
- For a window of $n$ slots it is the value at index $\lfloor (n - 1) / 2 \rfloor$: the middle one when $n$ is odd, the lower of the two middle ones when $n$ is even.
- No average is taken, so the arithmetic is exact.
- The product saturates at $2^{64} - 1$, the largest size a header can declare. There is no other ceiling.

Where it applies:

- The floor, the multiplier and the window are parameters of the chain. On mainnet and testnet they are not node settings: no option of a node changes what it accepts.
- Regtest alone lets a test set the floor and the window when the node starts ([what regtest keeps different](#what-regtest-keeps-different)).
- The rule reads headers only, and only those before the block. A block's limit is therefore the same on every node, whatever that node's tip is, and the same after a reorganisation or a restart.
- A header whose declared `size` ([header and mining](decisions/header-and-mining.md)) is over the limit is invalid (`bad-blk-size`) and is refused before any of the block is fetched.
- A block must have exactly the size its header declares.
- One function gives the limit to everything that uses it: the header check, the signature-check limit (one check per 141 bytes of the limit, whatever the block's own size), the script budget, block templates and what the node reports.

How it moves:

- The limit moves only when more than half of the window does.
- To multiply it by 4, at least 2,521 of the last 5,040 blocks must be larger than a quarter of the new limit: 2,521 blocks (3.5 days) if every block is full, about 4,950 blocks (6.9 days) if 51% are.
- From 32 MB, blocks of 3.4 GB (12,000,000 payments) need four such steps: 14 days with every block full, 27.5 days at 51%.
- Blocks that are full less than half the time never move it.
- It falls the same way: once more than half of the window is small again, the limit is 4 times the new median.
- Consensus puts no price on block space, so a miner can fill its blocks with its own transactions at no cost. What protects the limit is that it takes a majority of blocks to move it.

### Block transition
<!-- C26 -->

[Header and mining](decisions/header-and-mining.md) specifies a 134-byte recursive header using pure tagged BLAKE3 (`H_headerbody`, `H_headerwork`, `H_blockid`) for both header commitments and proof of work (`BlockID`). BLAKE3 is the single hash primitive across the protocol, including the `HeaderHistoryTree` commitment in [commitments and state](decisions/commitments-and-state.md).

The validation order covers:

1. parsing;
2. parent and context, including the exact coinbase parent BlockID, the derived u32 height and overflow;
3. target and proof of work;
4. the declared size against the [block size limit](#block-size-limit), at the header;
5. complete transaction and root checks (`CoinbaseLeaf` and the `TxID`-keyed `SubtreeA` in ascending CTOR order);
6. first-and-only coinbase;
7. two-phase outputs-then-inputs ordinary transitions and deferred checks;
8. total block cost $C_{\text{block}}$ and the mandatory burn of half the fees;
9. the native output minimum;
10. the post-state `MonetaryState` and `StateRoot`.

- A block is committed only after all checks pass.
- The parent/height-derived coinbase identity and the dependency order avoid embedding the containing block hash in its own coin records.

### Time and difficulty
<!-- C27 -->

- The timestamp is an unsigned 48-bit field ([header and mining](decisions/header-and-mining.md)). Width does not determine truthful timestamps.
- A block's timestamp is later than the median of the previous 11 blocks' timestamps (`time-too-old`) and at most 7,200 seconds ahead of the validating node's clock (`time-too-new`).
- The target of every block after genesis is ASERT anchored on the genesis block's own target and time, with no minimum-difficulty exception on mainnet or testnet.
- Absolute and relative lock clocks and boundaries are in [encoding and signatures](decisions/encoding-and-signatures.md).
- [Issuance and time](decisions/issuance-and-time.md) specifies the additive subsidy $S_n = B_n + T_n$ (height-based telescoping bootstrap reserve $R_n$ plus integer work-responsive tail $T_n$). Its exact integer recurrences are separate from any economic claim about timestamp honesty.

## Launch values
<!-- C28 -->

| Value | Mainnet |
| --- | --- |
| Genesis time | 2026-12-21T20:50:00Z (Unix 1797886200) |
| Genesis target | `0x1a280830`, the work anchor $W_g$ |
| Seed host | `mainnet.lotus.net` |
| Genesis allocations | None; the genesis coin set is empty |
| Genesis nonce and block id | **Set at launch.** The nonce is the one found by the launch deadline that gives the lowest block id; the id need not meet the genesis target, because nothing checks a genesis block's proof of work. Mainnet does not start until the block built with the nonce has the id |

No genesis package depends on unspecified behavior inherited from Bitcoin ABC.

## What regtest keeps different

There is one set of rules. Regtest, the local test network, runs the same rules as mainnet and testnet: the same issuance (the bootstrap pays `reserve >> 22` each block from 42,000,000,000,000 XPI, and the base tail is 2,400,000 XPI), the same 92-byte `MonetaryState` record, the same fee floor, the same indexed dust limit and coin rent, the same cost schedule and the same coinbase rule. The separate development profile that regtest ran before 2026-12-11 is deleted ([decision history](decisions/history.md)).

Regtest keeps these values of its own:

1. **Target.** Its genesis target is `0x207fffff` and it never retargets, so the work of every block is $W_g = 2$. Blocks must be instant to mine in tests. Because the work never changes, the reference work stays at $W_g$ and the tail stays at $T_g$.
2. **Genesis block and chain id.** Its chain id is that of the name `Lotus regtest`, by the rule every network uses ([commitments and state](decisions/commitments-and-state.md)): `244898178ea06f0573852df89bc01ad80a65953abe6450d9bdf860ec5b2a5d7a`. It has its own genesis block, with nonce 1 and block id `a5333ff94c5e5c1d82649917d3f6ed5def793feebd91a9afbf4ec7e349d5c440` (in digest order, as `getblockhash 0` prints it).
3. **Block size floor and window.** Test options can set the block size floor and the window of the block size limit when the node starts (`-regtestblocksizefloor`, `-regtestblocksizewindow`), so that tests can reach the rules that depend on size with small blocks.
4. **Transaction versions.** Regtest also accepts the inherited transaction versions 1 and 2.
5. **Lifetime minimum.** A coin's minimum lifetime is 1,000 blocks ([coin expiry](#coin-expiry)).
6. **Inherited test-chain parameters.** The remaining parameters inherited for the test chain are as before. Coinbase maturity is 100 blocks, as on every network.

## Relay and mempool (not consensus)

Mechanics not described here are inherited from the Bitcoin ABC base: peer-to-peer framing, block and transaction propagation, orphan handling, reorganization, RPC and Avalanche. These areas differ because the transaction model differs.

### No standardness templates

- There is no separate list of standard script forms.
- Consensus already rejects noncanonical encodings, unknown versions, flags, lock kinds and signing modes, duplicate branch roots and trailing bytes. Ordinary VM executions also require clean final stacks.
- A node therefore relays every transaction that is consensus-valid against its tip and mempool, subject only to the extension-point rule below, the relay fee and policy values that tighten consensus parameters.

### Unassigned extension points are not relayed or mined

- A transaction is refused if the instruction-boundary scan finds an unassigned `OP_SUCCESS_N` in any revealed script, including skipped arms. Push payload bytes do not count.
- Unknown CHECKDATASIG selectors reject in consensus rather than acting as extension points.
- Blocks containing otherwise valid transactions that reveal an unassigned `OP_SUCCESS_N` remain consensus-valid.

### Relay fee and ranking by cost

- What a node asks before it accepts a transaction into its mempool or relays it is policy: the token burn, plus the transaction's cost at four times the floor rate of recent blocks, less a discount for coins the transaction removes, and never less than the floor.
- [Resources and parameters](decisions/resources-and-parameters.md#4-relay-and-wallet-fee-policy-not-consensus) states the fee, the rates, the ten-tip window and the discount.
- The relay rate is four times the floor rate at the fullness of the last eight blocks.
- Transactions are ranked and filtered in the mempool by $\text{fee} / C_{\text{tx}}$, where $C_{\text{tx}} = L(\text{tx})$ is the transaction cost in `cu` (2 `cu` per wire byte plus revealed scripts).
- The node asks the same fee on every submission path (peers, RPC, its wallet, Chronik).
- A node refuses a transaction one atom below the fee as `indexed-fee-too-low` and names what was required, what was paid and the rate.
- The node publishes the rate, the dust limit and the rent with the height of the tip they were computed on (RPC `getfeerateinfo`, Chronik `GET /status`).
- This is local policy. A transaction that pays less, down to the floor of its block, is still valid in that block, and a miner may include it.
- The block assembler takes transactions by fee per unit of cost and stops where the next would not meet the floor of the block so far, so every template it builds is valid.

### A broadcast is capped at 100 times the required fee

- Where a node submits a transaction for a caller that names no maximum (Chronik broadcast, RPC `sendrawtransaction` and `submitrawtxbatch`, the node wallet's funding), it refuses a fee above 100 times the fee it requires for that transaction as `max-fee-exceeded`.
- A caller that names its own maximum is held to it.

### A node that joined from a UTXO snapshot prices the relay fee at once

- The rate reads the `MonetaryState` of the chain tip and the sizes the last eight headers declare, so a node that started from a snapshot publishes the rate and asks the fee as soon as it follows the chain.
- It validates blocks and builds block templates regardless: the fee floor reads only the parent's state and the block's size limit.

### Witness variants: one transaction per `TxID`

- Witness arguments are outside `TxID`, so one `TxID` can circulate with different valid `TxHash`es (for example, re-signed BIP340 randomness), and anyone can produce an invalid variant of a valid transaction by altering its witness arguments.
- The mempool holds at most one transaction per `TxID`. A second variant of a `TxID` already in the mempool is refused (`txn-already-in-mempool`).
- When Snowstorm's vote picks a different variant of a `TxID` the mempool holds, the mempool replaces its variant with the winner, which keeps the entry's place, fee, time and children ([Snowstorm](snowstorm.md)).
- A rejection of a version 7 transaction is remembered by `TxHash` only, never by `TxID`, so an invalid variant cannot block the valid one that follows. A failure that does not depend on the witness arguments, such as rejected parents, is remembered by `TxID`.
- Announcements, requests and rateless reconciliation short IDs between peers commit to `(TxID, TxHash)` (or `TxHash`).

### No script revalidation on new blocks

- A new block changes which coins exist, not how a script evaluates ([monotone script validity](#monotone-script-validity)).
- The one re-check a new tip causes is the dust limit: when it rises, the mempool removes the transactions whose outputs fall below it.

---

## References

1. **[Nakamoto 2008]** Satoshi Nakamoto, *"Bitcoin: A Peer-to-Peer Electronic Cash System"*, October 2008 (`https://bitcoin.org/bitcoin.pdf`).
2. **[Chancellor 2026]** Shammah Chancellor, *"Adaptive PoW Monetary Policy Without Oracles: A Constructive Mechanism for Pseudo-Stability via Work-Coupled Tail Emission and Burn"*, Lotus Network Technical Paper, 2026.
3. **[O'Connor, Aumasson, Neves, & Wilcox-O'Hearn 2020]** Jack O'Connor, Jean-Philippe Aumasson, Samuel Neves, and Zooko Wilcox-O'Hearn, *"BLAKE3: One Function, Fast Everywhere"*, January 2020 (`https://github.com/BLAKE3-team/BLAKE3-specs`).
4. **[Wuille, Nick, & Ruffing 2020]** Pieter Wuille, Jonas Nick, and Tim Ruffing, *"BIP 340: Schnorr Signatures for secp256k1"*, Bitcoin Improvement Proposals, January 2020.
5. **[Wuille, Nick, & Towns 2020a]** Pieter Wuille, Jonas Nick, and Anthony Towns, *"BIP 341: Taproot: SegWit version 1 spending rules"*, Bitcoin Improvement Proposals, January 2020.
6. **[Wuille, Nick, & Towns 2020b]** Pieter Wuille, Jonas Nick, and Anthony Towns, *"BIP 342: Validation of Taproot Scripts"*, Bitcoin Improvement Proposals, January 2020.
7. **[Vermorel, Séchet, Chancellor, & van der Wansem 2018]** Joannes Vermorel, Amaury Séchet, Shammah Chancellor, and Tomas van der Wansem, *"Canonical Transaction Ordering for Bitcoin"*, June 12, 2018.
8. **[Vermorel, Séchet, Chancellor, & Cox 2018]** Joannes Vermorel, Amaury Séchet, Shammah Chancellor, and Jason Cox, *"Merklix Tree for Bitcoin"*, July 2018.
9. **[Dahlberg, Pulls, & Peeters 2016]** Rasmus Dahlberg, Tobias Pulls, and Roel Peeters, *"Efficient Sparse Merkle Trees: Caching Strategies and Secure (Non-)Membership Proofs"*, in *Proceedings of the 21st Nordic Conference on Secure IT Systems (NordSec 2016)*, LNCS vol. 10014, pp. 199–215, 2016 (`IACR ePrint 2016/683`).
10. **[Lundeberg 2020]** Mark B. Lundeberg, *"ASERT (`aserti3-2d`): Absolutely Scheduled Exponentially Rising Targets"*, Bitcoin Cash Specification, July 2020.
11. **[Crosby & Wallach 2009]** Scott A. Crosby and Dan S. Wallach, *"Efficient Data Structures for Tamper-Evident Logging"*, in *Proceedings of the 18th USENIX Security Symposium*, pp. 317–334, August 2009.
