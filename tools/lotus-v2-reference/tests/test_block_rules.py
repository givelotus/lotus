"""Block order (C07), two-phase spends (C12), the coinbase pipeline (C17) and
the header history root a block commits, on short chains built on the regtest
genesis block and connected with `connect_complete_block`.

What each test expects is the rule as docs/lotus/consensus.md writes it:

- C07: the transactions of a block other than its coinbase are in strict
  ascending order of their ids, compared as unsigned little-endian 256-bit
  integers.
- C12: every spendable output of the block's ordinary transactions is
  registered, then every input is resolved against the parent's coins and
  those outputs. A missing coin, a second spend of an outpoint and an immature
  coinbase spend reject.
- C17: genesis creates no coins. Block h inserts the spendable coinbase
  outputs of block h - 1, which carry height h - 1 and the coinbase flag; its
  own enter at h + 1. Burn outputs never enter.

The coinbase maturity here is 2 blocks, so that a coinbase coin can be spent
three blocks into a chain. The real-block tests at the end read blocks a
regtest node mined (fixtures/regtest_node_blocks.json).
"""

import json
import unittest
from dataclasses import dataclass, replace
from itertools import permutations
from pathlib import Path

from lotus_v2_reference.block import (
    OP_TRUE, Coin, Parent, Payment, branch_leaf, check_transaction_order, complete_block_state,
    connect_complete_block, connect_ordinary_block, disconnect, empty_utxo_root, state_root,
    txid_order_key, utxo_root,
)
from lotus_v2_reference.block_seal import Header, block_id
from lotus_v2_reference.block_wire import (
    complete_transaction_root, decode_block_wire, encode_block_wire,
)
from lotus_v2_reference.encoding import Output, encode_compact_size
from lotus_v2_reference.header_context import HeaderChainProfile, parent_median_time
from lotus_v2_reference.header_history import Frontier
from lotus_v2_reference.monetary import MonetaryState, Profile
from lotus_v2_reference.regtest_genesis import (
    HEADER_VERSION, REGTEST_BITS, REGTEST_CHAIN_ID as CHAIN, REGTEST_GENESIS_TIME,
    REGTEST_POW_LIMIT, REGTEST_PROFILE, REGTEST_TX_PROFILE as TX, regtest_genesis,
)
from lotus_v2_reference.signing import (
    Input, Transaction, Witness, encode_transaction, identity_digests,
)

from _history import frontier_of
from _order import ordered_block, ordered_payments, payment_txid

HEADERS = HeaderChainProfile(CHAIN, HEADER_VERSION, REGTEST_GENESIS_TIME, REGTEST_BITS,
                             REGTEST_POW_LIMIT, 172_800, 120, retarget=False)
TARGET = 0x7FFFFF << (8 * 29)
BRANCH = branch_leaf(OP_TRUE)
MATURITY = 2
CLAIM = 1_000_000_000   # what these coinbases claim; far below the subsidy
FEE = 100_000           # far above the fee floor of a small payment
FIXTURE = Path(__file__).resolve().parents[1] / "fixtures" / "regtest_node_blocks.json"


def native(value, branch=BRANCH):
    return Output(0, value, None, (branch,), ((0,),))


def burn(value=0):
    return Output(2, value, None, (bytes(32),), ())


def spend(txid, index, *outputs):
    return Transaction(
        0, (Input(txid, index, 0xFFFFFFFF, 1, 0, (Witness(OP_TRUE, (), ()),)),), tuple(outputs))


def txid(tx):
    return identity_digests(tx, TX, CHAIN).txid


def le(tx):
    return txid_order_key(txid(tx))


@dataclass
class Tip:
    header: Header
    headers: list       # newest first, at most 11
    coins: dict
    money: MonetaryState
    history: Frontier   # over the blocks before this one
    pending: tuple = () # this block's coinbase coins

    @property
    def height(self):
        return self.header.height

    def parent(self, **changes):
        return replace(Parent(CHAIN, self.height, self.header.time, self.header.state_root,
                              self.money, self.header, self.history, self.pending), **changes)


