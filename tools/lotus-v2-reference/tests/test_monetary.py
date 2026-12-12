"""Hand-derived arithmetic checks; intentionally independent of structural fixtures."""
import unittest

from dataclasses import replace

from lotus_v2_reference.monetary import (
    absolute_tail, LAUNCH_BOOTSTRAP_RESERVE, U64, U128, U256, FeeIndex, MonetaryState, OrdinaryTx,
    index_reference_subsidy, indexed_amount, indexed_dust_limit, indexed_rent_lifetime, indexed_rent_per_block,
    moving_tail,
    Profile, advance, block_cost, byte_fee, coinbase_entitlement, concentration, fee_index_ancestor_height,
    MAX_COINBASE_BYTES, coins_removed, fee_floor, fee_floor_base_rate, indexed_byte_fee,
    indexed_fee_rate, indexed_linear, initialize_genesis, relay_fee, relay_floor_fee,
    relay_floor_rate, token_output_burn,
    required_block_burn, subsidy_index,
)


# Small illustrative values make every rounding boundary auditable by hand.
# P names no index tail, so it is a development-style profile: frozen with the
# byte-fee floor, the coinbase byte charge K and the block burn floor.
P = Profile(boot_shift=2, ema_shift=2, ema_min=4,
            linear_shift=3, quad_shift=5,
            dust_limit=3, min_fee_per_kb=1000, genesis_tail=200, genesis_work=9)
# The same numbers as a launch-style profile: an index tail makes fees a relay
# matter, and consensus only burns half of them.
INDEXED = replace(P, index_tail=200)


# S = T_g and W = W_g: the calibration point, I_sub = 1.
CALIBRATION = FeeIndex(subsidy=200, work=9)


def step(parent, **kwargs):
    options = dict(work=9, transactions=(), coinbase_native_outputs=0,
                   coinbase_native_burn=0,
                   coinbase_bytes=1, tx_frame_prefix_bytes=1,
                   account_block_cost=4, enforce_block_cost=4,
                   enforce_own_cost=0, fee_index=CALIBRATION)
    options.update(kwargs)
    return advance(P, parent, **options)


