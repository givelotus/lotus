"""Coinbase pipelining (C17, D13, P02), two-phase resolution (C12) and the
history root in StateRoot (C26), checked against connect_complete_block.

Expectations are derived from the spec text:

- C17: block h's UtxoRoot inserts block h-1's spendable coinbase outputs
  (height h-1, coinbase 1) with block h's ordinary effects; block h's own
  coinbase outputs enter at h+1. Genesis inserts its spendable outputs
  directly. Burn outputs never enter UtxoRoot.
- C12: phase 1 inserts the parent's coinbase outputs and registers every
  spendable ordinary output of the block; phase 2 resolves every spend
  against PreBlockUTXOSet | BlockCreatedOutputs, rejecting missing outpoints,
  duplicate spends, immature coinbase spends and coins with
  expiration_height != 0 && expiration_height <= h.
- C03/C26/P02: MonetaryState is 56 bytes at genesis and 88 bytes, with the
  HeaderHistoryRoot over blocks 0..h-1, at every h >= 1.

The funding coin in the genesis set is a module fixture, not genesis issuance.
"""

import unittest
from dataclasses import dataclass, replace
from itertools import permutations

from lotus_v2_reference.asert import Parent as AsertParent, compact_decode, required_bits
from lotus_v2_reference.block import (
    OP_TRUE, PAYMENT_TX_PROFILE as TX, Coin, Parent, branch_leaf, complete_block_state,
    connect_complete_block, disconnect, empty_utxo_root, genesis_coins,
    monetary_record, state_root, tagged, utxo_root,
)
from lotus_v2_reference.block_cost import BlockCostProfile
from lotus_v2_reference.block_seal import Header, block_id
from lotus_v2_reference.block_wire import complete_transaction_root, encode_block_wire
from lotus_v2_reference.dev_genesis import DEVELOPMENT_GENESIS as PROFILE
from lotus_v2_reference.encoding import Output, encode_compact_size
from lotus_v2_reference.header_context import HeaderChainProfile
from lotus_v2_reference.header_history import (
    NULL_HASH, HeaderHistoryFrontier, frontier_from_ids, internal_hash, leaf_hash,
    count_binding, verify_inclusion,
)
from lotus_v2_reference.monetary import MonetaryState
from lotus_v2_reference.signing import Input, Transaction, Witness, encode_transaction, identity_digests

CHAIN = bytes(32)
COST = BlockCostProfile(1, 1, 1, 1)  # explicit unit schedule, not launch values
BITS = 0x207FFFFF
POW_LIMIT = (1 << 256) - 1
HP = HeaderChainProfile(CHAIN, 2, 1000, BITS, POW_LIMIT, 172800, 120)
BRANCH = branch_leaf(OP_TRUE)
FUNDING = bytes([7]) + bytes(31)
FUNDING_VALUE = 4 * 10**18
FEE = 10**15  # funds the coinbase deductions and burn floor of these blocks


def native(value, branch=BRANCH):
    return Output(0, value, None, (branch,), ((0,),))


def burn(value=0):
    return Output(2, value, None, (bytes(32),), ())


def spend(txid, index, *outputs):
    return Transaction(0, (Input(txid, index, 0xFFFFFFFF, 1, 0, (Witness(OP_TRUE, (), ()),)),),
                       tuple(outputs))


def txid(tx):
    return identity_digests(tx, TX, CHAIN).txid


@dataclass(frozen=True)
class LifespanCoin(Coin):
    """A coin whose lifespan is set directly rather than from its fee, so the
    expiry boundary is a few blocks away. Expiry counts from creation_height."""

    lifespan: int = 0

    @property
    def expiration_height(self) -> int:
        return self.creation_height + self.lifespan


def with_lifespan(coin, lifespan):
    return LifespanCoin(coin.tx_id, coin.index, coin.value, coin.branch, coin.creation_height,
                        coin.creation_parent_mtp, coin.coinbase, coin.output,
                        coin.fee_per_output, lifespan=lifespan)


@dataclass
class Tip:
    header: Header
    history: list
    coins: dict
    money: MonetaryState
    frontier: HeaderHistoryFrontier
    pending: tuple = ()

    def parent(self):
        return Parent(CHAIN, self.header.height, self.header.time, self.header.state_root,
                      self.money, self.header, self.frontier)