def genesis_tip():
    genesis = regtest_genesis()
    return Tip(genesis.header, [genesis.header], {}, genesis.state, Frontier())


def coinbase(tip, *outputs):
    return Transaction(
        0, (Input(block_id(CHAIN, tip.header), tip.height + 1, 0xFFFFFFFF, 2, 0, (), None),),
        tuple(outputs) or (burn(),))


def _solve(header):
    while int.from_bytes(block_id(CHAIN, header), "little") > TARGET:
        header = replace(header, nonce=header.nonce + 1)
    return header


def _wire(tip, txs, root=bytes(32)):
    size = 138 + sum(len(raw) + len(encode_compact_size(len(raw)))
                     for raw in (encode_transaction(tx, TX) for tx in txs))
    header = _solve(Header(block_id(CHAIN, tip.header), REGTEST_BITS, tip.header.time + 1, 0,
                           HEADER_VERSION, size, tip.height + 1,
                           complete_transaction_root(txs, TX, CHAIN), root))
    return header, encode_block_wire(header, txs, TX)


def _rules(maturity):
    return dict(tx_profile=TX, block_cap=10**9, coinbase_maturity=maturity)


def preview(tip, txs, *, sort=True, maturity=MATURITY, parent=None):
    """What the block of `txs` on `tip` commits; nothing is changed."""
    txs = ordered_block(CHAIN, TX, *txs) if sort else tuple(txs)
    _, wire = _wire(tip, txs)
    return complete_block_state(wire, parent or tip.parent(), tip.headers, HEADERS,
                                tip.coins, tip.money, REGTEST_PROFILE, **_rules(maturity))


def mine(tip, txs, *, maturity=MATURITY):
    """Seal `txs` on `tip` and connect the block: the new tip and the result."""
    txs = ordered_block(CHAIN, TX, *txs)
    expected = preview(tip, txs, maturity=maturity)
    header, wire = _wire(tip, txs, expected.state_root)
    coins = dict(tip.coins)
    result = connect_complete_block(wire, tip.parent(), tip.headers, HEADERS, coins, tip.money,
                                    REGTEST_PROFILE, **_rules(maturity))
    assert result.state_root == expected.state_root == header.state_root
    return Tip(header, [header, *tip.headers][:11], coins, result.transition.state,
               result.history, result.pending_coinbase), result


def funded(blocks=2):
    """A chain of `blocks` coinbase-only blocks. With two, block 1's coinbase
    coin is in the tree and may be spent in block 3."""
    tip, coinbases = genesis_tip(), []
    for _ in range(blocks):
        cb = coinbase(tip, native(CLAIM))
        tip, _ = mine(tip, (cb,))
        coinbases.append(cb)
    return tip, coinbases


