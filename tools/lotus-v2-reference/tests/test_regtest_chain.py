"""Blocks on the regtest genesis block: the coinbase claim, the bootstrap and
the tail under a target that never changes. Reference connector only; not a
block accepted by lotusd."""

import unittest
from dataclasses import replace

from lotus_v2_reference.block import (
    OP_TRUE, OP_TRUE_COST, PAYMENT_TX_PROFILE, Coin, Parent, Payment, branch_leaf,
    connect_ordinary_block, disconnect, empty_utxo_root, state_root, utxo_root,
)
from lotus_v2_reference.block_seal import block_id
from lotus_v2_reference.encoding import Output
from lotus_v2_reference.header_history import Frontier
from lotus_v2_reference.regtest_genesis import (
    REGTEST_CHAIN_ID, REGTEST_GENESIS_WORK, REGTEST_PROFILE, regtest_genesis,
)
from lotus_v2_reference.signing import Input, Transaction, identity_digests

XPI = 10**6
BRANCH = branch_leaf(OP_TRUE)
TAIL = 2_400_000 * XPI
RESERVE = 42_000_000_000_000 * XPI
# The first block's subsidy: reserve >> 22 plus the tail, 12,413,580.322265 XPI.
FIRST_SUBSIDY = (RESERVE >> 22) + TAIL
FUNDING_TX = bytes([0x71]) + bytes(31)


def _parent(coins=None):
    """The regtest genesis block as a parent. With `coins`, the same block
    committing a coin set that holds them (genesis itself creates no coin)."""
    genesis = regtest_genesis()
    header = genesis.header
    if coins:
        header = replace(header, state_root=state_root(
            REGTEST_CHAIN_ID, 0, utxo_root(coins), genesis.state))
    return Parent(REGTEST_CHAIN_ID, 0, header.time, header.state_root, genesis.state, header)


def _connect(transactions, parent, coins, cap=0):
    return connect_ordinary_block(
        transactions, parent, coins, parent.monetary, REGTEST_PROFILE,
        candidate_height=parent.height + 1, parent_mtp=parent.time, block_cap=cap,
    )


def _coinbase(value):
    return Payment(bytes(32), 0, value, "coinbase", BRANCH)


