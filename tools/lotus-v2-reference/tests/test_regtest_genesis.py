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
    """A standalone hash as the node's RPC prints it: its bytes reversed."""
    return digest[::-1].hex()


class RegtestGenesisTests(unittest.TestCase):
    def test_the_block_the_node_builds(self):
        genesis = regtest_genesis()
        self.assertEqual(shown(genesis.block_id),
                         "40c4d549e3c74ebfafa991bdee3f79ef5dedf6d3179964821d5c5e4cf93f33a5")
        self.assertEqual(genesis.block_id.hex(),
                         "a5333ff94c5e5c1d82649917d3f6ed5def793feebd91a9afbf4ec7e349d5c440")
        self.assertEqual(shown(genesis.header.state_root),
                         "38f67e90c0a01d328f812eafb632294bb03d1b0c0f7a9a9f29d7b73dc86f29e4")
        self.assertEqual(genesis.header.state_root.hex(),
                         "e4296fc83db7d7299f9a7a0f0c1b3db04b2932b6af2e818f321da0c0907ef638")
        self.assertEqual(shown(genesis.header.tx_root),
                         "b448bc339a558f900dfbc18c92adc4c312f10ea3edd74b50f8f101ea3d1dd1c4")
        self.assertEqual(genesis.header.tx_root.hex(),
                         "c4d11d3dea01f1f8504bd7eda30ef112c3c4ad928cc1fb0d908f559a33bc48b4")
        header = genesis.header
        self.assertEqual((header.bits, header.time, header.nonce, header.version, header.height),
                         (0x207FFFFF, 1296688602, 1, 2, 0))
        self.assertEqual(header.prev_id, bytes(32))
        self.assertEqual(genesis.chain_id.hex(),
                         "244898178ea06f0573852df89bc01ad80a65953abe6450d9bdf860ec5b2a5d7a")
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