class CoinbasePipelineTests(unittest.TestCase):
    def test_block_one_inserts_nothing_and_block_two_inserts_block_ones_coinbase(self):
        g = genesis_tip()
        cb1 = coinbase(g, native(CLAIM))
        b1, r1 = mine(g, (cb1,))
        # Block 1: genesis created no coin, and block 1's own coinbase waits.
        self.assertEqual(b1.coins, {})
        self.assertEqual(r1.utxo_root, empty_utxo_root())
        (held,) = r1.pending_coinbase
        self.assertEqual((held.tx_id, held.index, held.value, held.coinbase,
                          held.creation_height, held.creation_parent_mtp),
                         (txid(cb1), 0, CLAIM, True, 1, REGTEST_GENESIS_TIME))
        # The state root still differs from the genesis block's: height,
        # monetary record and history root moved.
        self.assertNotEqual(r1.state_root, g.header.state_root)

        cb2 = coinbase(b1, native(CLAIM + 1))
        b2, r2 = mine(b1, (cb2,))
        # Block 2 holds block 1's coinbase coin, with block 1's height.
        self.assertEqual(list(b2.coins), [(txid(cb1), 0)])
        self.assertEqual(b2.coins[(txid(cb1), 0)], held)
        self.assertEqual(r2.utxo_root, utxo_root({held.key(): held}))
        self.assertEqual([(c.tx_id, c.creation_height) for c in r2.pending_coinbase],
                         [(txid(cb2), 2)])

    def test_coinbase_with_a_burn_and_several_outputs(self):
        g = genesis_tip()
        outputs = (burn(), native(CLAIM, bytes([1]) * 32), native(CLAIM + 1, bytes([2]) * 32),
                   native(CLAIM + 2, bytes([3]) * 32))
        cb1 = coinbase(g, *outputs)
        b1, r1 = mine(g, (cb1,))
        # The burn output is never a coin; the others keep their indexes.
        self.assertEqual([(c.index, c.value) for c in r1.pending_coinbase],
                         [(1, CLAIM), (2, CLAIM + 1), (3, CLAIM + 2)])
        self.assertTrue(all(c.coinbase and c.creation_height == 1 for c in r1.pending_coinbase))
        b2, _ = mine(b1, (coinbase(b1),))
        self.assertEqual(sorted(b2.coins), [(txid(cb1), 1), (txid(cb1), 2), (txid(cb1), 3)])
        self.assertNotIn((txid(cb1), 0), b2.coins)

    def test_coinbase_with_no_spendable_output(self):
        g = genesis_tip()
        b1, r1 = mine(g, (coinbase(g, burn(), burn()),))
        self.assertEqual(r1.pending_coinbase, ())
        b2, r2 = mine(b1, (coinbase(b1),))
        self.assertEqual(b2.coins, {})
        self.assertEqual((r1.utxo_root, r2.utxo_root), (empty_utxo_root(), empty_utxo_root()))

    def test_coin_tree_root_does_not_depend_on_the_blocks_own_coinbase(self):
        tip, (cb1, _) = funded()
        payment = spend(txid(cb1), 0, native(CLAIM - FEE))
        first = preview(tip, (coinbase(tip, native(CLAIM)), payment))
        second = preview(tip, (coinbase(tip, native(CLAIM + 7), native(CLAIM, bytes(32))),
                               payment))
        third = preview(tip, (coinbase(tip), payment))
        # Same ordinary transactions on the same parent: one coin tree root,
        # whatever the coinbase pays.
        self.assertEqual(first.utxo_root, second.utxo_root)
        self.assertEqual(first.utxo_root, third.utxo_root)
        self.assertNotEqual(first.pending_coinbase, second.pending_coinbase)
        self.assertEqual(third.pending_coinbase, ())
        # The next block's root does depend on which of them was mined.
        one, _ = mine(tip, (coinbase(tip, native(CLAIM)), payment))
        other, _ = mine(tip, (coinbase(tip, native(CLAIM + 7)), payment))
        self.assertNotEqual(preview(one, (coinbase(one),)).utxo_root,
                            preview(other, (coinbase(other),)).utxo_root)

    def test_maturity_counts_from_the_coinbases_own_block(self):
        g = genesis_tip()
        cb1 = coinbase(g, native(CLAIM))
        b1, _ = mine(g, (cb1,))
        payment = spend(txid(cb1), 0, native(CLAIM - FEE))
        # Height 2: the coin entered the tree in this block and is one block
        # old, so it resolves and is immature.
        with self.assertRaisesRegex(ValueError, "coinbase maturity or future coin"):
            preview(b1, (coinbase(b1), payment))
        preview(b1, (coinbase(b1), payment), maturity=1)
        b2, _ = mine(b1, (coinbase(b1),))
        # Height 3 = 1 + 2.
        b3, _ = mine(b2, (coinbase(b2), payment))
        self.assertNotIn((txid(cb1), 0), b3.coins)
        self.assertEqual(b3.coins[(txid(payment), 0)].creation_height, 3)

    def test_a_spend_of_the_blocks_own_coinbase_names_no_coin(self):
        tip, _ = funded()
        cb = coinbase(tip, native(CLAIM))
        for maturity in (0, MATURITY):
            with self.assertRaisesRegex(ValueError, "unresolved spend"):
                preview(tip, (cb, spend(txid(cb), 0, native(CLAIM - FEE))), maturity=maturity)

    def test_disconnect_takes_the_parents_coinbase_back_out(self):
        tip, (cb1, cb2) = funded()
        payment = spend(txid(cb1), 0, native(CLAIM - FEE))
        after, result = mine(tip, (coinbase(tip, native(CLAIM)), payment))
        self.assertEqual(sorted(after.coins), sorted([(txid(cb2), 0), (txid(payment), 0)]))
        coins = dict(after.coins)
        self.assertEqual(disconnect(result.undo, coins), tip.money)
        # The parent's tree again, and its coinbase coin pending again.
        self.assertEqual(coins, tip.coins)
        self.assertNotIn((txid(cb2), 0), coins)
        self.assertEqual(result.undo.prior_pending_coinbase, tip.pending)
        self.assertEqual([c.tx_id for c in tip.pending], [txid(cb2)])
        # The block connects again from the restored state.
        again, _ = mine(Tip(tip.header, tip.headers, coins, tip.money, tip.history,
                            result.undo.prior_pending_coinbase),
                        (coinbase(tip, native(CLAIM)), payment))
        self.assertEqual(again.header.state_root, after.header.state_root)

    def test_the_parents_coinbase_coins_are_checked(self):
        g = genesis_tip()
        b1, r1 = mine(g, (coinbase(g, native(CLAIM)),))
        (coin,) = r1.pending_coinbase
        txs = (coinbase(b1),)
        for wrong in (replace(coin, creation_height=2), replace(coin, coinbase=False)):
            with self.assertRaisesRegex(ValueError, "parent coinbase coin"):
                preview(b1, txs, parent=b1.parent(pending_coinbase=(wrong,)))
        # Leaving them out gives another coin tree, which the sealed root rejects.
        self.assertNotEqual(preview(b1, txs, parent=b1.parent(pending_coinbase=())).utxo_root,
                            preview(b1, txs).utxo_root)
        # The genesis block hands over nothing.
        with self.assertRaisesRegex(ValueError, "genesis creates no coins"):
            preview(g, (coinbase(g),),
                    parent=g.parent(pending_coinbase=(replace(coin, creation_height=0),)))

    def test_the_payment_model_holds_its_coinbase_for_the_next_block(self):
        g = genesis_tip()
        first = connect_ordinary_block(
            (Payment(bytes(32), 0, CLAIM, "coinbase", BRANCH),), g.parent(), g.coins, g.money,
            REGTEST_PROFILE, candidate_height=1, parent_mtp=g.header.time, block_cap=0)
        self.assertEqual((g.coins, first.utxo_root), ({}, empty_utxo_root()))
        (held,) = first.pending_coinbase
        self.assertEqual((held.coinbase, held.creation_height), (True, 1))
        header = replace(g.header, height=1, state_root=first.state_root)
        parent = Parent(CHAIN, 1, header.time, first.state_root, first.transition.state, header,
                        first.history, first.pending_coinbase)
        coins = {}
        second = connect_ordinary_block(
            (Payment(bytes(32), 0, CLAIM, "coinbase", BRANCH),), parent, coins, parent.monetary,
            REGTEST_PROFILE, candidate_height=2, parent_mtp=header.time, block_cap=0)
        self.assertEqual(coins, {held.key(): held})
        self.assertEqual(disconnect(second.undo, coins), parent.monetary)
        self.assertEqual((coins, second.undo.prior_pending_coinbase), ({}, (held,)))


