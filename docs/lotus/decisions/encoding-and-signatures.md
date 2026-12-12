# Encoding, transaction identity and signatures

Decision packet P01. **Recommended candidate**, not frozen or implemented. Refines D01/D03/D04 and the serialization portions of D12–D14. This packet owns the detailed candidate grammar; the consensus overview links here. Production parameter values and independent vectors remain prerequisites for acceptance.

## Choice and tradeoffs

Use a single canonical byte grammar with fixed-width outer counts, shortest CompactSize for nested collections, one input layout whose flags select spend, mint or coinbase, an explicit lock clock, and separate core/witness identities. By default sign every input/output policy and every selected leaf in one full-transaction mode; two explicit partial modes let a signer commit to only their own input plus all outputs or one paired output. Exclude mutable confirmation metadata from signatures so a benign reorg need not require resigning; contextual validity still checks that metadata.

Use a 32-byte ChainID chosen independently before genesis construction. It is an immutable network parameter, not the genesis hash and not a hash of a manifest containing itself. A published release manifest later binds ChainID, final parameters and the mined genesis. Different production/test networks must select different IDs. This breaks the would-be genesis/signature/UTXO-root circular dependency.

This keeps a 16-byte transaction prefix but changes its fields from the earlier design. Do not implement both encodings under the same version. CompactSize remains useful for bounded nested lengths; fixed-width wire fields alone do not provide zero-copy access to aligned host structs.

## Primitive encoding

`u8/u16/u32/u64/u128` are unsigned fixed-width little-endian integers. `i128` is exactly 16-byte two's-complement little-endian. `h32` is 32 raw digest bytes. Every interface displays it in the same order, with no byte reversal (C04); this covers TxIDs, TxHashes, block IDs and token IDs. Concatenation has no padding. `CS`, `Bytes` and `Vec` are as in C04; each grammar use below fixes the element type. Shortest lengths are mandatory. Reject trailing bytes within the enclosing transaction frame.

For every size/count, first check the declared count against its semantic cap, the remaining frame bytes against a conservative minimum, and all additions/multiplications against overflow. An announced large count does not authorize allocation. Amounts are `u64` and at most `MAX_MONEY = 2^62`; within one transaction each per-asset input total and output total is also at most $2^{62}$ (C14, C16a), so a positive mint delta, carried as `u128` in the mint selector, is at most $2^{62}$ too. Totals over several transactions are `u128`, with checked operations. Input and output counts are each at most 256 (C06) and indexing is zero-based.

## Complete transaction grammar

```text
Tx = version:u32(7) || lock:u64
     || input_count:u16 || output_count:u16
     || Input[input_count] || Output[output_count]

lock       = one little-endian u64 packing two fields
lock_kind  = lock & 0xff              (bits 0..7)
lock_value = lock >> 8                (bits 8..63, 56 bits)

Input = prev_txid:h32 || prev_index:u32 || sequence:u32 || flags:u8
        || authorization(flags)
authorization(01 spend)    = CS(path_index) || Vec(BranchWitness)
authorization(02 coinbase) = CoinbaseData
authorization(03 mint)     = BranchWitness
authorization(04 expired)  = (nothing)
CoinbaseData = Vec(Bytes(data))  // count 0 or 1; present data length 1..8192
BranchWitness = CoreWitness || Vec(Bytes(arg))
CoreWitness   = Bytes(script) || Vec(h32 sibling)

Output = flags:u8 || value:u64 || token_id? || state_root?
         || Vec(h32 branch_root) || Vec(Vec(CS(branch_index)))
```

`Output.flags` defines two baseline bits plus one tentative LC-2 bit:
- Bit 0 (`0x01`) `HAS_TOKEN`: `token_id:h32` present and nonzero.
- Bit 1 (`0x02`) `IS_BURN`: provably unspendable burn / commitment output, analogous to `OP_RETURN`.
- Bit 2 (`0x04`) `HAS_STATE` (**Tentative LC-2 update**): `state_root:h32` present after `token_id?`, holding the single 32-byte state commitment (`STATEHASH` `0xc3`) of the UTXO's enforcement contract (`branches[1]`). Verified in $O(1)$ on inputs via `STATEVERIFY` (`0xed`) and on outputs via `ENFORCEOUTPUT` (`0xeb` with `state_mode != 0`) in [P03](vm-semantics.md), which requires every `HAS_STATE` output in a transaction to be explicitly authorized by at least one input or mint script.
- Bits 3..7 (`0xf8`) are unassigned and MUST be zero.
- `HAS_STATE` together with `IS_BURN` (`(flags & 0x06) == 0x06`) rejects, so valid flags are `0x00`, `0x01`, `0x02`, `0x03`, `0x04` and `0x05`. A burn is pruned and never enters `UtxoRoot`, so a state root on it would be meaningless.
- A present `state_root` MUST be nonzero, like `token_id`.
- Coinbase outputs carry neither `HAS_TOKEN` nor `HAS_STATE`: coinbase outputs are native-only, because a coinbase runs no script and so can neither mint a token nor authorize a state root. A coinbase may still have `IS_BURN` outputs.

