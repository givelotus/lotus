"""C16a: a transaction's per-asset totals are capped at MAX_MONEY = 2^62.

The input values and the output values of one transaction, each taken per
asset (native XPI, and every token ID separately), total at most 2^62. Totals
over several transactions are not limited."""
import unittest
from dataclasses import replace

from lotus_v2_reference.block import (
    Coin, OP_TRUE, PAYMENT_TX_PROFILE as TX, PAYMENT_VM, Parent, _complete_ordinary,
    asset_totals, branch_leaf, state_root, utxo_root)
from lotus_v2_reference.block_seal import Header, block_id
from lotus_v2_reference.dev_genesis import DEVELOPMENT_GENESIS
from lotus_v2_reference.encoding import Output
from lotus_v2_reference.monetary import (
    INT64_MAX, MAX_MONEY, MonetaryState, OrdinaryTx, advance, asset_total)
from lotus_v2_reference.signing import Input, Transaction, Witness

CHAIN = bytes(32)
BRANCH = (branch_leaf(OP_TRUE),)
PATH = ((0,),)
A, B = bytes([0xA1]) * 32, bytes([0xB2]) * 32


def native(value, *, burn=False):
    return Output(2, value, None, (bytes(32),), ()) if burn else Output(0, value, None, BRANCH, PATH)


def token(token_id, value, *, burn=False):
    return (Output(3, value, token_id, (bytes(32),), ()) if burn
            else Output(1, value, token_id, BRANCH, PATH))


class AssetTotalTests(unittest.TestCase):
    def test_single_amounts_and_running_totals(self):
        self.assertEqual(asset_total(0, MAX_MONEY, "x"), MAX_MONEY)
        self.assertEqual(asset_total(MAX_MONEY - 1, 1, "x"), MAX_MONEY)
        with self.assertRaisesRegex(ValueError, "amount above MAX_MONEY"):
            asset_total(0, MAX_MONEY + 1, "x")
        with self.assertRaisesRegex(ValueError, "transaction total above MAX_MONEY"):
            asset_total(MAX_MONEY, 1, "x")
        # The reason for the cap: both sides of a conservation check, and
        # their difference, fit a signed 64-bit integer.
        self.assertLessEqual(MAX_MONEY, INT64_MAX)
        self.assertGreater(MAX_MONEY + MAX_MONEY, INT64_MAX)

    def test_two_inputs_of_the_cap_of_one_token_are_invalid(self):
        with self.assertRaisesRegex(ValueError, "token inputs: transaction total above MAX_MONEY"):
            asset_totals([token(A, MAX_MONEY), token(A, MAX_MONEY)], [token(A, 1)])
        # One input of exactly the cap is in range.
        totals = asset_totals([token(A, MAX_MONEY)], [token(A, MAX_MONEY)])
        self.assertEqual(totals[2], {A: MAX_MONEY})

    def test_token_outputs_one_past_the_cap_are_invalid_and_the_cap_is_valid(self):
        spent = [token(A, MAX_MONEY)]
        with self.assertRaisesRegex(ValueError, "token outputs: transaction total above MAX_MONEY"):
            asset_totals(spent, [token(A, MAX_MONEY - 5), token(A, 6)])
        totals = asset_totals(spent, [token(A, MAX_MONEY - 5), token(A, 5)])
        self.assertEqual(totals[3], {A: MAX_MONEY})
        # Burn outputs count towards the output total.
        with self.assertRaisesRegex(ValueError, "token outputs: transaction total above MAX_MONEY"):
            asset_totals(spent, [token(A, MAX_MONEY), token(A, 1, burn=True)])
        asset_totals(spent, [token(A, MAX_MONEY - 1), token(A, 1, burn=True)])

    def test_a_mint_cannot_push_the_output_total_past_the_cap(self):
        # The transaction spends 2^62 - 10 of the token and creates outputs of
        # 2^62 + 1: the 11 units a mint would have to authorize put the output
        # total past the cap, so the transaction is invalid whatever the mint
        # authorizes. Minting up to the cap exactly is in range.
        spent = [token(A, MAX_MONEY - 10)]
        with self.assertRaisesRegex(ValueError, "token outputs: transaction total above MAX_MONEY"):
            asset_totals(spent, [token(A, MAX_MONEY - 10), token(A, 11)])
        totals = asset_totals(spent, [token(A, MAX_MONEY - 10), token(A, 10)])
        self.assertEqual(totals[3][A] - totals[2][A], 10)
        # A mint from nothing: no inputs of the token at all.
        with self.assertRaisesRegex(ValueError, "token outputs"):
            asset_totals([], [token(A, MAX_MONEY), token(A, 1)])
        asset_totals([], [token(A, MAX_MONEY)])

    def test_each_asset_is_capped_separately(self):
        # The cap is per asset: native XPI and two tokens may each be at the
        # cap in one transaction.
        full = [native(MAX_MONEY), token(A, MAX_MONEY), token(B, MAX_MONEY)]
        self.assertEqual(asset_totals(full, full),
                         (MAX_MONEY, MAX_MONEY, {A: MAX_MONEY, B: MAX_MONEY}, {A: MAX_MONEY, B: MAX_MONEY}))

    def test_native_totals(self):
        with self.assertRaisesRegex(ValueError, "native inputs: transaction total above MAX_MONEY"):
            asset_totals([native(MAX_MONEY), native(MAX_MONEY)], [native(1)])
        with self.assertRaisesRegex(ValueError, "native outputs: transaction total above MAX_MONEY"):
            asset_totals([native(MAX_MONEY)], [native(MAX_MONEY - 5), native(6)])
        with self.assertRaisesRegex(ValueError, "native outputs: transaction total above MAX_MONEY"):
            asset_totals([native(MAX_MONEY)], [native(MAX_MONEY), native(1, burn=True)])
        with self.assertRaisesRegex(ValueError, "native outputs: amount above MAX_MONEY"):
            asset_totals([native(MAX_MONEY)], [native(MAX_MONEY + 1)])
        self.assertEqual(asset_totals([native(MAX_MONEY)], [native(MAX_MONEY - 5), native(5)])[:2],
                         (MAX_MONEY, MAX_MONEY))


