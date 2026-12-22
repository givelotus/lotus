"""Coin expiry: the lifespan fixed at creation, the expired-spend input and
the dust limit a block holds its native outputs to.

The cases and numbers follow lotusd's unit tests
(src/test/lotus_v2_tests.cpp: c17a_fee_backed_utxo_expiry_and_expired_spends
and signing_message_commits_to_each_input_kind; src/lotus_v2/test_monetary.cpp:
SubsidyIndexRules). The node pins behaviour there, not bytes, so there is no
shared byte vector for an expired spend."""
import unittest
from dataclasses import replace

from lotus_v2_reference import calibration as cal
from lotus_v2_reference.block import (
    Coin, OP_TRUE, PAYMENT_TX_PROFILE as TX, PAYMENT_VM, Parent, _complete_ordinary,
    block_dust_limit, branch_leaf, state_root, utxo_root)
from lotus_v2_reference.block_seal import Header, block_id
from lotus_v2_reference.coin import (
    MAIN_UTXO_LIFESPAN, REGTEST_UTXO_LIFESPAN, WORKED_UTXO_LIFESPAN, LifespanParams,
    coin_terms, expiration_height, fee_per_output, is_expired, lifespan_blocks)
from lotus_v2_reference.encoding import Output
from lotus_v2_reference.monetary import (
    LAUNCH_BOOTSTRAP_RESERVE, MonetaryState, indexed_dust_limit, indexed_rent_per_block,
    state_tail)
from lotus_v2_reference.signing import (
    EXPIRED_SPEND, EXPIRED_SPEND_INPUT_BYTES, Input, SigningError, Transaction, Witness,
    _input_wire, coins_root, decode_transaction, encode_transaction, identity_digests,
    signing_message, spends_coin)
from lotus_v2_reference.vm_context import authenticated_context

from _money import TOY_PROFILE, TOY_STATE

CHAIN = bytes(32)
BRANCH = (branch_leaf(OP_TRUE),)
PATH = ((0,),)
FINAL = 0xFFFFFFFF


def native(value):
    return Output(0, value, None, BRANCH, PATH)


def spend(txid, kind, index=0):
    if kind == 1:
        return Input(txid, index, FINAL, 1, 0, (Witness(OP_TRUE, (), ()),))
    return Input(txid, index, FINAL, kind)


