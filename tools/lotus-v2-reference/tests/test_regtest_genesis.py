"""The regtest genesis block the node builds, reproduced from the rules."""

import unittest

from lotus_v2_reference.block import empty_utxo_root, state_root
from lotus_v2_reference.block_wire import decode_block_wire
from lotus_v2_reference.monetary import (
    LAUNCH_BOOTSTRAP_RESERVE, moving_tail, next_reference, subsidy_index,
)
from lotus_v2_reference.regtest_genesis import (
    REGTEST_BITS, REGTEST_CHAIN_ID, REGTEST_GENESIS_WORK, REGTEST_PROFILE,
    REGTEST_TX_PROFILE, regtest_genesis,
)

XPI = 10**6


def shown(digest: bytes) -> str:
    """A hash as the node's RPC prints it: byte-reversed hex."""
    return digest[::-1].hex()


class RegtestGenesisTests(unittest.TestCase):
    def test_the_block_the_node_builds(self):
        genesis = regtest_genesis()
        self.assertEqual(shown(genesis.block_id),
                         "43e1c389eca17072a45b755a1430bbd40f6df18c4a0a870619b0efbe22bf23d5")
        self.assertEqual(shown(genesis.header.state_root),
                         "2150b2f2c1bde560d34a935dac4d05da44f7c8a0b1f24e658912b04156b5e85b")
        self.assertEqual(shown(genesis.header.tx_root),
                         "fafb74318254d6147a3738625954363f4a979eb6eb56a80116666c53657d2cbb")
        header = genesis.header
        self.assertEqual((header.bits, header.time, header.nonce, header.version, header.height),
                         (0x207FFFFF, 1296688602, 2, 2, 0))
        self.assertEqual(header.prev_id, bytes(32))
        self.assertEqual(genesis.chain_id, bytes(32))
        self.assertEqual((header.size, len(genesis.wire)), (254, 254))
        block = decode_block_wire(genesis.wire, REGTEST_TX_PROFILE, REGTEST_CHAIN_ID)
        self.assertEqual((block.header, block.transactions), (header, (genesis.coinbase,)))
        # The id meets the block's own target.
        self.assertLessEqual(int.from_bytes(genesis.block_id, "little"), 0x7FFFFF << (8 * 29))

    def test_the_genesis_coinbase_claims_nothing(self):
        coinbase = regtest_genesis().coinbase
        self.assertEqual(len(coinbase.inputs), 1)
        self.assertEqual(coinbase.inputs[0].coinbase_data, b"Lotus regtest")
        self.assertEqual([(out.flags, out.value) for out in coinbase.outputs], [(2, 0)])

    def test_the_state_is_the_launch_state_at_the_regtest_work(self):
        genesis = regtest_genesis()
        state, profile = genesis.state, genesis.profile
        self.assertEqual(REGTEST_GENESIS_WORK, 2)
        self.assertEqual(REGTEST_BITS, 0x207FFFFF)
        self.assertEqual((profile.boot_shift, profile.dust_limit, profile.genesis_tail,
                          profile.genesis_work, profile.ref_shift, profile.index_tail),
                         (22, 10_000, 2_400_000 * XPI, 2, 19, 7_000 * XPI))
        self.assertEqual((state.bootstrap_reserve, state.tail_subsidy, state.prev_work,
                          state.ref_work_acc),
                         (42_000_000_000_000 * XPI, 2_400_000 * XPI, 2, 2 << 19))
        self.assertEqual(state.bootstrap_reserve, LAUNCH_BOOTSTRAP_RESERVE)
        self.assertEqual(len(state.to_bytes()), 92)
        self.assertEqual(genesis.header.state_root,
                         state_root(REGTEST_CHAIN_ID, 0, empty_utxo_root(), state))

    def test_a_constant_target_keeps_the_tail_at_the_genesis_tail(self):
        # Regtest does not retarget, so every block has the genesis work: the
        # carried average does not move and the tail stays 2,400,000 XPI,
        # while the bootstrap pays reserve >> 22 each block.
        state, profile = regtest_genesis().state, REGTEST_PROFILE
        acc, reserve = state.ref_work_acc, state.bootstrap_reserve
        self.assertEqual(subsidy_index(state, profile).subsidy,
                         (reserve >> 22) + 2_400_000 * XPI)
        for _ in range(1000):
            acc = next_reference(profile, acc, REGTEST_GENESIS_WORK)
            self.assertEqual(acc, state.ref_work_acc)
            self.assertEqual(moving_tail(profile, REGTEST_GENESIS_WORK, acc), 2_400_000 * XPI)


if __name__ == "__main__":
    unittest.main()
