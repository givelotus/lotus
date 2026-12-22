"""Hand-derived arithmetic checks; intentionally independent of structural fixtures."""
import unittest

from dataclasses import fields, replace

from lotus_v2_reference.monetary import (
    LAUNCH_BOOTSTRAP_RESERVE, U64, U128, U256, U288, FeeIndex, MonetaryState, OrdinaryTx,
    index_reference_subsidy, indexed_amount, indexed_dust_limit, indexed_rent_lifetime, indexed_rent_per_block,
    moving_tail, next_reference, state_tail,
    Profile, advance, block_cost, coinbase_entitlement,
    MAX_COINBASE_BYTES, coins_removed, fee_floor, fee_floor_base_rate,
    indexed_fee_rate, initialize_genesis, relay_fee, relay_floor_fee,
    relay_floor_rate, token_output_burn,
    subsidy_index,
)


# Small illustrative values make every rounding boundary auditable by hand.
# P pays a quarter of its reserve each block and carries the reference work
# over 2^2 = 4 blocks. A state at rest has ref_work_acc = work << 2: 36 for
# the genesis work 9.
P = Profile(boot_shift=2, dust_limit=3, genesis_tail=200, genesis_work=9,
            ref_shift=2, index_tail=200)
# The same anchors with a bootstrap shift so large that any reserve pays one
# atom a block. Its reference subsidy is 1 + 200 = 201, so a state at rest
# with a reserve left has an index of exactly 1: the dust limit is 3 and the
# fee floor's base 3,700 per 1,000 cost units.
UNIT = replace(P, boot_shift=70)
REST = 9 << 2


def step(parent, **kwargs):
    options = dict(work=9, transactions=(), coinbase_native_outputs=0,
                   coinbase_native_burn=0,
                   coinbase_bytes=1, tx_frame_prefix_bytes=1,
                   account_block_cost=4, enforce_block_cost=4, block_size_limit=500)
    options.update(kwargs)
    return advance(P, parent, **options)