The fixed transaction prefix is **16 bytes** (4+8+2+2); nothing follows the outputs. On the wire the first lock byte is lock_kind and the next seven bytes are lock_value, little-endian. Lock_kind values 3..255 are unassigned and reject; they are not an extension mechanism. There is no transaction-kind field: a coinbase is recognized by its input. Version is 7, chosen so that no parser for Bitcoin-family or Lotus v1 transactions (versions 1 and 2) mistakes a v2 transaction for one of its own; any other version rejects. The u16 count fields could encode 65,535, but C06 caps a transaction at 256 inputs and 256 outputs. That is also the largest bound one `ENUMERATE` loop takes (P03), so one loop always covers a whole transaction. A larger payment set is expressed as chained transactions. Output grammar/flags are C05. Unknown version/flags reject. No token-operation byte, scriptSig, annex, hidden per-input signature-mode byte, separate mint section, or optional trailing section exists.

An ordinary transaction is one with no coinbase input. Ordinary transactions require at least one consuming input. Every transaction has at least one output (C06): `output_count == 0` rejects. A native imbalance becomes fees and a token imbalance becomes a token burn under accounting rules, so a transaction that carries nothing forward needs only one `IS_BURN` output, whose value may be zero. Every spendable output (`(flags & 0x02) == 0`), even a zero-valued one, must have a valid nonempty authorization policy (`path_count in 1..16`); every burn/commitment output (`(flags & 0x02) != 0`) must have `path_count == 0` (`paths = []`) and `branch_count in 1..16`, is included in the transaction's output sum (`O_a`) so 100% of its `value` is permanently burned, and is never inserted into the UTXO map (`UtxoRoot`). Zero amounts do not bypass resource charges. Inputs may not repeat a `(prev_txid, prev_index)` pair, whatever their flags. Input flags are `01` spend, `02` coinbase and `03` mint; `00` and every other value reject. The same numbering, 1 spend, 2 coinbase, 3 mint, is used wherever the kind of an input or invocation is tagged: in Input flags, in the signing selectors and by P03's INVOCATIONKIND. Earlier drafts had a read-only reference input kind, which has been removed (C13).

A coinbase is a transaction whose only input has flags `02`. That input carries `prev_txid` = the parent BlockID (zero at genesis), `prev_index` = the derived block height as u32, `sequence` = `ffffffff`, and `CoinbaseData`. It resolves no coin. `CoinbaseData` has a canonical shortest-CompactSize count of zero (absence) or one; when present, its one `Bytes(data)` element MUST be nonempty and at most `MAX_ELEMENT_BYTES = 8192` bytes. Count greater than one, an empty present element, and an oversized element reject. Its bytes are opaque vanity/extranonce data: they are never executed, scanned for `OP_SUCCESS_N`, interpreted as `BranchWitness` or used as a proof or authorization. Its encoded count, length and payload are charged as wire bytes, and hashing them is charged under P05. A coinbase therefore has exactly one input and no spends or mints; it requires at least one output, lock zero, and only native outputs (`(flags & 0x05) == 0`: no `HAS_TOKEN` and no `HAS_STATE`). The first transaction of a block MUST be a coinbase and no later transaction may contain a flags-`02` input. The derived height MUST fit u32; overflow rejects, rather than wrapping. The parent BlockID and derived height MUST match the block context, including zero parent ID at genesis. Parent ID and height distinguish coinbase identities along one chain without requiring distinct data across competing siblings: sibling blocks with the same parent and height MAY use identical coinbase transactions. There is no global duplicate-coinbase ban; C07's within-block duplicate-TxID and occupied-outpoint checks still apply. Pools may vary `CoinbaseData` per worker, which changes both transaction identities and the block transaction root, or vary outputs/templates. Genesis has zero native issuance and initializes monetary state without advancing a recurrence (P02); exact genesis bytes remain a manifest choice. Non-genesis coinbase claims include P05's mandatory resource deduction. The coinbase contains no current-block ID or current-state root. Coinbase core thus depends only on already available parent/height/template data, avoiding a post-state-root cycle. No BIP30-style exception to occupied-outpoint rejection is imported.

