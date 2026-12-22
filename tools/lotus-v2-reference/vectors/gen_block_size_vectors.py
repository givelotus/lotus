"""Shared test vectors for the block size rule (consensus).

    limit = max(floor, multiplier * lower median of `window` values: the
                sizes declared by the previous `window` blocks, with 0 for
                each slot before the genesis block)

The rule is the `block_size` module of the reference model. Each chain below gives the size
every block declares and the limit and median that apply to every height,
the height after the last block included. The node's unit tests read the
same file and must compute the same numbers.

Writes block_size_vectors.json next to this file. Run from the reference
model's directory (the parent of this one):

    PYTHONPATH=. python3 vectors/gen_block_size_vectors.py

tests/test_block_size.py regenerates the vectors and requires the committed
file to be unchanged.

Numbers are written as decimal strings: they are 64-bit and some do not fit
a JSON number. Sizes and limits are run-length encoded, since most chains
here repeat one value for thousands of blocks: `sizes` is a list of
[count, size] and `limits` a list of [count, limit, median], both in height
order. `limits` has one more entry than `sizes` has blocks.
"""

import json
from bisect import bisect_left, insort
from pathlib import Path

from lotus_v2_reference.block_size import (
    MAINNET, U64_MAX, BlockSizeParams, limit_from_median, lower_median,
    next_block_size_limit, window_median)

OUTPUT_FILE = Path(__file__).resolve().parent / "block_size_vectors.json"

SMALL = 1_000


def run_chain(params, blocks, size_of):
    """Sizes of `blocks` blocks and the (limit, median) of blocks + 1 heights.

    size_of(height, limit) is the size the block at that height declares,
    given the limit that applies to it. The window is kept sorted so long
    chains are cheap; every 97th height is checked against the plain rule.
    """
    sizes, limits, ordered = [], [], []
    for height in range(blocks + 1):
        # `ordered` holds the blocks in the window; the slots before the
        # genesis block hold 0 and sort first.
        index = (params.window - 1) // 2 - (params.window - len(ordered))
        median = ordered[index] if index >= 0 else 0
        limit = limit_from_median(median, params)
        if height % 97 == 0 or height == blocks:
            assert median == window_median(sizes, params)
            assert limit == next_block_size_limit(sizes, params)
        limits.append((limit, median))
        if height == blocks:
            break
        size = size_of(height, limit)
        assert 0 <= size <= limit, "a chain in these vectors is valid"
        sizes.append(size)
        insort(ordered, size)
        if len(ordered) > params.window:
            del ordered[bisect_left(ordered, sizes[height - params.window])]
    return sizes, limits


def runs(values):
    out = []
    for value in values:
        if out and out[-1][1:] == list(value):
            out[-1][0] += 1
        else:
            out.append([1, *value])
    return [[count, *map(str, rest)] for count, *rest in out]


def chain(name, note, params, blocks, size_of):
    sizes, limits = run_chain(params, blocks, size_of)
    return {
        "name": name,
        "note": note,
        "floor": str(params.floor),
        "multiplier": str(params.multiplier),
        "window": params.window,
        "blocks": blocks,
        "sizes": runs((size,) for size in sizes),
        "limits": runs(limits),
    }


def listed(values):
    return lambda height, limit: values[height]


