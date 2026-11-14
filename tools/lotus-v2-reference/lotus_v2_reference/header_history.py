"""Header history frontier and root (header-history-tree.md section 3).

Block ``H >= 1`` commits ``history_root`` over the block IDs of heights
``0 .. H - 1`` inside its ``StateRoot`` (P02, C26). Genesis commits the null
root, which ``StateRoot`` omits. The frontier is the carry-chain of complete
subtree peaks; this module keeps only the peaks, not the full tree, so it
cannot build inclusion proofs. It does check them.
"""

from __future__ import annotations

from dataclasses import dataclass

from .block import tagged

NULL_HASH = bytes(32)
_TAG = "Lotus/v2/header/history"
_U64 = (1 << 64) - 1


def _hash32(value: bytes, name: str) -> bytes:
    if not isinstance(value, bytes) or len(value) != 32:
        raise ValueError(f"{name} must be 32 bytes")
    return value


def _u64(value: int, name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= _U64:
        raise ValueError(f"{name} out of range")
    return value


def leaf_hash(chain_id: bytes, height: int, block_hash: bytes) -> bytes:
    return tagged(_TAG, _hash32(chain_id, "chain id") + b"\x00"
                  + _u64(height, "height").to_bytes(8, "little")
                  + _hash32(block_hash, "block hash"))


def internal_hash(chain_id: bytes, level: int, left: bytes, right: bytes) -> bytes:
    if isinstance(level, bool) or not isinstance(level, int) or not 0 <= level < 64:
        raise ValueError("history level")
    return tagged(_TAG, _hash32(chain_id, "chain id") + b"\x01" + bytes([level])
                  + _hash32(left, "left") + _hash32(right, "right"))


def count_binding(chain_id: bytes, count: int, tree_root: bytes) -> bytes:
    return tagged(_TAG, _hash32(chain_id, "chain id") + b"\x02"
                  + _u64(count, "count").to_bytes(8, "little")
                  + _hash32(tree_root, "tree root"))


@dataclass(frozen=True)
class HeaderHistoryFrontier:
    """``count`` committed block IDs; ``peaks[k]`` is set iff bit ``k`` of count is."""

    chain_id: bytes
    count: int = 0
    peaks: tuple[bytes, ...] = (NULL_HASH,) * 64

    def __post_init__(self) -> None:
        _hash32(self.chain_id, "chain id")
        _u64(self.count, "count")
        if not isinstance(self.peaks, tuple) or len(self.peaks) != 64:
            raise ValueError("history peaks")
        for k, peak in enumerate(self.peaks):
            _hash32(peak, "peak")
            if ((self.count >> k) & 1) != (peak != NULL_HASH):
                raise ValueError("history peak does not match count")

    def append(self, block_hash: bytes) -> "HeaderHistoryFrontier":
        """Append the block at height ``count``; returns a new frontier."""
        if self.count == _U64:
            raise ValueError("history count overflow")
        peaks = list(self.peaks)
        carry = leaf_hash(self.chain_id, self.count, block_hash)
        for k in range(64):
            if not (self.count >> k) & 1:
                peaks[k] = carry
                break
            carry = internal_hash(self.chain_id, k, peaks[k], carry)
            peaks[k] = NULL_HASH
        return HeaderHistoryFrontier(self.chain_id, self.count + 1, tuple(peaks))

    def root(self) -> bytes:
        """``HeaderHistoryRoot``; ``NULL_HASH`` at count 0 (genesis)."""
        count = self.count
        if count == 0:
            return NULL_HASH
        low = (count & -count).bit_length() - 1
        high = count.bit_length() - 1
        if low == high:
            tree = self.peaks[high]
        else:
            acc = internal_hash(self.chain_id, low, self.peaks[low], NULL_HASH)
            for k in range(low + 1, high + 1):
                if (count >> k) & 1:
                    acc = internal_hash(self.chain_id, k, self.peaks[k], acc)
                else:
                    acc = internal_hash(self.chain_id, k, acc, NULL_HASH)
            tree = acc
        return count_binding(self.chain_id, count, tree)


def frontier_from_ids(chain_id: bytes, block_ids) -> HeaderHistoryFrontier:
    frontier = HeaderHistoryFrontier(chain_id)
    for block_hash in block_ids:
        frontier = frontier.append(block_hash)
    return frontier


def verify_inclusion(chain_id: bytes, leaf_height: int, total_count: int,
                     block_hash: bytes, siblings: tuple[bytes, ...],
                     expected_root: bytes) -> bool:
    """Section 3.3 verification; returns False for any rejection."""
    try:
        _u64(leaf_height, "leaf height")
        _u64(total_count, "total count")
        if total_count == 0 or leaf_height >= total_count:
            return False
        if total_count & (total_count - 1) == 0:
            depth = (total_count & -total_count).bit_length() - 1
        else:
            depth = total_count.bit_length()
        if len(siblings) != depth:
            return False
        cur = leaf_hash(chain_id, leaf_height, block_hash)
        for k, sibling in enumerate(siblings):
            _hash32(sibling, "sibling")
            idx = leaf_height >> k
            if idx & 1 == 0:
                if ((idx + 1) << k) >= total_count and sibling != NULL_HASH:
                    return False
                cur = internal_hash(chain_id, k, cur, sibling)
            else:
                cur = internal_hash(chain_id, k, sibling, cur)
        return count_binding(chain_id, total_count, cur) == expected_root
    except ValueError:
        return False