class OrderTests(unittest.TestCase):
    def test_ids_are_compared_as_little_endian_integers(self):
        low_first_byte = bytes([0x01]) + bytes(30) + bytes([0x09])
        high_first_byte = bytes([0x09]) + bytes(30) + bytes([0x01])
        # Byte order puts 01..09 first; the last byte is the most significant.
        self.assertLess(low_first_byte, high_first_byte)
        self.assertGreater(txid_order_key(low_first_byte), txid_order_key(high_first_byte))
        check_transaction_order([high_first_byte, low_first_byte])
        with self.assertRaisesRegex(ValueError, "transaction order"):
            check_transaction_order([low_first_byte, high_first_byte])
        with self.assertRaisesRegex(ValueError, "duplicate transaction id"):
            check_transaction_order([low_first_byte, low_first_byte])
        check_transaction_order([])
        check_transaction_order([low_first_byte])
        with self.assertRaisesRegex(ValueError, "transaction identity"):
            check_transaction_order([bytes(31)])

    def test_a_block_out_of_order_is_rejected(self):
        tip, (cb1, cb2, _) = funded(3)
        a = spend(txid(cb1), 0, native(CLAIM - FEE))
        b = spend(txid(cb2), 0, native(CLAIM - FEE))
        low, high = sorted((a, b), key=le)
        cb = coinbase(tip)
        accepted = preview(tip, (cb, low, high), sort=False)
        with self.assertRaisesRegex(ValueError, "transaction order"):
            preview(tip, (cb, high, low), sort=False)
        # The transaction root is the same for both orders: it commits the set.
        self.assertEqual(complete_transaction_root((cb, low, high), TX, CHAIN),
                         complete_transaction_root((cb, high, low), TX, CHAIN))
        # The coinbase is first whatever its id.
        self.assertEqual(preview(tip, (cb, low, high)).state_root, accepted.state_root)
        for other in (coinbase(tip, native(CLAIM + n)) for n in range(64)):
            preview(tip, (other, low, high), sort=False)
            if le(other) > le(high):
                break
        else:
            self.fail("no coinbase with a greater id found")

    def test_the_payment_model_is_ordered_too(self):
        funding = [Coin(bytes([tag]) + bytes(31), 0, 50_000, BRANCH, 0, 1000)
                   for tag in (0x71, 0x72)]
        coins = {coin.key(): coin for coin in funding}
        money, profile = MonetaryState(9, 200, 9, 9 << 2), Profile(
            boot_shift=70, dust_limit=3, genesis_tail=200, genesis_work=9, ref_shift=2,
            index_tail=200)
        chain = bytes(range(32))
        parent = Parent(chain, 5, 2000, state_root(chain, 5, utxo_root(coins), money), money)
        low, high = ordered_payments(chain, BRANCH, *(Payment(c.tx_id, 0, 40_000)
                                                      for c in funding))

        def connect(*payments):
            return connect_ordinary_block(payments, parent, dict(coins), money, profile,
                                          candidate_height=6, parent_mtp=2000, block_cap=100)

        connect(low, high)
        with self.assertRaisesRegex(ValueError, "transaction order"):
            connect(high, low)


