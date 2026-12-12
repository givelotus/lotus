"""The regtest genesis block, built from the rules alone.

Regtest runs the same rules as mainnet and testnet. What it keeps of its own
is listed here: the genesis target 0x207fffff, which never changes because
regtest does not retarget; the work of that target, W_g = 2; the all-zero
chain id; and the genesis block these give. With a constant target the
reference work stays at W_g, so the tail subsidy stays at the genesis tail,
and each block pays `reserve >> 22` from the bootstrap reserve.

The block has one transaction, a coinbase that names the zero parent at
height 0, carries the message "Lotus regtest" and claims nothing: its one
output is an empty burn. Its state root commits the genesis monetary state
over the empty coin tree and the empty header history. `regtest_genesis`
reproduces the block the node builds, byte for byte; the ids are pinned in
`tests/test_regtest_genesis.py`.
"""

from __future__ import annotations

from dataclasses import dataclass, replace

from .asert import compact_decode
from .block import branch_leaf, empty_utxo_root, state_root
from .block_seal import Header, block_id
from .block_wire import complete_transaction_root, encode_block_wire
from .encoding import Output, encode_compact_size
from .monetary import LAUNCH_BOOTSTRAP_RESERVE, MonetaryState, Profile, initialize_genesis
from .signing import Input, Transaction, TxProfile, encode_transaction

XPI = 10**6
REGTEST_CHAIN_ID = bytes(32)
REGTEST_BITS = 0x207FFFFF
REGTEST_POW_LIMIT = (0x7FFFFF) << (8 * 29)
REGTEST_GENESIS_TIME = 1296688602
REGTEST_GENESIS_NONCE = 2
REGTEST_GENESIS_MESSAGE = b"Lotus regtest"
HEADER_VERSION = 2
# The work of one block at the regtest target: 2^256 // (target + 1).
REGTEST_GENESIS_WORK = (1 << 256) // (compact_decode(REGTEST_BITS, REGTEST_POW_LIMIT) + 1)

# The launch values at regtest's genesis work.
REGTEST_PROFILE = Profile(boot_shift=22, ema_shift=0, ema_min=0, linear_shift=0, quad_shift=0,
                          dust_limit=10_000, min_fee_per_kb=1000,
                          genesis_tail=2_400_000 * XPI, genesis_work=REGTEST_GENESIS_WORK,
                          ref_shift=19, index_tail=7_000 * XPI)
# The node's transaction limits.
REGTEST_TX_PROFILE = TxProfile(256, 256, 256, 10000, 65535, 8192, 64)
# OP_RETURN: an output whose script starts with it is a burn output.
_OP_RETURN = b"\x6a"


@dataclass(frozen=True)
class GenesisBlock:
    chain_id: bytes
    profile: Profile
    state: MonetaryState
    header: Header
    coinbase: Transaction
    wire: bytes

    @property
    def block_id(self) -> bytes:
        return block_id(self.chain_id, self.header)


def regtest_genesis_state() -> MonetaryState:
    """The monetary state the regtest genesis block commits: the whole
    bootstrap reserve, the genesis tail, and a reference work equal to W_g."""
    return initialize_genesis(REGTEST_PROFILE, bootstrap_reserve=LAUNCH_BOOTSTRAP_RESERVE,
                              tail_subsidy=REGTEST_PROFILE.genesis_tail,
                              genesis_work=REGTEST_GENESIS_WORK, ema_block_cost=0)


def regtest_genesis() -> GenesisBlock:
    state = regtest_genesis_state()
    coinbase = Transaction(
        0,
        (Input(bytes(32), 0, 0xFFFFFFFF, 2, coinbase_data=REGTEST_GENESIS_MESSAGE),),
        (Output(2, 0, None, (branch_leaf(_OP_RETURN),), ()),),
    )
    header = Header(
        prev_id=bytes(32), bits=REGTEST_BITS, time=REGTEST_GENESIS_TIME,
        nonce=REGTEST_GENESIS_NONCE, version=HEADER_VERSION, size=0, height=0,
        tx_root=complete_transaction_root((coinbase,), REGTEST_TX_PROFILE, REGTEST_CHAIN_ID),
        state_root=state_root(REGTEST_CHAIN_ID, 0, empty_utxo_root(), state),
    )
    # The header commits the size of the whole block: the 134-byte header,
    # the 4-byte transaction count and the framed coinbase.
    raw = encode_transaction(coinbase, REGTEST_TX_PROFILE)
    header = replace(header, size=134 + 4 + len(encode_compact_size(len(raw))) + len(raw))
    wire = encode_block_wire(header, (coinbase,), REGTEST_TX_PROFILE)
    return GenesisBlock(REGTEST_CHAIN_ID, REGTEST_PROFILE, state, header, coinbase, wire)