An expired spend is an input with flags `04` (C16b). It names a coin by `prev_txid` and `prev_index`, `sequence` MUST be `ffffffff`, and nothing follows the flags byte, so the input is exactly 41 bytes: no path index, no witness, and no script runs. It is a consuming input: it resolves the coin, whose whole output enters `CoinEntry(i)` and the accounting as a spend input's does. Its `InputCore(i)` is the input itself. It is valid only in a block at or above the coin's `expiration_height`.

A mint is an input with flags `03`. It resolves no coin and is not a consuming input. Its authorization is one BranchWitness. Compute `mint_root` from `Leaf(script)` and the supplied siblings exactly as C11 computes a branch root; the `prev_txid` field holds the token ID, which MUST be nonzero and equal `mint_root` itself (C15's proposed program-derived identity). The root is already a domain-tagged BLAKE3 commitment, so it is not hashed again. `prev_index` MUST be zero and `sequence` MUST be `ffffffff`. A token's mint policy is thus a script tree like any branch: several mint methods may be committed and only the one used is revealed; a single-script policy is the zero-sibling case. The token ID, revealed script and membership proof sit in the core while the method arguments are witness-only data, as with a spend input's branch witness. A token ID and a branch root are the same kind of value. The consequence is that every script tree names a token whose ID is its root. Leaves are not typed, so a contract keeps its mint scripts and its spend scripts in separate trees (P02): the token ID is the root of the mint scripts alone, and they name the root of any rules tree that outputs must carry. The spend/mint tag in the signature selector keeps a signature for one use from authorizing the other. No separate mint count or mint section exists: `input_count` counts mint inputs, and a transaction that mints nothing carries no mint bytes.

Mint inputs may appear at any input position and are committed in wire order. The no-repeat rule above permits at most one mint input per token ID. Mint inputs MUST exactly cover positive token deltas: one for every token whose output sum exceeds its consuming-input sum, and none for any other token. A mint input contributes no amount of its own; the positive delta is computed by accounting and bound into its invocation. Several mint inputs in one transaction mint several tokens. A real outpoint and a mint pseudo-outpoint use different hash domains (`H_txid`, `H_branch`) and different flags.

Branch order stays committed as supplied; every output has `1 <= branch_count <= 16` (`MAX_OUTPUT_BRANCHES = 16` in [P05](resources-and-parameters.md)) and its 32-byte entries in `branches` must be pairwise distinct (a repeated 32-byte entry rejects). For spendable outputs (`(flags & 0x02) == 0`), `path_count` is consensus-bounded to `1..16` (`MAX_OUTPUT_PATHS = 16`), and paths are nonempty and lexicographically ordered, with strictly increasing indices in `0..branch_count-1`. For burn/commitment outputs (`(flags & 0x02) != 0`), `path_count` MUST be `0` (`paths = []`). Because `path_count == 0` is valid if and only if `(flags & 0x02) != 0`, there is never any ambiguity between zero paths and an unrestricted spend, and uniqueness gives each branch entry a single index in `0..15`, which the branch-requirement opcodes in P03 rely on.

Bounding outputs to at most 16 branches and 16 paths (and pruning `IS_BURN` outputs from `UtxoRoot`) eliminates Bitcoin's parent-transaction and oversized-UTXO out-of-memory hazards by construction:
- **Zero parent-transaction loading:** Input resolution fetches only the compact UTXO `Coin` record (`Outpoint || Bytes(Output) || creation_height || creation_parent_mtp || coinbase`), never the creating transaction.
- **Bounded `Output` and `Coin` size:** Because scripts live in witnesses and contract state lives in `state_root` (`HAS_STATE` `0x04`, 32 bytes) or branches (P02), an `Output` contains only 32-byte `branch_root`s, an optional 32-byte `state_root`, and path indices. With `MAX_OUTPUT_BRANCHES = 16` and `MAX_OUTPUT_PATHS = 16` (each path containing at most 16 one-byte branch indices in `0..15`), every serialized `Output` is at most **812 bytes** (**844 bytes** when `HAS_STATE` is set; standard 1-branch, 1-path outputs are 45B native / 77B token), and every `Coin` record in `UtxoRoot` is at most **885 bytes** (**917 bytes** with `HAS_STATE`, both including the 17-byte version and lifespan suffix of [P02](commitments-and-state.md); `IS_BURN` outputs are never inserted into `UtxoRoot`). Spending 256 or 1,000 inputs from the largest transactions in history requires at most $235\text{ KB}$ or $917\text{ KB}$ of `Coin` memory.
- **$O(1)$ bitmask path checks in RAM:** Because every branch index is in `0..15`, a node represents each path in memory as a single `uint16_t` bitmask (`uint16_t paths[16]`, 32 bytes total per coin), making `UTXOREQUIRESBRANCH`, `OUTPUTREQUIRESBRANCH`, `OUTPUTEXCLUSIVEBRANCH`, and `OUTPUTCONTINUESBRANCH` pure $O(1)$ bitwise operations.

## Absolute and relative locks

All comparisons use the candidate block's derived height and its parent's median time, not local wall time. Define `MTP(parent)` as the sorted median of up to the last eleven available ancestor timestamps including the parent; with an even initial sample size use element `floor(n/2)` in zero-based sorted order. Genesis's pre-parent MTP is zero. Values are unsigned seconds since Unix epoch; differences/additions use checked wide intermediates.

| lock_kind | Rule |
| --- | --- |
| 00 | Disabled; lock_value MUST be zero |
| 01 | Candidate block height ≥ lock_value |
| 02 | MTP(parent) ≥ lock_value |

No sequence value disables an absolute lock. Equality is valid, intentionally specified rather than inherited from Bitcoin's locktime rules. The 56-bit lock field avoids a 32-bit seconds horizon. Transactions that fail a contextual lock are not permanently invalid for every later block.

For consuming inputs, `sequence=ffffffff` disables relative locking, and it is the only value that does. Otherwise only bits 0..15 and bit 22 may be set; any other set bit rejects the transaction's encoding, so no such transaction exists. Bit 31 has no meaning of its own: `80000005` is not "no lock", it is not a transaction. A coinbase, a mint and an expired spend always carry `ffffffff` and so never a relative lock. Let `d = sequence & 65535`:

- Bit 22 clear: candidate height ≥ coin.creation_height + d.
- Bit 22 set: MTP(parent) ≥ coin.creation_parent_mtp + 512*d.

`creation_parent_mtp` is the parent's MTP at the block that created the coin, stored in its authenticated coin record. Coinbase creation uses the same metadata. Maturity is a separate height check. Same-block ordinary outputs have creation_height equal to the candidate height and creation_parent_mtp equal to current parent MTP, so only zero relative delay can pass. Overflow rejects rather than wraps. Relative-lock encoding is independent of local replacement policy.

Coinbase maturity applies to consumption: `height >= creation_height + COINBASE_MATURITY`. Ordinary coins have no maturity delay and may be spent in the block that creates them. The maturity value is at least one and remains uncalibrated.

## Core and complete identities

Let `Input(i)` be complete input `i` as serialized on the wire, and let `InputCore(i)` be input `i` with each spend/mint `BranchWitness` replaced by its `CoreWitness`, omitting only that witness's `Vec(Bytes(arg))` (the argument count and argument byte strings). Each consuming input in `InputCore(i)` thus retains `CS(path_index)` and `Vec(CoreWitness)` (its witness count and each branch witness's `Bytes(script) || Vec(h32 sibling)`), and each mint input retains its 41 fixed bytes plus `CoreWitness` (`Bytes(script) || Vec(h32 sibling)`). `CoinbaseData` is not a `BranchWitness` or a method argument: the coinbase `InputCore(0)` retains its entire encoded `CoinbaseData` and is byte-identical to `Input(0)`, though the leaf and identity domains still differ. Changing coinbase data changes both TxID and TxHash.

