# Header History Merkle Tree (`HEADER_HISTORY`)

Status: **consensus.** Every block commits the root of this tree over its ancestors. The format in section 3 is implemented on the node branch `feat/summed-history-tree` (`src/lotus_v2/header_history.{h,cpp}`) and by the reference model (`tools/lotus-v2-reference/lotus_v2_reference/header_history.py`); both reproduce one shared vector file. The proofs of section 4 are for light clients and are not consensus. No RPC or P2P message serves a proof yet (section 6).

---

## 1. Why: history, work and time from one header

<div class="lens-grid">
<div class="lens-card lens-consumer">

### In Practice

A block header names only the block before it. To show that a block from six months ago is part of today's chain, a wallet would otherwise download every header in between.

Every Lotus block instead commits one 32-byte root over **every block from genesis to its parent**. A device that holds one recent header can check that any older block is an ancestor from a proof of about a kilobyte and a half. The same proof shows how much work the chain held before that block, because every node of the tree carries the sum of the work under it.

</div>
<div class="lens-card lens-engineer">

### Under the Hood

- **A node is a triple** `(hash, w, mtp)`: a hash, the sum of the work of the blocks under it, and the median time past of the last of them. 72 bytes.
- **Consensus state:** a frontier of at most 64 nodes, one for each set bit of the block count: $8 + 72 \cdot \text{popcount}(h)$ bytes.
- **Per block:** one leaf, and one internal node for each trailing set bit of the count, less than one on average; then the fold of the peaks into the root, at most $\lfloor \log_2 h \rfloor$ nodes more.
- **Proof:** $\lceil \log_2 h \rceil$ siblings of 72 bytes after an 89-byte head: 1,529 bytes at a million blocks.
- **Opening:** a header's `state_root` opens to its history root with one 32-byte value ([P02](decisions/commitments-and-state.md#full-state-root-and-canonical-monetarystate)).

</div>
</div>

---

## 2. How: a tree padded on the right, built from a frontier

The block at height $h$ commits the tree whose leaves are blocks $0, 1, \dots, h-1$. The tree over `count` leaves has depth $\lceil \log_2 \text{count} \rceil$: leaves at height 0, the top at that depth, and every level padded on the right with empty nodes. Which positions are empty follows from `count` alone.

A node depends only on its two children, so appending a leaf changes only the nodes on its path. Written in binary, each set bit $k$ of `count` stands for one complete subtree of $2^k$ leaves, a **peak**. A validating node keeps the peaks and nothing else:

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

---

## 3. What: the format (consensus)

