"""The header history tree (P02, docs/lotus/header-history-tree.md).

A Merkle tree over the blocks of a chain whose every node also carries the
work and the last median time past of the blocks under it. Block h commits
the root of the tree over blocks 0 to h - 1.

    node      = (hash: 32 bytes, w: u256, mtp: u64), written in a preimage as
                hash || w as 32 bytes || mtp as 8 bytes: 72 bytes
    leaf j    : hash = H(chain_id || 00 || j:u64 || block_id_j)
                w    = floor(2^256 / (target_j + 1)); mtp = block j's
    internal  : children L and R of height k
                hash = H(chain_id || 01 || k:u8 || L || R)
                w = L.w + R.w, below 2^256; mtp = R.mtp; L.mtp <= R.mtp
    internal, right child empty
                hash = H(chain_id || 01 || k:u8 || L || 72 zero bytes)
                w = L.w; mtp = L.mtp
    root      : H(chain_id || 02 || count:u64 || top) for count >= 1,
                32 zero bytes for count 0

Integers are little-endian. The tree over `count` leaves has depth
ceil(log2(count)) and every level is padded on the right with empty nodes.

Consensus is the format, the append and the root. The proofs and their checks
are what a light client uses and are not consensus. The shared vectors,
vectors/header_history_vectors.json, are the node's file
src/test/data/header_history_vectors.json; the two copies must stay identical.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import blake3

HISTORY_TAG = "Lotus/v2/header/history"
NODE_BYTES = 72
U64 = (1 << 64) - 1
WORK_LIMIT = 1 << 256
NULL_ROOT = bytes(32)


class HistoryError(ValueError):
    """A tree that the rules forbid, or a proof that does not verify."""


def _h(payload: bytes) -> bytes:
    return blake3.blake3(HISTORY_TAG.encode() + b"\x00" + payload).digest()


def _u64(value: int, name: str) -> bytes:
    if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= U64:
        raise HistoryError(f"{name} is not a u64")
    return value.to_bytes(8, "little")


def _hash32(value: bytes, name: str) -> bytes:
    if not isinstance(value, (bytes, bytearray)) or len(value) != 32:
        raise HistoryError(f"{name} is not 32 bytes")
    return bytes(value)


def work_of_target(target: int) -> int:
    """floor(2^256 / (target + 1))."""
    if isinstance(target, bool) or not isinstance(target, int) or not 0 < target < WORK_LIMIT:
        raise HistoryError("target out of range")
    return WORK_LIMIT // (target + 1)


def work_of_bits(bits: int) -> int:
    """The work of a compact target. The compact form must be canonical in
    sign and non-zero; the network's limit is the caller's check."""
    if isinstance(bits, bool) or not isinstance(bits, int) or not 0 <= bits <= 0xFFFFFFFF:
        raise HistoryError("bits is not a u32")
    if bits & 0x00800000:
        raise HistoryError("compact sign bit")
    exponent, mantissa = bits >> 24, bits & 0x007FFFFF
    if exponent <= 3:
        target = mantissa >> (8 * (3 - exponent))
    else:
        target = mantissa << (8 * (exponent - 3))
    return work_of_target(target)


@dataclass(frozen=True)
class Node:
    hash: bytes
    w: int
    mtp: int

    def __post_init__(self) -> None:
        _hash32(self.hash, "node hash")
        if isinstance(self.w, bool) or not isinstance(self.w, int) or not 0 <= self.w < WORK_LIMIT:
            raise HistoryError("node work is not a u256")
        _u64(self.mtp, "node mtp")

    def encode(self) -> bytes:
        return self.hash + self.w.to_bytes(32, "little") + self.mtp.to_bytes(8, "little")

    @property
    def is_empty(self) -> bool:
        return self == EMPTY

    @staticmethod
    def decode(raw: bytes) -> "Node":
        if len(raw) != NODE_BYTES:
            raise HistoryError("node is not 72 bytes")
        return Node(raw[:32], int.from_bytes(raw[32:64], "little"),
                    int.from_bytes(raw[64:], "little"))


EMPTY = Node(bytes(32), 0, 0)


def leaf_hash(chain_id: bytes, height: int, block_id: bytes) -> bytes:
    return _h(_hash32(chain_id, "chain_id") + b"\x00" + _u64(height, "height")
              + _hash32(block_id, "block_id"))


def leaf_node(chain_id: bytes, height: int, block_id: bytes, w: int, mtp: int) -> Node:
    return Node(leaf_hash(chain_id, height, block_id), w, mtp)


def internal_preimage(chain_id: bytes, level: int, left: Node, right: Node | None) -> bytes:
    if isinstance(level, bool) or not isinstance(level, int) or not 0 <= level < 64:
        raise HistoryError("level")
    return (_hash32(chain_id, "chain_id") + b"\x01" + bytes([level]) + left.encode()
            + (EMPTY if right is None else right).encode())


def internal_node(chain_id: bytes, level: int, left: Node, right: Node | None) -> Node:
    """The parent of two nodes of height `level`. `right` is None where the
    tree is padded. Raises when the times decrease or the work reaches 2^256."""
    if left.is_empty or (right is not None and right.is_empty):
        raise HistoryError("a child that exists is not the empty node")
    digest = _h(internal_preimage(chain_id, level, left, right))
    if right is None:
        return Node(digest, left.w, left.mtp)
    if left.mtp > right.mtp:
        raise HistoryError("times out of order")
    if left.w + right.w >= WORK_LIMIT:
        raise HistoryError("work overflow")
    return Node(digest, left.w + right.w, right.mtp)


def root_preimage(chain_id: bytes, count: int, top: Node) -> bytes:
    return _hash32(chain_id, "chain_id") + b"\x02" + _u64(count, "count") + top.encode()


def depth(count: int) -> int:
    """ceil(log2(count)); 0 for count 0 and 1."""
    return (count - 1).bit_length() if count > 1 else 0


# ---- The frontier: what a validating node keeps ---------------------------

@dataclass(frozen=True)
class Frontier:
    """peaks[k], for each set bit k of count, is the complete subtree of
    height k."""
    count: int = 0
    peaks: tuple[tuple[int, Node], ...] = ()

    def peak(self, level: int) -> Node:
        return dict(self.peaks)[level]

    def append(self, chain_id: bytes, block_id: bytes, w: int, mtp: int) -> "Frontier":
        """The frontier after the block at height `count`. Raises when the
        append is invalid: such a block is invalid."""
        if self.count >= U64:
            raise HistoryError("count overflow")
        peaks = dict(self.peaks)
        carry = leaf_node(chain_id, self.count, block_id, w, mtp)
        if carry.is_empty:
            raise HistoryError("empty leaf")
        level = 0
        while (self.count >> level) & 1:
            carry = internal_node(chain_id, level, peaks.pop(level), carry)
            level += 1
        peaks[level] = carry
        # Joining the peaks must also be allowed, or no root exists.
        result = Frontier(self.count + 1, tuple(sorted(peaks.items())))
        result.top(chain_id)
        return result

    def top(self, chain_id: bytes) -> Node | None:
        if self.count == 0:
            return None
        peaks = dict(self.peaks)
        low = (self.count & -self.count).bit_length() - 1
        high = self.count.bit_length() - 1
        acc = peaks[low]
        if low == high:
            return acc
        acc = internal_node(chain_id, low, acc, None)
        for level in range(low + 1, high + 1):
            if (self.count >> level) & 1:
                acc = internal_node(chain_id, level, peaks[level], acc)
            else:
                acc = internal_node(chain_id, level, acc, None)
        return acc

    def root(self, chain_id: bytes) -> bytes:
        top = self.top(chain_id)
        if top is None:
            return NULL_ROOT
        return _h(root_preimage(chain_id, self.count, top))

    def total_work(self) -> int:
        return sum(node.w for _, node in self.peaks)

    def encode(self) -> bytes:
        """count:u64, then the peak of each set bit from the lowest."""
        return _u64(self.count, "count") + b"".join(node.encode() for _, node in self.peaks)

    @staticmethod
    def decode(raw: bytes) -> "Frontier":
        if len(raw) < 8:
            raise HistoryError("frontier is truncated")
        count = int.from_bytes(raw[:8], "little")
        levels = [k for k in range(64) if (count >> k) & 1]
        if len(raw) != 8 + NODE_BYTES * len(levels):
            raise HistoryError("frontier length")
        peaks = tuple((k, Node.decode(raw[8 + NODE_BYTES * i: 8 + NODE_BYTES * (i + 1)]))
                      for i, k in enumerate(levels))
        return Frontier(count, peaks)


def chain_work(top_work: int, own_bits: int) -> int:
    """The work of the chain through a block: top.w of the tree it commits
    plus the work of its own bits."""
    return top_work + work_of_bits(own_bits)


# ---- The whole tree, for building proofs (not consensus) -------------------

def build_levels(chain_id: bytes, leaves: list[Node]) -> list[list[Node]]:
    """Every level of the tree over `leaves`: levels[0] is the leaves and the
    last level holds the top alone. Empty for no leaves."""
    if not leaves:
        return []
    levels = [list(leaves)]
    while len(levels[-1]) > 1:
        below, level = levels[-1], len(levels) - 1
        levels.append([
            internal_node(chain_id, level, below[i], below[i + 1] if i + 1 < len(below) else None)
            for i in range(0, len(below), 2)
        ])
    return levels


def tree_root(chain_id: bytes, leaves: list[Node]) -> bytes:
    levels = build_levels(chain_id, leaves)
    if not levels:
        return NULL_ROOT
    return _h(root_preimage(chain_id, len(leaves), levels[-1][0]))


@dataclass(frozen=True)
class InclusionProof:
    """Leaf `leaf_height` is in the tree of `total_count` leaves. One sibling
    for each level from the leaf's own up: depth(total_count) of them."""
    leaf_height: int
    total_count: int
    block_hash: bytes
    w: int
    mtp: int
    siblings: tuple[Node, ...] = field(default=())

    def encode(self) -> bytes:
        """leaf_height:u64 || total_count:u64 || block_hash || w:32 || mtp:u64
        || n:u8 || n siblings of 72 bytes."""
        if len(self.siblings) > 64:
            raise HistoryError("sibling count")
        return (_u64(self.leaf_height, "leaf_height") + _u64(self.total_count, "total_count")
                + _hash32(self.block_hash, "block_hash") + self.w.to_bytes(32, "little")
                + _u64(self.mtp, "mtp") + bytes([len(self.siblings)])
                + b"".join(node.encode() for node in self.siblings))

    @staticmethod
    def decode(raw: bytes) -> "InclusionProof":
        if len(raw) < 89:
            raise HistoryError("proof is truncated")
        n = raw[88]
        if n > 64 or len(raw) != 89 + NODE_BYTES * n:
            raise HistoryError("proof length")
        return InclusionProof(
            int.from_bytes(raw[:8], "little"), int.from_bytes(raw[8:16], "little"),
            raw[16:48], int.from_bytes(raw[48:80], "little"),
            int.from_bytes(raw[80:88], "little"),
            tuple(Node.decode(raw[89 + NODE_BYTES * i: 89 + NODE_BYTES * (i + 1)])
                  for i in range(n)))