Following Lotus v1's Malfix design (`101-implement-malfix.patch`), `TxID` and `TxHash` commit to the transaction's 16-byte header (`TxHeaderCore`) and the canonical bottom-up indexed binary Merkle roots (`IndexedTreeRoot` in [P02](commitments-and-state.md)) of its inputs and outputs:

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

Both `TxID` and `TxHash` top-level hashes take an **exact fixed 112-byte preimage** (`32 + 16 + 32 + 32 = 112` bytes, two BLAKE3 blocks), and `OutputsRoot` (along with every `OutputLeaf(j)`) is computed once per transaction and shared across `TxID`, `TxHash`, and partial signing modes `01` and `02`. Furthermore, because `InputsRoot` and `OutputsRoot` are `IndexedTreeRoot` commitments and `H_name(x) = BLAKE3(ASCII(tag) || 00 || x)` (`C08`), a smart contract can verify any individual input `InputCore(m)` or output `Output[k]` of a parent or injected transaction (`OUTPOINTTXID(i)`) in $O(\log N)$ space—without pushing the entire parent transaction onto the stack—by folding its sibling proof with `MERKLEROOT_INDEXED` (`0xc1`, `hash_alg = 0`) and hashing the 112-byte `TxID` preimage with `<"Lotus/txid\x00"> SWAP CAT BLAKE3` (`0xba`).