class LifespanTests(unittest.TestCase):
    def test_network_parameters(self):
        # Mainnet and testnet: one year of 120-second blocks at least, about
        # 80 years at most. Regtest: 1,000 blocks at least.
        self.assertEqual(MAIN_UTXO_LIFESPAN, LifespanParams(262_980, 21_024_000, 1))
        self.assertEqual(MAIN_UTXO_LIFESPAN.min_blocks * 120, 36525 * 864)  # 365.25 days
        self.assertEqual(REGTEST_UTXO_LIFESPAN.min_blocks, 1_000)
        self.assertEqual(MAIN_UTXO_LIFESPAN.flat_rent, 1 << 32)
        for bad in ((0, 10, 1), (11, 10, 1), (1, 10, 0)):
            with self.assertRaises(ValueError):
                LifespanParams(*bad)

    def test_worked_lifespans(self):
        worked = WORKED_UTXO_LIFESPAN
        self.assertEqual(fee_per_output(1_000_000, 4), 250_000)
        self.assertEqual(fee_per_output(1_000_000, 0), 0)
        self.assertEqual(lifespan_blocks(worked, False, 0), 131_400)
        self.assertEqual(lifespan_blocks(worked, False, 50_000), 181_400)
        self.assertEqual(lifespan_blocks(worked, False, 1_000_000), 1_131_400)
        self.assertEqual(lifespan_blocks(worked, False, 50_000_000), 21_024_000)
        self.assertEqual(lifespan_blocks(worked, True, 0), 21_024_000)
        self.assertEqual(expiration_height(100, False, 0), 131_500)
        self.assertEqual(expiration_height(100, False, 500_000), 631_500)
        self.assertEqual(expiration_height(100, True, 0), 21_024_100)
        self.assertEqual(expiration_height((1 << 64) - 5, False, 0), (1 << 64) - 1)

    def test_lifespan_is_fixed_at_creation_by_the_rent_rate(self):
        main = MAIN_UTXO_LIFESPAN
        # At launch conditions each atom of fee share buys one block.
        self.assertEqual(coin_terms(10, False, 12_284, 2, main), (6_142, 10 + 262_980 + 6_142))
        # A coinbase pays no fee and its coins live the maximum.
        self.assertEqual(coin_terms(10, True, 0, 3, main), (0, 10 + 21_024_000))
        # Burn outputs are not coins: a transaction that creates none has no share.
        self.assertEqual(coin_terms(10, False, 500, 0, main), (0, 10 + 262_980))
        # Rent of 3 atoms and a bit per block: the lifetime rounds down.
        self.assertEqual(lifespan_blocks(main, False, 10, (3 << 32) + 1), 262_980 + 3)
        # Rent below one atom still counts.
        self.assertEqual(lifespan_blocks(main, False, 1, 1 << 22), 262_980 + 1024)
        # The largest rate buys nothing; the cap holds for any fee.
        self.assertEqual(lifespan_blocks(main, False, (1 << 64) - 1, (1 << 128) - 1), 262_980)
        self.assertEqual(lifespan_blocks(main, False, (1 << 64) - 1, 1), 21_024_000)
        with self.assertRaises(ValueError):
            lifespan_blocks(main, False, 1, 0)
        self.assertFalse(is_expired(131_410, 131_409))
        self.assertTrue(is_expired(131_410, 131_410))

    def test_the_rent_rate_of_a_launch_state(self):
        profile = cal.RECOMMENDED.profile()
        work = profile.genesis_work
        genesis = MonetaryState(LAUNCH_BOOTSTRAP_RESERVE, profile.genesis_tail, work,
                                work << profile.ref_shift)
        self.assertEqual(indexed_rent_per_block(profile, genesis), MAIN_UTXO_LIFESPAN.flat_rent)