@dataclass(frozen=True)
class NodeProof:
    """The complete node at (`level`, `index`) is in the tree of
    `total_count` leaves; it covers leaves [index << level, (index + 1) <<
    level). One sibling for each level from `level` up to the top."""
    level: int
    index: int
    total_count: int
    node: Node
    siblings: tuple[Node, ...] = field(default=())


def _sibling(levels: list[list[Node]], level: int, index: int) -> Node:
    row = levels[level]
    other = index ^ 1
    return row[other] if other < len(row) else EMPTY


def build_inclusion_proof(chain_id: bytes, leaves: list[Node], block_hashes: list[bytes],
                          height: int) -> InclusionProof:
    levels = build_levels(chain_id, leaves)
    if not 0 <= height < len(leaves):
        raise HistoryError("no such leaf")
    siblings, index = [], height
    for level in range(len(levels) - 1):
        siblings.append(_sibling(levels, level, index))
        index >>= 1
    leaf = leaves[height]
    return InclusionProof(height, len(leaves), block_hashes[height], leaf.w, leaf.mtp,
                          tuple(siblings))


def build_node_proof(chain_id: bytes, leaves: list[Node], level: int, index: int) -> NodeProof:
    levels = build_levels(chain_id, leaves)
    if level >= len(levels) or (index + 1) << level > len(leaves):
        raise HistoryError("node is not complete in this tree")
    node, siblings, at = levels[level][index], [], index
    for k in range(level, len(levels) - 1):
        siblings.append(_sibling(levels, k, at))
        at >>= 1
    return NodeProof(level, index, len(leaves), node, tuple(siblings))