class TransactionValidationTests(unittest.TestCase):
    """The same rule through the complete ordinary-transaction check."""

    def complete(self, coins, outputs, profile=DEVELOPMENT_GENESIS):
        money = MonetaryState(9, 94, 2, 4)
        genesis = Header(bytes(32), 0x207fffff, 1000, 0, 2, 134, 0, bytes(32), bytes(32))
        table = {coin.key(): coin for coin in coins}
        header = replace(genesis, height=1, time=1120, prev_id=block_id(CHAIN, genesis),
                         state_root=state_root(CHAIN, 1, utxo_root(table), money))
        parent = Parent(CHAIN, 1, 1120, header.state_root, money, header)
        spend = Transaction(0, tuple(Input(coin.tx_id, coin.index, 0xffffffff, 1, 0,
                                           (Witness(OP_TRUE, (), ()),)) for coin in coins), outputs)
        return _complete_ordinary(spend, parent, table, profile, height=2, mtp=1120,
                                  maturity=2, vm_profile=PAYMENT_VM, tx_profile=TX, block_cap=10**6)

    @staticmethod
    def coin(n, value, token_id=None):
        output = None if token_id is None else token(token_id, value)
        return Coin(bytes([n]) + bytes(31), 0, value, BRANCH[0], 0, 1000, output=output)

    def test_native(self):
        fee = 10_000
        with self.assertRaisesRegex(ValueError, "native inputs: transaction total above MAX_MONEY"):
            self.complete([self.coin(1, MAX_MONEY), self.coin(2, MAX_MONEY)], (native(1000),))
        with self.assertRaisesRegex(ValueError, "native inputs: transaction total above MAX_MONEY"):
            self.complete([self.coin(1, MAX_MONEY), self.coin(2, 1)], (native(1000),))
        record, _, _ = self.complete([self.coin(1, MAX_MONEY - 1), self.coin(2, 1)],
                                     (native(MAX_MONEY - fee),))
        self.assertEqual((record.native_inputs, record.native_outputs), (MAX_MONEY, MAX_MONEY - fee))

    def test_no_byte_fee_in_a_block_on_a_profile_with_an_index_tail(self):
        # A transaction that pays nothing: refused by the development
        # profile's byte fee, valid where the byte fee is relay policy. The
        # token burn (C14a) is owed on both.
        indexed = replace(DEVELOPMENT_GENESIS, index_tail=200)
        coin = self.coin(1, 100_000)
        with self.assertRaisesRegex(ValueError, "native fee below byte or token-output floor"):
            self.complete([coin], (native(100_000),))
        record, _, _ = self.complete([coin], (native(100_000),), indexed)
        self.assertEqual(record.native_inputs - record.native_outputs, 0)
        burn = 2 * indexed.dust_limit
        held = self.coin(2, 5, A)
        with self.assertRaisesRegex(ValueError, "native fee below byte or token-output floor"):
            self.complete([coin, held], (native(100_000 - burn + 1), token(A, 5)), indexed)
        self.complete([coin, held], (native(100_000 - burn), token(A, 5)), indexed)

    def test_token(self):
        funding = self.coin(9, 100_000)
        change = native(50_000)
        with self.assertRaisesRegex(ValueError, "token inputs: transaction total above MAX_MONEY"):
            self.complete([funding, self.coin(1, MAX_MONEY, A), self.coin(2, MAX_MONEY, A)],
                          (change, token(A, MAX_MONEY)))
        with self.assertRaisesRegex(ValueError, "token outputs: transaction total above MAX_MONEY"):
            self.complete([funding, self.coin(1, MAX_MONEY, A)],
                          (change, token(A, MAX_MONEY), token(A, 1)))
        record, _, _ = self.complete([funding, self.coin(1, MAX_MONEY - 7, A), self.coin(2, 7, A)],
                                     (change, token(A, MAX_MONEY - 1), token(A, 1)))
        self.assertEqual(record.token_outputs, 2)