class TwoPhaseTests(unittest.TestCase):
    def _descending(self, funding_txid, length):
        """`length` payments, each spending the one before, whose ids descend:
        the block holds them in the reverse of the order they spend in."""
        for extra in range(1, 100_000):
            chain = [spend(funding_txid, 0, native(CLAIM - FEE - extra))]
            for n in range(1, length):
                chain.append(spend(txid(chain[-1]), 0, native(CLAIM - (n + 1) * FEE - extra)))
            keys = [le(tx) for tx in chain]
            if all(a > b for a, b in zip(keys, keys[1:])):
                return chain
        raise AssertionError("no descending chain found")

    def test_a_child_before_its_parent_is_accepted(self):
        tip, (cb1, cb2) = funded()
        parent, child = self._descending(txid(cb1), 2)
        cb = coinbase(tip)
        self.assertEqual(ordered_block(CHAIN, TX, cb, parent, child), (cb, child, parent))
        after, result = mine(tip, (cb, parent, child))
        # The parent's output was created and spent in the block: it never
        # entered the tree. The child's output and block 2's coinbase did.
        self.assertEqual(sorted(after.coins), sorted([(txid(child), 0), (txid(cb2), 0)]))
        self.assertEqual(result.utxo_root, utxo_root(after.coins))
        self.assertNotIn((txid(parent), 0), [step.coin.key() for step in result.undo.steps])
        # The fee of each is its own: the child's coin carries the child's fee.
        self.assertEqual(after.coins[(txid(child), 0)].fee_per_output, FEE)
        with self.assertRaisesRegex(ValueError, "transaction order"):
            preview(tip, (cb, parent, child), sort=False)
        coins = dict(after.coins)
        disconnect(result.undo, coins)
        self.assertEqual(coins, tip.coins)

    def test_a_chain_of_three_in_reverse(self):
        tip, (cb1, cb2) = funded()
        a, b, c = self._descending(txid(cb1), 3)
        cb = coinbase(tip)
        after, result = mine(tip, (cb, a, b, c))
        self.assertEqual(sorted(after.coins), sorted([(txid(c), 0), (txid(cb2), 0)]))
        self.assertEqual(after.coins[(txid(c), 0)].creation_height, 3)
        # One order is the block; every other order of the three rejects.
        for order in permutations((a, b, c)):
            if order == (c, b, a):
                self.assertEqual(preview(tip, (cb, *order), sort=False).state_root,
                                 result.state_root)
            else:
                with self.assertRaisesRegex(ValueError, "transaction order"):
                    preview(tip, (cb, *order), sort=False)
        coins = dict(after.coins)
        disconnect(result.undo, coins)
        self.assertEqual(coins, tip.coins)

    def test_a_parent_before_its_child_is_accepted_when_the_ids_ascend(self):
        tip, (cb1, _) = funded()
        for extra in range(1, 1000):
            parent = spend(txid(cb1), 0, native(CLAIM - FEE - extra))
            child = spend(txid(parent), 0, native(CLAIM - 2 * FEE - extra))
            if le(parent) < le(child):
                break
        after, _ = mine(tip, (coinbase(tip), parent, child))
        self.assertIn((txid(child), 0), after.coins)
        self.assertNotIn((txid(parent), 0), after.coins)

    def test_a_missing_coin_and_a_second_spend_reject(self):
        tip, (cb1, cb2, _) = funded(3)
        cb = coinbase(tip)
        with self.assertRaisesRegex(ValueError, "unresolved spend"):
            preview(tip, (cb, spend(bytes([9]) * 32, 0, native(CLAIM))))
        # Two transactions spend one coin of the parent's set.
        first = spend(txid(cb1), 0, native(CLAIM - FEE))
        second = spend(txid(cb1), 0, native(CLAIM - 2 * FEE))
        with self.assertRaisesRegex(ValueError, "unresolved spend"):
            preview(tip, (cb, first, second))
        # Two transactions spend one output of the block.
        x = spend(txid(first), 0, native(CLAIM - 2 * FEE))
        y = spend(txid(first), 0, native(CLAIM - 3 * FEE))
        with self.assertRaisesRegex(ValueError, "unresolved spend"):
            preview(tip, (cb, first, x, y))
        # One transaction that names the same outpoint twice is no
        # transaction at all: it is refused where it is encoded.
        witness = (Witness(OP_TRUE, (), ()),)
        twice = Transaction(0, (Input(txid(cb1), 0, 0xFFFFFFFF, 1, 0, witness),
                                Input(txid(cb1), 0, 0xFFFFFFFF, 1, 0, witness)),
                            (native(2 * CLAIM - FEE),))
        with self.assertRaisesRegex(ValueError, "repeated outpoint"):
            preview(tip, (cb, twice))
        # Each of them alone is a valid block, and so are two spends of two coins.
        preview(tip, (cb, first))
        preview(tip, (cb, first, x))
        preview(tip, (cb, first, spend(txid(cb2), 0, native(CLAIM - FEE))))

    def test_an_output_on_an_occupied_outpoint_rejects(self):
        tip, (cb1, _) = funded()
        payment = spend(txid(cb1), 0, native(CLAIM - FEE))
        occupied = Coin(txid(payment), 0, CLAIM, BRANCH, 1, REGTEST_GENESIS_TIME)
        coins = dict(tip.coins)
        coins[occupied.key()] = occupied
        # A parent whose tree already holds the outpoint the payment creates.
        root = state_root(CHAIN, tip.height, utxo_root(coins), tip.money, tip.history.root(CHAIN))
        header = replace(tip.header, state_root=root)
        held = Tip(header, [header, *tip.headers[1:]], coins, tip.money, tip.history, tip.pending)
        with self.assertRaisesRegex(ValueError, "created outpoint already occupied"):
            preview(held, (coinbase(held), payment))
        # Spending the occupant in the same block does not free the outpoint.
        with self.assertRaisesRegex(ValueError, "created outpoint already occupied"):
            preview(held, (coinbase(held), payment,
                           spend(txid(payment), 0, native(CLAIM - FEE))))

    def test_the_payment_model_resolves_in_two_phases(self):
        funding = Coin(bytes([0x71]) + bytes(31), 0, 90_000, BRANCH, 0, 1000)
        coins = {funding.key(): funding}
        money, profile = MonetaryState(9, 200, 9, 9 << 2), Profile(
            boot_shift=70, dust_limit=3, genesis_tail=200, genesis_work=9, ref_shift=2,
            index_tail=200)
        chain = bytes(range(32))
        parent = Parent(chain, 5, 2000, state_root(chain, 5, utxo_root(coins), money), money)

        def connect(*payments):
            live = dict(coins)
            return live, connect_ordinary_block(
                payments, parent, live, money, profile, candidate_height=6, parent_mtp=2000,
                block_cap=100)

        for extra in range(1, 1000):
            first = Payment(funding.tx_id, 0, 80_000 - extra)
            second = Payment(payment_txid(chain, first, BRANCH), 0, 70_000 - extra)
            third = Payment(payment_txid(chain, second, BRANCH), 0, 60_000 - extra)
            ids = [txid_order_key(payment_txid(chain, p, BRANCH)) for p in (first, second, third)]
            if ids[0] > ids[1] > ids[2]:
                break
        else:
            self.fail("no descending chain found")
        live, connected = connect(third, second, first)
        # Only the last output is a coin; the two between never were.
        self.assertEqual(list(live), [(payment_txid(chain, third, BRANCH), 0)])
        self.assertEqual(len(connected.undo.steps), 2)
        self.assertEqual(disconnect(connected.undo, live), money)
        self.assertEqual(live, coins)
        with self.assertRaisesRegex(ValueError, "transaction order"):
            connect(first, second, third)
        # A second spend of the funding coin, and a spend of nothing.
        rival = Payment(funding.tx_id, 0, 79_000)
        with self.assertRaisesRegex(ValueError, "unresolved spend"):
            connect(*ordered_payments(chain, BRANCH, first, rival))
        with self.assertRaisesRegex(ValueError, "unresolved spend"):
            connect(third)