def _climb(chain_id: bytes, node: Node, level: int, index: int, total_count: int,
           siblings: tuple[Node, ...], root: bytes) -> tuple[int, int]:
    """Fold a node up to the root. Returns (work to the left of the node,
    total work). A sibling where the tree is padded must be exactly the empty
    node; any other must not be."""
    top_depth = depth(total_count)
    if len(siblings) != top_depth - level or level > top_depth:
        raise HistoryError("sibling count")
    left_work = 0
    for k, sibling in zip(range(level, top_depth), siblings):
        width = (total_count + (1 << k) - 1) >> k
        if index & 1:
            if sibling.is_empty:
                raise HistoryError("left sibling is empty")
            node = internal_node(chain_id, k, sibling, node)
            left_work += sibling.w
        elif index + 1 < width:
            if sibling.is_empty:
                raise HistoryError("right sibling is empty")
            node = internal_node(chain_id, k, node, sibling)
        else:
            if not sibling.is_empty:
                raise HistoryError("padding is not empty")
            node = internal_node(chain_id, k, node, None)
        index >>= 1
    if _h(root_preimage(chain_id, total_count, node)) != root:
        raise HistoryError("root mismatch")
    return left_work, node.w


def verify_inclusion_proof(chain_id: bytes, proof: InclusionProof, root: bytes) -> tuple[int, int]:
    """Returns (prefix work, total work): the work of leaves 0 to
    leaf_height - 1, and of every leaf. Raises HistoryError otherwise."""
    if not 0 <= proof.leaf_height < proof.total_count:
        raise HistoryError("leaf is outside the tree")
    leaf = leaf_node(chain_id, proof.leaf_height, proof.block_hash, proof.w, proof.mtp)
    if leaf.is_empty:
        raise HistoryError("empty leaf")
    return _climb(chain_id, leaf, 0, proof.leaf_height, proof.total_count, proof.siblings, root)


