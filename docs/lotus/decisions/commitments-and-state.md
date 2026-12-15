# Hash commitments and authenticated state

This page specifies the tagged hashes Lotus uses and the trees built from them: the branch tree of a coin's scripts, the indexed tree of a transaction's inputs and outputs, the block's transaction tree, the coin tree, and the state root a header commits. Byte layouts are also collected in [Serialization formats](../serialization.md).

## Hash registry

`B3` is unkeyed BLAKE3 with exactly 32 output bytes, and `H_name(x) = B3(ASCII(tag) || 00 || x)`.

- Tags are case-sensitive ASCII strings.
- Prefix bytes such as `00` in node encodings are bytes, not characters.
- Integer encodings are little-endian ([P01](encoding-and-signatures.md#primitive-types)). Where two hashes are ordered they are read as unsigned little-endian integers.
- No hash function accepts arbitrary C++ struct memory.
- No tag names a version: there is one Lotus.

This table is the one place a hash tag is spelled out for the header history tree and the state root; the rest of the specification names a domain (`H_state`, `H_hh`) and not its string.

| name | Exact tag |
| --- | --- |
| branch | `Lotus/branch` |
| txid | `Lotus/txid` |
| txhash | `Lotus/txhash` |
| sighash | `Lotus/sighash` |
| inputcore | `Lotus/inputcore` |
| inputfull | `Lotus/inputfull` |
| coinentry | `Lotus/coinentry` |
| owninput | `Lotus/owninput` |
| output | `Lotus/output` |
| txroot | `Lotus/txroot` |
| utxo | `Lotus/utxo` |
| state (`H_state`) | `Lotus/state` |
| contractstate | `Lotus/contractstate` |
| headerbody | `Lotus/header/body` |
| headerwork | `Lotus/header/work` |
| header/history (`H_hh`) | `Lotus/header/history` |
| blockid | `Lotus/blockid` |
| merkleidx | `Lotus/merkleidx` |
| chain | `Lotus/chain` |

The node uses four further tags that no block commits to:

| Tag | Use |
| --- | --- |
| `Lotus/vmprofile` | Digest of the VM limits and cost schedule a node runs |
| `Lotus/recon/sipkey` | Keys of mempool set reconciliation ([mempool reconciliation](../mempool-reconciliation.md)) |
| `Lotus/sim/placeholder` | Placeholder branch roots in VM simulation |
| `lotus.preconsensus.batch` | Snowstorm batch IDs ([Snowstorm](../snowstorm.md)) |

### Scripts can compute any tagged hash

`H_name(x)` is ordinary unkeyed `BLAKE3` over the ASCII prefix `tag || 0x00 || x`. Any script can compute and verify any domain-tagged hash (`H_txid`, `H_inputcore`, `H_output`, `H_coinentry`, `H_merkleidx`, etc.) in three instructions, `<"Lotus/...\x00"> SWAP CAT BLAKE3`, without a dedicated opcode per tag.

- The BLAKE3 primitive follows its [specification](https://github.com/BLAKE3-team/BLAKE3-specs/blob/master/blake3.pdf); application tags and tree rules are Lotus choices.
- [P04](header-and-mining.md) specifies the recursive BlockID and proof of work, with its headerbody and headerwork domains.
- Hash collision resistance is an assumption, not a theorem about these tags.

### ChainID

A network's chain id is the tagged hash of its name: `ChainID = H_chain(ASCII(name))`, that is `B3("Lotus/chain" || 00 || ASCII(name))`. Every network uses this rule, regtest included.

| network | name | ChainID (raw byte order) |
|---|---|---|
| mainnet | `Lotus mainnet` | `36df495b8bf7cd48ed5a3edc73f94ecfc83ac88aa3132d25e2728695ba424aab` |
| testnet | `Lotus testnet` | `351f977dc036298ecd5e3fd985695a29ecf5e0f8ddf8a8b41007f4b51367f806` |
| regtest | `Lotus regtest` | `244898178ea06f0573852df89bc01ad80a65953abe6450d9bdf860ec5b2a5d7a` |

## Branch MAST: unordered membership

```text
Leaf(script) = H_branch(00 || Bytes(script))
BranchNode(a,b) = H_branch(01 || min(a,b) || max(a,b))
LegacyBridgeLeaf(coin_script, witness_script)
                = H_branch(03 || Bytes(coin_script) || Bytes(witness_script))
```

| Preimage prefix | Structure |
| --- | --- |
| `00` | Leaf: `Bytes(script)` |
| `01` | Node: the two children, smaller first |
| `03` | Legacy bridge selector leaf (never a tree member) |

- `min` and `max` compare the two 32-byte hashes as unsigned little-endian 256-bit integers: the last byte is the most significant. This is the same reading of a hash that P04 uses to compare a BlockID with its target, and the byte order of every integer in the transaction format and the VM.
- `LegacyBridgeLeaf` is never a member of a branch tree. It is only the selector leaf of an input spending a legacy coin ([P01](encoding-and-signatures.md#spending-a-legacy-coin)), and its prefix `03` keeps it distinct from every leaf and node preimage.

### Proofs

- Consume siblings bottom-up, hashing once per sibling.
- An empty sibling vector means `root = Leaf(script)`.
- A proof only asserts membership. It has no direction bits, method index, hidden leaf-count claim or hidden uniqueness claim.
- Consensus limits proof depth to 64 siblings ([P01](encoding-and-signatures.md#limits)); no unverified tree metadata enlarges that bound.

### Mint and spend scripts share one leaf function

Spend and mint invocations use the same leaf function, so consensus does not distinguish a mint script from a spend script: any leaf of a tree can be proven in either kind of invocation.

- A design that needs both must keep them in **separate trees**.
- A token's mint scripts form the tree whose root is the token ID. Rules that must run on every spend form a second tree that appears on outputs as a branch, and the mint scripts name that second root as a constant.
- A mint script placed in a tree that outputs use as a required branch could be offered to satisfy that branch.

### Wallet tree construction

Wallets build trees reproducibly as follows. This is a wallet convention, not a property enforceable from a single proof.

1. Sort the distinct leaf hashes as unsigned little-endian integers, ascending.
2. Split a list of n>1 at the greatest power of two less than n.
3. Build each half recursively; each child pair is sorted at hashing.

An owner may commit any other finite binary tree. Duplicated leaves or alternative shapes provide no independent authorization and receive no accounting discount.

### Storing data and Merkle roots in branches: three patterns

Apart from the optional 32-byte `state_root` of a `HAS_STATE` output, contracts and protocols commit data or Merkle roots in `branches` and verify proofs against them (`MERKLEROOT_SORTED`, `MERKLEROOT_INDEXED`, `LEAFHASH`, `NODEHASH`) in three ways.

1. **On a pruneable burn / `OP_RETURN` output (`flags = 0x02` native or `0x03` token, `paths = []`):**
   - Setting bit 1 (`0x02` `IS_BURN`) requires `path_count == 0` (`paths = []`) and `1 <= branch_count <= MAX_OUTPUT_BRANCHES` pairwise distinct 32-byte entries in `branches` (up to 128 bytes of commitment hashes, Merkle roots, or topic/data words).
   - 100% of `value` on an `IS_BURN` output is permanently burned (included in `O_a`, never claimable by miners as fees; `value = 0` is also valid). Validators **never insert `IS_BURN` outputs into `UtxoRoot`**, so they consume no coin-set memory.
   - Scripts in the creating transaction can inspect an `IS_BURN` output `j` with `OUTPUTFLAGS(j)`, `OUTPUTVALUE(j)`, `OUTPUTTOKENID(j)`, `OUTPUTBRANCHCOUNT(j)` and `OUTPUTBRANCH(j, k)`, and can verify Merkle proofs against `OUTPUTBRANCH(j, k)` with `MERKLEROOT_SORTED` or `MERKLEROOT_INDEXED`. This suits Frank/Stamp topic broadcasts, burn-weighted votes and verified on-chain data commitments.
2. **As a dedicated unexecuted data branch on a spendable coin (`branches = [CodeRoot, StateMerkleRoot]`, `paths = [[0]]`):**
   - `paths = [[0]]` requires only `branch[0]` (`CodeRoot`), so `branch[1]` (`StateMerkleRoot`) is never executed as a script. It acts as a 32-byte state or Merkle-root register on the coin, and a coin has up to 3 such registers `branch[1..3]`.
   - Methods in `CodeRoot` read the current root in $O(1)$ via `INPUTINDEX <1> UTXOBRANCH`, verify or update leaves with `MERKLEROOT_INDEXED` or `MERKLEROOT_SORTED`, and require the successor output `j` to carry the updated root at `OUTPUTBRANCH(j, 1)` while `branch[0]` (`CodeRoot`) never changes.
3. **Inside the executing branch tree itself (`BranchNode(DataLeaf, M)`, the data-leaf convention):**
   - For the most compact 1-branch coin (45 bytes native / 77 bytes token, `branches = [root]`, `paths = [[0]]`), a contract places its state as one leaf beside the subtree `M` of its methods:
     ```text
     DataLeaf(values) = Leaf(data_script(values))      # pushes of the values, then RETURN
     root             = BranchNode(DataLeaf(values), M)   # M = root of the methods subtree
     ```
   - `M` never changes; `root` changes whenever `values` do. The data script ends in `RETURN` so that it can never be run as a method.
   - The spender supplies the current `values` and `M` as witness arguments. The method checks `BranchNode(Leaf(data_script(values)), M) == BRANCHROOT` using `LEAFHASH` and `NODEHASH`, then requires `BranchNode(Leaf(data_script(new_values)), M)` on the successor output with `OUTPUTCONTINUESBRANCH` or `OUTPUTEXCLUSIVEBRANCH`.
   - The cost is two leaf hashes and two node hashes per spend, whatever the number of methods. A method's membership proof is one sibling longer than it would be without state.

Patterns 2 and 3 are compiler and application conventions recorded in the contract's ABI. Pattern 1 (`IS_BURN`, `0x02`/`0x03`) has consensus-enforced `path_count == 0` and coin-tree pruning.

## Indexed binary Merkle tree: transaction inputs, outputs, and coins (`IndexedTreeRoot`)

As in Lotus Legacy's Malfix design (`101-implement-malfix.patch`), a transaction's inputs, outputs and resolved coins are committed by a bottom-up indexed binary Merkle tree. A script can then prove any individual input or output of a parent or injected transaction (`OUTPOINTTXID(i)`) in $O(\log N)$ space with `MERKLEROOT_INDEXED` (`0xc1`, `hash_alg = 0`), without pushing the whole parent transaction onto the stack.

For a vector of $n \ge 0$ 32-byte leaf hashes `L[0 .. n - 1]`:

```text
EmptyIndexedRoot         = H_merkleidx(02)
IndexedNode(s, l, r)     = H_merkleidx(01 || u16(s) || l || r)
Zero32                   = 00^32
```

| Vector | Root |
| --- | --- |
| Empty ($n == 0$) | `EmptyIndexedRoot` |
| One leaf ($n == 1$) | `L[0]` itself: depth $k = 0$, zero siblings, no node hash beyond the leaf hash |
| $n > 1$ | Built bottom-up, below |

For $n > 1$, build layer $s = 0, 1, \dots, \lceil \log_2(n) \rceil - 1$, starting from `cur = L[0 .. n - 1]`:

1. At layer $s$, let $m = \text{len}(\text{cur})$. If $m$ is odd, append `Zero32 = 0x00^32` as the right sibling of the last element (`cur[m] = Zero32`). This is Lotus Legacy's CVE-2012-2459 mitigation, not Bitcoin's self-duplication.
2. Set `next[j] = IndexedNode(s, cur[2j], cur[2j + 1])` for $0 \le j < \lceil m / 2 \rceil$, and advance `cur = next`.
3. After $k = \lceil \log_2(n) \rceil$ layers, return the single remaining 32-byte root `cur[0]`.

Proof direction:

- Layer index $s$ runs bottom-up from $0$ (leaves) to $k - 1$ (root).
- For leaf index `idx in 0 .. n - 1`, at step $s$, bit $s$ of `idx` (`(idx >> s) & 1`) is `0` when the node is the left child (`cur[2j]`) and `1` when it is the right child (`cur[2j + 1]`).
- `MERKLEROOT_INDEXED` (`0xc1`, `hash_alg = 0`) therefore verifies any leaf `L[idx]` against `IndexedTreeRoot(L)` in one instruction: `<L[idx]> <u16(idx)> <proof_bytes> <0> MERKLEROOT_INDEXED`.
- The transaction header in `TxID` (`input_count:u16` and `output_count:u16`, [P01](encoding-and-signatures.md)) binds the exact vector lengths.

## Block transaction commitment: prefix-sharded Merklix `Subtree A` and top-level `CoinbaseLeaf`

A block's transactions are committed by a key-prefix tree rather than by position, following [*Sharding Bitcoin Cash*](https://www.bitcoinabc.org/2018-09-06-sharding-bitcoin-cash/) (September 6, 2018). Block construction, mempool acceptance and the transaction commitment can then be partitioned across CPU cores and processes by key range.

Let transaction $i$ ($0 \le i < n$) have identity pair `(TxID_i, TxHash_i)`, with `vtx[0]` the block's coinbase and `vtx[1 .. n - 1]` its other transactions. All `TxID_i` in a block MUST be pairwise distinct.

```text
TxLeaf(TxID, TxHash) = H_txroot(00 || TxID || TxHash)
TxNode(d, l, r)      = H_txroot(01 || u16(d) || l || r)       # d=0..255
EmptyTxRoot          = H_txroot(02)
TxRoot(xs)           = H_txroot(03 || CoinbaseLeaf || SubtreeA)
```

| Prefix | Preimage | Bytes |
| --- | --- | --- |
| `00` | `TxID \|\| TxHash` | 65 |
| `01` | `u16(d) \|\| left \|\| right` | 67 |
| `02` | nothing | 1 |
| `03` | `CoinbaseLeaf \|\| SubtreeA` | 65 |

Key bit `d` of `TxID` is `bit(TxID, d) = (TxID[d//8] >> (d%8)) & 1`, the same 256-bit little-endian bit order as `UtxoRoot`.

### Subtree A

For a set of distinct non-coinbase `(TxID, TxHash)` entries at depth `d` (`0 <= d <= 256`), the single-leaf-collapsed subtree root `tx_smt(entries, d)` is:

| Entries | Root |
| --- | --- |
| None | `EmptyTxRoot` |
| One | `TxLeaf(TxID, TxHash)`, at any depth `d` (all single-child levels from `d` to `256` are collapsed) |
| Two or more (`0 <= d < 256`) | Partition by `bit(TxID, d)` into `left` (bit `0`) and `right` (bit `1`); `TxNode(d, tx_smt(left, d + 1), tx_smt(right, d + 1))` |

### Top-level root

| Block | `TxRoot(xs)` |
| --- | --- |
| Empty vector ($n == 0$, tool primitive only; a block with no coinbase is invalid) | `EmptyTxRoot` |
| $n \ge 1$ | `H_txroot(03 \|\| CoinbaseLeaf \|\| SubtreeA)`, with `CoinbaseLeaf = TxLeaf(TxID_0, TxHash_0)` and `SubtreeA = tx_smt(xs[1 .. n - 1], 0)` |

```text
                 [ header.tx_root ]
                    /          \
      [ CoinbaseLeaf ]        [ Subtree A ]   <-- 256-bit Merklix tree of vtx[1..n-1] keyed by TxID
                                /       \
                      [ Subtree B ]   [ Subtree C ]
                       (prefix 0...)   (prefix 1...)
```

- Each leaf commits to both identities of its transaction, `TxID` first, then `TxHash`. `TxHash` fixes the complete witness bytes as the leaf value at key `TxID`; `TxID` alone defines the path.
- `Subtree A` partitions strictly by the bits of `TxID`. Any $2^k$ mempool or validation shards, where shard $s \in [0, 2^k - 1]$ owns the $k$-bit `TxID` prefix $s$, can maintain their subtrees and precompute `(TxSubtreeRoot[s], fee_sum[s], cost_sum[s])` independently, with no cross-shard count synchronization.
- `Subtree A` is ordered by ascending `TxID`, matching Canonical Transaction Ordering (CTOR) of `vtx[1 .. n - 1]` in the block body, with two-phase outputs-then-inputs intra-block coin resolution.
- To build a template, the coordinator aggregates the $2^k$ shard roots into `Subtree A`, constructs `vtx[0]`, and combines `CoinbaseLeaf` with `Subtree A` in one top-level hash, without re-entering any shard.

### Canonical transaction membership and absence proof

A transaction proof against `TxRoot` begins with a 1-byte selector `is_coinbase:u8`.

**Coinbase proof (`is_coinbase = 1`):** `01 || TxID_0:h32 || TxHash_0:h32 || SubtreeA:h32` (97 bytes). The verifier computes `CoinbaseLeaf = TxLeaf(TxID_0, TxHash_0)` and checks `H_txroot(03 || CoinbaseLeaf || SubtreeA) == TxRoot`.

**Non-coinbase proof (`is_coinbase = 0`) for `query_txid:h32`:**

```text
00 || CoinbaseLeaf:h32 || presence:u8 || [TxID:h32 || TxHash:h32 if presence in (1, 2)] || bitmap:32bytes || siblings
```

| `presence` | Meaning |
| --- | --- |
| `0` | Empty-branch absence |
| `1` | Membership, with `TxID == query_txid` |
| `2` | Prefix-collision absence: a single leaf with `TxID != query_txid` that agrees on bits `0 .. k - 1` |

- `siblings` holds `popcount(bitmap)` 32-byte hashes, ordered from depth `k - 1` down to `0`, none equal to `EmptyTxRoot`.
- The terminal depth is `k = max_set_bit(bitmap) + 1`, or `k = 0` for an all-zero bitmap. Trailing or truncated bytes reject.
- `k` is recoverable from the bitmap: the deepest `TxNode` on the walk, at depth `k - 1`, has at least two entries below it while the walk's side holds at most one, so its sibling at depth `k - 1` is never `EmptyTxRoot` and bit `k - 1` is always set.
- Reconstruction starts from `acc = EmptyTxRoot` (`presence = 0`) or the proved leaf (`presence in (1, 2)`). For each depth `d = k - 1` down to `0`: `sib = EmptyTxRoot` if bit `d` of `bitmap` is `0`, otherwise the next hash from `siblings`; then `acc = TxNode(d, acc, sib)` when `bit(query_txid, d) == 0`, or `TxNode(d, sib, acc)` when it is `1`.
- The verifier then checks `H_txroot(03 || CoinbaseLeaf || SubtreeA) == TxRoot`.

`Subtree A` is not prefix-compressed: it keeps a `TxNode` at every depth from the root down to each leaf's deepest split, with `EmptyTxRoot` siblings where only one side is populated.

- Honest transaction IDs are uniformly random, so those runs are short: about $\log_2 n$ levels for $n$ transactions.
- A party can grind transaction IDs to share `k` leading bits with another, at about $2^k$ hash attempts per transaction. This lengthens only the paths of the transactions involved, and never beyond 256 levels.

## UTXO map: prefix-compressed binary tree

`UtxoRoot` is a 256-bit keyed binary tree with shared-prefix compression.

- An interior node exists only where two non-empty subtrees split.
- A subtree of one entry is its leaf hash.
- A node with one non-empty child is never formed.
- Updating or proving a key hashes its leaf and one node per actual split on its path: about $\log_2 n + 1.3$ hashes for $n$ coins with random transaction IDs (about 23 at $3 \times 10^6$ coins, 28 at $10^8$, 31 at $10^9$), however long the prefix a key shares with its neighbours.
- This commitment serves block headers, RPC queries and snapshot verification. It is never a VM opcode: `OP_UTXOPROOFVERIFY` is rejected ([rationale](../rationale.md#2-op_utxoproofverify-in-script-global-utxo-state-proofs)).
- The node keeps the tree's nodes and each block's state in a store of their own (`<datadir>/chainstate/utxo_tree`), written as blocks connect and made durable in bulk when the chain state is flushed, ahead of the coins database. That is storage and changes no root.

```text
Outpoint = txid:h32 || output_index:u32
OutpointKey(txid, output_index) = txid[0..28] || u32_le(u32_le(txid[28..32]) ^ output_index)
key = OutpointKey(txid, output_index)
Coin = Outpoint || Bytes(Output) || creation_height:u64
       || creation_parent_mtp:u64 || coinbase:u8
       || encoding_version:u8 || fee_per_output:u64 || expiration_height:u64
UtxoLeaf(key,coin) = H_utxo(00 || key || Bytes(Coin))
UtxoNode(d,P,l,r)  = H_utxo(03 || u16(d) || P || l || r)   # d=0..255
EmptyRoot = H_utxo(02)
```

### Coin record

| Field | Type | Bytes | Meaning |
| --- | --- | --- | --- |
| `txid` | `h32` | 32 | Creating transaction's `TxID` |
| `output_index` | `u32` | 4 | Output index in that transaction |
| output | `Bytes(Output)` or `Bytes(LegacyCoinOutput)` | `CS` + output | The coin's output wire |
| `creation_height` | `u64` | 8 | Height of the creating block |
| `creation_parent_mtp` | `u64` | 8 | Median time past of the creating block's parent |
| `coinbase` | `u8` | 1 | `0` or `1` |
| `encoding_version` | `u8` | 1 | `2` |
| `fee_per_output` | `u64` | 8 | Creating transaction's native fee divided by its number of spendable outputs, rounded down; `0` for a coinbase coin |
| `expiration_height` | `u64` | 8 | `creation_height + lifespan`, saturating at $2^{64} - 1$; nonzero |

| Constant | Value |
| --- | --- |
| Metadata suffix after the output | 34 bytes (17 of them the version and lifespan suffix) |
| `MAX_NATIVE_COIN_BYTES` (largest native coin, state root included) | 298 bytes |
| Largest native coin without a state root | 266 bytes |
| `MAX_COIN_BYTES` (largest coin, legacy included) | 10,085 bytes |

- `Bytes(x)` is the shortest CompactSize of `len(x)` followed by `x`, so the leaf hashes the Coin record's own length prefix, and the record holds its output's.
- There is one Coin encoding, and every field is always present.
- `fee_per_output` counts native inputs less native outputs, burns included among the outputs.
- `expiration_height` uses the lifespan that [coin expiry](../consensus.md#coin-expiry) gives the coin from `fee_per_output` and the rent of the block that creates it. Block connection computes `fee_per_output` and `expiration_height` when it creates the coin, and they never change.
- A record is canonical only if it decodes completely, `coinbase` is `0` or `1`, `encoding_version` is `2`, `expiration_height` is nonzero, and it re-encodes to the same bytes.
- A decoder does not recompute `expiration_height`: the lifespan depends on network parameters and on the rent of the creating block. A record received with a proof is authenticated by its leaf.
- This is the encoding `EncodeCoin` produces and `DecodeCoinBytes` accepts (`src/lotus_v2/sparse_state.cpp`), and the reference model's `coin.py`.

The legacy bound: a coin carried over from a legacy output holds `Bytes(LegacyCoinOutput)` with `LegacyCoinOutput = 80 || value:u64 || Bytes(scriptPubKey)` and a script of at most 10,000 bytes. That is 1 + 8 + 3 + 10,000 = 10,012 output bytes, so `36 + 3 + 10,012 + 34 = 10,085` bytes, which is `MAX_COIN_BYTES`.

- A record is told apart by the first byte of its output: `80` is a `LegacyCoinOutput`, any other byte a Lotus `Output`.
- [P01](encoding-and-signatures.md#spending-a-legacy-coin) gives that encoding's canonical form, its role in `CoinEntry` and `OwnInputHash`, and the only scripts and witnesses that spend it.

**Example.** The shared vector in the node's and the reference model's test suites is the 116-byte Coin for outpoint `00..1f:5`, value 1000 on one branch of `11` bytes, height 7, parent MTP 1234, not a coinbase, `fee_per_output = 250,000` and `expiration_height = 381,407`. It is an encoding example; a record's expiry is whatever its creating block computed.

```text
000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f 05000000
2d 00e803000000000000 01 1111111111111111111111111111111111111111111111111111111111111111 01 01 00
0700000000000000 d204000000000000 00 02 90d0030000000000 dfd1050000000000
UtxoLeaf = 23cd8b29d699ebecf800575cea629a7e68a050244b6c2c424b68e78a9bcda635
```

### Outpoint key

`OutpointKey` keeps the first 28 bytes (224 bits) of `txid` and XORs the trailing 32-bit little-endian word `txid[28..32]` with `output_index`.

- All outputs of one transaction share the same 224-bit prefix in `UtxoRoot`, on the same shard as `txid` in `Subtree A`, and adjacent in the node's key-ordered storage.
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

### What enters the map

- Only spendable outputs (`(flags & 0x02) == 0`) are inserted. Burn and commitment outputs (`(flags & 0x02) != 0`, which have `path_count == 0`) are pruned when the transaction is applied and never enter `UtxoRoot`.
- A coin's outpoint must derive its key, `coinbase` must be `0` or `1`, and flags must not include `IS_BURN` (so `0x00`, `0x01`, `0x04` or `0x05`).
- Its output must be a well-formed spendable output, including the output bounds, which also bound every native `Coin` record.
- Height, time and the coinbase flag are consensus metadata, not database hints.
- Inserting a different outpoint at an occupied key rejects; entries are never overwritten or merged.
- Duplicate-key snapshot entries reject even when identical.
- Pre- and post-roots alone do not establish that the intervening transaction set was valid.

### Canonical membership and absence proof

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
- A `TxID` with its transaction-tree path and output-tree path shows only that an output was created in some block, not that it remains unspent at the current tip.

## Full state root and canonical `MonetaryState`

A coin-tree root alone omits the stateful issuance, the fee recurrences and the header history ([P05](resources-and-parameters.md), [P06](issuance-and-time.md), [header history tree](../header-history-tree.md)). A header's `state_root` commits all three, in two steps:

```text
Record     = bootstrap_reserve:u128    # R_n (remaining unissued bootstrap atoms, 16 bytes, P06)
             || tail_subsidy:u64       # T_n (current adaptive tail subsidy atoms, P06)
             || prev_work:u256         # W_{n-1} (32-byte per-block work, P04/P06)
             || ref_work_acc:u288      # acc_{n-1} (36-byte carried average of work << k_ref, P06)

core       = H_state(01 || UtxoRoot:h32 || len:u8 || Record)
StateRoot  = H_state(00 || ChainID || height:u64 || core || history_root:h32)
```

| Field | Type | Bytes | Meaning |
| --- | --- | --- | --- |
| `bootstrap_reserve` | `u128` | 16 | $R_n$, remaining unissued bootstrap reserve in atoms |
| `tail_subsidy` | `u64` | 8 | $T_n$, the current adaptive tail subsidy in atoms |
| `prev_work` | `u256` | 32 | $W_{n-1}$, per-block work of the parent |
| `ref_work_acc` | `u288` | 36 | $\text{acc}_{n-1}$, carried average of work scaled by $2^{k_{\text{ref}}}$ |

| Preimage | Bytes |
| --- | --- |
| `Record` (`MONETARY_RECORD_BYTES`) | 92 (`16 + 8 + 32 + 36`); `len` is `0x5c` |
| `core` | 126 |
| `StateRoot` | 105 |
| Stored and sent form: `Record \|\| history_root` | 124 |

- Integers are little-endian. `H_state` is the `state` domain of the hash registry.
- There is no other record.
- `history_root` is the root of the [header history tree](../header-history-tree.md) over the block's ancestors, blocks 0 to `height − 1`. The genesis block has no ancestors and commits the root of the empty tree, 32 zero bytes, in the same place. A zero `history_root` is valid at height 0 only.
- `height` must match the validated block context.
- The node computes this in `StateCore`, `StateRootFromCore`, `StateRoot` and `VerifyHistoryOpening` (`src/lotus_v2/sparse_state.{h,cpp}`); the reference model's `block.state_root` computes the same function.

**Opening.** Given a header, the 32-byte `core` and the `history_root` are enough to recompute `StateRoot`, so a proof about history never needs the coin tree's root or the record. A proof about a coin or about the record gives `UtxoRoot`, the record and `history_root`.

**No cumulative work field.** The record does not hold the chain's cumulative work. A number written into the state cannot be shown sound to a light client: whoever fabricates blocks writes what they like. The header history tree carries sums of work that a client can check, and the work of the chain through a block is the top of the tree it commits plus the block's own ([header history tree](../header-history-tree.md), section 3.4).

**Stored and sent form.** Where a node stores or sends the monetary state with its history root (state files, fast-sync messages, the RPC `getblockmonetarystate` field `committed`), the form is the record followed by the 32-byte root: 124 bytes. `getblockmonetarystate` also returns the record alone (`core`) and `history_root`. `StateRoot` does not hash the 124-byte form.

### Record fields

1. `bootstrap_reserve:u128` ($R_n$): remaining unissued bootstrap reserve in native atoms, 128 bits because $R_0 = 4.2 \times 10^{19}$ atoms is past `u64`. Issuance step $n$ emits $B_n = \max(1, R_n \gg k_{\text{boot}})$ when $R_n > 0$ (or $0$ when $R_n = 0$) and updates $R_{n+1} = R_n - B_n$ ([P06](issuance-and-time.md)).
2. `tail_subsidy:u64` ($T_n$): checked cache of `isqrt(T_g^2 * prev_work // (ref_work_acc >> k_ref))`, issuance step $n$'s adaptive tail subsidy in native atoms. Step $n$'s total subsidy is $S_n = B_n + T_n$. After step $n$ with per-block work $W_n$, it updates to $T_{n+1} = \text{isqrt}(\lfloor T_g^2 W_n / A_n \rfloor)$, which never exceeds $724\,T_g$ and so always fits ([P06](issuance-and-time.md)).
3. `prev_work:u256` ($W_{n-1}$): checked against the authenticated parent target. The 32-byte unsigned little-endian per-block work of the parent block, initialized at genesis to $W_{-1} = W_g > 0$ from the genesis target and updated to $W_n$ after step $n$.
4. `ref_work_acc:u288` ($\text{acc}_{n-1}$): the carried average of per-block work scaled by $2^{k_{\text{ref}}}$, 36 bytes little-endian. It is initialized at genesis to $W_g \ll k_{\text{ref}}$ and updated after step $n$ to $\text{acc}_n = \text{acc}_{n-1} + W_n - (\text{acc}_{n-1} \gg k_{\text{ref}})$. It already includes `prev_work`. It is the reference the tail compares work with ([P06](issuance-and-time.md)), and unlike the two fields above it cannot be recomputed from the parent header.

- A record whose `prev_work` or `ref_work_acc` is zero does not decode.
- The staking and treasury shares are paid by Avalanche block construction policy, so the record holds no faucet or treasury state.

**No field that no rule reads.** The record is hashed into every block's `state_root`, so a field in it is carried by the chain for good. It holds the four fields above and nothing else. No average of block cost is kept: the fee floor reads the block's own cost and the relay rate reads the declared sizes of the last eight blocks, neither of which is in the record ([P05](resources-and-parameters.md)).

**One transition.** One state-transition function produces `UtxoRoot` and `MonetaryState` for every path that needs them: connecting a block, the `SnapBlock` fast path, building a block template and loading a snapshot. No path keeps its own copy of a rule.

### Anchors and continuation state

- The genesis tail and work anchors, `ref_shift` and the tail formula belong to the network's consensus profile. A snapshot cannot supply or reset them.
- Before accepting continuation state, a node validates `prev_work` against authenticated header work and `tail_subsidy` against the profile formula. `ref_work_acc` is authenticated only by the `state_root` the header commits to. See P06 for exact rounding.
- Header ancestry supplies validated time and target context; a standalone coin snapshot does not.
- Snapshot admission checks the envelope, unique entries, canonical `Coin` encodings, root reconstruction, the `MonetaryState` record and the selected chain context, and states which historical transitions were actually verified.
- Retained undo data restores every field of the prior `MonetaryState` envelope on disconnect.

## Header History Merkle Tree (`HeaderHistoryFrontier` and `history_root`)

Every block commits `history_root`, the root of a Merkle tree over all its ancestors $(0, \text{BlockID}_0), \dots, (h-1, \text{BlockID}_{h-1})$, in the outer step of its `StateRoot`. Every node of the tree is a triple `(hash, w, mtp)`: a hash, the sum of the work of the blocks under it, and the median time past of the last of them. One recent header therefore commits every ancestor, the work behind each of them and the order of their times.

[The header history tree specification](../header-history-tree.md) is the only definition. Its section 3 gives the node, leaf, internal and root preimages, the frontier, the append and the rules (`L.mtp <= R.mtp`, sums below $2^{256}$). Its section 4 gives the proofs and the checks a light client makes, which are not consensus.

## Genesis and monetary indexing

Monetary equations use the **issuance-step index `n >= 0`**, not header height: step `n` is block height `n + 1`.

- Genesis (height 0) initializes and commits `(R_0, T_0, W_-1, acc_-1)` unchanged. `W_-1` is the genesis target's work.
- Genesis does not run bootstrap decay, tail adjustment or any fee rule.
- Its coinbase has zero total native value: it carries the network's genesis message and one zero-value burn output. No genesis endowment or treasury allocation exists. The mainnet genesis block is fixed except its header nonce, which is set at launch.
- Height 1 executes step 0 using the genesis state: `B_0 = max(1, R_0 >> k_boot)` when `R_0 > 0`, `S_0 = B_0 + T_0`, then commits `(R_1, T_1, W_0, acc_0)` with height 1 in `StateRoot`. Height 2 executes step 1.
- In general the header at height `h` commits `(R_h, T_h, W_(h-1), acc_(h-1))`.
- The bootstrap conservation identity therefore sums over steps `n >= 0` (heights 1 onward). The initial 12,413,580.322265 XPI ([P06](issuance-and-time.md)) is height 1's gross entitlement before fees.
- Disconnecting height 1 restores the exact genesis state.
- All target, lock and header-height rules use actual height; this notation changes none of those fields.
- The launch values of $R_0$, $T_g$, $k_{\text{boot}}$, $k_{\text{ref}}$ and the genesis target are in [P06](issuance-and-time.md).

## Coinbase and root dependency order

A block's coinbase enters the coin set in the next block. For a block at height $h \ge 1$, the steps are:

1. Insert the parent block $h - 1$'s spendable coinbase outputs into the coin tree.
2. Apply block $h$'s non-coinbase transactions `vtx[1 .. n - 1]` in two-phase outputs-then-inputs CTOR order.
3. Compute resource charges and the coinbase entitlement. The block cost the fee floor reads is the sum of the costs of `vtx[1 .. n - 1]`; the coinbase's bytes are not part of it.
4. Construct coinbase `vtx[0]` from the parent ID, height and the parent's `MonetaryState` ($S_n = B_n + T_n$).
5. Derive its `TxID` and `TxHash`.
6. Evaluate the transitions: the mandatory burn of half the fees and the post-block 92-byte `MonetaryState` record ($R_{n+1}, T_{n+1}, W_n, \text{acc}_n$), committed with $\text{HistoryRoot}_h$ (the 124-byte stored form).
7. Compute the transaction and state roots, construct the header, and compute BlockID and proof of work.

Consequences:

- Block $h$'s own spendable coinbase outputs enter `UtxoRoot` at height $h + 1$, so `UtxoRoot` at height $h \ge 1$ does not depend on block $h$'s coinbase. This enables Snowstorm's $O(1)$ `SnapBlock` fast path.
- A header hash is never embedded in its own coin records.
- Genesis (`height = 0`) has no prior block to pipeline from. It uses the zero parent (`parent_id = 00^32`), an explicitly initialized 92-byte `MonetaryState` record ($R_0, T_0, W_{-1}, \text{acc}_{-1}$) committed with `history_root == 00^32`, and an empty coin set: the genesis `UtxoRoot` is the empty-tree root.
- Block 0's coinbase outputs are never inserted, whatever their flags, because the genesis block's transactions are not connected. Block 1 therefore has no parent coinbase outputs to insert.

---

## References

1. **[Merkle 1987]** Ralph C. Merkle, *"A Digital Signature Based on a Conventional Encryption Function"*, in *Advances in Cryptology — CRYPTO '87*, Lecture Notes in Computer Science, vol. 293, pp. 369–378, Springer, 1988.
2. **[Vermorel, Séchet, Chancellor, & van der Wansem 2018]** Joannes Vermorel, Amaury Séchet, Shammah Chancellor, and Tomas van der Wansem, *"Canonical Transaction Ordering for Bitcoin"*, June 12, 2018.
3. **[Vermorel, Séchet, Chancellor, & Cox 2018]** Joannes Vermorel, Amaury Séchet, Shammah Chancellor, and Jason Cox, *"Merklix Tree for Bitcoin"*, July 2018.
4. **[Dahlberg, Pulls, & Peeters 2016]** Rasmus Dahlberg, Tobias Pulls, and Roel Peeters, *"Efficient Sparse Merkle Trees: Caching Strategies and Secure (Non-)Membership Proofs"*, in *Proceedings of the 21st Nordic Conference on Secure IT Systems (NordSec 2016)*, LNCS vol. 10014, pp. 199–215, 2016 (`IACR ePrint 2016/683`).
5. **[Crosby & Wallach 2009]** Scott A. Crosby and Dan S. Wallach, *"Efficient Data Structures for Tamper-Evident Logging"*, in *Proceedings of the 18th USENIX Security Symposium*, pp. 317–334, August 2009.
6. **[Todd 2012/2016]** Peter Todd, *"Merkle Mountain Ranges"*, OpenTimestamps / Bitcoin Core developer notes, 2012–2016.
7. **[O'Connor, Aumasson, Neves, & Wilcox-O'Hearn 2020]** Jack O'Connor, Jean-Philippe Aumasson, Samuel Neves, and Zooko Wilcox-O'Hearn, *"BLAKE3: One Function, Fast Everywhere"*, January 2020 (`https://github.com/BLAKE3-team/BLAKE3-specs`).
8. **[Nakamoto 2008]** Satoshi Nakamoto, *"Bitcoin: A Peer-to-Peer Electronic Cash System"*, October 2008 (`https://bitcoin.org/bitcoin.pdf`).
