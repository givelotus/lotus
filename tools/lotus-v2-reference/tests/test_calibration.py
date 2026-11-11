"""Pins the recommended D10 calibration and the C16a money-limit clamp.

The values are those reported in
docs/lotus-v2/research/plans/lotus-v2-issuance-calibration.md.
"""
import unittest

from lotus_v2_reference import calibration as cal
from lotus_v2_reference.asert import compact_decode
from lotus_v2_reference.monetary import MAX_MONEY, absolute_tail, money_limited_subsidy


class RecommendedSetTests(unittest.TestCase):
    def test_genesis_anchors(self):
        bits, work, tail = cal.RECOMMENDED.genesis()
        self.assertEqual(bits, 0x1A280830)
        self.assertEqual(work, (1 << 256) // (compact_decode(bits, cal.POW_LIMIT) + 1))
        self.assertEqual(work, 1_800_000_641_450_944)
        self.assertEqual(tail, 3_780_000_000)
        p = cal.RECOMMENDED.profile()
        self.assertEqual((p.tail_min, p.tail_max), (945_000_000, 120_960_000_000))
        self.assertEqual(absolute_tail(p, work), tail)
        self.assertEqual(absolute_tail(p, 100 * work), 10 * tail)

    def test_reserve_and_first_block(self):
        c = cal.RECOMMENDED
        self.assertEqual(c.reserve0, 1_572_864_000_000_000_000)
        self.assertEqual(c.reserve0 >> c.boot_shift, 1_500 * cal.ATOMS_PER_XPI)
        self.assertLess(c.reserve0, MAX_MONEY)

    def test_breakeven_at_genesis_work_is_two_dollars(self):
        _, work, tail = cal.RECOMMENDED.genesis()
        self.assertAlmostEqual(cal.COST.breakeven_price(work, tail), 2.0, places=2)

    def test_about_one_billion_after_four_years(self):
        supply = cal.supply_by_year(cal.RECOMMENDED, 1)
        self.assertEqual(len(supply), cal.YEARS)
        self.assertTrue(0.99e18 < supply[3] < 1.01e18, supply[3])
        self.assertTrue(all(a < b for a, b in zip(supply, supply[1:])))
        self.assertLess(supply[-1], MAX_MONEY // 3)

    def test_bootstrap_recurrence_conserves_small_reserve(self):
        self.assertEqual(cal.bootstrap_by_year(10, 2, 1), (10,))


class MoneyLimitTests(unittest.TestCase):
    def test_clamp_pays_only_headroom(self):
        self.assertEqual(money_limited_subsidy(0, 5, 7), 12)
        self.assertEqual(money_limited_subsidy(MAX_MONEY - 10, 5, 7), 10)
        self.assertEqual(money_limited_subsidy(MAX_MONEY, 5, 7), 0)
        with self.assertRaises(ValueError):
            money_limited_subsidy(MAX_MONEY + 1, 0, 0)

    def test_demo_reaches_limit_exactly(self):
        rows = cal.cap_clamp_demo(cal.RECOMMENDED)
        supply, paid = rows[-1]
        self.assertEqual((supply, paid), (MAX_MONEY, 0))
        self.assertTrue(all(s + p <= MAX_MONEY for s, p in rows))


if __name__ == "__main__":
    unittest.main()