def verify_node_proof(chain_id: bytes, proof: NodeProof, root: bytes) -> None:
    if proof.node.is_empty or not 0 <= proof.level < 64:
        raise HistoryError("node")
    if ((proof.index + 1) << proof.level) > proof.total_count:
        raise HistoryError("node is not complete in this tree")
    _climb(chain_id, proof.node, proof.level, proof.index, proof.total_count,
           proof.siblings, root)


def verify_prefix(chain_id: bytes, proof: InclusionProof, committed_root: bytes) -> None:
    """The prefix check. `proof` places leaf h in a later tree; its left
    siblings are the frontier of the tree over leaves 0 to h - 1. Passes when
    that tree's root is `committed_root`, the history root block h itself
    commits. The caller verifies `proof` against the later root."""
    h = proof.leaf_height
    if h.bit_length() > len(proof.siblings):
        raise HistoryError("sibling count")
    peaks = tuple((k, proof.siblings[k]) for k in range(h.bit_length()) if (h >> k) & 1)
    if any(node.is_empty for _, node in peaks):
        raise HistoryError("left sibling is empty")
    if Frontier(h, peaks).root(chain_id) != committed_root:
        raise HistoryError("prefix mismatch")


def verify_window(chain_id: bytes, leaf: InclusionProof, left_neighbour: NodeProof,
                  level: int, root: bytes) -> tuple[int, int]:
    """The exact work of a window of blocks before h = leaf.leaf_height. For
    `level` i the window is leaves [b, h), b = ((h >> i) - 1) << i: the 2^i
    leaves under the left neighbour of h's ancestor at level i, then the
    leaves from that ancestor's left edge up to h. Returns (b, work)."""
    h = leaf.leaf_height
    if not 0 <= level < 64 or (h >> level) == 0:
        raise HistoryError("no left neighbour at this level")
    if (left_neighbour.level != level or left_neighbour.index != (h >> level) - 1
            or left_neighbour.total_count != leaf.total_count):
        raise HistoryError("wrong neighbour")
    verify_inclusion_proof(chain_id, leaf, root)
    verify_node_proof(chain_id, left_neighbour, root)
    work = left_neighbour.node.w
    for k in range(level):
        if (h >> k) & 1:
            work += leaf.siblings[k].w
    return ((h >> level) - 1) << level, work
