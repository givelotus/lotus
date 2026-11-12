"""Pins the D10 working-default calibration and its worst-case issuance bound.

The values are those reported in
docs/lotus-v2/research/plans/lotus-v2-issuance-calibration.md.
"""
import unittest

from lotus_v2_reference import calibration as cal
from lotus_v2_reference.asert import compact_decode
from lotus_v2_reference.monetary import INT64_MAX, MAX_MONEY, absolute_tail, money_range


class WorkingDefaultTests(unittest.TestCase):
    def test_genesis_anchors(self):
        bits, work, tail = cal.RECOMMENDED.genesis()
        self.assertEqual(bits, 0x1A280830)
        self.assertEqual(work, (1 << 256) // (compact_decode(bits, cal.POW_LIMIT) + 1))
        self.assertEqual(work, 1_800_000_641_450_944)
        self.assertEqual(tail, 378_000_000)
        p = cal.RECOMMENDED.profile()
        self.assertEqual((p.tail_min, p.tail_max), (94_500_000, 12_096_000_000))
        self.assertEqual(absolute_tail(p, work), tail)
        self.assertEqual(absolute_tail(p, 100 * work), 10 * tail)

    def test_reserve_and_first_block(self):
        c = cal.RECOMMENDED
        self.assertEqual(c.reserve0, 157_286_400_000_000_000)
        self.assertEqual(c.reserve0 >> c.boot_shift, 150_000 * cal.ATOMS_PER_XPI)
        self.assertTrue(money_range(c.reserve0))

    def test_breakeven_at_genesis_work_is_two_cents(self):
        _, work, tail = cal.RECOMMENDED.genesis()
        self.assertAlmostEqual(cal.COST.breakeven_price(work, tail), 0.02, places=4)

    def test_about_one_hundred_billion_after_four_years(self):
        supply = cal.supply_by_year(cal.RECOMMENDED, 1)
        self.assertEqual(len(supply), cal.YEARS)
        self.assertTrue(99e15 < supply[3] < 101e15, supply[3])
        self.assertTrue(all(a < b for a, b in zip(supply, supply[1:])))

    def test_bootstrap_recurrence_conserves_small_reserve(self):
        self.assertEqual(cal.bootstrap_by_year(10, 2, 1), (10,))


class WorstCaseBoundTests(unittest.TestCase):
    """No cap or clip exists, so the parameters themselves must bound issuance."""

    def test_largest_subsidy_is_a_valid_amount(self):
        for c in cal.CANDIDATES:
            p = c.profile()
            self.assertTrue(money_range((c.reserve0 >> c.boot_shift) + p.tail_max), c.name)

    def test_working_default_stays_below_2_62_for_1000_years(self):
        self.assertLess(cal.worst_case_total(cal.RECOMMENDED, 1_000), MAX_MONEY)
        self.assertLess(cal.worst_case_total(cal.ALT_FAST_BOOT, 1_000), MAX_MONEY)
        self.assertGreater(cal.worst_case_crossing_year(cal.RECOMMENDED, MAX_MONEY), 1_399)

    def test_larger_tail_set_exceeds_the_bound(self):
        # Recorded so the note's warning about set B stays true.
        self.assertGreater(cal.worst_case_total(cal.ALT_BIG_TAIL, 1_000), INT64_MAX)

    def test_worst_case_is_an_upper_bound_on_the_simulated_paths(self):
        for mult in (1, 100):
            self.assertLess(cal.supply_by_year(cal.RECOMMENDED, mult)[-1],
                            cal.worst_case_total(cal.RECOMMENDED, cal.YEARS))


class MoneyRangeTests(unittest.TestCase):
    def test_per_amount_limit(self):
        self.assertTrue(money_range(0))
        self.assertTrue(money_range(MAX_MONEY))
        self.assertFalse(money_range(MAX_MONEY + 1))
        self.assertFalse(money_range(-1))
        self.assertFalse(money_range(True))
        # Two maximal amounts overflow int64: sums need checked additions.
        self.assertGreater(MAX_MONEY + MAX_MONEY, INT64_MAX)


if __name__ == "__main__":
    unittest.main()
