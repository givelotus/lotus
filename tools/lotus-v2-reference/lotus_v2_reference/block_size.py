"""The block size rule (consensus).

The largest size a block may declare in its header is

    max(FLOOR, MULTIPLIER * median)

where `median` is the lower median of WINDOW values: the sizes declared by
the headers of the previous WINDOW blocks on the block's own chain. The
window always has WINDOW slots. A block at a height below WINDOW has fewer
earlier blocks than slots, and each slot before the genesis block counts as
size 0. So the limit of the genesis block is the floor, and the limit
cannot leave the floor before more than half of the slots hold a block: at
the launch parameters, not before height 2,521, however large the first
blocks are.

The lower median of n values sorted ascending is the one at index
(n - 1) // 2, counting from zero: the middle one when n is odd, the smaller
of the two middle ones when n is even. No average is taken. The product
saturates at 2^64 - 1, the largest size a header can declare.

The rule reads headers only, and only those before the block, so the limit
of a block is the same on every node and on every chain that contains the
block. A block must have exactly the size its header declares, so a header
over the limit is refused before any of the block is fetched.
"""

from dataclasses import dataclass
from typing import Sequence

U64_MAX = 2**64 - 1


@dataclass(frozen=True)
class BlockSizeParams:
    floor: int = 32_000_000
    multiplier: int = 4
    window: int = 5_040


MAINNET = BlockSizeParams()


def lower_median(sizes: Sequence[int]) -> int:
    """The lower median of the sizes, 0 if there are none."""
    if not sizes:
        return 0
    return sorted(sizes)[(len(sizes) - 1) // 2]


def limit_from_median(median: int, params: BlockSizeParams = MAINNET) -> int:
    """max(floor, multiplier * median), saturating at 2^64 - 1."""
    return max(params.floor, min(U64_MAX, median * params.multiplier))


def window_of(declared_sizes: Sequence[int],
              params: BlockSizeParams = MAINNET) -> Sequence[int]:
    """The `window` values the next block's limit is computed from.

    `declared_sizes` are the sizes declared by the chain's blocks in height
    order, the genesis block first; the next block has height
    len(declared_sizes). Slots before the genesis block hold 0.
    """
    held = list(declared_sizes[max(0, len(declared_sizes) - params.window):])
    return [0] * (params.window - len(held)) + held


def window_median(declared_sizes: Sequence[int],
                  params: BlockSizeParams = MAINNET) -> int:
    """The median the next block's limit is computed from."""
    return lower_median(window_of(declared_sizes, params))


def next_block_size_limit(declared_sizes: Sequence[int],
                          params: BlockSizeParams = MAINNET) -> int:
    """The largest size the block after `declared_sizes` may declare."""
    return limit_from_median(window_median(declared_sizes, params), params)


def header_size_allowed(declared_size: int, declared_sizes: Sequence[int],
                        params: BlockSizeParams = MAINNET) -> bool:
    """Whether a header declaring `declared_size` passes the size rule."""
    return declared_size <= next_block_size_limit(declared_sizes, params)
