# Transaction encoding, identity and signatures

This page specifies the byte layout of a Lotus transaction, its inputs and outputs, the limits a transaction must meet, its locks, its two identities (`TxID` and `TxHash`) and the message a signature signs. The byte layouts of every structure are collected in [Serialization formats](../serialization.md).

## Primitive types

| Type | Bytes | Encoding |
| --- | --- | --- |
| `u8`, `u16`, `u32`, `u64`, `u128` | 1, 2, 4, 8, 16 | Unsigned, fixed width, little-endian |
| `i128` | 16 | Two's complement, little-endian |
| `h32` | 32 | Raw digest bytes |
| `CS(n)` | 1, 3, 5 or 9 | Shortest CompactSize of `n` |
| `Bytes(x)` | `CS(len(x))` + `len(x)` | Length-prefixed byte string |
| `Vec(xs)` | `CS(count)` + items | Count-prefixed sequence; each use fixes the item type |

- Concatenation has no padding.
- Shortest lengths are mandatory; a longer CompactSize rejects.
- Trailing bytes within the enclosing transaction frame reject.
- Every interface displays an `h32` in the same order as its bytes, with no byte reversal. This covers TxIDs, TxHashes, block IDs and token IDs.

Before reading a size or count, a decoder checks the declared count against its cap, checks the remaining frame bytes against a conservative minimum, and checks every addition and multiplication against overflow. An announced large count does not authorize allocation.

## Amounts

- An amount is a `u64` of at most `MAX_MONEY = 2^62` atoms.
- Within one transaction, each asset's input total and its output total are each at most $2^{62}$. A positive mint delta, carried as a `u128` in the mint selector, is therefore at most $2^{62}$ too.
- Totals over several transactions are `u128`, computed with checked operations.

## Transaction layout

```text
Tx = version:u32(7) || lock:u64
     || input_count:u16 || output_count:u16
     || Input[input_count] || Output[output_count]
```

| Field | Type | Bytes | Meaning |
| --- | --- | --- | --- |
| `version` | `u32` | 4 | Always 7 |
| `lock` | `u64` | 8 | Lock word: `lock_kind` in bits 0..7, `lock_value` in bits 8..63 |
| `input_count` | `u16` | 2 | Number of inputs, 1..256 |
| `output_count` | `u16` | 2 | Number of outputs, 1..256 |
| inputs | `Input[input_count]` | variable | In wire order |
| outputs | `Output[output_count]` | variable | In wire order |

- The fixed prefix is **16 bytes** (4+8+2+2). Nothing follows the outputs.
- On the wire the first lock byte is `lock_kind` and the next seven bytes are `lock_value`, little-endian.
- There is no transaction-kind field: a coinbase is recognized by its input.
- There is no token-operation byte, scriptSig, annex, hidden per-input signature-mode byte, separate mint section, or optional trailing section.

### Version

