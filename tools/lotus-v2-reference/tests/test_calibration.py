"""Pins the D10 working-default calibration and its work-dependent issuance bound.

The values are those reported in
docs/lotus-v2/research/plans/lotus-v2-issuance-calibration.md.
"""
import unittest

from lotus_v2_reference import calibration as cal
from lotus_v2_reference.asert import compact_decode
from lotus_v2_reference.monetary import INT64_MAX, MAX_MONEY, U64, absolute_tail, money_range


class WorkingDefaultTests(unittest.TestCase):
    def test_genesis_anchors(self):
        bits, work, tail = cal.RECOMMENDED.genesis()
        self.assertEqual(bits, 0x1A280830)
        self.assertEqual(work, (1 << 256) // (compact_decode(bits, cal.POW_LIMIT) + 1))
        self.assertEqual(work, 1_800_000_641_450_944)
        self.assertEqual(tail, 378_000_000)
        p = cal.RECOMMENDED.profile()
        self.assertEqual(absolute_tail(p, work), tail)
        self.assertEqual(absolute_tail(p, 100 * work), 10 * tail)

    def test_profile_uses_the_approved_knee(self):
        # C24/P05: S_tx_knee = 18 (approved 2026-11-18).
        self.assertEqual(cal.RECOMMENDED.profile().tx_knee_shift, 18)

    def test_reserve_and_first_block(self):
        c = cal.RECOMMENDED
        self.assertEqual(c.reserve0, 157_286_400_000_000_000)
        # Owner-approved starting values (2026-11-18): k_boot 20, B_0 150,000 XPI,
        # R_0 = 2^20 * B_0, T_g 378 XPI.
        self.assertEqual(c.boot_shift, 20)
        self.assertEqual(c.reserve0, (1 << 20) * 150_000 * cal.ATOMS_PER_XPI)
        self.assertEqual(c.profile().genesis_tail, 378 * cal.ATOMS_PER_XPI)
        self.assertEqual(c.reserve0 >> c.boot_shift, 150_000 * cal.ATOMS_PER_XPI)
        self.assertTrue(money_range(c.reserve0))
        _, _, tail = c.genesis()
        self.assertTrue(money_range((c.reserve0 >> c.boot_shift) + tail))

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


class TailWithoutClipTests(unittest.TestCase):
    """P06/C16: T = isqrt(T_g^2 * W // W_g), with no T_min and no T_max."""

    def test_no_tail_bounds_in_the_profile(self):
        p = cal.RECOMMENDED.profile()
        self.assertFalse(hasattr(p, "tail_min"))
        self.assertFalse(hasattr(p, "tail_max"))

    def test_tail_follows_work_below_the_old_floor_and_above_the_old_cap(self):
        _, work, tail = cal.RECOMMENDED.genesis()
        p = cal.RECOMMENDED.profile()
        self.assertEqual(absolute_tail(p, work // 16), tail // 4)
        # Below W_g / 16 the tail keeps falling (the removed floor was T_g / 4).
        self.assertLess(absolute_tail(p, work // 100), tail // 4)
        self.assertAlmostEqual(absolute_tail(p, work // 100), tail // 10, delta=1)
        # Above 1,024 W_g it keeps rising (the removed cap was 32 T_g).
        self.assertEqual(absolute_tail(p, 4096 * work), 64 * tail)

    def test_tail_reaches_max_money_only_at_about_1_5e20_genesis_work(self):
        c = cal.RECOMMENDED
        _, work, _ = c.genesis()
        p = c.profile()
        at_max_money = cal.work_multiple_where_tail_reaches(c, MAX_MONEY)
        self.assertTrue(1.48e20 < at_max_money < 1.49e20, at_max_money)
        self.assertLess(absolute_tail(p, work * 148 * 10**18), MAX_MONEY)
        self.assertGreater(absolute_tail(p, work * 149 * 10**18), MAX_MONEY)
        at_u64 = cal.work_multiple_where_tail_reaches(c, U64)
        self.assertTrue(2.38e21 < at_u64 < 2.39e21, at_u64)


class IssuanceBoundTests(unittest.TestCase):
    """C16a: with no clip, the issuance bound is a function of work."""

    def test_bound_at_sustained_work(self):
        c = cal.RECOMMENDED
        bound = cal.issuance_bound(c, 1_000, 1_024)
        self.assertEqual(bound, c.reserve0 + 12_096_000_000 * 1_000 * cal.BLOCKS_PER_YEAR)
        self.assertAlmostEqual(bound / MAX_MONEY, 0.724, places=3)
        self.assertTrue(1_399 < cal.issuance_crossing_year(c, MAX_MONEY, 1_024) < 1_401)
        self.assertTrue(44_000 < cal.issuance_crossing_year(c, MAX_MONEY, 1) < 45_000)

    def test_largest_sustained_work_inside_2_62_for_1000_years(self):
        a = cal.largest_sustained_work_within(cal.RECOMMENDED, 1_000, MAX_MONEY)
        self.assertTrue(2_007 < a < 2_009, a)
        self.assertLess(cal.issuance_bound(cal.RECOMMENDED, 1_000, 2_007), MAX_MONEY)
        self.assertGreater(cal.issuance_bound(cal.RECOMMENDED, 1_000, 2_009), MAX_MONEY)
        b = cal.largest_sustained_work_within(cal.ALT_BIG_TAIL, 1_000, MAX_MONEY)
        self.assertTrue(200 < b < 202, b)

    def test_bound_is_an_upper_bound_on_the_simulated_paths(self):
        for mult in (1, 100):
            self.assertLess(cal.supply_by_year(cal.RECOMMENDED, mult)[-1],
                            cal.issuance_bound(cal.RECOMMENDED, cal.YEARS, mult))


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