def genesis_tip(funding=None, time=1000):
    money = MonetaryState(9, 94, 2, 4)  # prev_work 2 is the work of BITS
    coin = funding or Coin(FUNDING, 0, FUNDING_VALUE, BRANCH, 0, 0)
    coins = {coin.key(): coin}
    header = Header(bytes(32), BITS, time, 0, 2, 134, 0, bytes(32),
                    state_root(CHAIN, 0, utxo_root(coins), money))
    return Tip(header, [header], coins, money, HeaderHistoryFrontier(CHAIN))


def coinbase(tip, *outputs):
    parent_id = block_id(CHAIN, tip.header)
    return Transaction(0, (Input(parent_id, tip.header.height + 1, 0xFFFFFFFF, 2, 0, (), None),),
                       tuple(outputs) or (burn(),))


def frames(txs):
    return tuple(len(encode_compact_size(len(encode_transaction(t, TX)))) for t in txs)


def child_bits(tip):
    target = required_bits(AsertParent(tip.header.time, tip.header.height), t0=HP.genesis_time,
                           genesis_target=compact_decode(BITS, POW_LIMIT), spacing=120,
                           half_life=172800, pow_limit=POW_LIMIT)
    return target


def ctor(txs):
    """Coinbase first, then the ordinary transactions in CTOR order (C07)."""
    return (txs[0], *sorted(txs[1:], key=txid))


def preview(tip, txs, *, pending=None, maturity=2, sort=True):
    txs = ctor(txs) if sort else tuple(txs)
    return complete_block_state(
        txs, frames(txs), child_bits(tip), tip.parent(), tip.history, HP, tip.coins,
        tip.money, PROFILE, COST, block_cap=10**6, coinbase_maturity=maturity,
        parent_coinbase=tip.pending if pending is None else pending)


def mine(tip, txs, *, time=None, pending=None, maturity=2):
    """Seal ``txs`` on ``tip`` and connect them; returns the new tip and result."""
    txs = ctor(txs)
    expected, _ = preview(tip, txs, pending=pending, maturity=maturity)
    size = 138 + sum(len(encode_transaction(t, TX)) + f for t, f in zip(txs, frames(txs)))
    header = Header(block_id(CHAIN, tip.header), child_bits(tip),
                    tip.header.time + 120 if time is None else time, 0, 2, size,
                    tip.header.height + 1, complete_transaction_root(txs, TX, CHAIN),
                    expected.state_root)
    target = compact_decode(header.bits, POW_LIMIT)
    while int.from_bytes(block_id(CHAIN, header), "little") > target:
        header = replace(header, nonce=header.nonce + 1)
    coins = dict(tip.coins)
    result = connect_complete_block(
        encode_block_wire(header, txs, TX), tip.parent(), tip.history, HP, coins, tip.money,
        PROFILE, COST, block_cap=10**6, coinbase_maturity=maturity,
        parent_coinbase=tip.pending if pending is None else pending)
    assert result.state_root == expected.state_root
    nxt = Tip(header, [header, *tip.history][:11], coins,
              MonetaryState.from_bytes(result.monetary_bytes), result.frontier,
              result.pending_coinbase)
    return nxt, result


def wallet(tip):
    """The one non-coinbase funding/change coin in the tip's set."""
    found = [c for c in tip.coins.values() if not c.coinbase and c.branch == BRANCH
             and c.value > 10**12]
    assert len(found) == 1
    return found[0]


def pay(tip, *extra):
    """A fee-paying spend of the wallet coin so each block funds its coinbase."""
    coin = wallet(tip)
    spent = sum(o.value for o in extra)
    return spend(coin.tx_id, coin.index, native(coin.value - FEE - spent), *extra)