class BlockTotalTests(unittest.TestCase):
    def test_block_fees_may_exceed_the_cap_across_transactions(self):
        # Five transactions, each inside the cap, pay 5 * (2^62 - 1) atoms of
        # fees between them: more than 2^62, and more than a u64. The block is
        # valid; half is burned and the coinbase may claim the other half.
        profile = replace(DEVELOPMENT_GENESIS, index_tail=200)
        parent = MonetaryState(9, 94, 2, 4)
        fee = MAX_MONEY - 1
        txs = tuple(OrdinaryTx(MAX_MONEY, 1, 300, 0, 0) for _ in range(5))
        total = 5 * fee
        self.assertGreater(total, 1 << 64)
        common = dict(work=2, transactions=txs, coinbase_native_burn=0, coinbase_bytes=101,
                      tx_frame_prefix_bytes=4, account_block_cost=0, enforce_block_cost=0,
                      block_size_limit=32_000_000)
        transition = advance(profile, parent, coinbase_native_outputs=0, **common)
        self.assertEqual(transition.total_fees, total)
        self.assertEqual(transition.burned_fees, (total + 1) // 2)
        self.assertEqual(transition.required_underclaim, 0)
        # The whole entitlement, subsidy plus the unburned half, is claimable.
        claim = transition.subsidy + total // 2
        full = advance(profile, parent, coinbase_native_outputs=claim, **common)
        self.assertEqual(full.actual_underclaim, 0)
        with self.assertRaisesRegex(ValueError, "coinbase overclaim"):
            advance(profile, parent, coinbase_native_outputs=claim + 1, **common)