def build():
    odd = BlockSizeParams(floor=1_000, multiplier=4, window=5)
    even = BlockSizeParams(floor=1_000, multiplier=4, window=6)
    one = BlockSizeParams(floor=1_000, multiplier=4, window=1)
    huge = BlockSizeParams(floor=1, multiplier=4, window=3)

    def full(height, limit):
        return limit

    start = [(limit, median)
             for limit, median in run_chain(MAINNET, 2_600, full)[1]]
    # A sole miner filling every block from the genesis block on: the limit
    # is the floor through height 2,520 and first rises at 2,521.
    assert all(limit == MAINNET.floor for limit, _ in start[:2_521])
    assert start[2_521] == (4 * MAINNET.floor, MAINNET.floor)

    # A chain whose window is already full of small blocks, as a chain is
    # once it is 5,040 blocks old: the limit starts at the floor.
    settled = MAINNET.window

    def share(percent):
        return lambda height, limit: (
            limit if height >= settled and height % 100 < percent else SMALL)

    def full_between(first, last):
        return lambda height, limit: (
            limit if first <= height < last else SMALL)

    chains = [
        chain("odd-window", "Window of 5: the median is the middle size.",
              odd, 16, listed([300, 900, 100, 1000, 800, 700, 1000, 1000,
                               2000, 4000, 4000, 4000, 0, 0, 0, 0])),
        chain("even-window",
              "Window of 6: the median is the smaller of the two middle sizes.",
              even, 16, listed([300, 900, 100, 1000, 800, 700, 1000, 1000,
                                2000, 4000, 4000, 4000, 0, 0, 0, 0])),
        chain("window-of-one", "Window of 1: the limit is 4 times the parent.",
              one, 8, listed([500, 1000, 4000, 16000, 100, 1000, 0, 1000])),
        chain("saturation",
              "4 times the median does not fit 64 bits: the limit is 2^64 - 1.",
              huge, 90,
              lambda height, limit: limit),
        chain("mainnet-start",
              "Launch parameters from the genesis block, every block "
              "declaring its limit. Slots before the genesis block count "
              "as 0, so the limit is the floor through height 2,520 and "
              "first rises at height 2,521.",
              MAINNET, 2_600, full),
        chain("mainnet-every-block-full",
              "Launch parameters: 5,040 blocks of 1,000 bytes, then every "
              "block declares its limit. The limit is multiplied by 4 every "
              "2,521 blocks.",
              MAINNET, settled + 11_000, full_between(settled, 10**9)),
        chain("mainnet-51-of-100-full",
              "Launch parameters: 5,040 blocks of 1,000 bytes, then in "
              "every 100 blocks 51 declare the limit and 49 declare 1,000 "
              "bytes.",
              MAINNET, settled + 21_000, share(51)),
        chain("mainnet-49-of-100-full",
              "Launch parameters: 5,040 blocks of 1,000 bytes, then in "
              "every 100 blocks 49 declare the limit and 51 declare 1,000 "
              "bytes. The limit never leaves the floor.",
              MAINNET, settled + 12_000, share(49)),
        chain("mainnet-rise-then-fall",
              "Launch parameters: 5,040 blocks of 1,000 bytes, 8,000 full "
              "blocks, then 1,000-byte blocks again.",
              MAINNET, settled + 14_000,
              full_between(settled, settled + 8_000)),
    ]
    assert any(limit == str(U64_MAX)
               for c in chains if c["name"] == "saturation"
               for _, limit, _ in c["limits"])

    medians = [
        ([], 0), ([7], 7), ([7, 3], 3), ([3, 7], 3), ([5, 1, 9], 5),
        ([4, 4, 4, 4], 4), ([1, 2, 3, 4], 2), ([9, 8, 7, 6, 5], 7),
        ([0, 0, U64_MAX], 0), ([U64_MAX, U64_MAX], U64_MAX),
    ]
    for sizes, expected in medians:
        assert lower_median(sizes) == expected

    products = [
        (0, MAINNET), (1, MAINNET), (7_999_999, MAINNET), (8_000_000, MAINNET),
        (8_000_001, MAINNET), (850_000_000, MAINNET),
        (U64_MAX // 4, MAINNET), (U64_MAX // 4 + 1, MAINNET),
        (U64_MAX, MAINNET), (U64_MAX, BlockSizeParams(1, 1, 1)),
        (5, BlockSizeParams(0, 0, 1)),
    ]
    return {
        "generator": "vectors/gen_block_size_vectors.py",
        "rule": "limit = max(floor, min(2^64 - 1, multiplier * median)); "
                "median = sorted(window)[(window - 1) // 2], where the "
                "window is the sizes of the previous `window` blocks with "
                "0 for each slot before the genesis block",
        "consensus": True,
        "median_vectors": [
            {"sizes": [str(s) for s in sizes], "median": str(expected)}
            for sizes, expected in medians
        ],
        "limit_vectors": [
            {"median": str(median), "floor": str(p.floor),
             "multiplier": str(p.multiplier),
             "limit": str(limit_from_median(median, p))}
            for median, p in products
        ],
        "chains": chains,
    }


def render(data) -> str:
    return json.dumps(data, indent=1) + "\n"


def main() -> int:
    OUTPUT_FILE.write_text(render(build()), encoding="utf-8")
    print(f"wrote {OUTPUT_FILE}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