class MonetaryTests(unittest.TestCase):
    def test_genesis_record_and_no_advance(self):
        state = initialize_genesis(P, bootstrap_reserve=9, tail_subsidy=200,
                                   genesis_work=9, ema_block_cost=4)
        self.assertEqual(state, MonetaryState(9, 200, 9, 4))
        self.assertEqual(len(state.to_bytes()), 56)
        self.assertEqual(state.to_bytes(), bytes([9]) + bytes(7) + bytes([200]) + bytes(7)
                         + bytes([9]) + bytes(31) + bytes([4]) + bytes(7))
        self.assertEqual(MonetaryState.from_bytes(state.to_bytes()), state)
        top = MonetaryState(U64, U64, U256, U64)
        self.assertEqual(MonetaryState.from_bytes(top.to_bytes()), top)
        self.assertEqual(step(state).bootstrap_issued, 2)  # block 1, step 0
        with self.assertRaises(ValueError):
            initialize_genesis(P, bootstrap_reserve=9, tail_subsidy=200,
                               genesis_work=9, ema_block_cost=4, coinbase_native_value=1)
        for wire in (b"", bytes(55), bytes(57), bytes(16) + bytes(32) + bytes(8)):
            with self.assertRaises(ValueError):
                MonetaryState.from_bytes(wire)

    def test_reserve_conservation_and_zero_reserve(self):
        reserve = 9
        issued = 0
        for _ in range(9):
            b = max(1, reserve // 4) if reserve else 0
            reserve -= b
            issued += b
        self.assertEqual((reserve, issued), (0, 9))
        out = step(MonetaryState(0, 200, 9, 4))
        self.assertEqual((out.bootstrap_issued, out.subsidy, out.state.bootstrap_reserve),
                         (0, 200, 0))
        self.assertEqual(step(MonetaryState(1, 200, 9, 4)).bootstrap_issued, 1)

    def test_work_ratio_rounding_and_lag(self):
        parent = MonetaryState(9, 200, 9, 4)
        low = step(parent, work=1)
        self.assertEqual((low.subsidy, low.state.tail_subsidy), (202, 66))
        # P06: no floor and no ceiling, so 10,000 times the work pays 100 times the tail.
        high = step(parent, work=9 * 10_000)
        self.assertEqual((high.subsidy, high.state.tail_subsidy), (202, 20_000))
        same = step(parent, work=9)
        self.assertEqual(same.state.tail_subsidy, 200)
        self.assertEqual(step(parent, work=18).state.tail_subsidy, 282)  # isqrt(80000)
        self.assertEqual(step(MonetaryState(9, 282, 18, 4), work=36).state.tail_subsidy, 400)

    def test_absolute_anchor_no_clip_and_cache(self):
        from dataclasses import fields, replace
        # P06 version 1 with T_min and T_max removed: F(work) = isqrt(T_g^2 * work // W_g).
        self.assertNotIn("tail_min", {f.name for f in fields(Profile)})
        self.assertNotIn("tail_max", {f.name for f in fields(Profile)})
        self.assertEqual([absolute_tail(P, w) for w in (9, 10, 9)], [200, 210, 200])
        self.assertEqual([absolute_tail(P, w) for w in (36, 9 * 400)], [400, 4000])
        low_work = replace(P, genesis_work=40_000)
        self.assertEqual([absolute_tail(low_work, w) for w in (1, 3, 40_000)], [1, 1, 200])
        self.assertEqual(absolute_tail(replace(P, genesis_work=(1 << 128) - 1), 1), 0)
        smallest = replace(P, genesis_tail=1, genesis_work=1)
        self.assertEqual(absolute_tail(smallest, 1), 1)
        # The exact tail is returned even past u64; storing it is the open item (X16).
        wide = replace(P, genesis_tail=U64, genesis_work=1)
        self.assertEqual(absolute_tail(wide, 1), U64)
        self.assertEqual(absolute_tail(wide, 4), 2 * U64)
        self.assertEqual(replace(P, genesis_tail=2001).genesis_tail, 2001)
        for changes in ({"genesis_work": 0}, {"genesis_work": U256+1}, {"genesis_work": U256},
                        {"genesis_tail": 0}, {"genesis_tail": U64 + 1}):
            with self.assertRaises(ValueError):
                replace(P, **changes)
        with self.assertRaises(ValueError):
            step(MonetaryState(9, 199, 9, 4))
        with self.assertRaises(ValueError):
            initialize_genesis(P, bootstrap_reserve=9, tail_subsidy=201,
                               genesis_work=9, ema_block_cost=4)
        # Returning from high work uses the original anchor, never the cache.
        high = step(MonetaryState(9, 200, 9, 4), work=9 * 10_000)
        returned = step(high.state, work=9)
        self.assertEqual((returned.subsidy, returned.state.tail_subsidy), (20_001, 200))

    def test_tail_beyond_u64_is_unresolved_and_fails_closed(self):
        # P06/C16a open item (constants audit X16): a tail past u64 has no
        # specified encoding. The reference refuses it rather than choosing one.
        with self.assertRaises(ValueError):
            step(MonetaryState(9, 200, 9, 4), work=U256)

    def test_costs_ema_and_extension_state_invariance(self):
        # A transaction's cost is its linear cost: no size surcharge.
        self.assertEqual(block_cost(5, (3, 4), P), 12)
        # Unindexed (own) cost 8 at E = 4: 8*4/8 + Q(8) = 4 + max(64/32, 200*4^2/4^2).
        self.assertEqual(required_block_burn(8, 8, 4, CALIBRATION, P), 204)
        # S = 1200 (bootstrap 1000), I = 6; the parent's own index prices the floor.
        parent = MonetaryState(4000, 200, 9, 512)
        base = step(parent, account_block_cost=4, enforce_block_cost=4)
        strict = step(parent, account_block_cost=4, enforce_block_cost=5)
        self.assertEqual(base.state, strict.state)
        self.assertEqual(base.state.ema_block_cost, 385)  # 512-128+1
        self.assertEqual(base.required_underclaim, 627)  # isqrt(256^2 * 6)
        self.assertEqual(strict.required_underclaim, 858)  # isqrt(320^2 * 6) + 1200/16
        with self.assertRaises(ValueError):
            step(parent, account_block_cost=8, enforce_block_cost=7)
        with self.assertRaises(ValueError):
            step(parent, enforce_own_cost=5)  # own part above the whole block

    def test_odd_fee_token_burn_explicit_burn_and_underclaim(self):
        parent = MonetaryState(9, 200, 9, 4)
        # Fee 13; one token output burns 6; remaining 7 splits 4 burn / 3 miner.
        tx = OrdinaryTx(100, 87, 10, 1, 2)
        out = step(parent, transactions=(tx,), coinbase_native_outputs=60)
        self.assertEqual((out.subsidy, out.total_fees, out.token_burn,
                          out.burned_fees), (202, 13, 6, 4))
        self.assertEqual(out.required_underclaim, 140)  # 1+134+4+1 bytes
        self.assertEqual(out.actual_underclaim, 145)  # entitlement 205 - 60
        self.assertEqual(out.spendable_supply_delta, 45)  # 202-6-4-145-2
        with self.assertRaises(ValueError):
            step(parent, transactions=(tx,), coinbase_native_outputs=66)
        burned_coinbase = step(parent, transactions=(tx,), coinbase_native_outputs=60,
                               coinbase_native_burn=10)
        extra_underclaim = step(parent, transactions=(tx,), coinbase_native_outputs=50)
        self.assertEqual(burned_coinbase.spendable_supply_delta,
                         extra_underclaim.spendable_supply_delta)
        self.assertEqual(burned_coinbase.actual_underclaim, 145)
        with self.assertRaises(ValueError):
            step(parent, transactions=(tx,), coinbase_native_outputs=60,
                 coinbase_native_burn=61)
        with self.assertRaises(ValueError):
            step(parent, transactions=(tx,), coinbase_native_outputs=66,
                 coinbase_native_burn=66)  # explicit burn cannot fund required U
        # Token and byte minima are independent lower bounds on the same fee.
        with self.assertRaises(ValueError):
            step(parent, transactions=(OrdinaryTx(10, 5, 1, 1, 0),))
        with self.assertRaises(ValueError):
            step(parent, transactions=(OrdinaryTx(10, 9, 2, 0, 0),))
        with self.assertRaises(ValueError):
            step(parent, transactions=(OrdinaryTx(10, 11, 1, 0, 0),))

    def test_nothing_about_expiry_enters_the_issuance_step(self):
        # The node removed the per-block sweep of expired coins and its
        # bounty (lotusd 04729e86f4): the step takes no sweep count, pays no
        # bounty, and burns the whole half of the fees left after the token
        # burn, the odd atom included.
        parent = MonetaryState(9, 200, 9, 4)
        tx = OrdinaryTx(100, 87, 10, 1, 2)
        options = dict(transactions=(tx,), account_block_cost=8,
                       enforce_block_cost=8, enforce_own_cost=8)
        out = step(parent, coinbase_native_outputs=3, **options)
        self.assertEqual(out.burned_fees, 4)
        self.assertFalse(hasattr(out, "cleaning_crew_bounty"))
        with self.assertRaises(TypeError):
            step(parent, expired_swept_count=1)
        with self.assertRaises(TypeError):
            step(parent, expired_burned_atoms=25)
        many_fees = OrdinaryTx(100_000, 0, 1, 0, 0)
        self.assertEqual(step(parent, transactions=(many_fees,)).burned_fees, 50_000)
        self.assertEqual(step(parent, transactions=(OrdinaryTx(13, 0, 1, 0, 0),)).burned_fees, 7)

    def test_coinbase_entitlement(self):
        # subsidy + floor((fees - token burn) / 2); the node's
        # CoinbaseEntitlement (lotus_v2/monetary.cpp).
        self.assertEqual(coinbase_entitlement(202, 0, 0), 202)
        self.assertEqual(coinbase_entitlement(202, 13, 6), 205)   # 7 left: 3 claimable
        self.assertEqual(coinbase_entitlement(202, 13, 13), 202)
        self.assertEqual(coinbase_entitlement(0, 100_000, 0), 50_000)
        self.assertEqual(coinbase_entitlement(U64, U128, 0), U64 + U128 // 2)
        with self.assertRaisesRegex(ValueError, "fees below the token burn"):
            coinbase_entitlement(202, 5, 6)
        for bad in ((-1, 0, 0), (U64 + 1, 0, 0), (0, U128 + 1, 0), (0, 0, True)):
            with self.assertRaises(ValueError):
                coinbase_entitlement(*bad)

    def test_widths_invalid_profile_and_insufficient_entitlement(self):
        with self.assertRaises(ValueError):
            Profile(2, 2, 4, 3, 5, 3, 999, 200, 9)
        with self.assertRaises(ValueError):
            Profile(2, 2, 0, 3, 5, 3, 1000, 200, 9)  # E_min divides Q
        with self.assertRaises(ValueError):
            Profile(2, 2, 4, 3, 5, 3, 1000, 200, 1 << 128)  # u384 index radicand
        with self.assertRaises(ValueError):
            MonetaryState(0, 2, 0, 0)
        with self.assertRaises(ValueError):
            step(MonetaryState(0, 2001, 1, 0))
        with self.assertRaises(ValueError):
            block_cost(0, (U64 + 1,), P)
        with self.assertRaises(ValueError):
            block_cost(U128, (1,), P)
        with self.assertRaises(ValueError):
            step(MonetaryState(0, 2, 1, 0))  # 2 atoms cannot fund 140-byte charge
        with self.assertRaises(ValueError):
            step(MonetaryState(0, 2, 1, U64), account_block_cost=U128)
        # P01/C04 allow aggregate u128 even when each output value is u64.
        large = OrdinaryTx(2 * U64, 0, 1, 0, 0)
        result = step(MonetaryState(0, 66, 1, 0), transactions=(large,))
        self.assertEqual(result.total_fees, 2 * U64)
        self.assertGreater(result.actual_underclaim, U64)
        with self.assertRaises(ValueError):
            step(MonetaryState(0, 66, 1, 0),
                 transactions=(OrdinaryTx(U128, 0, 1, 0, 0),
                               OrdinaryTx(U128, 0, 1, 0, 0)))
        with self.assertRaises(ValueError):
            step(MonetaryState(0, 4, 1, 0), work=0)


class SubsidyIndexedFeeTests(unittest.TestCase):
    """The subsidy index I_sub = S * W_g / (T_g * W_(n-1)) and the frozen
    development-profile rules that use it in a block. On a profile with an
    index tail these prices are relay policy (LaunchProfileFeeTests)."""

    def test_calibration_point_is_the_identity(self):
        for x in range(200):
            self.assertEqual(indexed_linear(x, CALIBRATION, P), x)
            self.assertEqual(indexed_byte_fee(x, CALIBRATION, P), byte_fee(x, P))

    def test_square_root_of_the_index(self):
        four = FeeIndex(800, 9)  # I = 4
        quarter = FeeIndex(200, 36)  # I = 1/4
        for x in range(200):
            self.assertEqual(indexed_linear(x, four, P), 2 * x)
            self.assertEqual(indexed_byte_fee(x, four, P), 2 * x)
            self.assertEqual(indexed_linear(x, quarter, P), x // 2)
            # ceil(sqrt(floor(x^2 / 4))): the radicand is floored first, so
            # x = 1 rounds to 0 while every odd x >= 3 rounds up to (x + 1) / 2.
            self.assertEqual(indexed_byte_fee(x, quarter, P), 0 if x == 1 else (x + 1) // 2)

    def test_rounding_floor_for_the_linear_term_ceil_isqrt_for_the_byte_fee(self):
        two = FeeIndex(400, 9)  # I = 2
        self.assertEqual(indexed_linear(3, two, P), 4)  # floor(3 * 1.414)
        self.assertEqual(indexed_byte_fee(3, two, P), 5)  # ceil(isqrt(18))
        # The byte fee is the ceiling square root of the integer radicand, not
        # ceil(v * sqrt(I)): v = 1 at I = 1.005 has radicand floor(201/200) = 1.
        self.assertEqual(indexed_byte_fee(1, FeeIndex(201, 9), P), 1)
        self.assertEqual(indexed_byte_fee(0, FeeIndex(U64, 1), P), 0)
        self.assertEqual(indexed_byte_fee(5, FeeIndex(0, 9), P), 0)

    def test_index_of_a_block_comes_from_its_parent_state(self):
        self.assertEqual(subsidy_index(MonetaryState(9, 200, 9, 4), P), FeeIndex(202, 9))
        self.assertEqual(subsidy_index(MonetaryState(0, 400, 36, 4), P), FeeIndex(400, 36))
        with self.assertRaises(ValueError):
            subsidy_index(MonetaryState(0, 399, 36, 4), P)  # cached tail mismatch

    def test_byte_fee_index_lags_coinbase_maturity(self):
        # Block h reads the index of block max(1, h - M), whose parent state is
        # committed at height max(0, h - M - 1).
        self.assertEqual([fee_index_ancestor_height(h, 2) for h in (1, 2, 3, 4, 10)],
                         [0, 0, 0, 1, 7])
        self.assertEqual(fee_index_ancestor_height(103, 100), 2)
        for bad in ((0, 2), (5, -1)):
            with self.assertRaises(ValueError):
                fee_index_ancestor_height(*bad)

    def test_concentration_term(self):
        self.assertEqual(concentration(4, 200, P), 0)  # at E_min
        self.assertEqual(concentration(8, 200, P), 200)  # (2-1)^2 subsidies
        self.assertEqual(concentration(12, 1, P), 4)  # fixed branch 144>>5 = 4 = 1*8^2/16
        self.assertEqual(concentration(40, 0, P), 50)  # fixed branch only: 1600>>5
        for k in range(1, 20):
            self.assertGreaterEqual(concentration(4 * k, 200, P), (k - 1) ** 2 * 200)
            self.assertGreaterEqual(concentration(4 * k, 200, P), (16 * k * k) >> 5)

    def test_block_floor_indexes_only_the_transactions(self):
        for index in (CALIBRATION, FeeIndex(800, 9), FeeIndex(1, 9), FeeIndex(200, 1)):
            # A coinbase-only block (own = whole block) pays the approved floor.
            self.assertEqual(required_block_burn(4, 4, 4, index, P), 2)
        self.assertEqual(required_block_burn(0, 4, 4, CALIBRATION, P), 2)
        self.assertEqual(required_block_burn(0, 4, 4, FeeIndex(800, 9), P), 4)
        self.assertEqual(required_block_burn(0, 4, 4, FeeIndex(200, 36), P), 1)
        self.assertEqual(required_block_burn(0, 4, 0, FeeIndex(800, 9), P), 4)  # M = E_min
        with self.assertRaises(ValueError):
            required_block_burn(5, 4, 4, CALIBRATION, P)

    def test_blocks_of_two_to_the_64_cu_are_invalid_before_the_root(self):
        top = (1 << 64) - 1
        self.assertGreater(required_block_burn(0, top, U64, FeeIndex(U64, 1), P), 1 << 96)
        with self.assertRaises(ValueError):
            required_block_burn(0, 1 << 64, 0, CALIBRATION, P)

    def test_advance_uses_lagged_index_for_byte_fees(self):
        parent = MonetaryState(0, 200, 9, 4)
        paying_two = OrdinaryTx(100, 98, 2, 0, 0)
        self.assertEqual(step(parent, transactions=(paying_two,)).total_fees, 2)
        with self.assertRaises(ValueError):  # I = 4 doubles the 2-byte fee
            step(parent, transactions=(paying_two,), fee_index=FeeIndex(800, 9))
        cheaper = step(parent, transactions=(OrdinaryTx(100, 99, 2, 0, 0),),
                       fee_index=FeeIndex(200, 36))
        self.assertEqual(cheaper.total_fees, 1)
        # K, the coinbase byte charge, is never indexed.
        self.assertEqual(step(parent, fee_index=FeeIndex(800, 9)).required_underclaim, 140)
        # The block floor uses the block's own index, not the lagged one.
        busy = MonetaryState(0, 400, 36, 1024)  # I = 1/2
        a = step(busy, work=36, fee_index=CALIBRATION)
        b = step(busy, work=36, fee_index=FeeIndex(800, 9))
        self.assertEqual(a.required_underclaim, b.required_underclaim)
        self.assertEqual(a.required_underclaim, 362)  # isqrt(512^2 / 2)


class LaunchProfileFeeTests(unittest.TestCase):
    """A profile with an index tail: consensus enforces the token burn and
    the fee floor of the block, burns half of the fees and caps the coinbase."""

    def launch(self, parent, **kwargs):
        # A block size limit of 500 bytes: the block's capacity K is 1,000 cu.
        options = dict(work=9, transactions=(), coinbase_native_outputs=0,
                       coinbase_native_burn=0, coinbase_bytes=1, tx_frame_prefix_bytes=1,
                       account_block_cost=4, enforce_block_cost=4, block_size_limit=500)
        options.update(kwargs)
        return advance(INDEXED, parent, **options)

    def test_every_transaction_owes_the_fee_floor_of_its_block(self):
        parent = MonetaryState(0, 200, 9, 4)  # subsidy 200, base 3,700 per 1,000 cu
        # Alone in the block, cost 100 of a capacity of 1,000: the rate is
        # 3.7 + 2 * 200 / 1000 * (1/10)^9 atoms per cu, and 370.00000004
        # rounds up to 371.
        floor = fee_floor(INDEXED, parent, 500, 100)
        self.assertEqual((floor.numerator, floor.denominator),
                         (3700 * 1000**10 + 2000 * 200 * 100**9, 1000 * 1000**10))
        self.assertEqual((floor.fee(100), floor.rate_per_kcu), (371, 3701))
        self.assertTrue(floor.meets(100, 371))
        self.assertFalse(floor.meets(100, 370))
        paying = OrdinaryTx(1000, 629, 50, 0, 0, 100)
        self.assertEqual(self.launch(parent, transactions=(paying,)).total_fees, 371)
        with self.assertRaisesRegex(ValueError, "transaction fee below the floor"):
            self.launch(parent, transactions=(OrdinaryTx(1000, 630, 50, 0, 0, 100),))
        with self.assertRaisesRegex(ValueError, "transaction fee below the floor"):
            self.launch(parent, transactions=(OrdinaryTx(100, 100, 50, 0, 0, 100),))
        # The token burn does not count toward it.
        with self.assertRaisesRegex(ValueError, "transaction fee below the floor"):
            self.launch(parent, transactions=(OrdinaryTx(1000, 624, 50, 1, 0, 100),))
        self.assertEqual(self.launch(
            parent, transactions=(OrdinaryTx(1000, 623, 50, 1, 0, 100),)).token_burn, 6)
        # A second transaction raises what the first owes: at a block cost of
        # 600 the rate is 3.7 + 0.4 * 0.6^9 = 3.70403..., so cost 100 owes 371
        # still and cost 500 owes 1,853 (1,852.02 rounded up); at a block
        # cost of 1,000, a full block, the rate is 4.1 and cost 100 owes 410.
        big = OrdinaryTx(10_000, 10_000 - 1853, 50, 0, 0, 500)
        self.launch(parent, transactions=(paying, big))
        with self.assertRaisesRegex(ValueError, "transaction fee below the floor"):
            self.launch(parent, transactions=(paying, replace(big, native_outputs=10_000 - 1852)))
        full = OrdinaryTx(10_000, 10_000 - 3690, 50, 0, 0, 900)
        with self.assertRaisesRegex(ValueError, "transaction fee below the floor"):
            self.launch(parent, transactions=(paying, full))
        self.launch(parent, transactions=(replace(paying, native_outputs=590), full))
        # A full block's transactions owe two subsidies and the base together.
        self.assertEqual(fee_floor(INDEXED, parent, 500, 1000).fee(1000), 2 * 200 + 3700)
        # The floor only rises with the block's cost, and it has no ceiling
        # at the capacity.
        owed = [fee_floor(INDEXED, parent, 500, cost).fee(100) for cost in range(0, 2001)]
        self.assertEqual(owed, sorted(owed))
        self.assertEqual((owed[0], owed[1000], owed[2000]), (370, 410, 370 + 40 * 512))
        # An empty block owes nothing and needs no limit; one with
        # transactions is refused without it.
        self.launch(parent, block_size_limit=0)
        with self.assertRaisesRegex(ValueError, "zero block size limit"):
            self.launch(parent, transactions=(paying,), block_size_limit=0)
        # The development profile has its own rule and reads none of this.
        with self.assertRaises(ValueError):
            fee_floor(P, parent, 500, 100)

    def test_the_coinbase_has_a_maximum_size(self):
        parent = MonetaryState(0, 200, 9, 4)
        self.launch(parent, coinbase_bytes=MAX_COINBASE_BYTES)
        with self.assertRaisesRegex(ValueError, "coinbase size"):
            self.launch(parent, coinbase_bytes=MAX_COINBASE_BYTES + 1)

    def test_no_burn_follows_the_block_cost(self):
        # 2^40 times E_min, at an EMA of 2^40: the retired floor would have
        # asked far more than the 200-atom subsidy and left no valid coinbase.
        parent = MonetaryState(0, 200, 9, 1 << 40)
        huge = 4 << 40
        self.assertGreater(required_block_burn(0, huge, 1 << 40, FeeIndex(200, 9), INDEXED), 200)
        out = self.launch(parent, account_block_cost=huge, enforce_block_cost=huge,
                          coinbase_native_outputs=200)
        self.assertEqual((out.required_underclaim, out.actual_underclaim), (0, 0))
        # The EMA still follows the accounting cost exactly as before.
        self.assertEqual(out.state.ema_block_cost,
                         (1 << 40) - (1 << 38) + (huge >> 2))
        # The fee floor reads the transactions' own costs, not that sum.
        cheap = OrdinaryTx(100, 99, 5_000, 0, 0)
        many = self.launch(parent, transactions=(cheap,) * 7, account_block_cost=huge,
                           enforce_block_cost=huge, coinbase_native_outputs=203)
        self.assertEqual((many.total_fees, many.burned_fees, many.required_underclaim), (7, 4, 0))

    def test_half_of_the_fees_is_burned_and_the_rest_is_claimable(self):
        parent = MonetaryState(9, 200, 9, 4)
        tx = OrdinaryTx(100, 87, 10, 1, 2)  # fee 13, token burn 6, 7 left: 4 burned, 3 claimable
        out = self.launch(parent, transactions=(tx,), coinbase_native_outputs=205)
        self.assertEqual((out.subsidy, out.total_fees, out.token_burn, out.burned_fees,
                          out.required_underclaim, out.actual_underclaim), (202, 13, 6, 4, 0, 0))
        self.assertEqual(out.spendable_supply_delta, 202 - 6 - 4 - 2)
        with self.assertRaisesRegex(ValueError, "coinbase overclaims"):
            self.launch(parent, transactions=(tx,), coinbase_native_outputs=206)
        # The claim is the one definition, whatever coins the block spends.
        self.assertEqual(coinbase_entitlement(out.subsidy, out.total_fees, out.token_burn), 205)

    def test_token_burn_is_still_owed_in_a_block(self):
        parent = MonetaryState(0, 200, 9, 4)
        self.assertEqual(self.launch(parent, transactions=(OrdinaryTx(10, 4, 1, 1, 0),)).token_burn, 6)
        with self.assertRaisesRegex(ValueError, "fee below"):
            self.launch(parent, transactions=(OrdinaryTx(10, 5, 1, 1, 0),))
        self.assertEqual(OrdinaryTx(10, 4, 1, 1, 0).accounting(INDEXED), (6, 6))
        self.assertEqual(OrdinaryTx(10, 10, 9_999, 0, 0).accounting(INDEXED), (0, 0))
        with self.assertRaises(ValueError):  # conservation is not a fee rule
            self.launch(parent, transactions=(OrdinaryTx(10, 11, 1, 0, 0),))

    def test_older_keywords_are_accepted_and_ignored(self):
        parent = MonetaryState(0, 200, 9, 4)
        free = OrdinaryTx(100, 100, 50, 0, 0)
        plain = self.launch(parent, transactions=(free,))
        for extra in (dict(enforce_own_cost=4), dict(fee_index=FeeIndex(800, 9)),
                      dict(enforce_own_cost=10**9, fee_index=None)):
            self.assertEqual(self.launch(parent, transactions=(free,), **extra), plain)
        self.assertEqual(free.accounting(INDEXED, FeeIndex(U64, 1)), (0, 0))

    def test_the_development_profile_still_needs_its_fee_index(self):
        parent = MonetaryState(0, 200, 9, 4)
        with self.assertRaisesRegex(ValueError, "fee index"):
            advance(P, parent, work=9, transactions=(), coinbase_native_outputs=0,
                    coinbase_native_burn=0, coinbase_bytes=1, tx_frame_prefix_bytes=1,
                    account_block_cost=4, enforce_block_cost=4)
        with self.assertRaisesRegex(ValueError, "fee index"):
            OrdinaryTx(10, 5, 1, 0, 0).accounting(P)

    def test_relay_fee_is_one_rate_per_tip_times_cost(self):
        moving = replace(INDEXED, ref_shift=2, ema_shift=0, ema_min=0, linear_shift=0, quad_shift=0)
        reserve = LAUNCH_BOOTSTRAP_RESERVE
        self.assertEqual(index_reference_subsidy(moving), (reserve >> 2) + 200)

        def tip(work=9, reference=9, reserve=reserve):
            acc = reference << 2
            return MonetaryState(reserve, moving_tail(moving, work, acc), work, 0, acc)

        # S = S_ref and R = W: the factor is 1. On a quiet chain the floor
        # rate is the base, 3,700 per 1,000 cu, and the relay rate four times
        # it.
        limit = 32_000_000

        def rates(state, recent=0):
            return (indexed_fee_rate(moving, state, limit, recent),
                    relay_floor_rate(moving, state, limit, recent))

        rate, floor_rate = rates(tip())
        self.assertEqual((rate, floor_rate), (14_800, 3_700))
        self.assertEqual(fee_floor_base_rate(moving, tip()), 3_700)
        self.assertEqual(indexed_amount(moving, tip(), 10**6, up=False), 10**6)
        self.assertEqual(indexed_amount(moving, tip(), 10**6, up=True), 10**6)
        self.assertEqual(indexed_dust_limit(moving, tip()), 3)
        self.assertEqual(indexed_rent_per_block(moving, tip()), 1 << 32)
        # fee = token burn + ceil(C_tx * rate / 1000); a token output burns
        # twice the dust limit of its block.
        self.assertEqual(token_output_burn(3, 2), 12)
        self.assertEqual(token_output_burn(10_000, 1), 20_000)
        self.assertEqual(relay_fee(1000, rate, floor_rate, 0, 0, 3), 14_800)
        self.assertEqual(relay_fee(1000, rate, floor_rate, 12, 0, 3), 14_812)
        self.assertEqual(relay_fee(0, rate, floor_rate, 6, 0, 3), 6)
        # Coins removed are the coins spent beyond the coins created.
        self.assertEqual([coins_removed(*pair) for pair in ((1, 2), (2, 2), (2, 1), (100, 1), (0, 0), (1, 0))],
                         [0, 0, 1, 99, 0, 1])
        # Each coin removed takes the dust limit it is given (the indexed one
        # of the tip) off the cost part, down to the cost at the floor rate
        # (3,700 of 14,800) and never off the token burn.
        self.assertEqual(relay_floor_fee(1000, floor_rate), 3_700)
        self.assertEqual(relay_fee(1000, rate, floor_rate, 0, 1, 3), 14_797)
        self.assertEqual(relay_fee(1000, rate, floor_rate, 12, 100, 3), 14_512)
        self.assertEqual(relay_fee(1000, rate, floor_rate, 0, 3_699, 3), 3_703)
        self.assertEqual(relay_fee(1000, rate, floor_rate, 0, 3_700, 3), 3_700)
        self.assertEqual(relay_fee(1000, rate, floor_rate, 0, 5_000, 3), 3_700)
        self.assertEqual(relay_fee(1000, rate, floor_rate, 12, 10_000, 3), 3_712)
        self.assertEqual(relay_fee(1000, rate, floor_rate, 20, 100, 5), 14_320)
        # At launch (rate 14,800, floor rate 3,700, dust 10,000): the
        # standard payment removes no coin and pays in full; two coins into
        # one earn one dust limit; a hundred into one pay the floor.
        self.assertEqual(relay_fee(830, 14_800, 3_700, 0, coins_removed(1, 2), 10_000), 12_284)
        self.assertEqual(relay_fee(1_358, 14_800, 3_700, 0, coins_removed(2, 1), 10_000), 10_099)
        self.assertEqual(relay_fee(61_922, 14_800, 3_700, 0, coins_removed(100, 1), 10_000), 229_112)
        # Recent blocks' fullness raises both rates. A thousandth full does
        # not show in the relay rate, which rounds down, and shows as one in
        # the floor rate, which rounds up; a quarter, a half and a whole
        # block give the fullness term 2 S f^9 / K per cu, S = 10^19 + 200.
        capacity = 2 * limit
        self.assertEqual(rates(tip(), capacity // 1000), (14_800, 3_701))
        subsidy = (reserve >> 2) + 200
        for recent in (capacity // 4, capacity // 2, capacity, 2 * capacity):
            numerator = 3700 * capacity**10 + 2000 * subsidy * recent**9
            denominator = 1000 * capacity**10
            self.assertEqual(rates(tip(), recent),
                             (4000 * numerator // denominator,
                              -(-1000 * numerator // denominator)))
        # A relay fee at those rates always covers the floor at them.
        loaded, loaded_floor = rates(tip(), capacity // 2)
        self.assertGreaterEqual(loaded, 4 * loaded_floor - 4)
        self.assertEqual(relay_fee(1000, loaded, loaded_floor, 0, 65_535, 10**9), loaded_floor)
        # A reference of twice the work doubles the index (the tail, 141 of a
        # subsidy of 10^19, does not show): the base is ceil(3700 * sqrt(2))
        # = 5,233.
        doubled, doubled_floor = rates(tip(reference=18))
        self.assertEqual((doubled, doubled_floor), (4 * 5_233, 5_233))
        self.assertEqual(indexed_dust_limit(moving, tip(reference=18)), 5)  # ceil(4.24)
        self.assertEqual(indexed_rent_per_block(moving, tip(reference=18)), 6074001000)
        # Work at four times the reference halves it, rounding up.
        self.assertEqual(rates(tip(work=36)), (4 * 1_850, 1_850))
        self.assertEqual(indexed_dust_limit(moving, tip(work=36)), 2)
        self.assertEqual(indexed_rent_per_block(moving, tip(work=36)), (1 << 31) + 1)  # the tail doubles: S is S_ref + 200
        # The divisor is the reference subsidy, whatever the profile's index tail.
        self.assertEqual(indexed_fee_rate(replace(moving, index_tail=7), tip(), limit, 0), 14_800)
        # The launch record holds no average of block cost: 92 bytes, and
        # a step of any cost leaves none.
        self.assertEqual(len(tip().to_bytes()), 92)
        with self.assertRaisesRegex(ValueError, "average of block cost"):
            replace(tip(), ema_block_cost=5)
        with self.assertRaisesRegex(ValueError, "no burn floor constants"):
            replace(moving, ema_min=4)
        with self.assertRaisesRegex(ValueError, "has an index tail"):
            replace(P, ref_shift=2)
        # No indexed amount falls to zero.
        spent = tip(work=1 << 60, reserve=0)
        self.assertEqual(rates(spent), (4, 1))
        self.assertEqual(indexed_dust_limit(moving, spent), 1)
        self.assertEqual(indexed_rent_per_block(moving, spent), 1)
        self.assertEqual(relay_fee(1, 1, 1, 0, 0, 1), 1)
        self.assertEqual(relay_fee(1, 1, 1, 0, 1, 1), 1)  # the floor of one atom is one atom
        # Lifetime rounds down; rent below one atom still counts.
        self.assertEqual(indexed_rent_lifetime(6157, 1 << 32), 6157)
        self.assertEqual(indexed_rent_lifetime(10, (3 << 32) + 1), 3)
        self.assertEqual(indexed_rent_lifetime(1, 1 << 22), 1024)
        with self.assertRaises(ValueError):
            indexed_rent_lifetime(1, 0)
        fixed = MonetaryState(0, 200, 9, 4)
        with self.assertRaises(ValueError):
            indexed_fee_rate(P, fixed, limit, 0)  # no index tail, no relay price
        with self.assertRaises(ValueError):
            indexed_fee_rate(moving, tip(), 0, 0)  # no block size limit
        with self.assertRaises(ValueError):
            indexed_amount(moving, tip(), U128 + 1, up=True)
        with self.assertRaises(ValueError):
            relay_fee(U64 + 1, 1000, 250, 0, 0, 3)
        with self.assertRaises(ValueError):
            relay_fee(1000, 0, 0, 0, 0, 3)


if __name__ == "__main__":
    unittest.main()