class RegtestChainTests(unittest.TestCase):
    def test_the_first_coinbase_claims_the_subsidy_and_no_more(self):
        parent = _parent()
        self.assertEqual(FIRST_SUBSIDY, 12_413_580_322_265)
        coins = {}
        with self.assertRaisesRegex(ValueError, "coinbase overclaims"):
            _connect((_coinbase(FIRST_SUBSIDY + 1),), parent, coins)
        self.assertEqual(coins, {})
        connected = _connect((_coinbase(FIRST_SUBSIDY),), parent, coins)
        transition = connected.transition
        self.assertEqual((transition.subsidy, transition.bootstrap_issued), (FIRST_SUBSIDY, RESERVE >> 22))
        self.assertEqual((transition.required_underclaim, transition.actual_underclaim), (0, 0))
        self.assertEqual(transition.spendable_supply_delta, FIRST_SUBSIDY)
        # The coinbase names the parent's block id and the block's height.
        expected = Transaction(
            0, (Input(block_id(REGTEST_CHAIN_ID, parent.header), 1, 0xFFFFFFFF, 2, 0, (), None),),
            (Output(0, FIRST_SUBSIDY, None, (BRANCH,), ((0,),)),))
        txid = identity_digests(expected, PAYMENT_TX_PROFILE, REGTEST_CHAIN_ID).txid
        # The coinbase's coin is not in block 1's coin tree: it waits for
        # block 2 (C17). Block 1 inserts nothing, since genesis creates no coin.
        self.assertEqual(coins, {})
        self.assertEqual(connected.utxo_root, empty_utxo_root())
        (coin,) = connected.pending_coinbase
        self.assertEqual((coin.tx_id, coin.value, coin.coinbase, coin.creation_height),
                         (txid, FIRST_SUBSIDY, True, 1))
        # Claiming less is allowed; what is not claimed is not issued.
        less = _connect((_coinbase(1),), parent, {})
        self.assertEqual(less.transition.actual_underclaim, FIRST_SUBSIDY - 1)
        # Undo restores the genesis state.
        restored = disconnect(connected.undo, coins)
        self.assertEqual((coins, restored), ({}, parent.monetary))

    def test_the_bootstrap_decays_and_the_tail_does_not_move(self):
        state = regtest_genesis().state
        height, coins, header = 0, {}, regtest_genesis().header
        reserve = RESERVE
        history, pending = Frontier(), ()
        for _ in range(5):
            parent = Parent(REGTEST_CHAIN_ID, height, header.time,
                            state_root(REGTEST_CHAIN_ID, height, utxo_root(coins), state,
                                       history.root(REGTEST_CHAIN_ID)), state,
                            replace(header, height=height), history, pending)
            parent = replace(parent, header=replace(parent.header, state_root=parent.state_root))
            payment = reserve >> 22
            connected = _connect((_coinbase(payment + TAIL),), parent, coins)
            reserve -= payment
            state = connected.transition.state
            height += 1
            # Each block commits the history of the blocks before it and
            # hands its coinbase's coin to the next.
            history, pending = connected.history, connected.pending_coinbase
            self.assertEqual(history.count, height)
            self.assertEqual(len(coins), height - 1)
            self.assertEqual(connected.transition.subsidy, payment + TAIL)
            self.assertEqual((state.bootstrap_reserve, state.tail_subsidy, state.prev_work,
                              state.ref_work_acc),
                             (reserve, TAIL, REGTEST_GENESIS_WORK, REGTEST_GENESIS_WORK << 19))
        # Five coinbases: four in the tree, the last waiting for block 6.
        self.assertEqual(len(coins), 4)
        self.assertEqual(sorted(coin.creation_height for coin in coins.values()), [1, 2, 3, 4])
        self.assertEqual([coin.creation_height for coin in pending], [5])

    def test_one_coinbase_first_and_immature_until_maturity(self):
        parent = _parent()
        coins = {}
        with self.assertRaisesRegex(ValueError, "coinbase is not an ordinary transaction"):
            _connect((_coinbase(1), _coinbase(1)), parent, coins)
        self.assertEqual(coins, {})
        # A parent without a header cannot carry a coinbase: there is no
        # block id for it to name.
        with self.assertRaisesRegex(ValueError, "coinbase is not an ordinary transaction"):
            _connect((_coinbase(1),), replace(parent, header=None), coins)
        expected = Transaction(
            0, (Input(block_id(REGTEST_CHAIN_ID, parent.header), 1, 0xFFFFFFFF, 2, 0, (), None),),
            (Output(0, 20_000, None, (BRANCH,), ((0,),)),))
        txid = identity_digests(expected, PAYMENT_TX_PROFILE, REGTEST_CHAIN_ID).txid
        # A block's own coinbase coin is not in the set its spends resolve
        # against, so a spend of it names a coin that does not exist.
        with self.assertRaisesRegex(ValueError, "unresolved spend"):
            _connect((_coinbase(20_000), Payment(txid, 0, 10_000)), parent, coins, OP_TRUE_COST)
        self.assertEqual(coins, {})

    def test_the_coinbase_claims_half_of_the_fees(self):
        funding = Coin(FUNDING_TX, 3, 50_000, BRANCH, 0, regtest_genesis().header.time, False)
        seed = {funding.key(): funding}
        parent = _parent(seed)
        self.assertNotEqual(parent.state_root,
                            state_root(REGTEST_CHAIN_ID, 0, empty_utxo_root(), parent.monetary))
        # The payment pays a fee of 10,001 atoms, far above its fee floor
        # (811 atoms for its 219 cost units at the launch base rate): 5,001
        # burn, the odd atom with them, and the coinbase may claim 5,000.
        payment = Payment(funding.tx_id, funding.index, 39_999)
        allowed = FIRST_SUBSIDY + 5_000
        over = dict(seed)
        with self.assertRaisesRegex(ValueError, "coinbase overclaims"):
            _connect((_coinbase(allowed + 1), payment), parent, over, OP_TRUE_COST)
        self.assertEqual(over, seed)
        live = dict(seed)
        connected = _connect((_coinbase(allowed), payment), parent, live, OP_TRUE_COST)
        transition = connected.transition
        self.assertEqual((transition.total_fees, transition.burned_fees, transition.actual_underclaim),
                         (10_001, 5_001, 0))
        self.assertEqual(connected.invocation_cost, OP_TRUE_COST)
        self.assertEqual(sorted(coin.value for coin in live.values()), [39_999])
        self.assertEqual([coin.value for coin in connected.pending_coinbase], [allowed])
        # A payment below its fee floor leaves no valid block.
        with self.assertRaisesRegex(ValueError, "transaction fee below the floor"):
            _connect((_coinbase(1), Payment(funding.tx_id, funding.index, 50_000 - 810)),
                     parent, dict(seed), OP_TRUE_COST)
        _connect((_coinbase(1), Payment(funding.tx_id, funding.index, 50_000 - 811)),
                 parent, dict(seed), OP_TRUE_COST)
        self.assertEqual(disconnect(connected.undo, live), parent.monetary)
        self.assertEqual(live, seed)


if __name__ == "__main__":
    unittest.main()
