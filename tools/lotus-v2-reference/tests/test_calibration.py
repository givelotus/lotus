"""Pins the D10 working-default calibration and its work-dependent issuance bound.

The values are those reported in
docs/lotus/research/plans/lotus-v2-issuance-calibration.md.
"""
import unittest
from dataclasses import replace

from lotus_v2_reference import calibration as cal
from lotus_v2_reference.asert import compact_decode
from lotus_v2_reference.monetary import (INT64_MAX, MAX_MONEY, U64, MonetaryState, absolute_tail, initialize_genesis,
                                         money_range, moving_tail, next_reference, state_tail)


class FixedReferenceTests(unittest.TestCase):
    """Formula version 1 and the fixed-reference set accepted earlier on 2026-12-05."""

    def test_genesis_anchors(self):
        bits, work, tail = cal.FIXED_2026_12_05.genesis()
        self.assertEqual(bits, 0x1A280830)
        self.assertEqual(work, (1 << 256) // (compact_decode(bits, cal.POW_LIMIT) + 1))
        self.assertEqual(work, 1_800_000_641_450_944)
        self.assertEqual(tail, 700_000_000)
        p = cal.FIXED_2026_12_05.profile()
        self.assertEqual(absolute_tail(p, work), tail)
        self.assertEqual(absolute_tail(p, 100 * work), 10 * tail)
        # 700 XPI is 50/27 of the cost-model tail the previous values used.
        self.assertEqual(cal.PREVIOUS.genesis(), (bits, work, 378_000_000))

    def test_reserve_and_first_block(self):
        c = cal.FIXED_2026_12_05
        self.assertEqual(c.reserve0, 4_194_304_000_000_000_000)
        # Owner decision 2026-12-05 (replacing the 2026-11-18 starting values):
        # k_boot 22, B_0 1,000,000 XPI, R_0 = 2^22 * B_0, T_g 700 XPI.
        self.assertEqual(c.boot_shift, 22)
        self.assertEqual(c.reserve0, (1 << 22) * 1_000_000 * cal.ATOMS_PER_XPI)
        self.assertEqual(c.profile().genesis_tail, 700 * cal.ATOMS_PER_XPI)
        self.assertEqual(c.reserve0 >> c.boot_shift, 1_000_000 * cal.ATOMS_PER_XPI)
        self.assertTrue(money_range(c.reserve0))
        _, _, tail = c.genesis()
        self.assertTrue(money_range((c.reserve0 >> c.boot_shift) + tail))

    def test_breakeven_at_genesis_work(self):
        # The cost-model tail of 378 XPI breaks even at 2 cents; 700 XPI at 1.08 cents.
        _, work, tail = cal.PREVIOUS.genesis()
        self.assertAlmostEqual(cal.COST.breakeven_price(work, tail), 0.02, places=4)
        _, work, tail = cal.FIXED_2026_12_05.genesis()
        self.assertAlmostEqual(cal.COST.breakeven_price(work, tail), 0.0108, places=4)

    def test_supply_after_four_years(self):
        supply = cal.supply_by_year(cal.FIXED_2026_12_05, 1)
        self.assertEqual(len(supply), cal.YEARS)
        self.assertTrue(930e15 < supply[3] < 932e15, supply[3])
        self.assertTrue(99e15 < cal.supply_by_year(cal.PREVIOUS, 1)[3] < 101e15)
        self.assertTrue(all(a < b for a, b in zip(supply, supply[1:])))

    def test_bootstrap_recurrence_conserves_small_reserve(self):
        self.assertEqual(cal.bootstrap_by_year(10, 2, 1), (10,))


class TailWithoutClipTests(unittest.TestCase):
    """P06/C16: T = isqrt(T_g^2 * W // W_g), with no T_min and no T_max."""

    def test_no_tail_bounds_in_the_profile(self):
        p = cal.FIXED_2026_12_05.profile()
        self.assertFalse(hasattr(p, "tail_min"))
        self.assertFalse(hasattr(p, "tail_max"))

    def test_tail_follows_work_below_the_old_floor_and_above_the_old_cap(self):
        _, work, tail = cal.FIXED_2026_12_05.genesis()
        p = cal.FIXED_2026_12_05.profile()
        self.assertEqual(absolute_tail(p, work // 16), tail // 4)
        # Below W_g / 16 the tail keeps falling (the removed floor was T_g / 4).
        self.assertLess(absolute_tail(p, work // 100), tail // 4)
        self.assertAlmostEqual(absolute_tail(p, work // 100), tail // 10, delta=1)
        # Above 1,024 W_g it keeps rising (the removed cap was 32 T_g).
        self.assertEqual(absolute_tail(p, 4096 * work), 64 * tail)

    def test_tail_reaches_max_money_only_at_about_4_3e19_genesis_work(self):
        c = cal.FIXED_2026_12_05
        _, work, _ = c.genesis()
        p = c.profile()
        at_max_money = cal.work_multiple_where_tail_reaches(c, MAX_MONEY)
        self.assertTrue(4.34e19 < at_max_money < 4.35e19, at_max_money)
        self.assertLess(absolute_tail(p, work * 434 * 10**17), MAX_MONEY)
        self.assertGreater(absolute_tail(p, work * 435 * 10**17), MAX_MONEY)
        at_u64 = cal.work_multiple_where_tail_reaches(c, U64)
        self.assertTrue(6.94e20 < at_u64 < 6.95e20, at_u64)


class IssuanceBoundTests(unittest.TestCase):
    """C16a: with no clip, the issuance bound is a function of work."""

    def test_bound_at_sustained_work(self):
        c = cal.FIXED_2026_12_05
        bound = cal.issuance_bound(c, 1_000, 1_024)
        self.assertEqual(bound, c.reserve0 + 22_400_000_000 * 1_000 * cal.BLOCKS_PER_YEAR)
        self.assertAlmostEqual(bound / MAX_MONEY, 2.187, places=3)
        self.assertTrue(70 < cal.issuance_crossing_year(c, MAX_MONEY, 1_024) < 72)
        self.assertTrue(2_267 < cal.issuance_crossing_year(c, MAX_MONEY, 1) < 2_268)

    def test_largest_sustained_work_inside_2_62_for_1000_years(self):
        a = cal.largest_sustained_work_within(cal.FIXED_2026_12_05, 1_000, MAX_MONEY)
        self.assertTrue(5.1 < a < 5.2, a)
        self.assertLess(cal.issuance_bound(cal.FIXED_2026_12_05, 1_000, 5), MAX_MONEY)
        self.assertGreater(cal.issuance_bound(cal.FIXED_2026_12_05, 1_000, 6), MAX_MONEY)
        b = cal.largest_sustained_work_within(cal.ALT_BIG_TAIL, 1_000, MAX_MONEY)
        self.assertTrue(200 < b < 202, b)

    def test_bound_is_an_upper_bound_on_the_simulated_paths(self):
        for mult in (1, 100):
            self.assertLess(cal.supply_by_year(cal.FIXED_2026_12_05, mult)[-1],
                            cal.issuance_bound(cal.FIXED_2026_12_05, cal.YEARS, mult))


class WorkingDefaultTests(unittest.TestCase):
    """Owner decision 2026-12-05: formula version 2, the tail against a two-year carried
    average of work; R_0 42 trillion XPI; T_g 2,400,000 XPI."""

    def setUp(self):
        self.c = cal.RECOMMENDED
        self.p = self.c.profile()
        _, self.work, self.tail = self.c.genesis()

    def genesis_state(self) -> MonetaryState:
        return initialize_genesis(self.p, bootstrap_reserve=self.c.reserve0, tail_subsidy=self.tail,
                                  genesis_work=self.work, ema_block_cost=0)

    def test_constants(self):
        self.assertEqual(self.c.reserve0, 42_000_000_000_000 * cal.ATOMS_PER_XPI)
        self.assertEqual(self.c.reserve0 >> self.c.boot_shift, 10_013_580_322_265)
        self.assertEqual(self.tail, 2_400_000 * cal.ATOMS_PER_XPI)
        self.assertEqual((self.c.boot_shift, self.p.ref_shift), (22, 19))
        self.assertEqual(self.work, 1_800_000_641_450_944)
        self.assertEqual(self.p.fee_index_tail, 7_000 * cal.ATOMS_PER_XPI)
        # The reserve is past u64, so the record carries it in 128 bits.
        self.assertGreater(self.c.reserve0, U64)

    def test_state_record_is_92_bytes_and_round_trips(self):
        state = self.genesis_state()
        self.assertEqual(state.ref_work_acc, self.work << 19)
        self.assertEqual(state_tail(self.p, state), self.tail)
        wire = state.to_bytes()
        self.assertEqual(len(wire), 92)
        # It holds no average of block cost, and a step keeps none.
        with self.assertRaisesRegex(ValueError, "average of block cost"):
            replace(state, ema_block_cost=1)
        self.assertEqual(MonetaryState.from_bytes(wire), state)
        # The development profile keeps the 56-byte record.
        self.assertEqual(len(MonetaryState(1, 2, 3, 4).to_bytes()), 56)

    def test_steady_work_pays_the_base_tail_at_any_level(self):
        for mult in (1, 1_000, 10**9):
            work = self.work * mult
            self.assertEqual(moving_tail(self.p, work, work << 19), self.tail)

    def test_tail_follows_a_change_in_work_then_returns(self):
        acc = self.work << 19
        acc = next_reference(self.p, acc, 100 * self.work)
        first = moving_tail(self.p, 100 * self.work, acc)
        self.assertTrue(9.99 * self.tail < first < 10 * self.tail, first)
        down = moving_tail(self.p, self.work // 100, next_reference(self.p, self.work << 19, self.work // 100))
        self.assertAlmostEqual(down / self.tail, 0.1, places=3)
        # One averaging period later the tail has come most of the way back.
        tail = first
        for _ in range(1 << 19):
            acc = next_reference(self.p, acc, 100 * self.work)
        tail = moving_tail(self.p, 100 * self.work, acc)
        self.assertTrue(1.2 * self.tail < tail < 1.3 * self.tail, tail)

    def test_hard_ceiling_at_any_work(self):
        ceiling = cal.tail_ceiling(self.c)
        self.assertTrue(724 * self.tail < ceiling < 725 * self.tail)
        for work in (1, (1 << 19) - 1, 1 << 19, (1 << 20) - 1, 1 << 200, (1 << 256) - 1):
            for acc in (1 << 19, self.work << 19):
                self.assertLessEqual(moving_tail(self.p, work, next_reference(self.p, acc, work)), ceiling)
        self.assertTrue(money_range((self.c.reserve0 >> 22) + ceiling))
        self.assertTrue(cal.range_checks(self.c)["largest subsidy within MoneyRange and u64"])

    def test_reference_never_reaches_zero(self):
        acc = 1 << 19
        for _ in range(1_000):
            acc = next_reference(self.p, acc, 1)
            self.assertGreaterEqual(acc >> 19, 1)

    def test_a_leap_adds_a_bounded_amount(self):
        # Work rises 1,000,000-fold at once and stays: the extra tail over six averaging
        # periods stays under 2 ln 2 periods of T_g.
        acc, work, extra = self.work << 19, 10**6 * self.work, 0
        for _ in range(6 << 19):
            acc = next_reference(self.p, acc, work)
            extra += moving_tail(self.p, work, acc) - self.tail
        self.assertLess(extra, cal.leap_allowance(self.c))
        self.assertGreater(extra, 0.95 * cal.leap_allowance(self.c))

    def test_issuance_under_steady_work(self):
        supply = cal.supply_by_year(self.c, 1)
        self.assertEqual(supply[-1], cal.bootstrap_by_year(self.c.reserve0, 22)[-1]
                         + self.tail * cal.YEARS * cal.BLOCKS_PER_YEAR)
        self.assertTrue(11_841e15 < supply[3] < 11_842e15, supply[3])
        self.assertEqual(cal.steady_issuance(self.c, 100), self.c.reserve0 + self.tail * 100 * cal.BLOCKS_PER_YEAR)
        # Rising work pays more for a while, and stays under the hard bound.
        self.assertGreater(cal.supply_by_year(self.c, 100)[-1], supply[-1])
        self.assertLess(cal.supply_by_year(self.c, 100)[-1], cal.issuance_bound(self.c, cal.YEARS, 100))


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
