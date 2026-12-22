"""The block size rule and its shared vectors.

vectors/gen_block_size_vectors.py writes vectors/block_size_vectors.json
from the reference model's `block_size` module. This test regenerates the file and
requires the committed copy to match byte for byte, and checks the rule's
edges directly. The node's unit tests read a copy of the same file.

    PYTHONPATH=. python3 -m unittest tests/test_block_size.py
"""

import importlib.util
import json
import unittest
from pathlib import Path

from lotus_v2_reference.block_size import (
    MAINNET, U64_MAX, BlockSizeParams, header_size_allowed, limit_from_median,
    lower_median, next_block_size_limit, window_median)

VECTORS = Path(__file__).resolve().parent.parent / "vectors"
GENERATOR = VECTORS / "gen_block_size_vectors.py"
OUTPUT = VECTORS / "block_size_vectors.json"


def _generator():
    spec = importlib.util.spec_from_file_location("gen_block_size_vectors",
                                                  GENERATOR)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _expand(runs):
    out = []
    for count, *values in runs:
        out.extend([tuple(int(v) for v in values)] * count)
    return out


class BlockSizeRule(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.text = _generator().render(_generator().build())
        cls.data = json.loads(cls.text)

    def test_committed_vectors_are_regenerated_unchanged(self):
        self.assertEqual(OUTPUT.read_text(encoding="utf-8"), self.text,
                         "block_size_vectors.json differs from its generator; "
                         "rerun vectors/gen_block_size_vectors.py and review "
                         "the diff")

    def test_launch_parameters(self):
        self.assertEqual(MAINNET, BlockSizeParams(32_000_000, 4, 5_040))

    def test_genesis_and_first_blocks(self):
        # The genesis block: every slot is before it, the floor.
        self.assertEqual(next_block_size_limit([]), 32_000_000)
        # The first blocks cannot move the limit, whatever they declare:
        # most of the 5,040 slots are before the genesis block and count 0.
        self.assertEqual(next_block_size_limit([U64_MAX]), 32_000_000)
        self.assertEqual(next_block_size_limit([U64_MAX] * 2_520), 32_000_000)
        self.assertEqual(window_median([U64_MAX] * 2_520), 0)
        # At height 2,521 the median is the smallest of the 2,521 blocks.
        self.assertEqual(window_median([9_000_000] + [U64_MAX] * 2_520),
                         9_000_000)
        self.assertEqual(
            next_block_size_limit([9_000_000] + [U64_MAX] * 2_520), 36_000_000)

    def test_short_chain_with_a_small_window(self):
        params = BlockSizeParams(floor=10, multiplier=4, window=5)
        # Slots: 0 0 0 0 | 100 -> median 0.
        self.assertEqual(next_block_size_limit([100], params), 10)
        self.assertEqual(next_block_size_limit([100, 100], params), 10)
        # 0 0 | 100 100 100 -> the third of five is 100.
        self.assertEqual(next_block_size_limit([100, 100, 100], params), 400)
        even = BlockSizeParams(floor=10, multiplier=4, window=6)
        # 0 0 0 | 100 100 100 -> the lower of the two middle ones is 0.
        self.assertEqual(next_block_size_limit([100, 100, 100], even), 10)
        self.assertEqual(next_block_size_limit([100] * 4, even), 400)

    def test_lower_median(self):
        self.assertEqual(lower_median([]), 0)
        self.assertEqual(lower_median([3, 1, 2]), 2)
        self.assertEqual(lower_median([4, 1, 3, 2]), 2)

    def test_floor_and_saturation(self):
        self.assertEqual(limit_from_median(0), 32_000_000)
        self.assertEqual(limit_from_median(8_000_000), 32_000_000)
        self.assertEqual(limit_from_median(8_000_001), 32_000_004)
        self.assertEqual(limit_from_median(U64_MAX // 4), U64_MAX - 3)
        self.assertEqual(limit_from_median(U64_MAX // 4 + 1), U64_MAX)

    def test_only_the_window_counts(self):
        params = BlockSizeParams(floor=10, multiplier=4, window=3)
        self.assertEqual(next_block_size_limit([10**9, 5, 6, 7], params), 24)
        self.assertEqual(next_block_size_limit([5, 6, 7, 10**9], params), 28)

    def test_a_minority_cannot_move_the_limit(self):
        sizes = [1_000] * 5_040
        for height in range(5_040):
            if height % 100 < 49:
                sizes.append(32_000_000)
            else:
                sizes.append(1_000)
            self.assertEqual(next_block_size_limit(sizes), 32_000_000)

    def test_header_check(self):
        self.assertTrue(header_size_allowed(32_000_000, []))
        self.assertFalse(header_size_allowed(32_000_001, []))

    def test_chains_obey_the_plain_rule(self):
        for chain in self.data["chains"]:
            if chain["blocks"] > 200:
                continue  # the generator checks the long ones as it goes
            params = BlockSizeParams(int(chain["floor"]),
                                     int(chain["multiplier"]), chain["window"])
            sizes = [s for (s,) in _expand(chain["sizes"])]
            limits = _expand(chain["limits"])
            self.assertEqual(len(limits), len(sizes) + 1)
            for height, (limit, median) in enumerate(limits):
                with self.subTest(chain=chain["name"], height=height):
                    self.assertEqual(
                        next_block_size_limit(sizes[:height], params), limit)
                    self.assertEqual(limit_from_median(median, params), limit)


if __name__ == "__main__":
    unittest.main()
