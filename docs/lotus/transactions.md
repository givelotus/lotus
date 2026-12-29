# Transactions

A Lotus transaction is a version, a lock word, a list of inputs and a list of outputs. This page states the rules each part must meet, the limits on a transaction, its locks, how a block resolves the coins it spends and how value balances. Every byte layout is in [Serialization formats](serialization.md#transaction).

## Versions

- After genesis a transaction's version is 7. Any other version rejects (`bad-txns-version`); a coinbase of any other version rejects the block (`bad-cb-version`).
- Version 7 is chosen so that no parser for Bitcoin-family transactions mistakes a Lotus transaction for one of its own.
- An unknown version or flags value rejects.
- There is no transaction-kind field: a coinbase is recognized by its input.
- There is no token-operation byte, scriptSig, annex, hidden per-input signature-mode byte, separate mint section or optional trailing section.

## Amounts

| Quantity | Width and limit |
| --- | --- |
| Every amount, native XPI or token | `u64`, at most `MAX_MONEY = 2^62` atoms, so it also fits a signed 64-bit integer |
| One asset's input values in one transaction | Total at most `MAX_MONEY` |
| One asset's output values in one transaction, burns and minted amounts included | Total at most `MAX_MONEY` |
| A positive mint delta (`u128` in the mint selector) | At most `MAX_MONEY`, because the output total is |
| Totals over more than one transaction (a block's fees, the coinbase entitlement, supply) | `u128` or equivalently bounded integers, checked |

- An asset is native XPI or one token ID. Each asset is counted on its own: one transaction may carry $2^{62}$ native atoms and $2^{62}$ units of each of several tokens.
- A total of exactly $2^{62}$ is valid. Two inputs of $2^{62}$ of one token are invalid, and so are outputs of one asset totalling $2^{62} + 1$, whether the excess is a transfer, a burn output or a minted amount.
- With each total at most $2^{62}$, every sum and difference in the asset-by-asset conservation check fits a signed 64-bit integer, so the check cannot overflow by construction.
- [Monetary rules](monetary.md) states `MAX_MONEY` and the wider totals.

| Rule | Reject reason |
| --- | --- |
| An output value above `MAX_MONEY` | `bad-txns-vout-toolarge` |
| Native output values totalling more than `MAX_MONEY` | `bad-txns-txouttotal-toolarge` |
| One asset's input values totalling more than `MAX_MONEY` | `bad-txns-inputvalues-outofrange` |

## Limits

| Limit | Value | Reject reason |
| --- | --- | --- |
| Inputs per transaction (`MAX_TX_INPUTS`), spends, mints and reads together | 1 to 256 | `bad-txns-vin-empty`, `bad-txns-too-many-inputs` |
| Mint inputs per transaction | counted in the 256 inputs; the node's encoder also caps mints at 256 (`max_mints`) | `bad-txns-too-many-inputs` |
| Outputs per transaction (`MAX_TX_OUTPUTS`) | 1 to 256 | `bad-txns-vout-empty`, `bad-txns-too-many-outputs` |
| Smallest serialized transaction (`MIN_TX_SIZE`) | 100 bytes | `bad-txns-undersize` |
| Largest serialized transaction (`MAX_TX_SIZE`) | 33,554,432 bytes (2^25) | `bad-txns-oversize` |
| Coinbase transaction (`MAX_COINBASE_BYTES`) | [Coinbase size](#coinbase-size) | `bad-cb-size` |
| Signature checks per transaction (`MAX_TX_SIGCHECKS`) | 3,000 | `too-many-sigchecks` |
| Witnesses in one spend input | 1 to 4 (`MAX_OUTPUT_BRANCHES`) | decode failure |
| `path_index` of a spend input | 0 to 5 (`MAX_OUTPUT_PATHS` − 1) | decode failure |
| Witness script, siblings (`MAX_BRANCH_PROOF_DEPTH = 64`), arguments and argument bytes | [Encoding limits](serialization.md#encoding-limits) | decode failure |
| Output bounds | [Output size bounds](#output-size-bounds) | decode failure |

- Every transaction, ordinary or coinbase, has at least one output.
- Node: `src/lotus_v2/transaction.h` (input and output counts), `src/consensus/consensus.h` (`MAX_TX_SIZE`), `src/lotus_v2/output.h` (output bounds), `src/lotus_v2/transaction.cpp` (coinbase data).
- The `u16` count fields could encode 65,535, but a transaction has at most 256 inputs and 256 outputs. That is also the largest bound one `ENUMERATE` loop takes ([Scripts](scripts.md)), so one loop always covers a whole transaction.
- A larger payment set is expressed as chained transactions.
- The consensus decoder reads counts up to 65,535 and the limits above reject afterwards. The node's second decoder, used to parse partially signed transactions, rejects while decoding when `input_count` is more than the remaining bytes divided by 41, the size of the smallest input (an expired spend or a read) ("transaction count", `src/lotus_v2/transaction.cpp`).
- Inputs and outputs are indexed from zero.
- The per-block limits are in [Blocks](blocks.md).

## Inputs

### Input kinds

| `flags` | Kind | `prev_txid` | `prev_index` | `sequence` | Consumes a coin |
| --- | --- | --- | --- | --- | --- |
| `01` | Spend | Coin's transaction | Coin's output index | `ffffffff` or a relative lock | Yes |
| `02` | Coinbase | Parent BlockID | Block height | `ffffffff` | No |
| `03` | Mint | Token ID | 0 | `ffffffff` | No |
| `04` | Expired spend | Coin's transaction | Coin's output index | `ffffffff` | Yes |
| `05` | Read | Coin's transaction | Coin's output index | `ffffffff` | No |

- Flags `00` and every value above `05` reject.
- The numbering 1 spend, 2 coinbase, 3 mint is used wherever the kind of an input or invocation is tagged: in input flags, in the signing selectors and by `INVOCATIONKIND`.
- Inputs may not repeat a `(prev_txid, prev_index)` pair, whatever their flags (decode failure; `bad-txns-inputs-duplicate`).
- A non-mint input of an ordinary transaction with a null outpoint or coinbase flags rejects (`bad-txns-prevout-null`).

### Read inputs

A read input (flags `05`) names a coin the transaction reads without spending it. Many transactions may read one coin, in one block or in many, and the coin stays.

- It is the 41-byte common prefix with `sequence = ffffffff`, and nothing after it: no path index, no witness, and no script runs.
- Every read input follows every other input of the transaction (decode failure: "read input order"). Read inputs count in `input_count` and in the limit of 256 inputs.
- An outpoint is named once across all of a transaction's inputs: a transaction cannot both spend and read a coin, or read it twice (decode failure; `bad-txns-inputs-duplicate`).
- A coinbase has no read inputs, and a read input is not a consuming input: an ordinary transaction still needs a spend or an expired spend.
- The read coin is in the coin set of the block's parent. It was created in an earlier block, and no earlier block spent it. A coin created in the same block cannot be read; a coin that another transaction of the same block spends can (`bad-txns-read-missing`).
- A legacy coin cannot be read (`bad-txns-read-legacy-coin`). A coinbase coin is read only once mature, as it is spent (`bad-txns-premature-read-of-coinbase`). An expired coin can be read; a burn is never in the coin set.
- A read consumes nothing. Its coin enters no `CoinEntry(i)`, adds no value, token amount, fee or burn, and keeps its lifetime and expiry.
- Scripts see a read coin only through `TXREADCOUNT` and `READCOIN` ([Scripts](scripts.md#read-coins)). `TXINPUTCOUNT` and every other input opcode count and index the other inputs only, so a script that does not use those two opcodes is not affected by reads.
- Signatures commit to a transaction's reads ([Signatures](scripts.md#signatures)): mode `00` through the TxID, modes `01` and `02` through `ReadsRoot`. Nobody but the signers can add, remove or change a read.
- Anyone can make a coin that looks like any other in every field but its token: a contract that trusts a read coin checks its token ID, which only the token's issuer can mint.
- A waiting transaction may read confirmed coins only ([Read inputs in the mempool](#read-inputs-in-the-mempool)).
- Node: `CheckReadCoin` in `src/consensus/tx_verify.cpp`; `ConnectBlock` resolves the reads before the block's spends (`src/validation.cpp`).

### Ordinary transactions

- An ordinary transaction is one with no coinbase input. It is not the first transaction of its block; a coinbase there rejects (`bad-tx-coinbase`).
- It has at least one consuming input: a spend or an expired spend. Mints and reads do not count.
- A native imbalance becomes fees and a token imbalance becomes a token burn ([Value accounting](#value-accounting)).
- A transaction that carries nothing forward, so that its whole input value is fee or burn, needs only one `IS_BURN` output, whose value may be zero.

### Spend inputs and witnesses

A spend input names a path of the coin it spends and supplies one branch witness for each branch on that path ([Branch witness](serialization.md#branch-witness)).

- `0 <= path_index < path_count` of the spent coin, checked before it is dereferenced.
- The witness count equals the selected path's length.
- Witness `j` proves and invokes branch `paths[path_index][j]`.
- There are no spare, missing or wildcard witnesses.
- Every required branch must succeed. Even an `OP_SUCCESS_N` invocation requires a valid membership proof.
- Spending requires every branch whether or not accounting balances.

### Expired spend input

An expired spend lets anyone consume a coin once it has expired; [Coin expiry](monetary.md#coin-expiry) says when that is, how a longer life is bought and what a holder should do.

- It names a coin by `prev_txid` and `prev_index`, and its `sequence` is `ffffffff`.
- Nothing follows the flags byte, so the input is exactly 41 bytes: no path index, no witness, and no script runs.
- It is a consuming input: it resolves the coin, whose whole output enters `CoinEntry(i)` and the accounting as a spend input's does.
- Its `InputCore(i)` is the input itself.
- It is valid only in a block at or above the coin's `expiration_height` (`bad-txns-input-not-expired`).
- Expiry takes nothing from the owner: a script spend stays valid at any height while the coin is unspent.

### Mint input

A mint input (flags `03`) creates token units. It resolves no coin and is not a consuming input; [Tokens](tokens.md#mint-inputs) gives its rules.

## Coinbase

A coinbase is a transaction whose only input has flags `02`. The first transaction of a block is a coinbase (`bad-cb-missing`), and no later transaction contains a flags-`02` input.

### Coinbase shape

| Coinbase input field | Value |
| --- | --- |
| `prev_txid` | The parent BlockID (zero at genesis) |
| `prev_index` | The derived block height as `u32` |
| `sequence` | `ffffffff` |
| `CoinbaseData` | Count 0 (absence) or 1; a present element is 1 to 8,192 bytes (`MAX_ELEMENT_BYTES`) |

- A coinbase has exactly one input and no spends or mints, at least one output and lock zero. Any other shape fails to decode.
- The derived height fits `u32`; overflow rejects rather than wrapping.
- The parent BlockID and the derived height match the block, including the zero parent ID at genesis (`bad-cb-height`).
- Its outputs are native only: `(flags & 0x05) == 0`, so no `HAS_TOKEN` and no `HAS_STATE`. A coinbase runs no script, so it can neither mint a token nor authorize a state root. It may still have `IS_BURN` outputs.
- `CoinbaseData` with a count above one, an empty present element or an element above 8,192 bytes fails to decode (`invalid coinbase flag`, `invalid coinbase data size`).
- What a coinbase may claim, and the `bad-cb-amount` rejection, are in [Monetary rules](monetary.md). Its outputs enter the coin set in the next block ([State and commitments](state.md)).

### Coinbase size

- A coinbase transaction is at most `MAX_COINBASE_BYTES = 10,000` plain serialized bytes (`bad-cb-size`). It pays no fee and is not counted in the fee floor's cost.
- The same constant limits a sealed-header announcement, since that message carries the coinbase.
- A coinbase of 10,000 bytes holds about 200 native key outputs, so the size, not the 256-output limit, bounds the payouts of one block.
- `getblocktemplate` and the built-in mining pool refuse to build a larger coinbase and say so; a pool with more payouts than fit pays the rest in later blocks.

### Coinbase data

`CoinbaseData` is opaque vanity or extranonce data.

- It is never executed, scanned for `OP_SUCCESS_N`, interpreted as a branch witness, or used as a proof or authorization.
- Its count, length and payload are wire bytes of the transaction and are charged as wire bytes.
- It is part of `InputCore(0)`, so changing it changes both the `TxID` and the `TxHash`.
- The pool built into the node may vary `CoinbaseData` per worker, which changes both transaction identities and the block transaction root, or vary outputs and templates.

### Coinbase identity

- Parent ID and height distinguish coinbase identities along one chain without requiring distinct data across competing siblings.
- Sibling blocks with the same parent and height may use identical coinbase transactions, if each is valid against its own state.
- There is no global duplicate-coinbase ban and no BIP30-style exception to occupied-outpoint rejection. The within-block duplicate-TxID and occupied-outpoint checks still apply ([Duplicates and replay](#duplicates-and-replay)).
- The coinbase contains no current-block ID or current state root. Its core depends only on parent, height and template data, which avoids a cycle through the state root.

### Genesis coinbase

- The genesis coinbase has zero native issuance and initializes the monetary state without advancing a recurrence ([State and commitments](state.md)).
- Testnet and regtest use a single zero-value burn output. Mainnet has two symbolic transactions at height 0, a version 7 coinbase and a version 1 “Returned to sender” transaction. Neither creates a spendable coin.
- The mainnet genesis bytes, header nonce included, are fixed ([Network parameters](network-parameters.md)).

### Coinbase maturity

| Constant | Value |
| --- | --- |
| `COINBASE_MATURITY` | 100 blocks, on every network |

- A coinbase coin may be consumed only when `height - creation_height >= COINBASE_MATURITY` (`bad-txns-premature-spend-of-coinbase`).
- Maturity is a height check separate from relative locks.
- Ordinary coins have no maturity delay and may be spent in the block that creates them.

## Outputs

An output holds a value, an optional token ID and state root, the roots of the branches that may spend it and the paths that say which branches must run together ([Output](serialization.md#output)).

### Output flags

| Bit | Value | Name | Meaning |
| --- | --- | --- | --- |
| 0 | `0x01` | `HAS_TOKEN` | `token_id:h32` is present and nonzero; `value` is a token amount |
| 1 | `0x02` | `IS_BURN` | Provably unspendable burn or commitment output, analogous to `OP_RETURN` |
| 2 | `0x04` | `HAS_STATE` | `state_root:h32` is present after `token_id?` |
| 3..7 | `0xf8` | none | Unassigned; must be zero |

- `HAS_STATE` with `IS_BURN` (`(flags & 0x06) == 0x06`) rejects, so the valid flags are `0x00` to `0x05`. A burn never enters `UtxoRoot`, so a state root on it would be meaningless.
- A present `token_id` is nonzero. Native XPI has no token-ID field; zero is reserved for native identity in introspection and accounting.
- A present `state_root` is nonzero.
- `state_root` holds the single 32-byte state commitment (`STATEHASH` `0xc3`) of the coin's enforcement contract (`branches[1]`). Inputs verify it with `STATEVERIFY` (`0xed`) and outputs are authorized with `ENFORCEOUTPUT` (`0xeb`, `state_mode != 0`) ([Scripts](scripts.md)).
- Every output with `HAS_STATE` is explicitly authorized by at least one successful input or mint `ENFORCEOUTPUT` invocation with a state-constraining template.
- There is no token-operation field. An object or API supplying a nonzero token operation without a token-bearing output is invalid input to the encoder, not a native transfer.

### Spendable and burn outputs

| Kind | Flags | `paths` | `branches` |
| --- | --- | --- | --- |
| Spendable (`(flags & 0x02) == 0`) | `0x00`, `0x01`, `0x04`, `0x05` | `path_count` 1 to `MAX_OUTPUT_PATHS` | 1 to `MAX_OUTPUT_BRANCHES` branch roots |
| Burn or commitment (`(flags & 0x02) != 0`) | `0x02` native, `0x03` token | `path_count == 0` (`paths = []`, the byte `00`) | 1 to `MAX_OUTPUT_BRANCHES` commitment words, roots or hashes (up to 128 payload bytes) |

- Zero paths is valid if and only if `IS_BURN` is set, so zero paths are never confused with an unrestricted spend.
- A burn output's `value` is part of the output total `O_a`, so all of it is permanently burned. A burn is never inserted into the coin tree.
- A native spendable output below the dust limit rejects (`bad-txns-vout-dust`); [Monetary rules](monetary.md) gives the limit.
- Zero amounts do not bypass resource charges.

### Branches and paths

- Every output has `1 <= branch_count <= MAX_OUTPUT_BRANCHES`.
- The 32-byte entries in `branches` are pairwise distinct; a repeated entry rejects.
- Branch order stays committed as supplied.
- Every path holds at least one index, and its indices are strictly increasing in `0 .. branch_count − 1`.
- Paths are strictly lexicographically increasing integer vectors, with a proper prefix ordered first. A duplicate path rejects.
- Each branch root has a unique index in `0..3`, and each path is a subset of `0..3` of at most 4 indices. The branch-requirement opcodes rely on this.

### Output size bounds

| Constant | Value |
| --- | --- |
| `MAX_OUTPUT_BRANCHES` | 4 |
| `MAX_OUTPUT_PATHS` | 6 |
| `MAX_OUTPUT_BYTES` | 227 bytes |

- A serialized output is at most 227 bytes, and a decoder rejects a longer frame.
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

The 24 path bytes are six distinct sorted paths over four branches, each a length byte and its indices: one of 4 indices (5 bytes), four of 3 (16 bytes) and one of 2 (3 bytes).

| Record | Bytes |
| --- | --- |
| One-branch, one-path native output | 45 |
| One-branch, one-path token output | 77 |
| One-branch native burn | 43 |
| One-branch token burn | 75 |
| Largest output | 227 |
| Largest output without a state root | 195 |
| Largest native output without a state root | 163 |
| Largest burn with a token | 171 |
| Largest burn without a token | 139 |

The size of a `Coin` record holding an output is in [coin record](serialization.md#coin-record).

### Consequences of the output bounds

- **No parent-transaction loading.** Input resolution fetches only the compact `Coin` record ([Coin record](serialization.md#coin-record)), never the creating transaction.
- **Bounded output and coin size.** Scripts live in witnesses and contract state lives in `state_root` or branches, so an output holds only 32-byte branch roots, an optional 32-byte state root and path indices.
- **Bounded spend memory.** Spending 256 inputs needs at most 256 times the 298-byte native coin bound: 76,288 bytes.
- **Constant-time path checks.** Every branch index is in `0..3`, so a node can hold each path as a 4-bit mask, at most six per coin. `UTXOREQUIRESBRANCH`, `OUTPUTREQUIRESBRANCH`, `OUTPUTEXCLUSIVEBRANCH` and `OUTPUTCONTINUESBRANCH` are then $O(1)$ bitwise operations.

### Carrying data on outputs

Apart from the optional `state_root`, contracts and protocols commit data or Merkle roots in `branches` and verify proofs against them (`MERKLEROOT_SORTED`, `MERKLEROOT_INDEXED`, `LEAFHASH`, `NODEHASH`) in three ways. The first is a consensus rule; the other two are compiler and application conventions recorded in the contract's ABI.

| Pattern | Output | Where the data sits |
| --- | --- | --- |
| Burn commitment | `flags` `0x02` or `0x03`, `paths = []` | Up to four 32-byte words in `branches` |
| Data branch | `branches = [CodeRoot, StateMerkleRoot]`, `paths = [[0]]` | Unexecuted `branch[1..3]` registers |
| Data leaf | `branches = [root]`, `paths = [[0]]` | A leaf beside the methods inside the branch tree |

Burn commitment:

- It holds up to 128 bytes of commitment hashes, Merkle roots or topic and data words, and consumes no coin-set memory.
- Scripts in the creating transaction can inspect it with `OUTPUTFLAGS(j)`, `OUTPUTVALUE(j)`, `OUTPUTTOKENID(j)`, `OUTPUTBRANCHCOUNT(j)` and `OUTPUTBRANCH(j, k)`, and verify Merkle proofs against `OUTPUTBRANCH(j, k)`.
- It suits Frank/Stamp topic broadcasts, burn-weighted votes and verified on-chain data commitments.

Data branch:

- `paths = [[0]]` requires only `branch[0]` (`CodeRoot`), so `branch[1]` (`StateMerkleRoot`) never runs as a script. It is a 32-byte state or Merkle-root register; a coin has up to 3 such registers, `branch[1..3]`.
- Methods in `CodeRoot` read the current root in $O(1)$ with `INPUTINDEX <1> UTXOBRANCH`, verify or update leaves with `MERKLEROOT_INDEXED` or `MERKLEROOT_SORTED`, and require the successor output `j` to carry the updated root at `OUTPUTBRANCH(j, 1)`. `branch[0]` never changes.

Data leaf, for the most compact one-branch coin (45 bytes native, 77 with a token):

```text
DataLeaf(values) = Leaf(data_script(values))        # pushes of the values, then RETURN
root             = BranchNode(DataLeaf(values), M)   # M = root of the methods subtree
```

- `M` never changes; `root` changes whenever `values` do. The data script ends in `RETURN` so that it can never run as a method.
- The spender supplies the current `values` and `M` as witness arguments. The method checks `BranchNode(Leaf(data_script(values)), M) == BRANCHROOT` with `LEAFHASH` and `NODEHASH`, then requires `BranchNode(Leaf(data_script(new_values)), M)` on the successor output with `OUTPUTCONTINUESBRANCH` or `OUTPUTEXCLUSIVEBRANCH`.
- The cost is two leaf hashes and two node hashes per spend, whatever the number of methods. A method's membership proof is one sibling longer than it would be without state.

## Locks

All lock comparisons use the candidate block's derived height and its parent's median time past, never local wall time. A transaction that fails a lock in a block rejects (`bad-txns-nonfinal`); the mempool refuses an input whose relative lock is not yet met (`non-BIP68-final`). A failed lock is not permanent: the same transaction can be valid in a later block.

### Median time past

- `MTP(parent)` is the sorted median of up to the last eleven available ancestor timestamps, including the parent. With an even sample size, it is element `floor(n/2)` in zero-based sorted order.
- Genesis's pre-parent MTP is zero.
- Values are unsigned seconds since the Unix epoch; differences and additions use checked wide intermediates.

### Absolute locks

The lock word holds `lock_kind` in bits 0..7 and a 56-bit `lock_value` in bits 8..63 ([Lock word](serialization.md#lock-word)).

| `lock_kind` | Rule |
| --- | --- |
| `00` | No lock; `lock_value` is zero, so the whole word is zero |
| `01` | Candidate block height ≥ `lock_value` |
| `02` | `MTP(parent)` ≥ `lock_value` |

- `lock_kind` 3 to 255 rejects; those values are not an extension mechanism.
- No sequence value disables an absolute lock.
- Equality is valid.
- The 56-bit lock value avoids a 32-bit seconds horizon.
- A coinbase has lock zero.

### Relative locks

A spend's `sequence` sets a relative lock against the coin it spends.

- `sequence = ffffffff` disables the relative lock, and it is the only value that does.
- Otherwise only bits 0..15 and bit 22 may be set. Any other set bit fails to decode, so no such transaction exists.
- Bit 31 has no meaning of its own: `80000005` is not "no lock", it is not a transaction.
- A coinbase, a mint, an expired spend and a read always carry `ffffffff`, and so never a relative lock.

With `d = sequence & 65535`:

| Bit 22 | Rule |
| --- | --- |
| Clear | Candidate height ≥ `coin.creation_height + d` |
| Set | `MTP(parent)` ≥ `coin.creation_parent_mtp + 512*d` |

- `creation_parent_mtp` is the parent's MTP at the block that created the coin, stored in its coin record. Coinbase coins use the same metadata.
- An output created in the same block has `creation_height` equal to the candidate height and `creation_parent_mtp` equal to the current parent MTP, so only a zero relative delay can pass.
- Overflow rejects rather than wraps.
- The relative-lock encoding does not depend on local replacement policy.

## Coin resolution

Ordinary transactions in a block are in strict ascending `TxID` order ([Blocks](blocks.md)), so a child can sort before its parent. A block therefore registers outputs before it resolves inputs.

| Phase | Step |
| --- | --- |
| 1 | Insert the spendable coinbase outputs of the parent block into the candidate coin view. At height 1 nothing is inserted: the genesis coinbase creates no coins |
| 1 | Register every spendable output created by the block's ordinary transactions, rejecting any duplicate `TxID` or outpoint collision |
| 2 | Resolve every read input against the coins before the block: a coin registered in step 1 is not one of them, and no spend of this block has happened yet |
| 2 | Resolve and consume every consuming input against the coins before the block together with the block's registered outputs |
| 2 | Evaluate each transaction's scripts and deferred checks against its resolved coins |

Phase 2 rejects:

| Rule | Reject reason |
| --- | --- |
| A missing outpoint, or one already spent within or across transactions | `bad-txns-inputs-missingorspent` |
| An immature coinbase spend | `bad-txns-premature-spend-of-coinbase` |
| An expired spend of a coin that has not expired | `bad-txns-input-not-expired` |
| A read of a coin not in the coin set before the block, or created in it | `bad-txns-read-missing` |
| A read of an immature coinbase coin | `bad-txns-premature-read-of-coinbase` |
| A read of a legacy coin | `bad-txns-read-legacy-coin` |

- Mint inputs resolve and consume no coin. Their `(token_id, 0)` field never enters the spent-outpoint set or any block, mempool or Snowstorm conflict check, so two transactions minting the same token do not conflict through their mint inputs.
- Read inputs resolve a coin and consume none. A read outpoint never enters the spent-outpoint set or any conflict check: a reader and a spender of one coin do not conflict, and both may be in one block.
- Reads are resolved against the parent's coin set, which the parent's header commits to. A node that rebuilds history backwards from a snapshot checks a read in the coin set it rebuilds for the parent and authenticates against the parent's `state_root`; it needs no undo data for reads ([State](state.md#reads-and-the-coin-set)).
- Every spending input commits to its parent's `TxID`, so a dependency cycle among a block's transactions would need a 256-bit BLAKE3 cycle and is cryptographically impossible.
- Resolution fetches only the coin record, at most 298 bytes for a native coin.
- Each transaction evaluates its scripts in parallel against its immutable resolved coins ([Scripts](scripts.md)).

## Value accounting

Let `I_a` be the sum of consuming-input values for asset `a`, and `O_a` the sum of all output values for asset `a`, `IS_BURN` outputs included. Read inputs add nothing to `I_a`.

- Sums use checked arithmetic, and each is at most `MAX_MONEY` ([Amounts](#amounts)).
- Conservation is checked asset by asset by summing.
- The limit is per transaction and per asset only.

Native XPI:

- An ordinary transaction requires `I_native >= O_native` (`bad-txns-in-belowout`).
- The fee is `F = I_native − O_native`, and it is in `MoneyRange` (`bad-txns-fee-outofrange`).
- `O_native` includes native `IS_BURN` outputs, so the value on one is burned, not part of `F` and not claimable by miners.
- `value = 0` is valid for a zero-value data commitment.
- Tokens never pay native fees.
- [Costs and fees](costs-and-fees.md) gives the two lower bounds on `F`: the token burn and the fee floor.

Tokens follow the same sums; [Token conservation](tokens.md#token-conservation) gives what a surplus or shortfall means.

## Duplicates and replay

- The block transaction root commits, in order, to each transaction's `TxID` and `TxHash` together ([Transaction root](serialization.md#transaction-root)).
- Duplicate `TxID`s within a block reject (`bad-txns-duplicate`), whatever their witness arguments.
- Creating an output whose outpoint already exists in the current state rejects (`bad-txns-BIP30`). A coin is never overwritten, a coinbase coin included.
- No global duplicate-`TxID` ban and no BIP30 exception apply.
- Replaying a transaction on a competing fork can be valid if the same inputs exist there. ChainID separates networks, not every future fork of one network.

## Read inputs in the mempool

This is mempool policy, not consensus.

- A waiting transaction may read only a confirmed coin: one in the coin set of the current tip. A coin created by another waiting transaction cannot be read until it is mined (`bad-txns-read-missing`). This is the consensus rule applied at the next block, since a read coin must predate the block that holds its reader.
- A refused read is not an orphan: the reader waits on no parent, so it is refused outright (premature) and may be sent again after a block.
- At most 1000 waiting transactions may read one coin (`too-many-readers`). A block that spends the coin removes them all, and none of them paid, so the cap bounds the work and the free relay one spend can cause.
- A reader and a spender of the same coin do not conflict. Both may wait, both are relayed, and Snowstorm votes on them independently. Snowstorm also admits a new reader of a coin that a frozen batch spends, so the reader can freeze in a later layer and share a block with the spend; if a block mines only up to the spend, the reader is evicted before carry-over runs, returning its layer and later layers to the working set on the new tip.
- When a block spends a coin, every waiting transaction that reads it, and its descendants, are removed. A reader that the block itself includes is mined, not removed.
- A miner's block that spends a coin read by a transaction Snowstorm has finalized must include that reader; otherwise the block conflicts with a finalized transaction and is refused by block policy (`finalized-tx-conflict`). A block that matches a finalized batch is exempt: the batch is already decided. Readers mined into a disconnected block count while a reorganization runs. A reader is finalized only once the block holding its read coin is.
- On a reorganization every waiting transaction is checked again, reads included.

## Witness variants in the mempool

This is mempool policy, not consensus.

- Witness arguments are outside `TxID`, so one `TxID` can circulate with different valid `TxHash`es (for example, re-signed BIP340 randomness). Anyone can make an invalid variant of a valid transaction by altering its witness arguments.
- The mempool holds at most one transaction per `TxID`. A second variant of a `TxID` already in the mempool is refused (`txn-already-in-mempool`).
- When Snowstorm's vote picks a different variant of a `TxID` the mempool holds, the mempool replaces its variant with the winner, which keeps the entry's place, fee, time and children ([Snowstorm](snowstorm.md)).
- A rejection of a version 7 transaction is remembered by `TxHash` only, never by `TxID`, so an invalid variant cannot block the valid one that follows. A failure that does not depend on the witness arguments, such as rejected parents, is remembered by `TxID`.