class CoinbasePipelineTests(unittest.TestCase):
    def test_coinbase_with_burn_and_several_outputs_enters_at_next_block(self):
        g = genesis_tip()
        outputs = (burn(5), native(1000, bytes([1]) * 32), native(2000, bytes([2]) * 32),
                   native(3000, bytes([3]) * 32))
        cb1 = coinbase(g, *outputs)
        b1, r1 = mine(g, (cb1, pay(g)))
        # Block 1's own coinbase is not in UtxoRoot(1).
        self.assertFalse(any(c.coinbase for c in b1.coins.values()))
        self.assertEqual(r1.utxo_root, utxo_root(b1.coins))
        # Held for block 2: spendable outputs 1..3 only, height 1, coinbase 1,
        # creation_parent_mtp = block 1's parent MTP (genesis time).
        self.assertEqual([c.index for c in r1.pending_coinbase], [1, 2, 3])
        self.assertEqual([c.value for c in r1.pending_coinbase], [1000, 2000, 3000])
        for coin in r1.pending_coinbase:
            self.assertEqual((coin.tx_id, coin.creation_height, coin.coinbase,
                              coin.creation_parent_mtp), (txid(cb1), 1, True, 1000))
        # UtxoRoot(1) is invariant to block 1's coinbase; StateRoot is not.
        other, _ = preview(g, (coinbase(g, native(7)), pay(g)))
        self.assertEqual(other.utxo_root, r1.utxo_root)
        self.assertNotEqual(other.state_root, r1.state_root)

        cb2 = coinbase(b1, native(10))
        b2, r2 = mine(b1, (cb2, pay(b1)))
        inserted = {k: c for k, c in b2.coins.items() if c.coinbase}
        self.assertEqual(sorted(inserted), [(txid(cb1), 1), (txid(cb1), 2), (txid(cb1), 3)])
        self.assertNotIn((txid(cb1), 0), b2.coins)  # the burn never enters
        self.assertNotIn((txid(cb2), 0), b2.coins)  # block 2's own coinbase waits
        self.assertEqual([c.creation_height for c in inserted.values()], [1, 1, 1])
        self.assertEqual(r2.pending_coinbase[0].creation_height, 2)
        # Disconnecting block 2 takes block 1's coinbase back out of the tree.
        coins = dict(b2.coins)
        self.assertEqual(disconnect(r2.undo, coins), b1.money)
        self.assertEqual(coins, b1.coins)

    def test_pipelined_coinbase_maturity_counts_from_its_own_block(self):
        g = genesis_tip()
        cb1 = coinbase(g, native(1000))
        b1, _ = mine(g, (cb1, pay(g)))
        # Height 2: 2 < 1 + 2, immature under maturity 2.
        with self.assertRaisesRegex(ValueError, "coinbase maturity or future coin"):
            preview(b1, (coinbase(b1), pay(b1), spend(txid(cb1), 0, native(500))))
        # Maturity 1 makes it spendable at height 2 = 1 + 1.
        preview(b1, (coinbase(b1), pay(b1), spend(txid(cb1), 0, native(500))),
                maturity=1)
        b2, _ = mine(b1, (coinbase(b1), pay(b1)))
        b3, _ = mine(b2, (coinbase(b2), pay(b2), spend(txid(cb1), 0, native(500))))
        self.assertNotIn((txid(cb1), 0), b3.coins)

    def test_coins_carry_the_parent_median_time_not_the_parent_time(self):
        g = genesis_tip()
        b1, _ = mine(g, (coinbase(g), pay(g)), time=1001)
        b2, _ = mine(b1, (coinbase(b1), pay(b1)), time=1500)
        cb3 = coinbase(b2, native(1000))
        b3, r3 = mine(b2, (cb3, pay(b2)), time=1600)
        # MTP over (1500, 1001, 1000) is 1001; the parent's own time is 1500.
        self.assertEqual(wallet(b3).creation_parent_mtp, 1001)
        self.assertEqual(r3.pending_coinbase[0].creation_parent_mtp, 1001)
        # The coinbase coin keeps block 3's context when block 4 inserts it.
        b4, _ = mine(b3, (coinbase(b3), pay(b3)))
        self.assertEqual(b4.coins[(txid(cb3), 0)].creation_parent_mtp, 1001)
        self.assertEqual(b4.coins[(txid(cb3), 0)].creation_height, 3)

    def test_same_block_coinbase_spend_is_unresolved(self):
        g = genesis_tip()
        cb1 = coinbase(g, native(1000))
        with self.assertRaisesRegex(ValueError, "unresolved spend"):
            preview(g, (cb1, pay(g), spend(txid(cb1), 0, native(1))), maturity=0)

    def test_parent_coinbase_set_is_checked(self):
        g = genesis_tip()
        cb1 = coinbase(g, native(1000))
        b1, r1 = mine(g, (cb1, pay(g)))
        coin = r1.pending_coinbase[0]
        with self.assertRaisesRegex(ValueError, "parent coinbase coin metadata"):
            preview(b1, (coinbase(b1), pay(b1)), pending=(replace(coin, creation_height=2),))
        with self.assertRaisesRegex(ValueError, "parent coinbase coin metadata"):
            preview(b1, (coinbase(b1), pay(b1)), pending=(replace(coin, coinbase=False),))
        with self.assertRaisesRegex(ValueError, "burn output cannot enter UtxoRoot"):
            preview(b1, (coinbase(b1), pay(b1)),
                    pending=(replace(coin, output=burn(coin.value)),))
        # Omitting it yields a different UtxoRoot, so the sealed root rejects.
        self.assertNotEqual(preview(b1, (coinbase(b1), pay(b1)), pending=())[0].utxo_root,
                            preview(b1, (coinbase(b1), pay(b1)))[0].utxo_root)
        # A genesis parent hands over nothing: its outputs are already in its root.
        with self.assertRaisesRegex(ValueError, "genesis coinbase outputs"):
            preview(g, (coinbase(g), pay(g)), pending=(replace(coin, creation_height=0),))

    def test_expiry_boundary(self):
        # expiration_height == h rejects; h + 1 is still spendable.
        for lifespan, ok in ((1, False), (2, True)):
            funding = LifespanCoin(FUNDING, 0, FUNDING_VALUE, BRANCH, 0, 0, False, None,
                                   lifespan=lifespan)
            g = genesis_tip(funding)
            txs = (coinbase(g), spend(FUNDING, 0, native(FUNDING_VALUE - FEE)))
            if ok:
                preview(g, txs)
            else:
                with self.assertRaisesRegex(ValueError, "expired coin"):
                    preview(g, txs)

    def test_coinbase_lifespan_counts_from_its_own_block(self):
        g = genesis_tip()
        cb1 = coinbase(g, native(1000))
        b1, r1 = mine(g, (cb1, pay(g)))
        # Lifespan 2 from height 1 expires at 3, although it was inserted at 2.
        for lifespan, ok in ((2, False), (3, True)):
            pending = (with_lifespan(r1.pending_coinbase[0], lifespan),)
            b2, _ = mine(b1, (coinbase(b1), pay(b1)), pending=pending)
            txs = (coinbase(b2), pay(b2), spend(txid(cb1), 0, native(500)))
            if ok:
                preview(b2, txs)
            else:
                with self.assertRaisesRegex(ValueError, "expired coin"):
                    preview(b2, txs)