class HistoryRootTests(unittest.TestCase):
    def test_a_block_commits_the_history_of_the_blocks_before_it(self):
        g = genesis_tip()
        b1, r1 = mine(g, (coinbase(g, native(CLAIM)),))
        b2, r2 = mine(b1, (coinbase(b1, native(CLAIM)),))
        b3, r3 = mine(b2, (coinbase(b2, native(CLAIM)),))
        # Each ancestor's leaf carries its median time past.
        ancestors = [(g.header, parent_median_time(HEADERS, g.header, g.headers)),
                     (b1.header, parent_median_time(HEADERS, b1.header, b1.headers)),
                     (b2.header, parent_median_time(HEADERS, b2.header, b2.headers))]
        for count, result in ((1, r1), (2, r2), (3, r3)):
            expected = frontier_of(CHAIN, ancestors[:count])
            self.assertEqual(result.history, expected)
            self.assertEqual(result.history_root, expected.root(CHAIN))
            self.assertNotEqual(result.history_root, bytes(32))
        self.assertEqual(r3.state_root, state_root(CHAIN, 3, r3.utxo_root, r3.transition.state,
                                                   r3.history_root))
        # The zero root is no longer what a block after genesis commits.
        self.assertNotEqual(r3.state_root,
                            state_root(CHAIN, 3, r3.utxo_root, r3.transition.state))
        self.assertEqual(b3.header.state_root, r3.state_root)

    def test_a_wrong_parent_history_is_rejected(self):
        g = genesis_tip()
        b1, _ = mine(g, (coinbase(g),))
        b2, _ = mine(b1, (coinbase(b1),))
        txs = (coinbase(b2),)
        with self.assertRaisesRegex(ValueError, "parent history"):
            preview(b2, txs, parent=b2.parent(history=Frontier()))
        with self.assertRaisesRegex(ValueError, "parent history"):
            preview(b2, txs, parent=b2.parent(history=b1.history))
        # The right count over other blocks is not what the parent committed.
        other = frontier_of(CHAIN, [(b1.header, 1), (g.header, 2)])
        with self.assertRaisesRegex(ValueError, "parent state root"):
            preview(b2, txs, parent=b2.parent(history=other))

    def test_a_header_with_the_zero_history_root_is_rejected(self):
        g = genesis_tip()
        txs = (coinbase(g, native(CLAIM)),)
        computed = preview(g, txs)
        zero = state_root(CHAIN, 1, computed.utxo_root, computed.transition.state)
        _, wire = _wire(g, txs, zero)
        with self.assertRaisesRegex(ValueError, "child commitments"):
            connect_complete_block(wire, g.parent(), g.headers, HEADERS, {}, g.money,
                                   REGTEST_PROFILE, **_rules(MATURITY))