Including the witnesses without their arguments in `InputCore(i)` is a security requirement. It binds `InputsRoot` and `TxID` directly to the selected path, every revealed spend or mint script (`Bytes(script)`), and every Merkle membership proof (`Vec(h32 sibling)`). A transaction therefore cannot have its executed methods, branch proofs, proof-hashing costs or instruction-boundary `OP_SUCCESS_N` scan status substituted while keeping the same `TxID`—even on branches or mints that execute no `CHECKSIG`, across chained outpoint references (`prev_txid`), `TXID` introspection, and mempool `TxID` deduplication. Keeping `Vec(Bytes(arg))` outside `InputCore(i)` avoids signature self-reference, lets signers produce signatures in parallel, and lets presigned or chained transactions reference `prev_txid` before witness arguments are signed.

TxHash is the Lotus v1 name for the hash of the complete transaction, witnesses and arguments included; earlier v2 drafts called it WitnessID. `H_name` domains are defined in the commitment packet. The block transaction root commits, in order, to each transaction's TxHash and TxID together (P02). Duplicate TxIDs within a block reject regardless of witness-argument differences. Inserting any output whose outpoint already exists in the current state rejects; never overwrite a coin, including a coinbase coin. Coinbase parent/height identity provides distinct identities along a chain; optional data is not needed for uniqueness, and identical coinbases on competing siblings are valid if their own branch state permits them. No global duplicate-TxID ban or BIP30 exception applies. Replaying a transaction on a competing fork can be valid if the same inputs exist there; ChainID separates networks, not every future fork of one network.

## Resolved outputs and committed authorization

Signers authorize the resolved input policies and the exact scripts and proofs committed in `InputsRoot` (`TxID`), not just the resulting outputs. A coinbase runs no script, so none of the following is defined for it. Define:

```text
CoinEntry(spend) = Bytes(CoinOutput(resolved_coin))
CoinEntry(mint)  = Bytes(empty)
CoinOutput(coin) = Output(coin)            for a V2 coin
                 = LegacyCoinOutput(coin)  for a legacy coin (see "Spending a legacy coin")
CoinLeaf(i)      = H_coinentry(CoinEntry(i))
CoinsRoot        = IndexedTreeRoot(CoinLeaf[0 .. input_count - 1])
```