- Version 7 is chosen so that no parser for Bitcoin-family or Lotus Legacy transactions (versions 1 and 2) mistakes a Lotus transaction for one of its own.
- On mainnet and testnet every transaction, the coinbase included, is version 7; any other version rejects (`bad-txns-version`).
- Regtest alone also accepts the inherited versions 1 and 2, kept for its inherited tests ([Spending a legacy coin](#spending-a-legacy-coin)).

### Lock word

```text
lock_kind  = lock & 0xff              (bits 0..7)
lock_value = lock >> 8                (bits 8..63, 56 bits)
```

`lock_kind` values 3..255 are unassigned and reject; they are not an extension mechanism. [Absolute locks](#absolute-locks) gives the meaning of kinds 0, 1 and 2.

## Limits

| Limit | Value | Reject reason |
| --- | --- | --- |
| Inputs per transaction (`MAX_INPUTS`) | 1..256, spends and mints together | `bad-txns-vin-empty`, `bad-txns-too-many-inputs` |
| Outputs per transaction (`MAX_OUTPUTS`) | 1..256 | `bad-txns-vout-empty`, `bad-txns-too-many-outputs` |
| Serialized transaction size | 100..33,554,432 bytes | `bad-txns-undersize`, `bad-txns-oversize` |
| Coinbase transaction size (`MAX_COINBASE_BYTES`) | at most 10,000 bytes | `bad-cb-size` |
| `CoinbaseData` element (`MAX_ELEMENT_BYTES`) | 1..8192 bytes | decode failure |
| Script bytes in one witness | at most 10,000 | decode failure |
| Membership-proof siblings in one witness | at most 64 | decode failure |
| Witness arguments in one witness | at most 65,535 | decode failure |
| Bytes in one witness argument | at most 8192 | decode failure |
| Witnesses in one spend input | 1..4 (`MAX_OUTPUT_BRANCHES`) | decode failure |
| `path_index` of a spend input | 0..5 (`MAX_OUTPUT_PATHS` − 1) | decode failure |
| Output bounds | see [Outputs](#outputs) | decode failure |

- The `u16` count fields could encode 65,535, but a transaction has at most 256 inputs and 256 outputs. That is also the largest bound one `ENUMERATE` loop takes ([P03](vm-semantics.md)), so one loop always covers a whole transaction.
- A larger payment set is expressed as chained transactions.
- Unknown version or flags reject.
- Indexing of inputs and outputs is zero-based.

## Inputs

```text
Input = prev_txid:h32 || prev_index:u32 || sequence:u32 || flags:u8
        || authorization(flags)
authorization(01 spend)    = CS(path_index) || Vec(BranchWitness)
authorization(02 coinbase) = CoinbaseData
authorization(03 mint)     = BranchWitness
authorization(04 expired)  = (nothing)
CoinbaseData  = Vec(Bytes(data))  // count 0 or 1; present data length 1..8192
BranchWitness = CoreWitness || Vec(Bytes(arg))
CoreWitness   = Bytes(script) || Vec(h32 sibling)
```

| `flags` | Kind | `prev_txid` | `prev_index` | `sequence` | Authorization | Consumes a coin |
| --- | --- | --- | --- | --- | --- | --- |
| `01` | Spend | Coin's transaction | Coin's output index | `ffffffff` or a relative lock | `CS(path_index) \|\| Vec(BranchWitness)` | Yes |
| `02` | Coinbase | Parent BlockID | Block height | `ffffffff` | `CoinbaseData` | No |
| `03` | Mint | Token ID | 0 | `ffffffff` | One `BranchWitness` | No |
| `04` | Expired spend | Coin's transaction | Coin's output index | `ffffffff` | Nothing | Yes |

- `00` and every other flags value reject.
- The numbering 1 spend, 2 coinbase, 3 mint is used wherever the kind of an input or invocation is tagged: in input flags, in the signing selectors and by P03's `INVOCATIONKIND`.
- Inputs may not repeat a `(prev_txid, prev_index)` pair, whatever their flags.
- There is no read-only input kind: every inspected coin is consumed.

### Ordinary transactions

- An ordinary transaction is one with no coinbase input.
- It requires at least one consuming input (spend or expired spend).
- A native imbalance becomes fees and a token imbalance becomes a token burn under the accounting rules ([consensus](../consensus.md)).
- A transaction that carries nothing forward needs only one `IS_BURN` output, whose value may be zero.

### Coinbase

A coinbase is a transaction whose only input has flags `02`. The first transaction of a block MUST be a coinbase, and no later transaction may contain a flags-`02` input.

| Coinbase input field | Value |
| --- | --- |
| `prev_txid` | The parent BlockID (zero at genesis) |
| `prev_index` | The derived block height as `u32` |
| `sequence` | `ffffffff` |
| `CoinbaseData` | Count 0 (absence) or 1; a present element is 1..8192 bytes |

- A count greater than one, an empty present element, and an oversized element reject.
- The derived height MUST fit `u32`; overflow rejects rather than wrapping.
- The parent BlockID and derived height MUST match the block context, including the zero parent ID at genesis.
- A coinbase has exactly one input and no spends or mints. It requires at least one output and lock zero.
- Its outputs are native only: `(flags & 0x05) == 0`, so no `HAS_TOKEN` and no `HAS_STATE`. A coinbase runs no script, so it can neither mint a token nor authorize a state root. It may still have `IS_BURN` outputs.
- A coinbase transaction is at most `MAX_COINBASE_BYTES = 10,000` serialized bytes (`bad-cb-size`).
- The coinbase's native outputs, burn outputs included, total at most the block's entitlement: the subsidy plus half of the fees that remain after the token burn ([issuance](issuance-and-time.md), [resources](resources-and-parameters.md)). A larger claim rejects (`bad-cb-amount`). A block owes no charge for its coinbase.

`CoinbaseData` is opaque vanity or extranonce data:

- It is never executed, scanned for `OP_SUCCESS_N`, interpreted as `BranchWitness`, or used as a proof or authorization.
- Its encoded count, length and payload are wire bytes of the transaction.
- The pool built into the node may vary `CoinbaseData` per worker, which changes both transaction identities and the block transaction root, or vary outputs and templates.

Coinbase identity:

- Parent ID and height distinguish coinbase identities along one chain without requiring distinct data across competing siblings.
- Sibling blocks with the same parent and height MAY use identical coinbase transactions.
- There is no global duplicate-coinbase ban and no BIP30-style exception to occupied-outpoint rejection. The within-block duplicate-TxID and occupied-outpoint checks still apply.
- The coinbase contains no current-block ID or current-state root. Its core depends only on parent, height and template data, which avoids a cycle through the state root.

Genesis:

- The genesis block's coinbase has zero native issuance and initializes the monetary state without advancing a recurrence ([P02](commitments-and-state.md#genesis-and-monetary-indexing)).
- Its `CoinbaseData` is the network's genesis message and its one output is a zero-value burn. The mainnet genesis bytes are fixed except the header nonce, which is set at launch (see [header and mining](header-and-mining.md)).

### Mint

A mint is an input with flags `03`. It resolves no coin and is not a consuming input.

- Its authorization is one `BranchWitness`.
- `mint_root` is computed from `Leaf(script)` and the supplied siblings exactly as a branch root is ([P02](commitments-and-state.md#branch-mast-unordered-membership)).
- `prev_txid` holds the token ID, which MUST be nonzero and equal `mint_root` itself. The root is already a domain-tagged BLAKE3 commitment, so it is not hashed again.
- `prev_index` MUST be zero and `sequence` MUST be `ffffffff`.
- `input_count` counts mint inputs. A transaction that mints nothing carries no mint bytes.

A token's mint policy is a script tree like any branch:

- Several mint methods may be committed; only the one used is revealed. A single-script policy is the zero-sibling case.
- The token ID, revealed script and membership proof sit in the core; the method arguments are witness-only data, as with a spend input's branch witness.
- A token ID and a branch root are the same kind of value, so every script tree names a token whose ID is its root.
- Leaves are not typed, so a contract keeps its mint scripts and its spend scripts in separate trees ([P02](commitments-and-state.md)). The token ID is the root of the mint scripts alone, and they name the root of any rules tree that outputs must carry.
- The spend/mint tag in the signature selector keeps a signature for one use from authorizing the other.

Mint accounting:

- Mint inputs may appear at any input position and are committed in wire order.
- The no-repeat rule permits at most one mint input per token ID.
- Mint inputs MUST exactly cover positive token deltas: one for every token whose output sum exceeds its consuming-input sum, and none for any other token.
- A mint input contributes no amount of its own; the positive delta is computed by accounting and bound into its invocation.
- Several mint inputs in one transaction mint several tokens.
- A real outpoint and a mint pseudo-outpoint use different hash domains (`H_txid`, `H_branch`) and different flags.

### Expired spend

An expired spend is an input with flags `04` ([coin expiry](../consensus.md#coin-expiry)).

- It names a coin by `prev_txid` and `prev_index`; `sequence` MUST be `ffffffff`.
- Nothing follows the flags byte, so the input is exactly 41 bytes: no path index, no witness, and no script runs.
- It is a consuming input: it resolves the coin, whose whole output enters `CoinEntry(i)` and the accounting as a spend input's does.
- Its `InputCore(i)` is the input itself.
- It is valid only in a block at or above the coin's `expiration_height`.

## Outputs

```text
Output = flags:u8 || value:u64 || token_id? || state_root?
         || Vec(h32 branch_root) || Vec(Vec(CS(branch_index)))
```

| Field | Type | Bytes | Meaning |
| --- | --- | --- | --- |
| `flags` | `u8` | 1 | Output flags, below |
| `value` | `u64` | 8 | Amount in atoms of the output's asset |
| `token_id` | `h32` | 32 if `HAS_TOKEN` | Nonzero token ID |
| `state_root` | `h32` | 32 if `HAS_STATE` | Nonzero state commitment |
| `branches` | `Vec(h32)` | `CS` + 32 each | 1..4 pairwise distinct branch roots |
| `paths` | `Vec(Vec(CS))` | variable | Spend paths: lists of branch indices |

| Bit | Value | Name | Meaning |
| --- | --- | --- | --- |
| 0 | `0x01` | `HAS_TOKEN` | `token_id:h32` is present and nonzero |
| 1 | `0x02` | `IS_BURN` | Provably unspendable burn or commitment output, analogous to `OP_RETURN` |
| 2 | `0x04` | `HAS_STATE` | `state_root:h32` is present after `token_id?` |
| 3..7 | `0xf8` | none | Unassigned; MUST be zero |

| Output bound | Value |
| --- | --- |
| `MAX_OUTPUT_BRANCHES` | 4 |
| `MAX_OUTPUT_PATHS` | 6 |
| `MAX_OUTPUT_BYTES` | 227 bytes (195 for the largest output without a state root, plus 32) |

Flag rules:

- `HAS_STATE` together with `IS_BURN` (`(flags & 0x06) == 0x06`) rejects, so valid flags are `0x00`, `0x01`, `0x02`, `0x03`, `0x04` and `0x05`. A burn is pruned and never enters `UtxoRoot`, so a state root on it would be meaningless.
- A present `state_root` MUST be nonzero, like `token_id`.
- `state_root` holds the single 32-byte state commitment (`STATEHASH` `0xc3`) of the coin's enforcement contract (`branches[1]`). It is verified in $O(1)$ on inputs by `STATEVERIFY` (`0xed`) and on outputs by `ENFORCEOUTPUT` (`0xeb` with `state_mode != 0`) in [P03](vm-semantics.md), which requires every `HAS_STATE` output in a transaction to be explicitly authorized by at least one input or mint script.

Spendable and burn outputs:

- Every spendable output (`(flags & 0x02) == 0`) must have a nonempty authorization policy: `path_count in 1..MAX_OUTPUT_PATHS`.
- A native spendable output below the dust limit rejects (`bad-txns-vout-dust`, [resources](resources-and-parameters.md)).
- Every burn or commitment output (`(flags & 0x02) != 0`) must have `path_count == 0` (`paths = []`) and `branch_count in 1..MAX_OUTPUT_BRANCHES`.
- A burn output's `value` is included in the transaction's output sum (`O_a`), so 100% of it is permanently burned. It is never inserted into the coin tree (`UtxoRoot`).
- Zero amounts do not bypass resource charges.

### Branches and paths

- Every output has `1 <= branch_count <= MAX_OUTPUT_BRANCHES`, and its 32-byte entries in `branches` must be pairwise distinct; a repeated entry rejects.
- Branch order stays committed as supplied.
- For spendable outputs, `path_count` is `1..MAX_OUTPUT_PATHS`. Paths are nonempty and lexicographically ordered, with strictly increasing indices in `0..branch_count-1`.
- For burn and commitment outputs, `path_count` MUST be `0`.
- Because `path_count == 0` is valid if and only if `(flags & 0x02) != 0`, zero paths are never confused with an unrestricted spend.
- Uniqueness gives each branch entry a single index in `0..3`, which the branch-requirement opcodes in P03 rely on.

### Consequences of the output bounds

- **No parent-transaction loading.** Input resolution fetches only the compact `Coin` record (`Outpoint || Bytes(Output) || creation_height || creation_parent_mtp || coinbase`, plus the 17-byte version and lifespan suffix of [P02](commitments-and-state.md)), never the creating transaction.
- **Bounded `Output` and `Coin` size.** Scripts live in witnesses and contract state lives in `state_root` (`HAS_STATE` `0x04`, 32 bytes) or branches, so an `Output` contains only 32-byte `branch_root`s, an optional 32-byte `state_root`, and path indices. A standard 1-branch, 1-path output is 45 bytes native and 77 bytes with a token.
- **Bounded spend memory.** Spending a transaction's 256 inputs needs at most 256 times the native `Coin` bound of 298 bytes: 76,288 bytes.
- **$O(1)$ path checks.** Every branch index is in `0..3`, so a node can hold each path as a 4-bit mask, at most six per coin. `UTXOREQUIRESBRANCH`, `OUTPUTREQUIRESBRANCH`, `OUTPUTEXCLUSIVEBRANCH` and `OUTPUTCONTINUESBRANCH` are then $O(1)$ bitwise operations.

## Absolute locks

All comparisons use the candidate block's derived height and its parent's median time, not local wall time.

- `MTP(parent)` is the sorted median of up to the last eleven available ancestor timestamps, including the parent. With an even initial sample size, use element `floor(n/2)` in zero-based sorted order.
- Genesis's pre-parent MTP is zero.
- Values are unsigned seconds since the Unix epoch; differences and additions use checked wide intermediates.

| `lock_kind` | Rule |
| --- | --- |
| `00` | Disabled; `lock_value` MUST be zero |
| `01` | Candidate block height ≥ `lock_value` |
| `02` | `MTP(parent)` ≥ `lock_value` |

- No sequence value disables an absolute lock.
- Equality is valid; this is specified, not inherited from Bitcoin's locktime rules.
- The 56-bit lock value avoids a 32-bit seconds horizon.
- A transaction that fails a contextual lock is not permanently invalid for every later block.

## Relative locks

For consuming inputs, `sequence = ffffffff` disables relative locking, and it is the only value that does.

- Otherwise only bits 0..15 and bit 22 may be set. Any other set bit rejects the transaction's encoding, so no such transaction exists.
- Bit 31 has no meaning of its own: `80000005` is not "no lock", it is not a transaction.
- A coinbase, a mint and an expired spend always carry `ffffffff` and so never a relative lock.

With `d = sequence & 65535`:

| Bit 22 | Rule |
| --- | --- |
| Clear | Candidate height ≥ `coin.creation_height + d` |
| Set | `MTP(parent)` ≥ `coin.creation_parent_mtp + 512*d` |

- `creation_parent_mtp` is the parent's MTP at the block that created the coin, stored in its authenticated coin record. Coinbase coins use the same metadata.
- Same-block ordinary outputs have `creation_height` equal to the candidate height and `creation_parent_mtp` equal to the current parent MTP, so only a zero relative delay can pass.
- Overflow rejects rather than wraps.
- Relative-lock encoding is independent of local replacement policy.

## Coinbase maturity

- A coinbase coin may be consumed only when `height - creation_height >= COINBASE_MATURITY`, with `COINBASE_MATURITY = 100` (`bad-txns-premature-spend-of-coinbase`).
- Maturity is a separate height check from relative locks.
- Ordinary coins have no maturity delay and may be spent in the block that creates them.

## Transaction identities

`Input(i)` is input `i` as serialized on the wire. `InputCore(i)` is input `i` with each spend or mint `BranchWitness` replaced by its `CoreWitness`: only that witness's `Vec(Bytes(arg))` (the argument count and argument byte strings) is omitted.

| Input kind | `InputCore(i)` retains |
| --- | --- |
| Spend | The 41 fixed bytes, `CS(path_index)` and `Vec(CoreWitness)`: each witness's `Bytes(script) \|\| Vec(h32 sibling)` |
| Mint | The 41 fixed bytes and `CoreWitness` (`Bytes(script) \|\| Vec(h32 sibling)`) |
| Coinbase | The whole input, `CoinbaseData` included: `InputCore(0)` is byte-identical to `Input(0)` |
| Expired spend | The whole 41-byte input |

`CoinbaseData` is not a `BranchWitness` or a method argument, so changing it changes both `TxID` and `TxHash`. The leaf and identity domains of the coinbase still differ.

As in Lotus Legacy's Malfix design (`101-implement-malfix.patch`), both identities commit to the 16-byte header and to bottom-up indexed binary Merkle roots (`IndexedTreeRoot`, [P02](commitments-and-state.md#indexed-binary-merkle-tree-transaction-inputs-outputs-and-coins-indexedtreeroot)) of the inputs and outputs:

```text
TxHeaderCore     = version:u32 || lock:u64 || input_count:u16 || output_count:u16
InputCoreLeaf(i) = H_inputcore(InputCore(i))
InputFullLeaf(i) = H_inputfull(Input(i))
OutputLeaf(j)    = H_output(Bytes(Output[j]))

InputsRoot       = IndexedTreeRoot(InputCoreLeaf[0 .. input_count - 1])
FullInputsRoot   = IndexedTreeRoot(InputFullLeaf[0 .. input_count - 1])
OutputsRoot      = IndexedTreeRoot(OutputLeaf[0 .. output_count - 1])

TxID             = H_txid(ChainID || TxHeaderCore || InputsRoot || OutputsRoot)
TxHash           = H_txhash(ChainID || TxHeaderCore || FullInputsRoot || OutputsRoot)
```

- Both top-level hashes take an exact fixed 112-byte preimage (`32 + 16 + 32 + 32 = 112` bytes, two BLAKE3 blocks).
- `OutputsRoot` and every `OutputLeaf(j)` are computed once per transaction and shared by `TxID`, `TxHash` and signing modes `01` and `02`.
- `TxHash` is the hash of the complete transaction, witnesses and arguments included.
- The identities are computed from the transaction's bytes; the input and output caps are validation rules and do not enter them.

### Proving one input or output in script

`InputsRoot` and `OutputsRoot` are `IndexedTreeRoot` commitments and `H_name(x) = BLAKE3(ASCII(tag) || 00 || x)`. A script can therefore verify any individual input `InputCore(m)` or output `Output[k]` of a parent or injected transaction (`OUTPOINTTXID(i)`) in $O(\log N)$ space, without pushing the whole parent transaction:

1. Fold the sibling proof with `MERKLEROOT_INDEXED` (`0xc1`, `hash_alg = 0`).
2. Hash the 112-byte `TxID` preimage with `<"Lotus/txid\x00"> SWAP CAT BLAKE3` (`0xba`).

### Why the core keeps witnesses without arguments

Including the witnesses without their arguments in `InputCore(i)` is a security requirement:

- It binds `InputsRoot` and `TxID` to the selected path, every revealed spend or mint script (`Bytes(script)`), and every Merkle membership proof (`Vec(h32 sibling)`).
- A transaction therefore cannot have its executed methods, branch proofs, proof-hashing costs or instruction-boundary `OP_SUCCESS_N` scan status substituted while keeping the same `TxID`. This holds even on branches or mints that execute no `CHECKSIG`, across chained outpoint references (`prev_txid`), `TXID` introspection and mempool `TxID` deduplication.
- Keeping `Vec(Bytes(arg))` outside `InputCore(i)` avoids signature self-reference, lets signers produce signatures in parallel, and lets presigned or chained transactions reference `prev_txid` before witness arguments are signed.

### Duplicates and replay

- The block transaction root commits, in order, to each transaction's `TxID` and `TxHash` together ([P02](commitments-and-state.md#block-transaction-commitment-prefix-sharded-merklix-subtree-a-and-top-level-coinbaseleaf)).
- Duplicate `TxID`s within a block reject regardless of witness-argument differences.
- Inserting any output whose outpoint already exists in the current state rejects. A coin is never overwritten, including a coinbase coin.
- No global duplicate-TxID ban or BIP30 exception applies.
- Replaying a transaction on a competing fork can be valid if the same inputs exist there. ChainID separates networks, not every future fork of one network.

## Resolved coins and `CoinsRoot`

Signers authorize the resolved input policies and the exact scripts and proofs committed in `InputsRoot` (`TxID`), not just the resulting outputs. A coinbase runs no script, so none of the following is defined for it.

```text
CoinEntry(spend) = Bytes(CoinOutput(resolved_coin))
CoinEntry(mint)  = Bytes(empty)
CoinOutput(coin) = Output(coin)            for a Lotus coin
                 = LegacyCoinOutput(coin)  for a legacy coin (see "Spending a legacy coin")
CoinLeaf(i)      = H_coinentry(CoinEntry(i))
CoinsRoot        = IndexedTreeRoot(CoinLeaf[0 .. input_count - 1])
```

- `InputsRoot` already commits, in input and selected-path order, to each spend input's `CS(path_index)` and `Vec(CoreWitness)` and each mint input's `CoreWitness`.
- Together with `CoinsRoot`, this fixes the resolved coin's `branches` and `paths`, the required branch index `paths[path_index][j]` for each positional witness `j`, and the exact revealed script bytes and membership proof at every spend and mint position. No separate `AuthPlan` structure is needed.
- Scripts and their proofs are checked against the resolved coin's roots (or the mint's token ID) before script execution.

`CoinEntry(i)`:

- For each spend input it commits to the complete serialized output, in wire order. Outpoints, flags, sequences and core witnesses are already in `InputCore(i)`, and `input_count` is bound in `TxHeaderCore` inside `TxID`.
- For a mint input it is the single byte `00` (zero-length `Bytes`). This keeps `CoinLeaf[0 .. input_count - 1]` aligned with input indices and cannot be confused with a serialized output.
- It excludes confirmation height, creation MTP and coinbase status. Those fields remain authenticated contextual inputs for locks and maturity; they do not affect the signing digest.
- Moving the same ordinary coin to a different block can change contextual validity without changing the signature's intent.

## Witness arguments

- Argument vectors (`Vec(Bytes(arg))`) are excluded from `InputCore(i)` (`TxID`) and from `SigMessage`.
- They are committed by `FullInputsRoot` (`TxHash`) and validated at execution.
- This avoids signature self-reference and allows independent signature production.
- A method that needs authenticated application arguments must verify them explicitly or bind their effect to committed transaction fields. Argument bytes are not, in general, signer-immutable.
- There is no TxHash introspection opcode.

## Signature messages

Three signing modes are proposed. The mode is always part of the message. A 64-byte signature selects mode `00`; a 65-byte signature is 64 signature bytes followed by one mode byte, which MUST be `01` or `02`. Any other length or trailing byte, including an explicit `00`, is a script error. Because adding a mode later would take a hard fork, this set is meant to be complete: there is no NONE, no all-inputs-one-output mode, no CODESEPARATOR, signature deletion, or legacy fallback. More unusual commitments are built in script from introspection and CHECKDATASIG.

```text
SpendSelector = 01 || input_index:u32 || branch_index:u32 || Leaf(script)
MintSelector  = 03 || token_id:h32 || positive_delta:u128 || Leaf(mint_script)

OwnInputHash(i) = H_owninput(InputCore(i) || Bytes(CoinOutput(resolved_coin_i)))

mode 00 FULL
  SigMessage = H_sighash(ChainID || 00 || TxID || CoinsRoot || Selector)
mode 01 OWN_INPUT_ALL_OUTPUTS
  SigMessage = H_sighash(ChainID || 01 || version:u32 || lock:u64
                         || OwnInputHash(i) || OutputsRoot || Selector)
mode 02 OWN_INPUT_ONE_OUTPUT
  SigMessage = H_sighash(ChainID || 02 || version:u32 || lock:u64
                         || OwnInputHash(i) || OutputLeaf(i) || Selector)
```

| Mode | Name | Bitcoin analogue | Commits to | Preimage bytes |
| --- | --- | --- | --- | --- |
| `00` | `FULL` | ALL | `TxID`, `CoinsRoot`, selector | 138 (spend), 178 (mint) |
| `01` | `OWN_INPUT_ALL_OUTPUTS` | ALL\|ANYONECANPAY | version, lock, `OwnInputHash(i)`, `OutputsRoot`, selector | 150 |
| `02` | `OWN_INPUT_ONE_OUTPUT` | SINGLE\|ANYONECANPAY | version, lock, `OwnInputHash(i)`, `OutputLeaf(i)`, selector | 150 |

| Selector | Bytes | Fields |
| --- | --- | --- |
| `SpendSelector` | 41 | `01`, `input_index:u32`, `branch_index:u32`, `Leaf(script)` |
| `MintSelector` | 81 | `03`, `token_id:h32`, `positive_delta:u128`, `Leaf(mint_script)` |

Mode rules:

- `i` is `input_index`, the zero-based index of the input whose script is executing.
- `branch_index` is `paths[path_index][j]`, the index in the spent coin's `branches` array of the branch that witness `j` satisfies.
- Modes 01 and 02 are defined only for spend invocations; a 65-byte signature in a mint invocation is a script error.
- In mode 02 the paired output is the one at the same index `i` as the input (`OutputLeaf(i) = H_output(Bytes(Output[i]))`); `i >= output_count` is a script error (both in `CHECKSIG` and in `SIGHASH`), never a signature over a placeholder.
- Same-index pairing is what stops one output from satisfying two different signed inputs.
- P02's registry holds the tags `inputcore = Lotus/inputcore`, `inputfull = Lotus/inputfull`, `coinentry = Lotus/coinentry`, `owninput = Lotus/owninput`, and `output = Lotus/output`.

### Fixed-size preimages

Every `SigMessage` preimage in all three modes is fixed-size, at most 4 BLAKE3 64-byte compression blocks including the domain prefix. This removes Bitcoin's $O(N^2)$ sighash hashing in both full and partial modes:

- `InputCore(i)` contains all revealed scripts and Merkle proofs for input `i`. Hashing raw `InputCore(i)` inside `H_sighash` on every partial-mode signature would re-hash potentially kilobytes of witness scripts whenever an input executes multiple branches or checks multiple signatures.
- Instead, a validator computes `OutputLeaf(j)`, `OutputsRoot`, `InputCoreLeaf(i)`, `InputsRoot`, `TxID`, `CoinsRoot` and `OwnInputHash(i)` in linear $O(\text{tx bytes} + \text{resolved coin bytes})$ time.
- Every `CHECKSIG` or `SIGHASH` execution then hashes at most 4 BLAKE3 blocks, in $O(1)$ time.

### What a partial-mode signature covers

- It covers the transaction version and lock, the 32-byte digest `OwnInputHash(i)` of the signer's own outpoint, sequence, path choice, revealed scripts, membership proofs (`InputCore(i)`) and resolved coin (`Bytes(Output(resolved_coin_i))`), the stated outputs (`OutputsRoot` or `OutputLeaf(i)`), and `SpendSelector` (including `input_index`, `branch_index` and `Leaf(script)`).
- It does not cover any other input, any other input's coin, or in mode 02 any other output; anyone may add those at other indices.
- It is bound to one coin through the outpoint and to input index `i` (and in mode 02 output index `i`) through `SpendSelector`. It remains usable in any transaction that satisfies it until that coin is spent.
- The absolute lock is a not-before bound, not an expiry, and no script condition can express an expiry either. A signed offer stays usable until one of its inputs is spent, so withdrawing it means spending that coin.
- Wallets and signing devices must display the mode and must not treat a partial-mode request as an ordinary payment.

### Why the selector binds input and branch

`SpendSelector` binds `input_index:u32` and `branch_index:u32` in addition to `Leaf(script)`.

- Witness argument vectors `Vec(Bytes(arg))` are excluded from `InputCore(i)` (`TxID`) and `SigMessage`.
- Without `input_index` and `branch_index`, a signature made for one input, or one branch of a multi-branch path, could be replayed on another input or branch in the same transaction that executes the same `Leaf(script)` with a different witness argument vector. An example is a parameterized script that reads an argument index, amount or payload checked against transaction state.
- Binding `(input_index, branch_index, Leaf(script))` prevents that cross-input and cross-branch replay, while a `(message, public key, signature)` verification result can still be reused if the same invocation checks the same signature more than once.

## Signature checks

CHECKSIG verifies the stack signature against **these 32 message bytes**, using the BIP340 algorithm unmodified (including its SHA256-based challenge calculation). Do not substitute BLAKE3 inside BIP340 because Lotus uses BLAKE3 for its message construction. No current block hash/height/time, coin confirmation metadata, witness arguments (including signatures) or TxHash enters this preimage. Reorganizations still require rechecking contextual validity and caches.

CHECKSIG stack order is `[..., signature, public_key]`; it consumes both and pushes canonical int128 Boolean. Public key is exactly 32-byte BIP340 x-only encoding; an invalid key encoding is a script error. The signature operand verifies only if it is 64 or 65 bytes as defined above, of which the first 64 are the BIP340 signature, and that signature verifies. Any signature that does not verify, the empty one, one of another length or mode byte and a correctly sized failing one alike, pushes false. CHECKSIGVERIFY makes the same checks, pushes nothing, and fails the script on a signature that does not verify; its checks may be deferred to a batch ([P03](vm-semantics.md#signature-results), owner decision of 2026-12-15). Wallets must not reuse signing nonces across messages or signature algorithms. [BIP340](https://github.com/bitcoin/bips/blob/master/bip-0340.mediawiki) defines the signature algorithm; this packet defines Lotus's message.

## Spending a legacy coin

A legacy coin is a coin created by a legacy (version 1 or 2) transaction output. Only regtest accepts version 1 and 2 transactions, so legacy coins exist only on regtest; mainnet and testnet hold none. A version 7 transaction spends a legacy coin only through the bridge below. A legacy coin is native value: it has no flags, token, state, branches or paths.

### Coin encoding

Wherever a Lotus coin contributes its `Output` wire, a legacy coin contributes:

```text
LegacyCoinOutput = 80 || value:u64 || Bytes(scriptPubKey)     # scriptPubKey at most 10,000 bytes
```

| Field | Type | Bytes | Meaning |
| --- | --- | --- | --- |
| discriminator | `u8` | 1 | `80` |
| `value` | `u64` | 8 | Atoms; MUST be in `MoneyRange` |
| `scriptPubKey` | `Bytes` | `CS` + up to 10,000 | Opaque legacy script |

- The leading `80` is not a valid `Output.flags` byte (bits 3..7 must be zero), so a decoder distinguishes the two encodings by their first byte and they cannot collide.
- The length is a shortest CompactSize and there are no trailing bytes.
- The codec accepts any script up to 10,000 bytes, but only the two templates below can be spent.
- The `Coin` record holds `Bytes(LegacyCoinOutput)` in place of `Bytes(Output)` ([P02](commitments-and-state.md)).
- The same wire is used in `CoinEntry` (and therefore `CoinLeaf` and `CoinsRoot`), in `OwnInputHash`, and in coin introspection:

```text
CoinLeaf(i)     = H_coinentry(Bytes(LegacyCoinOutput))
OwnInputHash(i) = H_owninput(InputCore(i) || Bytes(LegacyCoinOutput))
```

### Spend rules

A version 7 input with flags `01` whose resolved coin is a legacy coin is a *legacy-bridge input*. Mint and coinbase inputs resolve no coin, so they never are. The rules apply in this order, each rejecting the transaction:

1. The coin's `scriptPubKey` MUST be exactly the P2PKH template `76 a9 14 <hash:20> 88 ac` (25 bytes) or the P2SH template `a9 14 <hash:20> 87` (23 bytes). Any other legacy script cannot be spent by a version 7 transaction.
2. `path_index` MUST be `0`, the input MUST have exactly one witness, and that witness MUST have no siblings. The path checks do not apply, because the coin has no paths.
3. P2SH: the witness script is the redeem script, and `HASH160(redeem_script)` MUST equal the coin's 20-byte hash. Its arguments are any number of stack items.
4. P2PKH: the witness script MUST be empty, and the arguments MUST be exactly `[signature, public_key]`. `public_key` is a 33-byte compressed SEC key (prefix `02` or `03`), and `HASH160(public_key)` MUST equal the coin's 20-byte hash. An uncompressed key rejects.

`HASH160(x) = RIPEMD160(SHA256(x))`, as in the legacy template.

### Invocation and message

A legacy-bridge input has exactly one invocation: witness `0`, kind spend, `branch_index = 0`. Its `SpendSelector` uses the legacy bridge leaf in place of `Leaf(script)`:

```text
LegacyBridgeLeaf = H_branch(03 || Bytes(scriptPubKey) || Bytes(witness_script))
SpendSelector    = 01 || input_index:u32 || 00000000 || LegacyBridgeLeaf
```

- `witness_script` is the witness's script: empty for P2PKH, the redeem script for P2SH.
- Prefix `03` differs from the leaf prefix `00` and the node prefix `01` of the branch domain (P02). No branch leaf equals a bridge leaf, so a signature for a bridge spend never verifies as a native spend by the same key, or the reverse.
- The bridge leaf is not checked against any root, because the coin has no branches. It binds the signature to the coin's template and to the redeem script.
- `SigMessage` is otherwise exactly as above, in all three modes: mode `00` commits `TxID` and `CoinsRoot`, modes `01`/`02` commit `OwnInputHash(i)`, and mode `02` requires `i < output_count`.
- Legacy-bridge and native inputs can be mixed in one transaction.

### Signatures and scripts

- *P2PKH.* No script runs. `signature` is encoded as a CHECKSIG operand: 64 bytes (mode `00`), or 64 bytes followed by mode `01` or `02`. Any other length or mode byte, including a 65th byte `00`, rejects. It MUST be a valid BIP340 signature over `SigMessage(i, witness 0, mode)` by the x-only key `public_key[1..33]`. Verification ignores the prefix byte, so an `03` key signs with the negated secret, as BIP340 requires. An invalid signature rejects the transaction; there is no false result.
- *P2SH.* The legacy script interpreter evaluates the coin's `scriptPubKey` exactly as it would for a legacy P2SH spend. The scriptSig is the minimal push of each witness argument, in order (bottom of the stack first), followed by the minimal push of the redeem script. Legacy limits therefore apply, including the 520-byte element limit on the redeem script.
- *P2SH signatures.* Each `CHECKSIG`/`CHECKMULTISIG` signature is a legacy signature (DER ECDSA or 64-byte legacy Schnorr, not BIP340) plus one hash-type byte, which selects the mode. The signed message is `SigMessage(i, witness 0, mode)`, and `scriptCode` does not change it.

| Hash type | Legacy meaning | Mode |
| --- | --- | --- |
| `41` | ALL\|FORKID | `00` |
| `c1` | ALL\|FORKID\|ANYONECANPAY | `01` |
| `c3` | SINGLE\|FORKID\|ANYONECANPAY | `02` |
| any other | | the check fails |

- *P2SH locks.* `CHECKLOCKTIMEVERIFY` compares its operand with the transaction's lock word. The lock is time-based when `lock_kind` is `02` and height-based otherwise. The operand must be of the same kind (legacy threshold 500,000,000) and at most `lock_value`, and the input's sequence must not be `ffffffff`. `CHECKSEQUENCEVERIFY` applies BIP68 to the input's sequence.
- A legacy-bridge witness never enters the Lotus VM: there is no `OP_SUCCESS_N` scan of the redeem script, and no Lotus opcode is available to it.

### Worked example

This is lotusd's `src/test/data/v2_legacy_bridge.json` "P2PKH bridge" vector, reproduced by `tools/lotus-v2-reference/tests/test_legacy_bridge.py`. The vector file fixes ChainID to 32 zero bytes; no network has that chain id. The test also checks the P2SH 2-of-2 and mixed legacy/native vectors in that file.

| Input | Value |
| --- | --- |
| Secret key | `1` |
| `public_key` | `0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798` |
| Coin | 10,000,000 atoms to `76a914751e76e8199196d454941c45d1b3a323f1433bd688ac` |
| Outpoint | `00..00 01 : 0` (the `prev_txid` wire bytes are 31 zero bytes, then `01`) |
| Sequence, lock | `ffffffff`, `0` |
| Signature | 64-byte zero placeholder |
| Output | one 9,000,000-atom OP_TRUE output |

```text
tx               = 07000000 0000000000000000 0100 0100
                   0000000000000000000000000000000000000000000000000000000000000001 00000000 ffffffff 01
                   00 01 00 00 02 40 <64 zero bytes> 21 0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798
                   00 4054890000000000 01 469dd82cc01ad4caaecfdcd5e079d365862f1c2f94052b7729cc36a59f53863e 01 01 00
LegacyCoinOutput = 80 8096980000000000 19 76a914751e76e8199196d454941c45d1b3a323f1433bd688ac
LegacyBridgeLeaf = f0ae8a72b988791ff47d001ef977dd115241496c21bf9d0f9740c221bc22dbfa
CoinLeaf(0)      = 47ca48f488a36059886ecd5863a05a7e6539e7555fe1382ef3dfba397b5b017d   (= CoinsRoot, one input)
OwnInputHash(0)  = 4f801d144487b8000e1cd64ccd5677702eec5bf0142a79c1e4549a4782b3ff9b
TxID             = 01b629e248aa7bfddd4a2137396c09d3e97aefd8322ddcc6cbb6704f013c9b88
SigMessage mode 00 = 6944a252b8941638f6ea283056bc6feab423f293e803891958c6efd5c1345d95
SigMessage mode 01 = d0c3f557f52a4ecb47de996a596802f677448e1595056266734fd323477ad2af
SigMessage mode 02 = 0cb2bfd8287e9794fe3df571ac80fe6b8e0e841dc9017aed519754fc6857619f
```

- The placeholder signature does not change any of these digests, because arguments are outside `TxID` and `SigMessage`.
- The `Coin` record for this coin, at outpoint `00..1f:5`, height 7, parent MTP 1234, not a coinbase and `fee_per_output = 0`, is 106 bytes, with `23` (35) as its output length prefix.

## Design notes

- One canonical byte grammar: fixed-width outer counts, shortest CompactSize for nested collections, one input layout whose flags select spend, mint, coinbase or expired spend, an explicit lock clock, and separate core and complete identities.
- The default mode signs every input and output policy and every selected leaf. The two partial modes let a signer commit to only their own input plus all outputs or one paired output.
- Mutable confirmation metadata is outside signatures, so a benign reorganization does not require re-signing; contextual validity still checks that metadata.
- The ChainID is the tagged hash of the network's name ([P02](commitments-and-state.md#hash-registry)), not the genesis hash. It does not depend on the genesis block, which breaks the genesis, signature and coin-root circular dependency.
- CompactSize is kept for bounded nested lengths; fixed-width wire fields alone do not give zero-copy access to aligned host structs.

---

## References

1. **[Nakamoto 2008]** Satoshi Nakamoto, *"Bitcoin: A Peer-to-Peer Electronic Cash System"*, October 2008 (`https://bitcoin.org/bitcoin.pdf`).
2. **[Wuille, Nick, & Ruffing 2020]** Pieter Wuille, Jonas Nick, and Tim Ruffing, *"BIP 340: Schnorr Signatures for secp256k1"*, Bitcoin Improvement Proposals, January 2020.
3. **[Wuille, Nick, & Towns 2020a]** Pieter Wuille, Jonas Nick, and Anthony Towns, *"BIP 341: Taproot: SegWit version 1 spending rules"*, Bitcoin Improvement Proposals, January 2020.
4. **[Lombrozo, Lau, & Wuille 2015]** Eric Lombrozo, Johnson Lau, and Pieter Wuille, *"BIP 141: Segregated Witness (Consensus layer)"*, Bitcoin Improvement Proposals, December 2015.
5. **[Lau & Wuille 2016b]** Johnson Lau and Pieter Wuille, *"BIP 143: Transaction Signature Verification for Version 0 Witness Program"*, Bitcoin Improvement Proposals, January 2016.
6. **[Todd 2014]** Peter Todd, *"BIP 65: OP_CHECKLOCKTIMEVERIFY"*, Bitcoin Improvement Proposals, October 2014.
7. **[Friedenbach, BtcDrak, Dorier, & Kinoshita 2015]** Mark Friedenbach, BtcDrak, Nicolas Dorier, and kinoshita, *"BIP 68: Relative lock-time using consensus-enforced sequence numbers"*, Bitcoin Improvement Proposals, May 2015.
8. **[O'Connor, Aumasson, Neves, & Wilcox-O'Hearn 2020]** Jack O'Connor, Jean-Philippe Aumasson, Samuel Neves, and Zooko Wilcox-O'Hearn, *"BLAKE3: One Function, Fast Everywhere"*, January 2020 (`https://github.com/BLAKE3-team/BLAKE3-specs`).
