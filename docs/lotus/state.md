# State and commitments

Every Lotus header commits one state root: the coin tree of every unspent coin, the monetary record, and the header history tree over all earlier blocks. This page gives the rules of those commitments, the identities that commit each transaction, and the proofs a client checks against them. The bytes of every record and preimage are in [Serialization formats](serialization.md).

## Validation state

The validation state has two parts, both committed by the header's `state_root`:

| Part | Contents |
| --- | --- |
| `UtxoRoot` | Every unspent coin: complete output bytes, creation height, creation parent MTP, coinbase status, and lifespan provenance (`fee_per_output:u64`, `expiration_height:u64`, always present in the one canonical Coin encoding) |
| `MonetaryState` | The canonical monetary record |

- `StateRoot` commits the coin tree's root (`UtxoRoot`), the monetary record and the root of the header history tree over all prior block IDs.
- The root is hashed in two steps, so that the history root opens from a header with 32 bytes.
- Every node of the history tree carries the work and the median time past of the blocks under it.

### One state transition

One state-transition function produces `UtxoRoot` and `MonetaryState` for every path that needs them: connecting a block, the `SnapBlock` fast path, building a block template and loading a snapshot. No path keeps its own copy of a rule.

## Transaction identities

Every transaction has two identities. `TxID` commits the transaction without its witness arguments; `TxHash` is the hash of the complete transaction, witnesses and arguments included. Both commit to the 16-byte transaction header and to [indexed tree](#indexed-trees) roots of the inputs and outputs, as in Lotus Legacy's Malfix design (`101-implement-malfix.patch`). The leaves, roots and 112-byte preimages are in [transaction identities](serialization.md#transaction-identities).

`InputCore(i)` is input `i` with each spend or mint `BranchWitness` replaced by its `CoreWitness`: only that witness's `Vec(Bytes(arg))` (the argument count and argument byte strings) is omitted.

| Input kind | `InputCore(i)` retains |
| --- | --- |
| Spend | The 41 fixed bytes, `CS(path_index)` and `Vec(CoreWitness)`: each witness's `Bytes(script) \|\| Vec(h32 sibling)` |
| Mint | The 41 fixed bytes and `CoreWitness` (`Bytes(script) \|\| Vec(h32 sibling)`) |
| Coinbase | The whole input, `CoinbaseData` included: `InputCore(0)` is byte-identical to `Input(0)` |
| Expired spend | The whole 41-byte input |
| Read | The whole 41-byte input |

- `CoinbaseData` is not a `BranchWitness` or a method argument, so changing it changes both `TxID` and `TxHash`. The leaf and identity domains of the coinbase still differ.
- Spend and mint witness arguments are outside `TxID` and the signature message but inside `TxHash`. No general claim of argument-byte immutability follows.
- `OutputsRoot` and every `OutputLeaf(j)` are computed once per transaction and shared by `TxID`, `TxHash` and signing modes `01` and `02`.
- The identities are computed from the transaction's bytes; the input and output caps are validation rules and do not enter them.
- The transaction header in `TxID` (`input_count:u16` and `output_count:u16`) binds the exact vector lengths.

### Proving one input or output in script

Any script can compute any tagged hash `H_name(x) = BLAKE3(ASCII(tag) || 00 || x)`. A script can therefore verify any individual input `InputCore(m)` or output `Output[k]` of a parent or injected transaction (`OUTPOINTTXID(i)`) in $O(\log N)$ space, without pushing the whole parent transaction:

1. Fold the sibling proof with `MERKLEROOT_INDEXED` (`0xc1`, `hash_alg = 0`).
2. Hash the 112-byte `TxID` preimage with `<"Lotus/txid\x00"> SWAP CAT BLAKE3` (`0xba`).

### Why the core keeps witnesses without arguments

Including the witnesses without their arguments in `InputCore(i)` is a security requirement:

- It binds `InputsRoot` and `TxID` to the selected path, every revealed spend or mint script (`Bytes(script)`), and every Merkle membership proof (`Vec(h32 sibling)`).
- A transaction therefore cannot have its executed methods, branch proofs, proof-hashing costs or instruction-boundary `OP_SUCCESS_N` scan status substituted while keeping the same `TxID`. This holds even on branches or mints that execute no `CHECKSIG`, across chained outpoint references (`prev_txid`), `TXID` introspection and mempool `TxID` deduplication.
- Keeping `Vec(Bytes(arg))` outside `InputCore(i)` avoids signature self-reference, lets signers produce signatures in parallel, and lets presigned or chained transactions reference `prev_txid` before witness arguments are signed.

## Indexed trees

A transaction's inputs, outputs and resolved coins are committed by a bottom-up indexed binary Merkle tree, `IndexedTreeRoot`. A script can then prove any one of them in $O(\log N)$ space with `MERKLEROOT_INDEXED`. The empty root and the node preimage `IndexedNode(s, l, r)` are in [indexed tree](serialization.md#indexed-tree).

For a vector of $n \ge 0$ 32-byte leaf hashes `L[0 .. n - 1]`:

| Vector | Root |
| --- | --- |
| Empty ($n == 0$) | `EmptyIndexedRoot` |
| One leaf ($n == 1$) | `L[0]` itself: depth $k = 0$, zero siblings, no node hash beyond the leaf hash |
| $n > 1$ | Built bottom-up, below |

For $n > 1$, build layer $s = 0, 1, \dots, \lceil \log_2(n) \rceil - 1$, starting from `cur = L[0 .. n - 1]`:

1. At layer $s$, let $m = \text{len}(\text{cur})$. If $m$ is odd, append `Zero32 = 0x00^32` as the right sibling of the last element (`cur[m] = Zero32`). This is Lotus Legacy's CVE-2012-2459 mitigation, not Bitcoin's self-duplication.
2. Set `next[j] = IndexedNode(s, cur[2j], cur[2j + 1])` for $0 \le j < \lceil m / 2 \rceil$, and advance `cur = next`.
3. After $k = \lceil \log_2(n) \rceil$ layers, return the single remaining 32-byte root `cur[0]`.

### Indexed proof direction

- Layer index $s$ runs bottom-up from $0$ (leaves) to $k - 1$ (root).
- For leaf index `idx in 0 .. n - 1`, at step $s$, bit $s$ of `idx` (`(idx >> s) & 1`) is `0` when the node is the left child (`cur[2j]`) and `1` when it is the right child (`cur[2j + 1]`).
- `MERKLEROOT_INDEXED` (`0xc1`, `hash_alg = 0`) therefore verifies any leaf `L[idx]` against `IndexedTreeRoot(L)` in one instruction: `<L[idx]> <u16(idx)> <proof_bytes> <0> MERKLEROOT_INDEXED`.

## Coin tree

`UtxoRoot` is a 256-bit keyed binary tree with shared-prefix compression, keyed by each coin's outpoint key. The leaf, node and empty-root preimages are in [coin tree hashes](serialization.md#coin-tree-hashes).

- An interior node exists only where two non-empty subtrees split.
- A subtree of one entry is its leaf hash.
- A node with one non-empty child is never formed.
- Updating or proving a key hashes its leaf and one node per actual split on its path: about $\log_2 n + 1.3$ hashes for $n$ coins with random transaction IDs (about 23 at $3 \times 10^6$ coins, 28 at $10^8$, 31 at $10^9$), however long the prefix a key shares with its neighbours.
- This commitment serves block headers and snapshot verification. It is never a VM opcode: `OP_UTXOPROOFVERIFY` is rejected ([rationale](rationale.md#2-op_utxoproofverify-in-script-global-utxo-state-proofs)).
- The node keeps the tree's nodes and each block's state in a store of their own (`<datadir>/chainstate/utxo_tree`), written as blocks connect and made durable in bulk when the chain state is flushed, ahead of the coins database. That is storage and changes no root.

### Coin record

A coin is its outpoint, its output and its creation metadata ([coin record](serialization.md#coin-record)).

- `Bytes(x)` is the shortest CompactSize of `len(x)` followed by `x`, so the leaf hashes the Coin record's own length prefix, and the record holds its output's.
- There is one Coin encoding, and every field is always present.
- `fee_per_output` counts native inputs less native outputs, burns included among the outputs.
- `expiration_height` is `creation_height + lifespan`, saturating at $2^{64} - 1$, and so is nonzero.
- `expiration_height` uses the lifespan that [coin expiry](monetary.md) gives the coin from `fee_per_output` and the rent of the block that creates it. Block connection computes `fee_per_output` and `expiration_height` when it creates the coin, and they never change.
- A record is canonical only if it decodes completely, `coinbase` is `0` or `1`, `encoding_version` is `2`, `expiration_height` is nonzero, and it re-encodes to the same bytes.
- A decoder does not recompute `expiration_height`: the lifespan depends on network parameters and on the rent of the creating block. A record received with a proof is authenticated by its leaf.
- The serialization's example record has `fee_per_output = 250,000` and `expiration_height = 381,407`. It is an encoding example; a record's expiry is whatever its creating block computed.
- This is the encoding `EncodeCoin` produces and `DecodeCoinBytes` accepts (`src/lotus_v2/sparse_state.cpp`), and the reference model's `coin.py`.

### Outpoint key

`OutpointKey` keeps the first 28 bytes (224 bits) of `txid` and XORs the trailing 32-bit little-endian word `txid[28..32]` with `output_index`.

- All outputs of one transaction share the same 224-bit prefix in `UtxoRoot`, on the same shard as `txid` in the [block transaction commitment](blocks.md#subtree-a), and adjacent in the node's key-ordered storage.
- Distinct `output_index` values of the same `txid` get distinct 256-bit keys.
- Under prefix compression this co-location costs nothing: the outputs of one transaction share their 224-bit prefix without a hashed node at each of its levels.

### Tree construction

Key bit `d` is `bit(key, d) = (key[d//8] >> (d%8)) & 1`: bit `d` of the key read as an unsigned little-endian 256-bit integer, least significant bit first. `prefix(key, d)` is the 32-byte value whose bits `0 .. d - 1` are those of `key` and whose bits `d .. 255` are zero.

| Entries | `smt(entries)` |
| --- | --- |
| None | `EmptyRoot` |
| One | `UtxoLeaf(key, coin)` |
| Two or more | Let `d` be the lowest bit index at which the keys are not all equal (`0 <= d < 256`) and `P = prefix(key, d)` for any of their keys. Partition by `bit(key, d)` into `left` (bit `0`) and `right` (bit `1`), both non-empty, and return `UtxoNode(d, P, smt(left), smt(right))` |

- `UtxoRoot` is `smt(all_entries)`. Its top node's `d` is greater than `0` when every key shares bit `0`.
- Domain byte `01` is not used by `UtxoRoot`.
- The map root is independent of insertion order.
- Deleting an entry removes its leaf. A node left with one non-empty child is removed, and that child (a leaf, or a node with its own `d` and `P`) takes its place unchanged.

### What enters the coin tree

- Only spendable outputs (`(flags & 0x02) == 0`) are inserted. Burn and commitment outputs (`(flags & 0x02) != 0`, which have `path_count == 0`) MUST NOT be inserted into `UtxoRoot` in any block, genesis or not: they are pruned when the transaction is applied, are permanently unspendable and occupy no coin-set memory.
- A coin's outpoint must derive its key, `coinbase` must be `0` or `1`, and flags must not include `IS_BURN` (so `0x00`, `0x01`, `0x04` or `0x05`).
- Its output must be a well-formed spendable output, including the output bounds, which also bound every native `Coin` record.
- Height, time and the coinbase flag are consensus metadata, not database hints.
- Inserting a different outpoint at an occupied key rejects; entries are never overwritten or merged. An existing outpoint is never overwritten ([duplicates and replay](transactions.md#duplicates-and-replay)).
- Duplicate-key snapshot entries reject even when identical.
- Pre- and post-roots alone do not establish that the intervening transaction set was valid.

### Reads and the coin set

A read input ([Transactions](transactions.md#read-inputs)) changes nothing in the state: no coin is removed or added, and no field of the read coin changes, so a block's state root is the same with or without its reads.

- A read is checked against the coin set of the block's parent, which the parent's `state_root` commits to. Forward validation looks it up in the coin view before the block's spends are applied.
- A node checking history backwards from a snapshot has the parent's coin tree for each block it peels, authenticated against the parent's `state_root` ([Reverse peeling](networking.md#reverse-peeling)). It checks each read there. Reads add no undo data and no field to `blockundo`.
- A pruned node needs nothing more: the coins a read names are in its coin set as long as they are readable.
- A reorganization that disconnects a block restores the coins the block spent; it has no reads to undo.

## Coin proofs

A coin proof shows that an outpoint has a coin, or has none, at a given `UtxoRoot`. The node builds and checks these proofs (`CoinProof`, `VerifyCoinProof` in `src/lotus_v2/sparse_state.h`).

### Coin proof encoding

For a queried `Outpoint = txid:h32 || output_index:u32` with `query_key = OutpointKey(txid, output_index)`:

```text
presence:u8 || [Bytes(Coin) if presence in (1, 2)]
            || [u16(d_t) || P_t:32bytes || l_t:h32 || r_t:h32 if presence == 3]
            || bitmap:32bytes || siblings
```

Following `query_key` from the root visits nodes at strictly increasing split depths, taking the child selected by `bit(query_key, d)` at each. The walk ends at a leaf, at a node whose prefix disagrees with `query_key` below its split depth, or (only for an empty map) at `EmptyRoot`.

- Bit `d` of `bitmap` (`0 <= d <= 255`, least-significant-bit first within byte `d//8`) is `1` iff the walk passed through a node with split depth `d` and continued into one of its children.
- Only the nodes above the terminal are in the bitmap: the terminal leaf, or the terminal node of `presence = 3`, never sets a bit, so its depth `d_t` is not `k - 1`.
- Every node passed through has two non-empty children, so each contributes one sibling, never `EmptyRoot`.
- `k = 0` if `bitmap` is all zeros, and `k = max_set_bit(bitmap) + 1` otherwise.
- `siblings` holds exactly `popcount(bitmap)` 32-byte hashes, ordered from the highest set bit down to the lowest (bottom-up from the terminal to the root).
- An explicitly supplied `EmptyRoot` in `siblings`, or any trailing or truncated bytes, is noncanonical and rejects.

| `presence` | Terminal hash `acc` | Conditions |
| --- | --- | --- |
| `0` (empty map) | `EmptyRoot` | `bitmap` all zeros; no `Coin` serialized. A non-empty map has no empty subtree on any walk, so absence there is shown by `2` or `3` |
| `1` (membership) | `UtxoLeaf(query_key, Coin)` | `Coin.Outpoint` equals the queried `Outpoint` |
| `2` (absence by another leaf) | `UtxoLeaf(other_key, Coin)` | `Coin.Outpoint` differs from the queried `Outpoint`; `other_key = OutpointKey(Coin.txid, Coin.output_index)` agrees with `query_key` on all bits `0 .. k - 1` |
| `3` (absence by a diverging node) | `UtxoNode(d_t, P_t, l_t, r_t)` | `k <= d_t < 256`; every bit of `P_t` at or above `d_t` is zero; `P_t` agrees with `query_key` on bits `0 .. k - 1` and differs from it at some bit in `k .. d_t - 1`; neither `l_t` nor `r_t` is `EmptyRoot` |

Folding: for each set bit `d` of `bitmap`, from the highest down to the lowest, consume the next hash `sib` and set `acc = UtxoNode(d, prefix(query_key, d), acc, sib)` when `bit(query_key, d) == 0`, or `UtxoNode(d, prefix(query_key, d), sib, acc)` when it is `1`. Unset bits contribute no hash. Finally require `acc == UtxoRoot`.

- Every hash field (`P_t`, `l_t`, `r_t`, each sibling and the expected root) is exactly 32 bytes. The node preimage is a fixed-width concatenation, which prevents re-partitioning bytes between neighbouring fields.

### Soundness

Soundness rests on two rules:

- A `presence = 3` node's prefix `P_t` must differ from `query_key` somewhere in `k .. d_t - 1`. Without it, a member's proof cut short after any split, ending at the real node below with its true `(d_t, P_t, l_t, r_t)`, would fold to the true root and show the member absent.
- `Coin.Outpoint` must equal (`presence = 1`) or differ from (`presence = 2`) the queried outpoint.

The remaining rules enforce canonical form only. A proof that breaks them folds to a root of no well-formed tree, so the hash binding already rejects it against a real root, and the rule makes every accepted proof the unique canonical one. These are: no `EmptyRoot` sibling or terminal child; an all-zero bitmap for `presence = 0`; a terminal leaf or `P_t` agreeing with `query_key` below `k`; `P_t` having no bit at or above `d_t`; and `k <= d_t`, which the divergence rule already implies.

### Proof cost and size

- Verification performs one node hash per set bit of `bitmap`, plus one leaf hash (`presence in (1, 2)`) or node hash (`presence = 3`).
- For random transaction IDs that averages about $\log_2 n + 1.3$: about 28 hashes at $10^8$ coins.
- A proof is then about 1 to 1.2 KB: 27 siblings (864 bytes), the bitmap (32 bytes), and the Coin (up to 298 bytes).
- Shape can raise it. A transaction's surviving outputs split from one another below their shared 224-bit prefix, so clustered indices (for example outputs `0, 1, 2, 4, ..., 128`) add up to about $\log_2(\text{outputs})$ splits to each of their paths. Transaction IDs ground to share leading bits add one split per shared bit.
- The bound is 256 splits on any path, so 257 hashes and 256 siblings. Fee and resource calibration uses the worst permitted shapes, not the average.

### What an absence proof shows

- Absence (`presence = 0`, `2` or `3`) proves that the queried outpoint has no coin at `UtxoRoot`, under the hash assumptions.
- It does not show that `query_key` is unused. Another outpoint can have the same key: `(T', i')`, with `T'` being `T` with its last 32-bit word XORed with `w` and `i' = i ^ w`, has the key of `(T, i)`. Such a proof ends at that coin's leaf with `presence = 2` and `k` up to 256.
- It does not prove that an outpoint was never created, or spent, at another root.

## State root

A coin-tree root alone omits the stateful issuance, the fee recurrences and the header history. A header's `state_root` commits all three in two steps: `core` hashes `UtxoRoot` with the monetary record, and `StateRoot` hashes the ChainID, the height, `core` and `history_root` ([state root preimages](serialization.md#state-root-preimages)).

- `history_root` is the root of the [header history tree](#header-history-tree) over the block's ancestors, blocks 0 to `height − 1`. The genesis block has no ancestors and commits the root of the empty tree, 32 zero bytes, in the same place. A zero `history_root` is valid at height 0 only.
- `height` must match the validated block context.
- There is no other record.
- The node computes this in `StateCore`, `StateRootFromCore`, `StateRoot` and `VerifyHistoryOpening` (`src/lotus_v2/sparse_state.{h,cpp}`); the reference model's `block.state_root` computes the same function.

### Monetary state record

The record is 92 bytes, `MONETARY_RECORD_BYTES` = 16 + 8 + 32 + 36 ([monetary record](serialization.md#monetary-record)). Its recurrences are in [monetary](monetary.md).

| Field | Symbol | Meaning |
| --- | --- | --- |
| `bootstrap_reserve:u128` | $R_n$ | Remaining unissued bootstrap reserve in native atoms, 128 bits because $R_0 = 4.2 \times 10^{19}$ atoms is past `u64` |
| `tail_subsidy:u64` | $T_n$ | Issuance step $n$'s adaptive tail subsidy in native atoms |
| `prev_work:u256` | $W_{n-1}$ | Per-block work of the parent block |
| `ref_work_acc:u288` | $\text{acc}_{n-1}$ | Carried average of per-block work scaled by $2^{k_{\text{ref}}}$ |

1. `bootstrap_reserve`: issuance step $n$ emits $B_n = \max(1, R_n \gg k_{\text{boot}})$ when $R_n > 0$ (or $0$ when $R_n = 0$) and updates $R_{n+1} = R_n - B_n$.
2. `tail_subsidy`: a checked cache of `isqrt(T_g^2 * prev_work // (ref_work_acc >> k_ref))`. Step $n$'s total subsidy is $S_n = B_n + T_n$. After step $n$ with per-block work $W_n$, it updates to $T_{n+1} = \text{isqrt}(\lfloor T_g^2 W_n / A_n \rfloor)$, which never exceeds $724\,T_g$ and so always fits.
3. `prev_work`: checked against the authenticated parent target. It is the 32-byte unsigned little-endian per-block work of the parent block, initialized at genesis to $W_{-1} = W_g > 0$ from the genesis target and updated to $W_n$ after step $n$.
4. `ref_work_acc`: 36 bytes little-endian, initialized at genesis to $W_g \ll k_{\text{ref}}$ and updated after step $n$ to $\text{acc}_n = \text{acc}_{n-1} + W_n - (\text{acc}_{n-1} \gg k_{\text{ref}})$. It already includes `prev_work`. It is the reference the tail compares work with, and unlike the two fields above it cannot be recomputed from the parent header.

- A record whose `prev_work` or `ref_work_acc` is zero does not decode.
- The staking and treasury shares are paid by Avalanche block construction policy, so the record holds no faucet or treasury state.

### What the record leaves out

- **No cumulative work field.** A number written into the state cannot be shown sound to a light client: whoever fabricates blocks writes what they like. The header history tree carries sums of work that a client can check, and the work of the chain through a block is the top of the tree it commits plus the block's own ([what the tree gives](#what-the-history-tree-gives)).
- **No field that no rule reads.** The record is hashed into every block's `state_root`, so a field in it is carried by the chain for good. It holds the four fields above and nothing else. No average of block cost is kept: the fee floor reads the block's own cost and the relay rate reads the declared sizes of the last eight blocks, neither of which is in the record ([costs and fees](costs-and-fees.md)).

### Opening and stored form

- Given a header, the 32-byte `core` and the `history_root` are enough to recompute `StateRoot`, so a proof about history never needs the coin tree's root or the record. A proof about a coin or about the record gives `UtxoRoot`, the record and `history_root`.
- Where a node stores or sends the monetary state with its history root (state files, fast-sync messages, the RPC `getblockmonetarystate` field `committed`), the form is the record followed by the 32-byte root: 124 bytes ([stored form](serialization.md#stored-form)). `StateRoot` does not hash the 124-byte form.
- `getblockmonetarystate` also returns the record alone (`core`) and `history_root`.

### Anchors and continuation state

- The genesis tail and work anchors, `ref_shift` and the tail formula belong to the network's consensus profile. A snapshot cannot supply or reset them.
- Before accepting continuation state, a node validates `prev_work` against authenticated header work and `tail_subsidy` against the profile formula. `ref_work_acc` is authenticated only by the `state_root` the header commits to. Exact rounding is in [monetary](monetary.md).
- Header ancestry supplies validated time and target context; a standalone coin snapshot does not.
- Snapshot admission checks the envelope, unique entries, canonical `Coin` encodings, root reconstruction, the `MonetaryState` record and the selected chain context, and states which historical transitions were actually verified.
- Retained undo data restores every field of the prior `MonetaryState` envelope on disconnect.

## Header history tree

Every block commits `history_root`, the root of a Merkle tree over all its ancestors $(0, \text{BlockID}_0), \dots, (h-1, \text{BlockID}_{h-1})$, in the outer step of its `StateRoot`. Every node of the tree is a triple `(hash, w, mtp)`: a hash, the sum of the work of the blocks under it, and the median time past of the last of them. One recent header therefore commits every ancestor, the work behind each of them and the order of their times.

The node implements the tree in `src/lotus_v2/header_history.{h,cpp}`, and the reference model in `tools/lotus-v2-reference/lotus_v2_reference/header_history.py`. A header names only the block before it; with this tree, a device that holds one recent header can check that any older block is an ancestor from a proof of about a kilobyte and a half, and the same proof shows how much work the chain held before that block.

| Measure | Size |
| --- | --- |
| Node | 72 bytes |
| Consensus state (the frontier) | At most 64 nodes, one for each set bit of the block count: $8 + 72 \cdot \text{popcount}(h)$ bytes |
| Work per block | One leaf, and one internal node for each trailing set bit of the count, less than one on average; then the fold of the peaks into the root, at most $\lfloor \log_2 h \rfloor$ nodes more |
| Inclusion proof | $\lceil \log_2 h \rceil$ siblings of 72 bytes after an 89-byte head: 1,529 bytes at a million blocks |
| Opening from a header's `state_root` | One 32-byte value |

### Tree shape

The block at height $h$ commits the tree whose leaves are blocks $0, 1, \dots, h-1$. The tree over `count` leaves has depth $\lceil \log_2 \text{count} \rceil$: leaves at height 0, the top at that depth, and every level padded on the right with empty nodes. Which positions are empty follows from `count` alone.

A node depends only on its two children, so appending a leaf changes only the nodes on its path. Written in binary, each set bit $k$ of `count` stands for one complete subtree of $2^k$ leaves, a **peak**. A validating node keeps the peaks and nothing else, its `HeaderHistoryFrontier`.

```mermaid
flowchart TD
    subgraph Peaks["Frontier at count = 6 (binary 110: peaks[2] and peaks[1])"]
        P2["peaks[2]: blocks 0..3"]
        P1["peaks[1]: blocks 4..5"]
    end
    subgraph Fold["Root at count = 6"]
        R1["a = Internal(level 1, peaks[1], empty)"]
        R2["top = Internal(level 2, peaks[2], a)"]
        R3["history_root = Root(count 6, top)"]
    end
    P1 --> R1
    P2 --> R2
    R1 --> R2
    R2 --> R3
```

### History nodes

The node, leaf, internal and root preimages are in [header history node and inclusion proof](serialization.md#header-history-node-and-inclusion-proof); `H_hh` is the `Lotus/header/history` domain. `Empty` is 72 zero bytes.

| Node | `hash` binds | `w` | `mtp` | Valid only if |
| --- | --- | --- | --- | --- |
| Leaf `j` | ChainID, height `j`, `BlockID_j` | `floor(2^256 / (target_j + 1))`, the work of block `j` from its header's bits | The median time past of block `j` | |
| Internal, children `L` and `R` at height `k` (0 for two leaves) | ChainID, level `k`, both children | `L.w + R.w` | `R.mtp` | `L.mtp <= R.mtp` and `L.w + R.w < 2^256` |
| Internal, right child empty | ChainID, level `k`, `L`, `Empty` | `L.w` | `L.mtp` | |
| Root, `count >= 1` leaves, top node `top` (leaf 0 when count is 1) | ChainID, `count`, `top` | | | |

- The root of the empty tree (count 0) is 32 zero bytes. It is committed by the genesis block only; a zero history root at any other height is invalid.
- Leaf work is the work chain selection sums ([chain work](blocks.md#chain-work-and-chain-selection)), of the target decoded from the header's `bits`. The genesis leaf carries the work of the genesis block's own bits.
- Median time past is as in [timestamps](blocks.md#timestamps).
- The bytes `00`, `01` and `02` keep a leaf, an internal node and a root apart. `j` binds a leaf to its height, `k` an internal node to its level, and `count` the root to the number of leaves.

### Frontier, append and root

```text
Frontier = (count: u64, peaks[k] for each set bit k of count)
Bytes(Frontier) = count:u64 || Bytes(peaks[k]) for each set bit k, lowest first

Append(frontier, BlockID, w, mtp):                 the block at height frontier.count
    cur = Leaf(frontier.count, BlockID, w, mtp)
    for k = 0, 1, ...:
        if bit k of count is set:  cur = Internal(k, peaks[k], cur); clear peaks[k]
        else:                      peaks[k] = cur; stop
    count = count + 1

Top(frontier), count >= 1:
    k0 = lowest set bit of count, K = highest set bit of count
    if k0 == K: return peaks[K]
    acc = Internal(k0, peaks[k0], empty)
    for k = k0 + 1 .. K:
        acc = Internal(k, peaks[k], acc)   if bit k of count is set
        acc = Internal(k, acc, empty)      otherwise
    return acc
```

- An append is invalid when any `Internal` it forms, in the append or in `Top` of the result, is invalid. A block whose history cannot be built is an invalid block.
- Block $h$'s header commits the tree of `count = h`. The tip proves its ancestors and not itself.

### What the conditions add to the header rules

Nothing. A header's time must exceed its parent's median time past, which keeps median time past from decreasing along a chain, so `L.mtp <= R.mtp` holds at every node of a chain of valid headers. No chain holds $2^{256}$ work, so no sum overflows. The two conditions are stated in the tree so that a proof is checkable on its own: a verifier that sees only a path can reject one that breaks them.

### What the history tree gives

- **Chain work.** The work of the chain through block $h$ is `top.w` of the tree block $h$ commits plus the work of block $h$'s own bits. No field of the state holds it.
- **Ancestry.** A leaf proves that a block ID is the block at a height.
- **Order of time.** Every node proves that the blocks under its left child are not later, by median time past, than those under its right.

### History proofs

Nothing here makes a block valid or invalid. It is what a client that holds one recent header uses to check claims about that header's ancestors. The node has these checks as library functions (`VerifyHeaderInclusionProof`, `VerifyHistoryPrefix`, `VerifyHistoryWindow`, `VerifyHeaderNodeProof`).

#### Opening the history root

Given the header, the 32-byte `core` is the whole opening: a client recomputes the state root and compares (`VerifyHistoryOpening`). It needs neither the coin tree's root nor the monetary record.

#### Inclusion proof

The proof carries one sibling for each level from the leaf's own level up: `n` is the depth of the tree of `total_count` leaves, $\lceil \log_2 \text{total\_count} \rceil$. To verify against a root:

1. Require `leaf_height < total_count` and `n` equal to the depth.
2. Start from `Leaf(leaf_height, block_hash, w, mtp)` at index `leaf_height`. At level $k$ the level holds $\lceil \text{total\_count} / 2^k \rceil$ nodes.
   - Index odd: the sibling is the left child and must not be `Empty`. Form `Internal(k, sibling, cur)`.
   - Index even and a node exists to its right: the sibling must not be `Empty`. Form `Internal(k, cur, sibling)`.
   - Index even and nothing to its right: the sibling must be exactly `Empty`. Form `Internal(k, cur, empty)`.
   - Halve the index.
3. Every `Internal` must be valid (time order, no overflow).
4. Require the root of `total_count` leaves over `cur` to equal the root.

On success the sum of the `w` of the left siblings is the **prefix work**, the work of blocks 0 to `leaf_height − 1`, and `cur.w` is the work of every block in the tree.

#### Node proof, prefix check and window work

- **Node proof.** The complete node at (`level`, `index`), which covers leaves `[index << level, (index + 1) << level)`, with one sibling for each level from `level` to the top, folded as above. The node itself must not be `Empty`.
- **Prefix check.** An inclusion proof places leaf $h$ in a later tree. Its left siblings, at the levels where $h$ has a set bit, are exactly the peaks of the tree over leaves 0 to $h-1$. Fold them with `Top` and `count = h` and compare with the history root block $h$ itself commits. This shows that the tree block $h$ committed is the left part of the later tree.
- **Window work.** For a level $i$ with $(h \gg i) \ge 1$, the window is leaves $[b, h)$ with $b = ((h \gg i) - 1) \ll i$. Its exact work is the `w` of the node at (level $i$, index $(h \gg i) - 1$), given by a node proof, plus the `w` of the left siblings of $h$'s path below level $i$.

### What a node keeps

- **To validate:** the frontier of each block it may build on, at most 64 nodes of 72 bytes. A block's state file holds the frontier and the block's own bits; its child supplies the median time past. A node that starts from a snapshot or by fast sync rebuilds the frontier from its block index and compares the root with the header.
- **To serve proofs:** for every block of the chain, its block hash, its bits and its median time past. All three are in the block index, which a pruning node and a node that keeps block bodies in object storage both retain: block bodies are not needed. From them a node can rebuild every tree node. It may instead keep the nodes: every level stored whole is 72 bytes a node, about 144 bytes for each block of the chain, plus the block hashes. The node's in-memory tree (`HeaderHistoryTree`) does this and is not written to disk.
- **Missing frontier.** To check block $h$ a node needs the frontier of the tree that block commits, blocks 0 to $h-1$. If the node does not have it, that is a local error, not an invalid block; it never computes a root from a substitute.

### History vectors

`src/test/data/header_history_vectors.json` in the node and `tools/lotus-v2-reference/vectors/header_history_vectors.json` in the reference model are one file and must stay identical. It holds, for trees of 0, 1, 2, 3, 4, 5 and 8 leaves, every node, every internal preimage, the root preimage and the root, and a state root in both steps for a block at height 5 and for a genesis block. The node builds its trees by appending to a frontier; the generator (`src/test/data/generate_header_history_vectors.py`) and the reference model build them level by level. All three agree byte for byte.

## Genesis state and monetary indexing

Monetary equations use the **issuance-step index `n >= 0`**, not header height: step `n` is block height `n + 1`.

- Genesis (height 0) initializes and commits `(R_0, T_0, W_-1, acc_-1)` unchanged. `W_-1` is the genesis target's work.
- Genesis does not run bootstrap decay, tail adjustment or any fee rule.
- The mainnet coinbase and version 1 “Returned to sender” transaction each show 50 XPI. Both outputs are symbolic and contribute zero to supply. Testnet and regtest use a zero-value burn. No network has a genesis endowment or treasury allocation.
- At genesis the coin set is empty: the genesis `UtxoRoot` is the root of the empty tree, on every network.
- Height 1 executes step 0 using the genesis state: `B_0 = max(1, R_0 >> k_boot)` when `R_0 > 0`, `S_0 = B_0 + T_0`, then commits `(R_1, T_1, W_0, acc_0)` with height 1 in `StateRoot`. Height 2 executes step 1.
- In general the header at height `h` commits `(R_h, T_h, W_(h-1), acc_(h-1))`.
- The bootstrap conservation identity therefore sums over steps `n >= 0` (heights 1 onward). The initial 12,413,580.322265 XPI is height 1's gross entitlement before fees.
- Disconnecting height 1 restores the exact genesis state.
- All target, lock and header-height rules use actual height; this notation changes none of those fields.
- The launch values of $R_0$, $T_g$, $k_{\text{boot}}$, $k_{\text{ref}}$ and the genesis target are in [monetary](monetary.md) and [network parameters](network-parameters.md).

## Coinbase coins enter the next block

A block's coinbase outputs enter the coin set one block later ($h \to h+1$), for every block $h \ge 1$. The order of the steps that makes this work is in [coinbase and root dependency order](blocks.md#coinbase-and-root-dependency-order).

- Block $h$'s `UtxoRoot` inserts the spendable coinbase outputs of parent block $h-1$ (`height = h - 1`, `coinbase = 1`), together with block $h$'s ordinary transaction outputs, minus block $h$'s spent inputs.
- Block $h$'s own spendable coinbase outputs enter `UtxoRoot` at block $h + 1$.
- `UtxoRoot` at height $h$ can therefore be computed from the parent state and the ordinary transaction set before mining or adjusting the coinbase payout.
- Block 0's coinbase outputs are never inserted, whatever their flags. The genesis block's transactions are not connected, so its coinbase is unspendable and genesis creates no coins, in agreement with its zero native issuance. Block 1 therefore has no parent coinbase outputs to insert.
- This holds on every network. The first coins are the coinbase outputs of block 1, which enter `UtxoRoot` at block 2.

## References

1. **[Merkle 1987]** Ralph C. Merkle, *"A Digital Signature Based on a Conventional Encryption Function"*, in *Advances in Cryptology — CRYPTO '87*, Lecture Notes in Computer Science, vol. 293, pp. 369–378, Springer, 1988.
2. **[Dahlberg, Pulls, & Peeters 2016]** Rasmus Dahlberg, Tobias Pulls, and Roel Peeters, *"Efficient Sparse Merkle Trees: Caching Strategies and Secure (Non-)Membership Proofs"*, in *Proceedings of the 21st Nordic Conference on Secure IT Systems (NordSec 2016)*, LNCS vol. 10014, pp. 199–215, 2016 (`IACR ePrint 2016/683`).
3. **[Crosby & Wallach 2009]** Scott A. Crosby and Dan S. Wallach, *"Efficient Data Structures for Tamper-Evident Logging"*, in *Proceedings of the 18th USENIX Security Symposium*, pp. 317–334, August 2009.
4. **[Todd 2012/2016]** Peter Todd, *"Merkle Mountain Ranges"*, OpenTimestamps / Bitcoin Core developer notes, 2012–2016.
5. **[Bünz, Kiffer, Luu, & Zamani 2020]** Benedikt Bünz, Lucianna Kiffer, Loi Luu, and Mahdi Zamani, *"FlyClient: Super-Light Clients for Cryptocurrencies"*, in *2020 IEEE Symposium on Security and Privacy (SP)*, pp. 928–946, May 2020.
6. **[O'Connor, Aumasson, Neves, & Wilcox-O'Hearn 2020]** Jack O'Connor, Jean-Philippe Aumasson, Samuel Neves, and Zooko Wilcox-O'Hearn, *"BLAKE3: One Function, Fast Everywhere"*, January 2020 (`https://github.com/BLAKE3-team/BLAKE3-specs`).
7. **[Nakamoto 2008]** Satoshi Nakamoto, *"Bitcoin: A Peer-to-Peer Electronic Cash System"*, October 2008 (`https://bitcoin.org/bitcoin.pdf`).