`InputsRoot` (`InputCore(i)`) already commits, in input and selected-path order, to each spend input's `CS(path_index)` and `Vec(CoreWitness)` and each mint input's `CoreWitness`. Together with `CoinsRoot`, this fixes the resolved coin's `branches` and `paths`, the required branch index `paths[path_index][j]` for each positional witness `j`, and the exact revealed script bytes and membership proof at every spend and mint position; no separate `AuthPlan` structure is needed. Scripts and their proofs are checked against the resolved coin's roots (or the mint's token ID) before script execution.

`CoinEntry(i)` commits to the complete serialized output for each spend input in wire order; outpoints, flags, sequences and core witnesses are already in `InputCore(i)`, and `input_count` is already bound in `TxHeaderCore` inside `TxID`. A mint input resolves no coin, so its `CoinEntry` is the single byte `00` (zero-length `Bytes`), which keeps `CoinLeaf[0 .. input_count - 1]` aligned with input indices and cannot be confused with a serialized output. It excludes confirmation height, creation MTP and coinbase status. Those fields remain authenticated contextual inputs for locks/maturity; they do not affect the signing digest. Moving the same ordinary coin to a different block can change contextual validity without changing the signature's intent.

Argument vectors (`Vec(Bytes(arg))`) are excluded from `InputCore(i)` (`TxID`) and `SigMessage`; they remain committed by `FullInputsRoot` (`TxHash`) and are validated at execution. This avoids signature self-reference and allows independent signature production. A method that needs authenticated application arguments must explicitly verify them or bind their effect to committed transaction fields. There is no general claim that argument bytes are signer-immutable. There is no TxHash introspection opcode in this proposal.

## Exact CHECKSIG message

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

Modes 01 and 02 correspond to Bitcoin's ALL|ANYONECANPAY and SINGLE|ANYONECANPAY. `i` is `input_index`, the zero-based index of the input whose script is executing, and `branch_index` is `paths[path_index][j]`, the index in the spent coin's `branches` array of the branch that witness `j` satisfies. Modes 01 and 02 are defined only for spend invocations; a 65-byte signature in a mint invocation is a script error. In mode 02 the paired output is the one at the same index `i` as the input (`OutputLeaf(i) = H_output(Bytes(Output[i]))`); `i >= output_count` is a script error (both in `CHECKSIG` and in `SIGHASH`), never a signature over a placeholder. Same-index pairing is what stops one output from satisfying two different signed inputs. P02's registry holds the tags `inputcore = Lotus/inputcore`, `inputfull = Lotus/inputfull`, `coinentry = Lotus/coinentry`, `owninput = Lotus/owninput`, and `output = Lotus/output`.

Every `SigMessage` preimage across **all three modes (`00`, `01`, `02`)** is fixed-size—**138 bytes** in mode `00` spend, **150 bytes** in modes `01` and `02`, and **178 bytes** in mode `00` mint (always $\le 4$ BLAKE3 64-byte compression blocks including the domain prefix). This eliminates Bitcoin's $O(N^2)$ sighash hashing bug in both full and partial modes: because `InputCore(i)` contains all revealed scripts and Merkle proofs for input `i`, hashing raw `InputCore(i)` inside `H_sighash` on every partial-mode signature would re-hash potentially kilobytes of witness scripts whenever an input executes multiple branches or checks multiple signatures. Instead, a validator computes `OutputLeaf(j)`, `OutputsRoot`, `InputCoreLeaf(i)`, `InputsRoot`, `TxID`, `CoinsRoot`, and `OwnInputHash(i)` in strictly linear $O(\text{tx bytes} + \text{resolved coin bytes})$ time, and every `CHECKSIG` or `SIGHASH` execution hashes at most 4 BLAKE3 blocks in $O(1)$ time.

A partial-mode signature covers the transaction version and lock, the 32-byte digest `OwnInputHash(i)` of the signer's own outpoint, sequence, path choice, revealed scripts, membership proofs (`InputCore(i)`) and resolved coin (`Bytes(Output(resolved_coin_i))`), the stated outputs (`OutputsRoot` or `OutputLeaf(i)`), and `SpendSelector` (including `input_index`, `branch_index`, and `Leaf(script)`). It does not cover any other input, any other input's coin, or in mode 02 any other output; anyone may add those at other indices. It is bound to one coin through the outpoint and to input index `i` (and in mode 02 output index `i`) through `SpendSelector`, and it remains usable in any transaction that satisfies it until that coin is spent. The absolute lock is a not-before bound, not an expiry. No script condition can express an expiry either (C22a): a signed offer stays usable until one of its inputs is spent, so withdrawing it means spending that coin. Wallets and signing devices must display the mode and must not treat a partial-mode request as an ordinary payment.

`SpendSelector` explicitly binds `input_index:u32` and `branch_index:u32` in addition to `Leaf(script)`. Because witness argument vectors `Vec(Bytes(arg))` are excluded from `InputCore(i)` (`TxID`) and `SigMessage`, omitting `input_index` and `branch_index` would allow a signature created for one input (or one branch of a multi-branch path) to be replayed on another input or branch in the same transaction that executes the same `Leaf(script)` with a different witness argument vector `Vec(Bytes(arg))` (for example, when a parameterized script reads an argument index, amount, or payload that is checked against transaction state). Binding `(input_index, branch_index, Leaf(script))` prevents cross-input and cross-branch signature replay over differing witness arguments while still allowing a `(message, public key, signature)` verification result to be reused if the same invocation checks the same signature more than once.

CHECKSIG verifies the stack signature against **these 32 message bytes**, using the BIP340 algorithm unmodified (including its SHA256-based challenge calculation). Do not substitute BLAKE3 inside BIP340 because Lotus uses BLAKE3 for its message construction. No current block hash/height/time, coin confirmation metadata, witness arguments (including signatures) or TxHash enters this preimage. Reorganizations still require rechecking contextual validity and caches.

CHECKSIG stack order is `[..., signature, public_key]`; it consumes both and pushes canonical int128 Boolean. Public key is exactly 32-byte BIP340 x-only encoding; the signature operand is exactly 64 or 65 bytes as defined above, of which the first 64 are the BIP340 signature. Wrong length or invalid key encoding is a script error; a correctly sized but invalid signature pushes false. CHECKSIGVERIFY consumes the Boolean and rejects false. No empty-signature special case. Wallets must not reuse signing nonces across messages or signature algorithms. [BIP340](https://github.com/bitcoin/bips/blob/master/bip-0340.mediawiki) defines the signature algorithm; this packet defines Lotus's message.

## Spending a legacy coin

A legacy coin is a coin carried over from a legacy (version 1 or 2) output into V2 state. Legacy coins exist only in state imported under a V1-to-V2 migration profile (C05). No V2 transaction creates one, and any transaction version other than 7 rejects, so the legacy bridge below is the only way to spend one. A legacy coin is native value: it has no flags, token, state, branches or paths.

**Coin encoding.** Wherever a V2 coin contributes its `Output` wire, a legacy coin contributes

```text
LegacyCoinOutput = 80 || value:u64 || Bytes(scriptPubKey)     # scriptPubKey at most 10,000 bytes
```

The leading `80` is not a valid `Output.flags` byte (bits 3..7 must be zero), so a decoder distinguishes the two encodings by their first byte and they cannot collide. The length is a shortest CompactSize, there are no trailing bytes, and `value` MUST be in `MoneyRange` (C16a). `scriptPubKey` is opaque bytes: the codec accepts any script up to 10,000 bytes, but only the two templates below can be spent. The `Coin` record holds `Bytes(LegacyCoinOutput)` in place of `Bytes(Output)` (P02). The same wire is used in `CoinEntry` (and therefore `CoinLeaf` and `CoinsRoot`), in `OwnInputHash`, and in coin introspection:

```text
CoinLeaf(i)     = H_coinentry(Bytes(LegacyCoinOutput))
OwnInputHash(i) = H_owninput(InputCore(i) || Bytes(LegacyCoinOutput))
```

**Spend rules.** A version-7 input with flags `01` whose resolved coin is a legacy coin is a *legacy-bridge input*. Mint and coinbase inputs resolve no coin, so they never are. The rules below apply in this order, each rejecting the transaction:

1. The coin's `scriptPubKey` MUST be exactly the P2PKH template `76 a9 14 <hash:20> 88 ac` (25 bytes) or the P2SH template `a9 14 <hash:20> 87` (23 bytes). Any other legacy script cannot be spent by a V2 transaction.
2. `path_index` MUST be `0`, the input MUST have exactly one witness, and that witness MUST have no siblings. C10's path checks do not apply, because the coin has no paths.
3. P2SH: the witness script is the redeem script, and `HASH160(redeem_script)` MUST equal the coin's 20-byte hash. Its arguments are any number of stack items.
4. P2PKH: the witness script MUST be empty, and the arguments MUST be exactly `[signature, public_key]`. `public_key` is a 33-byte compressed SEC key (prefix `02` or `03`), and `HASH160(public_key)` MUST equal the coin's 20-byte hash. An uncompressed key rejects.

`HASH160(x) = RIPEMD160(SHA256(x))`, as in the legacy template.

**Invocation and message.** A legacy-bridge input has exactly one invocation: witness `0`, kind spend, `branch_index = 0`. Its `SpendSelector` uses the legacy bridge leaf in place of `Leaf(script)`:

```text
LegacyBridgeLeaf = H_branch(03 || Bytes(scriptPubKey) || Bytes(witness_script))
SpendSelector    = 01 || input_index:u32 || 00000000 || LegacyBridgeLeaf
```

`witness_script` is the witness's script: empty for P2PKH, the redeem script for P2SH. Prefix `03` differs from the leaf prefix `00` and the node prefix `01` of the branch domain (P02). So no V2 branch leaf equals a bridge leaf, and a signature for a bridge spend never verifies as a native spend by the same key, or the reverse. The bridge leaf is not checked against any root, because the coin has no branches. Its job is to bind the signature to the coin's template and to the redeem script. `SigMessage` is otherwise exactly as above, in all three modes: mode `00` commits `TxID` and `CoinsRoot`, modes `01`/`02` commit `OwnInputHash(i)`, and mode `02` requires `i < output_count`. Legacy-bridge and V2 inputs can be mixed in one transaction.

**Signatures and scripts.**

- *P2PKH.* No script runs. `signature` is encoded as a CHECKSIG operand: 64 bytes (mode `00`), or 64 bytes followed by mode `01` or `02`. Any other length or mode byte, including a 65th byte `00`, rejects. It MUST be a valid BIP340 signature over `SigMessage(i, witness 0, mode)` by the x-only key `public_key[1..33]`. Verification ignores the prefix byte, so an `03` key signs with the negated secret, as BIP340 requires. An invalid signature rejects the transaction; there is no false result.
- *P2SH.* The legacy script interpreter evaluates the coin's `scriptPubKey` exactly as it would for a legacy P2SH spend. The scriptSig is the minimal push of each witness argument, in order (bottom of the stack first), followed by the minimal push of the redeem script. Legacy limits therefore apply, including the 520-byte element limit on the redeem script. Only the signature checks differ. Each `CHECKSIG`/`CHECKMULTISIG` signature is a legacy signature (DER ECDSA or 64-byte legacy Schnorr, not BIP340) plus one hash-type byte. That byte selects the V2 mode: `41` (ALL|FORKID) is mode `00`, `c1` (ALL|FORKID|ANYONECANPAY) is mode `01`, and `c3` (SINGLE|FORKID|ANYONECANPAY) is mode `02`. Any other hash type fails the check. The signed message is `SigMessage(i, witness 0, mode)`, and `scriptCode` does not change it. `CHECKLOCKTIMEVERIFY` compares its operand with the transaction's V2 lock. The lock is time-based when `lock_kind` is `02` and height-based otherwise. The operand must be of the same kind (legacy threshold 500,000,000) and at most `lock_value`, and the input's sequence must not be `ffffffff`. `CHECKSEQUENCEVERIFY` applies BIP68 to the input's sequence. A legacy-bridge witness never enters the V2 VM: there is no `OP_SUCCESS_N` scan of the redeem script, and no V2 opcode is available to it.

**Worked example.** This is lotusd's `src/test/data/v2_legacy_bridge.json` "P2PKH bridge" vector (the vector file fixes ChainID to 32 zero bytes; no network has that chain id), reproduced by `tools/lotus-v2-reference/tests/test_legacy_bridge.py`. The test also checks the P2SH 2-of-2 and mixed legacy/V2 vectors in that file. The key's secret is `1`, so `public_key = 0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798`. The coin is 10,000,000 atoms to `76a914751e76e8199196d454941c45d1b3a323f1433bd688ac`. The transaction spends outpoint `00..00 01 : 0` (the `prev_txid` wire bytes are 31 zero bytes, then `01`) with sequence `ffffffff`, lock `0`, and a 64-byte zero placeholder signature. It pays one 9,000,000-atom OP_TRUE output:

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

The placeholder signature does not change any of these digests, because arguments are outside `TxID` and `SigMessage`. The `Coin` record for this coin, at outpoint `00..1f:5`, height 7, parent MTP 1234, not a coinbase and `fee_per_output = 0`, is 106 bytes, with `23` (35) as its output length prefix.

## Acceptance evidence still required

Generate exact primitive, ordinary/coinbase, core/full, CoinsRoot/selector and signing vectors in the independent reference tool; compare a second implementation. Test confirmation-metadata and witness-argument changes separately from output/method/proof changes. Account for the per-transaction construction cost of `InputsRoot`, `OutputsRoot`, `CoinsRoot`, and `OwnInputHash(i)`, and per-invocation signature charges. Freeze ChainID, versions and limits in the parameter manifest. This packet resolves proposed byte meaning; it does not supply mainnet constants, signed fixtures, or acceptance of this three-mode set without review.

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