class NodeBlockTests(unittest.TestCase):
    """Blocks a regtest node mined, with the node's own list of their ids."""

    @classmethod
    def setUpClass(cls):
        cls.blocks = json.loads(FIXTURE.read_text())["blocks"]

    def _decoded(self, entry):
        return decode_block_wire(bytes.fromhex(entry["wire"]), TX, CHAIN)

    def test_the_references_ids_are_the_nodes(self):
        for entry in self.blocks:
            with self.subTest(height=entry["height"]):
                ids = [txid(tx) for tx in self._decoded(entry).transactions]
                # The node prints an id as the bytes the reference hashes, and
                # orders ids by those bytes read least significant first.
                self.assertEqual([i.hex() for i in ids], entry["txids"])
                self.assertEqual([txid_order_key(i) for i in ids],
                                 [int.from_bytes(bytes.fromhex(printed), "little")
                                  for printed in entry["txids"]])

    def test_the_nodes_blocks_are_in_the_references_order(self):
        several = 0
        for entry in self.blocks:
            with self.subTest(height=entry["height"]):
                ids = [txid(tx) for tx in self._decoded(entry).transactions[1:]]
                check_transaction_order(ids)
                self.assertEqual(ids, sorted(ids, key=txid_order_key))
                self.assertEqual(entry["txids"][1:],
                                 sorted(entry["txids"][1:], key=lambda printed: int.from_bytes(bytes.fromhex(printed), "little")))
                several += len(ids) > 1
        self.assertGreaterEqual(several, 4)

    def test_byte_order_would_reject_a_block_the_node_mined(self):
        (entry,) = [e for e in self.blocks if e["holds"] == "byte order disagrees"]
        block = self._decoded(entry)
        first, second = (txid(tx) for tx in block.transactions[1:])
        self.assertGreater(first, second)
        self.assertLess(txid_order_key(first), txid_order_key(second))
        # The same block with the two exchanged has the same header and is
        # the copy the node refuses with tx-ordering.
        cb, a, b = block.transactions
        swapped = encode_block_wire(block.header, (cb, b, a), TX)
        self.assertEqual(len(swapped), len(bytes.fromhex(entry["wire"])))
        with self.assertRaisesRegex(ValueError, "transaction order"):
            decode_block_wire(swapped, TX, CHAIN)

    def test_the_node_puts_children_before_their_parents(self):
        expected = {"child before parent": 1, "chain of three in reverse": 2}
        for entry in self.blocks:
            if entry["holds"] not in expected:
                continue
            with self.subTest(holds=entry["holds"]):
                txs = self._decoded(entry).transactions
                position = {txid(tx): n for n, tx in enumerate(txs)}
                early = sum(1 for n, tx in enumerate(txs[1:], start=1)
                            if any(position.get(inp.prev_txid, -1) > n for inp in tx.inputs))
                self.assertEqual(early, expected[entry["holds"]])


if __name__ == "__main__":
    unittest.main()