class MonetaryTests(unittest.TestCase):
    def test_genesis_record_and_no_advance(self):
        state = initialize_genesis(P, bootstrap_reserve=9, tail_subsidy=200, genesis_work=9)
        self.assertEqual(state, MonetaryState(9, 200, 9, REST))
        self.assertEqual(len(state.to_bytes()), 92)
        self.assertEqual(state.to_bytes(), bytes([9]) + bytes(15) + bytes([200]) + bytes(7)
                         + bytes([9]) + bytes(31) + bytes([36]) + bytes(35))
        self.assertEqual(MonetaryState.from_bytes(state.to_bytes()), state)
        top = MonetaryState(U128, U64, U256, U288)
        self.assertEqual(MonetaryState.from_bytes(top.to_bytes()), top)
        self.assertEqual(step(state).bootstrap_issued, 2)  # block 1, step 0
        with self.assertRaises(ValueError):
            initialize_genesis(P, bootstrap_reserve=9, tail_subsidy=200,
                               genesis_work=9, coinbase_native_value=1)
        # One record width. The 56-byte record of the retired development
        # rules is not a monetary state.
        for wire in (b"", bytes(56), bytes(91), bytes(93), bytes(92)):
            with self.assertRaises(ValueError):
                MonetaryState.from_bytes(wire)
        self.assertEqual([f.name for f in fields(MonetaryState)],
                         ["bootstrap_reserve", "tail_subsidy", "prev_work", "ref_work_acc"])

    def test_reserve_conservation_and_zero_reserve(self):
        reserve = 9
        issued = 0
        for _ in range(9):
            b = max(1, reserve // 4) if reserve else 0
            reserve -= b
            issued += b
        self.assertEqual((reserve, issued), (0, 9))
        out = step(MonetaryState(0, 200, 9, REST))
        self.assertEqual((out.bootstrap_issued, out.subsidy, out.state.bootstrap_reserve),
                         (0, 200, 0))
        self.assertEqual(step(MonetaryState(1, 200, 9, REST)).bootstrap_issued, 1)

    def test_the_tail_follows_work_against_its_carried_average(self):
        parent = MonetaryState(9, 200, 9, REST)
        # A block pays the tail its parent cached; its own work sets the next.
        # The average moves first: acc' = 36 + W - (36 >> 2) = 27 + W, and the
        # next tail is isqrt(200^2 * W // (acc' >> 2)).
        low = step(parent, work=1)                # acc 28, reference 7
        self.assertEqual((low.subsidy, low.state.tail_subsidy, low.state.ref_work_acc),
                         (202, 75, 28))           # isqrt(40000 // 7)
        same = step(parent, work=9)               # acc 36, reference 9
        self.assertEqual((same.state.tail_subsidy, same.state.ref_work_acc), (200, 36))
        double = step(parent, work=18)            # acc 45, reference 11
        self.assertEqual(double.state.tail_subsidy, 255)   # isqrt(720000 // 11)
        # The tail has a ceiling of about T_g * 2^(k_ref / 2) = 400 whatever
        # the work: the average always holds at least W / 2^k_ref.
        high = step(parent, work=9 * 10_000)      # acc 90027, reference 22506
        self.assertEqual(high.state.tail_subsidy, 399)
        # Back at the genesis work the reference still remembers the higher
        # work, so the tail is below T_g until the average comes down.
        back = step(double.state, work=9)         # acc 45 + 9 - 11 = 43, reference 10
        self.assertEqual((back.subsidy, back.state.tail_subsidy), (1 + 255, 189))
        # Steady work leaves the reference and the tail where they are.
        state = parent
        for _ in range(12):
            state = step(state).state
            self.assertEqual((state.tail_subsidy, state.ref_work_acc), (200, REST))
        self.assertEqual(state_tail(P, state), 200)
        self.assertEqual(next_reference(P, REST, 9), REST)
        with self.assertRaises(ValueError):
            next_reference(P, REST, 0)
        with self.assertRaises(ValueError):
            moving_tail(P, 0, REST)
        with self.assertRaises(ValueError):
            moving_tail(P, 9, 3)                  # a reference of zero

    def test_a_profile_has_a_moving_reference_and_an_index_tail(self):
        self.assertEqual([f.name for f in fields(Profile)],
                         ["boot_shift", "dust_limit", "genesis_tail", "genesis_work",
                          "ref_shift", "index_tail"])
        self.assertEqual(P.fee_index_tail, 200)
        with self.assertRaisesRegex(ValueError, "moving reference"):
            replace(P, ref_shift=0)
        with self.assertRaisesRegex(ValueError, "index tail"):
            replace(P, index_tail=0)
        for changes in ({"ref_shift": 33}, {"ref_shift": True}, {"ref_shift": -1},
                        {"index_tail": U64 + 1}, {"index_tail": None},
                        {"boot_shift": -1}, {"boot_shift": True},
                        {"dust_limit": U64 + 1},
                        {"genesis_work": 0}, {"genesis_work": U128 + 1},
                        {"genesis_tail": 0}, {"genesis_tail": U64 + 1}):
            with self.assertRaises((ValueError, TypeError)):
                replace(P, **changes)
        self.assertEqual(replace(P, genesis_tail=2001, ref_shift=32).genesis_tail, 2001)
        # The retired development constants are not fields of a profile.
        with self.assertRaises(TypeError):
            Profile(boot_shift=2, ema_shift=2, ema_min=4, linear_shift=3, quad_shift=5,
                    dust_limit=3, min_fee_per_kb=1000, genesis_tail=200, genesis_work=9)
        # The state caches the tail its block pays; a wrong one is refused.
        with self.assertRaisesRegex(ValueError, "cached tail"):
            step(MonetaryState(9, 199, 9, REST))
        with self.assertRaises(ValueError):
            initialize_genesis(P, bootstrap_reserve=9, tail_subsidy=201, genesis_work=9)

    def test_a_tail_beyond_u64_is_refused(self):
        # A profile whose T_g * 2^(k_ref / 2) passes u64 can reach a tail the
        # record cannot hold. The step refuses it.
        wide = replace(UNIT, genesis_tail=U64 - 1)
        parent = MonetaryState(0, U64 - 1, 9, REST)
        with self.assertRaisesRegex(ValueError, "next tail exceeds u64"):
            advance(wide, parent, work=9 * 10_000, transactions=(), coinbase_native_outputs=0,
                    coinbase_native_burn=0, coinbase_bytes=1, tx_frame_prefix_bytes=1,
                    account_block_cost=4, enforce_block_cost=4)

    def test_block_cost_enters_no_rule_and_no_state(self):
        # A transaction's cost is its linear cost: no size surcharge.
        self.assertEqual(block_cost(5, (3, 4), P), 12)
        parent = MonetaryState(4000, 200, 9, REST)
        base = step(parent, account_block_cost=4, enforce_block_cost=4)
        for costs in ((4, 5), (0, 0), (1 << 100, 1 << 100)):
            other = step(parent, account_block_cost=costs[0], enforce_block_cost=costs[1])
            self.assertEqual(other, base)
        self.assertEqual((base.subsidy, base.required_underclaim), (1200, 0))
        with self.assertRaises(ValueError):
            step(parent, account_block_cost=8, enforce_block_cost=7)
        # The retired keywords of the development rules are gone.
        with self.assertRaises(TypeError):
            step(parent, enforce_own_cost=5)
        with self.assertRaises(TypeError):
            step(parent, fee_index=FeeIndex(200, 9))

    def test_nothing_about_expiry_enters_the_issuance_step(self):
        # The node removed the per-block sweep of expired coins and its
        # bounty (lotusd 04729e86f4): the step takes no sweep count, pays no
        # bounty, and burns the whole half of the fees left after the token
        # burn, the odd atom included.
        parent = MonetaryState(9, 200, 9, REST)
        out = step(parent, transactions=(OrdinaryTx(100, 87, 10, 0, 2),), coinbase_native_outputs=3)
        self.assertEqual(out.burned_fees, 7)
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

    def test_widths_and_invalid_states(self):
        with self.assertRaises(ValueError):
            MonetaryState(0, 2, 0, REST)          # zero work
        with self.assertRaises(ValueError):
            MonetaryState(0, 2, 9, 0)             # zero reference
        for bad in ((U128 + 1, 200, 9, REST), (0, U64 + 1, 9, REST), (0, 200, U256 + 1, REST),
                    (0, 200, 9, U288 + 1)):
            with self.assertRaises(ValueError):
                MonetaryState(*bad)
        with self.assertRaises(ValueError):
            block_cost(0, (U64 + 1,), P)
        with self.assertRaises(ValueError):
            block_cost(U128, (1,), P)
        # Work 1 against a reference of 1 (acc 4): the tail is T_g.
        quiet = MonetaryState(0, 200, 1, 4)
        with self.assertRaises(ValueError):
            step(quiet, account_block_cost=U128 + 1, enforce_block_cost=U128 + 1)
        # P01/C04 allow aggregate u128 even when each output value is u64.
        large = OrdinaryTx(2 * U64, 0, 1, 0, 0)
        result = step(quiet, transactions=(large,))
        self.assertEqual(result.total_fees, 2 * U64)
        self.assertGreater(result.actual_underclaim, U64)
        with self.assertRaises(ValueError):
            step(quiet, transactions=(OrdinaryTx(U128, 0, 1, 0, 0),
                                      OrdinaryTx(U128, 0, 1, 0, 0)))
        with self.assertRaises(ValueError):
            step(quiet, work=0)

    def test_index_of_a_block_comes_from_its_parent_state(self):
        self.assertEqual(subsidy_index(MonetaryState(9, 200, 9, REST), P), FeeIndex(202, 9))
        # Work 36 against a reference of 9: the tail is 200 * sqrt(4).
        self.assertEqual(subsidy_index(MonetaryState(0, 400, 36, REST), P), FeeIndex(400, 36))
        with self.assertRaises(ValueError):
            subsidy_index(MonetaryState(0, 399, 36, REST), P)  # cached tail mismatch


class FeeRuleTests(unittest.TestCase):
    """Consensus enforces the token burn and the fee floor of the block,
    burns half of the fees and caps the coinbase; the relay fee is built on
    the floor."""

    # A state at rest with a reserve left: the block built on it pays
    # 1 + 200 = 201, the reference subsidy of UNIT, so the index is 1.
    PARENT = MonetaryState(9, 200, 9, REST)

    def launch(self, parent, **kwargs):
        # A block size limit of 500 bytes: the block's capacity K is 1,000 cu.
        options = dict(work=9, transactions=(), coinbase_native_outputs=0,
                       coinbase_native_burn=0, coinbase_bytes=1, tx_frame_prefix_bytes=1,
                       account_block_cost=4, enforce_block_cost=4, block_size_limit=500)
        options.update(kwargs)
        return advance(UNIT, parent, **options)

    def test_the_index_is_one_at_the_reference_subsidy(self):
        parent = self.PARENT
        self.assertEqual(index_reference_subsidy(UNIT), 201)
        self.assertEqual(subsidy_index(parent, UNIT).subsidy, 201)
        self.assertEqual(indexed_dust_limit(UNIT, parent), 3)
        self.assertEqual(fee_floor_base_rate(UNIT, parent), 3_700)
        self.assertEqual(indexed_rent_per_block(UNIT, parent), 1 << 32)
        # With the reserve spent the subsidy is 200 of 201: the amounts are
        # multiplied by sqrt(200 / 201) = 0.99751 and rounded up.
        spent = MonetaryState(0, 200, 9, REST)
        self.assertEqual(indexed_dust_limit(UNIT, spent), 3)       # 2.9925
        self.assertEqual(fee_floor_base_rate(UNIT, spent), 3_691)  # 3,690.78

    def test_every_transaction_owes_the_fee_floor_of_its_block(self):
        parent = self.PARENT  # subsidy 201, base 3,700 per 1,000 cu
        # Alone in the block, cost 100 of a capacity of 1,000: the rate is
        # 3.7 + 2 * 201 / 1000 * (1/10)^9 atoms per cu, and 370.00000004
        # rounds up to 371.
        floor = fee_floor(UNIT, parent, 500, 100)
        self.assertEqual((floor.numerator, floor.denominator),
                         (3700 * 1000**10 + 2000 * 201 * 100**9, 1000 * 1000**10))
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
        # 600 the rate is 3.7 + 0.402 * 0.6^9 = 3.70405..., so cost 100 owes
        # 371 still and cost 500 owes 1,853 (1,852.03 rounded up); at a block
        # cost of 1,000, a full block, the rate is 4.102: cost 100 owes 411
        # (410.2) and cost 900 owes 3,692 (3,691.8).
        big = OrdinaryTx(10_000, 10_000 - 1853, 50, 0, 0, 500)
        self.launch(parent, transactions=(paying, big))
        with self.assertRaisesRegex(ValueError, "transaction fee below the floor"):
            self.launch(parent, transactions=(paying, replace(big, native_outputs=10_000 - 1852)))
        full = OrdinaryTx(10_000, 10_000 - 3692, 50, 0, 0, 900)
        with self.assertRaisesRegex(ValueError, "transaction fee below the floor"):
            self.launch(parent, transactions=(paying, full))
        with self.assertRaisesRegex(ValueError, "transaction fee below the floor"):
            self.launch(parent, transactions=(replace(paying, native_outputs=589),
                                              replace(full, native_outputs=10_000 - 3691)))
        self.launch(parent, transactions=(replace(paying, native_outputs=589), full))
        # A full block's transactions owe two subsidies and the base together.
        self.assertEqual(fee_floor(UNIT, parent, 500, 1000).fee(1000), 2 * 201 + 3700)
        # The floor only rises with the block's cost, and it has no ceiling
        # at the capacity: at twice the capacity the fullness term is
        # 0.402 * 2^9 = 205.824 per cu.
        owed = [fee_floor(UNIT, parent, 500, cost).fee(100) for cost in range(0, 2001)]
        self.assertEqual(owed, sorted(owed))
        self.assertEqual((owed[0], owed[1000], owed[2000]), (370, 411, 20_953))
        # An empty block owes nothing and needs no limit; one with
        # transactions is refused without it.
        self.launch(parent, block_size_limit=0)
        with self.assertRaisesRegex(ValueError, "zero block size limit"):
            self.launch(parent, transactions=(paying,), block_size_limit=0)

    def test_the_coinbase_has_a_maximum_size(self):
        self.launch(self.PARENT, coinbase_bytes=MAX_COINBASE_BYTES)
        with self.assertRaisesRegex(ValueError, "coinbase size"):
            self.launch(self.PARENT, coinbase_bytes=MAX_COINBASE_BYTES + 1)

    def test_no_burn_follows_the_block_cost(self):
        # A block cost far above anything the subsidy could pay for under the
        # retired burn floor: nothing is owed for it, and the coinbase claims
        # the whole subsidy.
        huge = 4 << 40
        out = self.launch(self.PARENT, account_block_cost=huge, enforce_block_cost=huge,
                          coinbase_native_outputs=201)
        self.assertEqual((out.required_underclaim, out.actual_underclaim), (0, 0))
        # The fee floor reads the transactions' own costs, not that sum.
        cheap = OrdinaryTx(100, 99, 5_000, 0, 0)
        many = self.launch(self.PARENT, transactions=(cheap,) * 7, account_block_cost=huge,
                           enforce_block_cost=huge, coinbase_native_outputs=204)
        self.assertEqual((many.total_fees, many.burned_fees, many.required_underclaim), (7, 4, 0))

    def test_half_of_the_fees_is_burned_and_the_rest_is_claimable(self):
        parent = self.PARENT
        tx = OrdinaryTx(100, 87, 10, 1, 2)  # fee 13, token burn 6, 7 left: 4 burned, 3 claimable
        out = self.launch(parent, transactions=(tx,), coinbase_native_outputs=204)
        self.assertEqual((out.subsidy, out.total_fees, out.token_burn, out.burned_fees,
                          out.required_underclaim, out.actual_underclaim), (201, 13, 6, 4, 0, 0))
        self.assertEqual(out.spendable_supply_delta, 201 - 6 - 4 - 2)
        with self.assertRaisesRegex(ValueError, "coinbase overclaims"):
            self.launch(parent, transactions=(tx,), coinbase_native_outputs=205)
        # The claim is the one definition, whatever coins the block spends.
        self.assertEqual(coinbase_entitlement(out.subsidy, out.total_fees, out.token_burn), 204)

    def test_underclaim_and_explicit_burns(self):
        parent = self.PARENT
        tx = OrdinaryTx(100, 87, 10, 1, 2)
        out = self.launch(parent, transactions=(tx,), coinbase_native_outputs=60)
        self.assertEqual(out.actual_underclaim, 144)  # entitlement 204 - 60
        self.assertEqual(out.spendable_supply_delta, 45)  # 201-6-4-144-2
        # A coinbase burn output is part of its outputs: burning 10 of a
        # claim of 60 changes supply as claiming 50 does.
        burned_coinbase = self.launch(parent, transactions=(tx,), coinbase_native_outputs=60,
                                      coinbase_native_burn=10)
        extra_underclaim = self.launch(parent, transactions=(tx,), coinbase_native_outputs=50)
        self.assertEqual(burned_coinbase.spendable_supply_delta,
                         extra_underclaim.spendable_supply_delta)
        self.assertEqual(burned_coinbase.actual_underclaim, 144)
        with self.assertRaises(ValueError):
            self.launch(parent, transactions=(tx,), coinbase_native_outputs=60,
                        coinbase_native_burn=61)

    def test_token_burn_is_owed_in_a_block(self):
        parent = self.PARENT
        self.assertEqual(self.launch(parent, transactions=(OrdinaryTx(10, 4, 1, 1, 0),)).token_burn, 6)
        with self.assertRaisesRegex(ValueError, "fee below"):
            self.launch(parent, transactions=(OrdinaryTx(10, 5, 1, 1, 0),))
        self.assertEqual(OrdinaryTx(10, 4, 1, 1, 0).accounting(3), (6, 6))
        self.assertEqual(OrdinaryTx(10, 10, 9_999, 0, 0).accounting(3), (0, 0))
        # The burn is twice the dust limit of the block, whatever that is.
        self.assertEqual(OrdinaryTx(100, 0, 1, 2, 0).accounting(10), (100, 40))
        with self.assertRaises(ValueError):  # conservation is not a fee rule
            self.launch(parent, transactions=(OrdinaryTx(10, 11, 1, 0, 0),))

    def test_relay_fee_is_one_rate_per_tip_times_cost(self):
        moving = P
        reserve = LAUNCH_BOOTSTRAP_RESERVE
        self.assertEqual(index_reference_subsidy(moving), (reserve >> 2) + 200)

        def tip(work=9, reference=9, reserve=reserve):
            acc = reference << 2
            return MonetaryState(reserve, moving_tail(moving, work, acc), work, acc)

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
        # The record is 92 bytes and holds no average of block cost.
        self.assertEqual(len(tip().to_bytes()), 92)
        self.assertFalse(hasattr(tip(), "ema_block_cost"))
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