class TwoPhaseResolutionTests(unittest.TestCase):
    def _reverse_chain(self, g):
        """A spends funding, B spends A, C spends B, with txid(C) < txid(B) < txid(A)."""
        for extra in range(1, 4000):
            a = spend(FUNDING, 0, native(FUNDING_VALUE - FEE - extra))
            b = spend(txid(a), 0, native(FUNDING_VALUE - 2 * FEE - extra))
            c = spend(txid(b), 0, native(FUNDING_VALUE - 3 * FEE - extra))
            if txid(c) < txid(b) < txid(a):
                return a, b, c
        raise AssertionError("no reverse-ordered chain found")

    def test_in_block_spend_chain_in_reverse_order(self):
        g = genesis_tip()
        a, b, c = self._reverse_chain(g)
        cb = coinbase(g)
        b1, r1 = mine(g, (cb, c, b, a))
        # Only C's output survives; A's and B's were created and consumed in-block.
        self.assertEqual(sorted(b1.coins), [(txid(c), 0)])
        self.assertEqual(b1.coins[(txid(c), 0)].creation_height, 1)
        self.assertEqual(ctor((cb, a, b, c)), (cb, c, b, a))
        # CTOR fixes the body order; every other order rejects.
        for order in permutations((a, b, c)):
            if order == (c, b, a):
                self.assertEqual(preview(g, (cb, *order), sort=False)[0].state_root,
                                 r1.state_root)
            else:
                with self.assertRaisesRegex(ValueError, "transactions not in CTOR order"):
                    preview(g, (cb, *order), sort=False)
        # Undo restores the funding coin.
        coins = dict(b1.coins)
        disconnect(r1.undo, coins)
        self.assertEqual(coins, g.coins)

    def test_ctor_order_is_strict_and_lexicographic(self):
        g = genesis_tip()
        a = spend(FUNDING, 0, native(FUNDING_VALUE - FEE))
        b = spend(FUNDING, 0, native(FUNDING_VALUE - 2 * FEE))
        low, high = sorted((a, b), key=txid)
        # Lexicographic over the 32 bytes, byte 0 first.
        self.assertLess(txid(low), txid(high))
        with self.assertRaisesRegex(ValueError, "transactions not in CTOR order"):
            preview(g, (coinbase(g), high, low), sort=False)
        with self.assertRaisesRegex(ValueError, "transactions not in CTOR order"):
            complete_transaction_root((coinbase(g), high, low), TX, CHAIN)
        complete_transaction_root((coinbase(g), low, high), TX, CHAIN)
        # The coinbase is outside the ordering: it is always first.
        self.assertEqual(preview(g, (coinbase(g), pay(g)), sort=False)[0].utxo_root,
                         preview(g, (coinbase(g), pay(g)))[0].utxo_root)

    def test_missing_and_duplicate_spends(self):
        g = genesis_tip()
        with self.assertRaisesRegex(ValueError, "unresolved spend"):
            preview(g, (coinbase(g), spend(bytes([9]) * 32, 0, native(5))))
        first = spend(FUNDING, 0, native(FUNDING_VALUE - FEE))
        second = spend(FUNDING, 0, native(FUNDING_VALUE - 2 * FEE))
        with self.assertRaisesRegex(ValueError, "duplicate spend"):
            preview(g, (coinbase(g), first, second))
        # Two transactions spending the same in-block output also conflict.
        mid = spend(FUNDING, 0, native(FUNDING_VALUE - FEE))
        x = spend(txid(mid), 0, native(FUNDING_VALUE - 2 * FEE))
        y = spend(txid(mid), 0, native(FUNDING_VALUE - 3 * FEE))
        with self.assertRaisesRegex(ValueError, "duplicate spend"):
            preview(g, (coinbase(g), mid, x, y))

    def test_created_outpoint_collision_rejects_in_phase_one(self):
        # A block output colliding with an existing coin rejects even though
        # the existing coin is spent by the same block.
        a = spend(FUNDING, 0, native(FUNDING_VALUE - FEE))
        occupied = Coin(txid(a), 0, 5, BRANCH, 0, 0)
        g = genesis_tip()
        g.coins[occupied.key()] = occupied
        g.header = replace(g.header, state_root=state_root(CHAIN, 0, utxo_root(g.coins), g.money))
        g.history = [g.header]
        with self.assertRaisesRegex(ValueError, "created outpoint already occupied"):
            preview(g, (coinbase(g), a, spend(txid(a), 0, native(5 - 4))))