Integers are little-endian. `H_hh(x)` is the tagged hash of the `header/history` domain in [P02's hash registry](decisions/commitments-and-state.md#hash-registry), the one table that names every hash tag.

### 3.1 Nodes

```text
Node = (hash: 32 bytes, w: u256, mtp: u64)
Bytes(Node) = hash || w as 32 bytes || mtp as 8 bytes                 (72 bytes)
Empty = 72 zero bytes

Leaf j:
    hash = H_hh(ChainID || 00 || j:u64 || BlockID_j)
    w    = floor(2^256 / (target_j + 1))        the work of block j, from its header's bits
    mtp  = the median time past of block j

Internal node whose children L and R have height k (0 for two leaves):
    hash = H_hh(ChainID || 01 || k:u8 || Bytes(L) || Bytes(R))
    w    = L.w + R.w
    mtp  = R.mtp
    valid only if L.mtp <= R.mtp and L.w + R.w < 2^256

Internal node whose right child is empty:
    hash = H_hh(ChainID || 01 || k:u8 || Bytes(L) || Empty)
    w    = L.w
    mtp  = L.mtp

Root of a tree of count >= 1 leaves, with top node `top` (leaf 0 when count is 1):
    history_root = H_hh(ChainID || 02 || count:u64 || Bytes(top))

Root of the empty tree (count 0):
    history_root = 32 zero bytes
```

- **Lengths.** A leaf preimage is 73 bytes, an internal preimage 178 and a root preimage 113.
- **Leaf work** is the work chain selection sums: $\lfloor 2^{256} / (\text{target} + 1) \rfloor$ of the target decoded from the header's `bits`. The genesis leaf carries the work of the genesis block's own bits.
- **Median time past** of a block is the median of its own time and the times of up to ten blocks before it ([P01](decisions/encoding-and-signatures.md#absolute-and-relative-locks)).
- **Separation.** The bytes `00`, `01` and `02` keep a leaf, an internal node and a root apart. `j` binds a leaf to its height, `k` an internal node to its level, and `count` the root to the number of leaves.
- **The empty tree** is committed by the genesis block only. A zero history root at any other height is invalid.

### 3.2 Frontier, append and root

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

An append is invalid when any `Internal` it forms, in the append or in `Top` of the result, is invalid. A block whose history cannot be built is an invalid block.

### 3.3 What the rules add to the header rules

Nothing. A header's time must exceed its parent's median time past, which keeps median time past from decreasing along a chain, so `L.mtp <= R.mtp` holds at every node of a chain of valid headers. No chain holds $2^{256}$ work, so no sum overflows. The two conditions are stated in the tree so that a proof is checkable on its own: a verifier that sees only a path can reject one that breaks them.

### 3.4 What the tree gives

- **Chain work.** The work of the chain through block $h$ is `top.w` of the tree block $h$ commits plus the work of block $h$'s own bits. No field of the state holds it ([P02](decisions/commitments-and-state.md#full-state-root-and-canonical-monetarystate)).
- **Ancestry.** A leaf proves that a block ID is the block at a height.
- **Order of time.** Every node proves that the blocks under its left child are not later, by median time past, than those under its right.

### 3.5 Vectors

`src/test/data/header_history_vectors.json` in the node and `tools/lotus-v2-reference/vectors/header_history_vectors.json` in the reference model are one file and must stay identical. It holds, for trees of 0, 1, 2, 3, 4, 5 and 8 leaves, every node, every internal preimage, the root preimage and the root, and a state root in both steps for a block at height 5 and for a genesis block. The node builds its trees by appending to a frontier; the generator (`src/test/data/generate_header_history_vectors.py`) and the reference model build them level by level. All three agree byte for byte.

---

## 4. Proofs (not consensus)

Nothing in this section makes a block valid or invalid. It is what a client that holds one recent header uses to check claims about that header's ancestors.

### 4.1 Opening the history root

A header's `state_root` is `H_state(00 || ChainID || height:u64 || core || history_root)` ([P02](decisions/commitments-and-state.md#full-state-root-and-canonical-monetarystate)). Given the header, the 32-byte `core` is the whole opening: a client recomputes the hash and compares (`VerifyHistoryOpening`). It needs neither the coin tree's root nor the monetary record.

### 4.2 Inclusion proof

```text
HeaderInclusionProof =
    leaf_height:u64 || total_count:u64 || block_hash:32 || w:32 || mtp:u64
 || n:u8 || n siblings of 72 bytes
```

One sibling for each level from the leaf's own level up: `n` is the depth of the tree of `total_count` leaves, $\lceil \log_2 \text{total\_count} \rceil$, and the proof is $89 + 72n$ bytes. To verify against a root:

1. Require `leaf_height < total_count` and `n` equal to the depth.
2. Start from `Leaf(leaf_height, block_hash, w, mtp)` at index `leaf_height`. At level $k$ the level holds $\lceil \text{total\_count} / 2^k \rceil$ nodes.
   - Index odd: the sibling is the left child and must not be `Empty`. Form `Internal(k, sibling, cur)`.
   - Index even and a node exists to its right: the sibling must not be `Empty`. Form `Internal(k, cur, sibling)`.
   - Index even and nothing to its right: the sibling must be exactly `Empty`. Form `Internal(k, cur, empty)`.
   - Halve the index.
3. Every `Internal` must be valid (time order, no overflow).
4. Require `H_hh(ChainID || 02 || total_count:u64 || Bytes(cur))` to equal the root.

On success the sum of the `w` of the left siblings is the **prefix work**, the work of blocks 0 to `leaf_height − 1`, and `cur.w` is the work of every block in the tree.

### 4.3 Node proof, prefix check and window work

- **Node proof.** The complete node at (`level`, `index`), which covers leaves `[index << level, (index + 1) << level)`, with one sibling for each level from `level` to the top, folded as above. The node itself must not be `Empty`.
- **Prefix check.** An inclusion proof places leaf $h$ in a later tree. Its left siblings, at the levels where $h$ has a set bit, are exactly the peaks of the tree over leaves 0 to $h-1$. Fold them with `Top` and `count = h` and compare with the history root block $h$ itself commits. This shows that the tree block $h$ committed is the left part of the later tree.
- **Window work.** For a level $i$ with $(h \gg i) \ge 1$, the window is leaves $[b, h)$ with $b = ((h \gg i) - 1) \ll i$. Its exact work is the `w` of the node at (level $i$, index $(h \gg i) - 1$), given by a node proof, plus the `w` of the left siblings of $h$'s path below level $i$.

### 4.4 What a sampling verifier must check

A verifier samples blocks of a claimed chain and checks each. For a sampled block $h$ it is given: a tip header it already trusts to be the claimed chain's tip; the tip's history root, opened as in 4.1; the header of $h$, its inclusion proof and the 32-byte opening of its own state root; and the header and inclusion proof of its parent. It checks:

1. **Header and leaf.** The header hashes to the proof's `block_hash`, and its height field is the proof's `leaf_height`.
2. **Inclusion.** The proof verifies against the tip's history root (4.2). This also gives the work of the chain before $h$ and enforces time order against every left sibling.
3. **Leaf work.** The leaf's `w` is the work of the header's bits, decoded canonically: sign bit clear, not zero, not above the network's limit, no other encoding of the same target.
4. **Proof of work.** The header's hash meets the target of its bits.
5. **Time.** The header's time is at most the verifier's clock plus 7,200 seconds.
6. **Parent.** The parent header is leaf $h-1$ (checks 1 to 3), the header names it as its previous block, and the header's bits are what the difficulty rule gives from the parent.
7. **Prefix.** The tree block $h$ itself committed (its root opened from $h$'s own state root, count $h$) is the left part of the tip's tree (4.3). Without this a fabricated block could commit a different past than the one it sits in.
8. **Ramp.** For each level $i \ge 4$ with $(h \gg i) \ge 1$, the exact work of blocks $[b_i, h)$ from 4.3 is at least 99% of $LB(D, K)$, where $K = h - b_i$, $D$ is the work of $h$'s bits, and

   $$LB(D, K) = 6 \cdot D \cdot \sum_{q=1}^{\lfloor K/11 \rfloor} \rho^{-11q - 10}, \qquad \rho = 2^{1/1440},$$

   the least work $K$ blocks can hold if the difficulty rule was obeyed up to a block of difficulty $D$.
9. **Order of time.** The leaf's `mtp` is not below the `mtp` of any left sibling on its path (enforced by 2), and the header's time is above the parent leaf's `mtp`.
10. **Sample count.** The number of samples is computed from the work the proof itself shows, the sums at the sampled positions, not from a figure the prover states.

How many blocks a verifier samples, how it chooses them, the 99% margin and the levels it tests are the verifier's parameters. They can change without a fork. The node has the checks above as library functions (`VerifyHeaderInclusionProof`, `VerifyHistoryPrefix`, `VerifyHistoryWindow`, `VerifyHeaderNodeProof`); the sampling verifier itself is not written.

---

## 5. What a node keeps

- **To validate:** the frontier of each block it may build on, at most 64 nodes of 72 bytes. A block's state file holds the frontier and the block's own bits; its child supplies the median time past. A node that starts from a snapshot or by fast sync rebuilds the frontier from its block index and compares the root with the header.
- **To serve proofs:** for every block of the chain, its block hash, its bits and its median time past. All three are in the block index, which a pruning node and a node that keeps block bodies in object storage both retain: block bodies are not needed. From them a node can rebuild every tree node. It may instead keep the nodes: every level stored whole is 72 bytes a node, about 144 bytes for each block of the chain, plus the block hashes. The node's in-memory tree (`HeaderHistoryTree`) does this and is not written to disk.
- **Missing frontier.** To check block $h$ a node needs the frontier of the tree that block commits, blocks 0 to $h-1$. If the node does not have it, that is a local error, not an invalid block; it never computes a root from a substitute.

---

## 6. Not implemented

- **No RPC and no P2P message serves or checks a proof.** The proof encoding of 4.2 is defined and implemented as a library; nothing carries it yet.
- **The sampling verifier** of 4.4 is specified as a list of checks, not written.
- **The anchor** is settled: block $h$'s header commits the tree of `count = h`, opened as in 4.1. The tip proves its ancestors and not itself.

---

## References

1. **[Merkle 1987]** Ralph C. Merkle, *"A Digital Signature Based on a Conventional Encryption Function"*, in *Advances in Cryptology — CRYPTO '87*, Lecture Notes in Computer Science, vol. 293, pp. 369–378, Springer, 1988.
2. **[Crosby & Wallach 2009]** Scott A. Crosby and Dan S. Wallach, *"Efficient Data Structures for Tamper-Evident Logging"*, in *Proceedings of the 18th USENIX Security Symposium*, pp. 317–334, August 2009.
3. **[Todd 2012/2016]** Peter Todd, *"Merkle Mountain Ranges"*, OpenTimestamps / Bitcoin Core developer notes, 2012–2016.
4. **[Bünz, Kiffer, Luu, & Zamani 2020]** Benedikt Bünz, Lucianna Kiffer, Loi Luu, and Mahdi Zamani, *"FlyClient: Super-Light Clients for Cryptocurrencies"*, in *2020 IEEE Symposium on Security and Privacy (SP)*, pp. 928–946, May 2020.
5. **[O'Connor, Aumasson, Neves, & Wilcox-O'Hearn 2020]** Jack O'Connor, Jean-Philippe Aumasson, Samuel Neves, and Zooko Wilcox-O'Hearn, *"BLAKE3: One Function, Fast Everywhere"*, January 2020 (`https://github.com/BLAKE3-team/BLAKE3-specs`).
6. **[Nakamoto 2008]** Satoshi Nakamoto, *"Bitcoin: A Peer-to-Peer Electronic Cash System"*, October 2008 (`https://bitcoin.org/bitcoin.pdf`).