class ExpiredSpendWireTests(unittest.TestCase):
    def test_the_input_is_41_bytes_and_carries_nothing(self):
        txid = bytes([0x11]) + bytes(31)
        tx = Transaction(0, (spend(txid, EXPIRED_SPEND),), (native(49_000),))
        for core in (False, True):
            wire = _input_wire(tx.inputs[0], TX, core)
            self.assertEqual(len(wire), EXPIRED_SPEND_INPUT_BYTES)
            self.assertEqual(wire, txid + bytes(4) + b"\xff" * 4 + b"\x04")
        raw = encode_transaction(tx, TX)
        decoded = decode_transaction(raw, TX)
        self.assertEqual(decoded, tx)
        self.assertEqual((decoded.inputs[0].flags, decoded.inputs[0].witnesses), (4, ()))
        self.assertTrue(spends_coin(decoded.inputs[0]))
        # A transaction of expired spends alone is an ordinary transaction:
        # version, lock and the two counts, then the 41-byte input.
        self.assertEqual(raw[16:16 + 41], _input_wire(tx.inputs[0], TX, False))
        base = tx.inputs[0]
        for bad in (replace(base, witnesses=(Witness(OP_TRUE, (), ()),)),
                    replace(base, sequence=5), replace(base, path_index=1),
                    replace(base, coinbase_data=b"x")):
            with self.assertRaisesRegex(SigningError, "expired spend carries no authorization"):
                encode_transaction(replace(tx, inputs=(bad,)), TX)
        # A non-final sequence does not decode either.
        nonfinal = raw[:16 + 36] + bytes(4) + raw[16 + 40:]
        with self.assertRaisesRegex(SigningError, "expired spend carries no authorization"):
            decode_transaction(nonfinal, TX)
        # Kind 5 is a read, which does not consume: alone it leaves no input.
        with self.assertRaisesRegex(SigningError, "transaction header"):
            decode_transaction(raw[:16 + 40] + b"\x05" + raw[16 + 41:], TX)
        # Kind 6 is not assigned.
        with self.assertRaisesRegex(SigningError, "input flags"):
            decode_transaction(raw[:16 + 40] + b"\x06" + raw[16 + 41:], TX)

    def test_a_signature_commits_to_the_kind_of_every_input(self):
        held = native(50_000)

        def make(other_kind):
            inputs = tuple(spend(bytes([0x31 + i]) + bytes(31), 1 if i == 0 else other_kind)
                           for i in range(2))
            return Transaction(0, inputs, (native(99_000),))

        both_scripts, one_expired = make(1), make(4)
        resolved = (held, held)
        self.assertNotEqual(signing_message(both_scripts, TX, CHAIN, resolved, 0, 0, 0),
                            signing_message(one_expired, TX, CHAIN, resolved, 0, 0, 0))
        self.assertNotEqual(identity_digests(both_scripts, TX, CHAIN).txid,
                            identity_digests(one_expired, TX, CHAIN).txid)
        # The expired coin is committed like any other spent coin.
        self.assertEqual(coins_root(both_scripts, resolved), coins_root(one_expired, resolved))
        with self.assertRaisesRegex(SigningError, "spend resolved coin"):
            coins_root(one_expired, (held, None))
        # An expired-spend input has nothing to sign with: no message exists for it.
        with self.assertRaisesRegex(SigningError, "signing mode or invocation index"):
            signing_message(one_expired, TX, CHAIN, resolved, 1, 0, 0)
        # The script of the other input still reads the expired coin.
        context, _ = authenticated_context(one_expired, TX, CHAIN, resolved, 0, 0)
        self.assertEqual(context.coin(1), held)
        self.assertEqual(context.input(1).flags, 4)


def _parent(table, money):
    genesis = Header(bytes(32), 0x207fffff, 1000, 0, 2, 134, 0, bytes(32), bytes(32))
    header = replace(genesis, height=1, time=1120, prev_id=block_id(CHAIN, genesis),
                     state_root=state_root(CHAIN, 1, utxo_root(table), money))
    return Parent(CHAIN, 1, 1120, header.state_root, money, header)


def _complete(tx, table, profile, money, height):
    return _complete_ordinary(tx, _parent(table, money), table, profile, height=height,
                              mtp=1120, maturity=2, vm_profile=PAYMENT_VM, tx_profile=TX,
                              block_cap=10**6)


class ExpiredSpendRuleTests(unittest.TestCase):
    def setUp(self):
        # Created at height 10 with no fee share: it expires at 131,410.
        self.coin = Coin(bytes([0x11]) + bytes(31), 0, 50_000, BRANCH[0], 10, 1000)
        self.assertEqual(self.coin.expiration_height, 131_410)
        self.table = {self.coin.key(): self.coin}
        self.money = TOY_STATE

    def tx(self, kind):
        return Transaction(0, (spend(self.coin.tx_id, kind),), (native(49_000),))

    def complete(self, kind, height):
        return _complete(self.tx(kind), self.table, TOY_PROFILE, self.money, height)

    def test_anyone_may_spend_from_the_expiry_height_and_the_owner_at_any_height(self):
        # One block before expiry: the owner may spend, a stranger may not.
        self.complete(1, 131_409)
        with self.assertRaisesRegex(ValueError, "bad-txns-input-not-expired"):
            self.complete(4, 131_409)
        # At the expiry height and after: both may. The stranger's transaction
        # takes the coin's whole value in, like any spend, and runs no script.
        for height in (131_410, 131_411, 10**9):
            owner, owner_cost, _ = self.complete(1, height)
            anyone, anyone_cost, spent = self.complete(4, height)
            self.assertEqual((anyone.native_inputs, anyone.native_outputs), (50_000, 49_000))
            self.assertEqual(owner.native_inputs - owner.native_outputs, 1_000)
            self.assertEqual(spent, [self.coin])
            self.assertEqual(anyone_cost, 0)
            self.assertGreater(owner_cost, 0)

    def test_an_expired_spend_needs_the_coin(self):
        with self.assertRaisesRegex(ValueError, "unresolved spend"):
            _complete(self.tx(4), {}, TOY_PROFILE, self.money, 131_410)

    def test_an_explicit_expiry_is_the_one_checked(self):
        paid = replace(self.coin, expiration=500_000)
        table = {paid.key(): paid}
        with self.assertRaisesRegex(ValueError, "bad-txns-input-not-expired"):
            _complete(self.tx(4), table, TOY_PROFILE, self.money, 499_999)
        _complete(self.tx(4), table, TOY_PROFILE, self.money, 500_000)