class GenesisAndHistoryTests(unittest.TestCase):
    def test_burn_only_genesis_creates_no_coins(self):
        headline = Transaction(0, (Input(bytes(32), 0, 0xFFFFFFFF, 2, 0, (), b"headline"),),
                               (burn(),))
        self.assertEqual(genesis_coins(headline, CHAIN), {})
        self.assertEqual(utxo_root(genesis_coins(headline, CHAIN)), empty_utxo_root())
        money = MonetaryState(9, 94, 2, 4)
        self.assertEqual(len(monetary_record(0, money)), 56)
        self.assertEqual(state_root(CHAIN, 0, empty_utxo_root(), money),
                         tagged("Lotus/v2/state", bytes([0]) + CHAIN + bytes(8)
                                + empty_utxo_root() + bytes([56]) + money.to_bytes()))
        # A spendable genesis output enters at height 0, coinbase 1, MTP 0.
        funded = replace(headline, outputs=(burn(), native(0)))
        coins = genesis_coins(funded, CHAIN)
        self.assertEqual(list(coins), [(txid(funded), 1)])
        coin = coins[(txid(funded), 1)]
        self.assertEqual((coin.creation_height, coin.creation_parent_mtp, coin.coinbase),
                         (0, 0, True))

    def test_state_root_history_widths(self):
        money = MonetaryState(9, 94, 2, 4)
        root = empty_utxo_root()
        history = bytes([1]) * 32
        with self.assertRaisesRegex(ValueError, "genesis history root must be null"):
            state_root(CHAIN, 0, root, money, history)
        self.assertEqual(state_root(CHAIN, 0, root, money, NULL_HASH),
                         state_root(CHAIN, 0, root, money))
        for bad in (None, NULL_HASH):
            with self.assertRaises(ValueError):
                state_root(CHAIN, 1, root, money, bad)
        self.assertEqual(len(monetary_record(1, money, history)), 88)
        self.assertEqual(state_root(CHAIN, 1, root, money, history),
                         tagged("Lotus/v2/state", bytes([0]) + CHAIN + (1).to_bytes(8, "little")
                                + root + bytes([88]) + money.to_bytes() + history))

    def test_connected_block_commits_history_over_blocks_before_it(self):
        g = genesis_tip()
        b1, r1 = mine(g, (coinbase(g), pay(g)))
        b2, r2 = mine(b1, (coinbase(b1), pay(b1)))
        ids = [block_id(CHAIN, g.header), block_id(CHAIN, b1.header)]
        self.assertEqual(r1.history_root, frontier_from_ids(CHAIN, ids[:1]).root())
        self.assertEqual(r2.history_root, frontier_from_ids(CHAIN, ids).root())
        self.assertEqual(r2.state_root, state_root(CHAIN, 2, r2.utxo_root,
                                                   r2.transition.state, r2.history_root))
        # A wrong parent frontier fails the parent's state root.
        wrong = frontier_from_ids(CHAIN, [bytes([3]) * 32])
        with self.assertRaisesRegex(ValueError, "parent state root"):
            complete_block_state((coinbase(b1), pay(b1)), (1, 1), child_bits(b1),
                                 replace(b1.parent(), frontier=wrong), b1.history, HP,
                                 b1.coins, b1.money, PROFILE, COST, block_cap=10**6,
                                 parent_coinbase=b1.pending)
        with self.assertRaisesRegex(ValueError, "parent history frontier count"):
            complete_block_state((coinbase(b1), pay(b1)), (1, 1), child_bits(b1),
                                 replace(b1.parent(), frontier=HeaderHistoryFrontier(CHAIN)),
                                 b1.history, HP, b1.coins, b1.money, PROFILE, COST,
                                 block_cap=10**6, parent_coinbase=b1.pending)

    def test_frontier_matches_padded_tree_and_proofs(self):
        def naive(ids, start, size, count):
            if start >= count:
                return NULL_HASH
            if size == 1:
                return leaf_hash(CHAIN, start, ids[start])
            half = size // 2
            level = half.bit_length() - 1
            return internal_hash(CHAIN, level, naive(ids, start, half, count),
                                 naive(ids, start + half, half, count))

        def proof(ids, leaf, depth, count):
            return tuple(naive(ids, ((leaf >> k) ^ 1) << k, 1 << k, count) for k in range(depth))

        ids = [bytes([i, 0x77]) + bytes(30) for i in range(20)]
        frontier = HeaderHistoryFrontier(CHAIN)
        self.assertEqual(frontier.root(), NULL_HASH)
        for count in range(1, 21):
            frontier = frontier.append(ids[count - 1])
            depth = (count.bit_length() - 1 if count & (count - 1) == 0
                     else count.bit_length())
            root = count_binding(CHAIN, count, naive(ids, 0, 1 << depth, count))
            self.assertEqual(frontier.root(), root)
            for leaf in range(count):
                siblings = proof(ids, leaf, depth, count)
                self.assertTrue(verify_inclusion(CHAIN, leaf, count, ids[leaf], siblings, root))
                self.assertFalse(verify_inclusion(CHAIN, leaf, count + 1, ids[leaf],
                                                  siblings, root))
        # Count 6 written out as section 3.2 folds it.
        six = frontier_from_ids(CHAIN, ids[:6])
        p2 = internal_hash(CHAIN, 1, internal_hash(CHAIN, 0, leaf_hash(CHAIN, 0, ids[0]),
                                                   leaf_hash(CHAIN, 1, ids[1])),
                           internal_hash(CHAIN, 0, leaf_hash(CHAIN, 2, ids[2]),
                                         leaf_hash(CHAIN, 3, ids[3])))
        p1 = internal_hash(CHAIN, 0, leaf_hash(CHAIN, 4, ids[4]), leaf_hash(CHAIN, 5, ids[5]))
        self.assertEqual(six.peaks[2], p2)
        self.assertEqual(six.peaks[1], p1)
        acc = internal_hash(CHAIN, 1, p1, NULL_HASH)
        self.assertEqual(six.root(), count_binding(CHAIN, 6, internal_hash(CHAIN, 2, p2, acc)))


if __name__ == "__main__":
    unittest.main()