class BlockDustLimitTests(unittest.TestCase):
    """C14c: a native output of a block holds at least the dust limit read
    from the state the block's parent committed."""

    def setUp(self):
        self.profile = cal.RECOMMENDED.profile()
        work = self.profile.genesis_work
        self.genesis = MonetaryState(LAUNCH_BOOTSTRAP_RESERVE, self.profile.genesis_tail, work,
                                     work << self.profile.ref_shift)
        # A parent whose reference work is a quarter of its own work: the
        # tail doubles and the factor is sqrt(S / S_ref / 4).
        quarter = replace(self.genesis, ref_work_acc=(work // 4) << self.profile.ref_shift)
        self.quarter = replace(quarter, tail_subsidy=state_tail(self.profile, quarter))

    def test_the_limit_follows_the_parent_state(self):
        launch = self.profile.dust_limit
        self.assertEqual(indexed_dust_limit(self.profile, self.genesis), launch)
        self.assertEqual(block_dust_limit(self.profile, self.genesis), launch)
        self.assertEqual(self.quarter.tail_subsidy, 2 * self.profile.genesis_tail)
        # The node pins 299 for this state at a launch constant of 546.
        if launch == 546:
            self.assertEqual(block_dust_limit(self.profile, self.quarter), 299)
        self.assertLess(block_dust_limit(self.profile, self.quarter), launch)
        # Every profile follows the index: there is no constant dust limit.
        # The small test state's index is 1. With work at four times its
        # reference the tail doubles, the block pays 401 of a reference
        # subsidy of 201, and N = floor(floor(3^2 * 401 * 2 / 8) / 201) = 4:
        # the limit of 3 atoms falls to 2.
        self.assertEqual(block_dust_limit(TOY_PROFILE, TOY_STATE), TOY_PROFILE.dust_limit)
        lower = replace(TOY_STATE, tail_subsidy=400, prev_work=8)
        self.assertEqual(state_tail(TOY_PROFILE, lower), 400)
        self.assertEqual(block_dust_limit(TOY_PROFILE, lower), 2)

    def test_an_output_below_the_blocks_limit_is_invalid(self):
        coin = Coin(bytes([0x21]) + bytes(31), 0, 100_000, BRANCH[0], 0, 1000)
        table = {coin.key(): coin}

        def pay(value, money):
            tx = Transaction(0, (spend(coin.tx_id, 1),), (native(value), native(50_000)))
            return _complete(tx, table, self.profile, money, 2)

        for money in (self.genesis, self.quarter):
            limit = block_dust_limit(self.profile, money)
            pay(limit, money)
            with self.assertRaisesRegex(ValueError, "native output below dust limit"):
                pay(limit - 1, money)
        # The same output is valid under one parent and not under the other.
        between = block_dust_limit(self.profile, self.genesis) - 1
        pay(between, self.quarter)
        # A burn output may hold less, and a token output pays the token burn instead.
        burn = Output(2, 1, None, (bytes(32),), ())
        tx = Transaction(0, (spend(coin.tx_id, 1),), (burn, native(50_000)))
        _complete(tx, table, self.profile, self.genesis, 2)


if __name__ == "__main__":
    unittest.main()
