"""P02 canonical `Coin` records: the bytes a `UtxoLeaf` hashes.

    Coin = txid:h32 || output_index:u32 || Bytes(Output)
           || creation_height:u64 || creation_parent_mtp:u64 || coinbase:u8
           || encoding_version:u8 (= 2) || fee_per_output:u64
           || expiration_height:u64

`Bytes(x)` is the shortest CompactSize of `len(x)` followed by `x`. A coin
carried over from a legacy output holds `Bytes(LegacyCoinOutput)` in place
of `Bytes(Output)` (legacy.py); such a record is at most 10,085 bytes. The
version byte and the lifespan provenance are always present. A record is
canonical only if it re-encodes to itself: the output is a well-formed
spendable output, `coinbase` is 0 or 1, and `expiration_height` is nonzero.
Block connection sets `expiration_height` when it creates the coin
(``coin_terms`` below); a decoder does not recompute it, since the lifespan
depends on the network's minimum and on the rent rate of the block that
created the coin. A record received with a proof is authenticated by its leaf.

Expiry. A coin's lifespan is fixed when the coin is created: the network's
minimum, plus the blocks its share of the creating transaction's fee buys at
the creating block's rent rate, rounded down, up to the network's maximum; a
coinbase coin gets the maximum. Nothing happens to the coin at its expiry
height. From that height on anyone may spend it with an expired-spend input
(`signing.EXPIRED_SPEND`); its owner's script spends it at any height.
"""

from __future__ import annotations

from dataclasses import dataclass

from .encoding import DecodeError, Output, Profile, Reader, encode_compact_size
from .monetary import INDEXED_RENT_SHIFT, indexed_rent_lifetime
from .legacy import MAX_LEGACY_COIN_SCRIPT_BYTES, LegacyOutput, decode_coin_output, encode_coin_output

COIN_ENCODING_VERSION = 2
U64_MAX = (1 << 64) - 1


@dataclass(frozen=True)
class LifespanParams:
    """A network's coin lifespan (the node's `UtxoLifespanParams`)."""

    min_blocks: int
    max_blocks: int
    rent_atoms_per_block: int

    def __post_init__(self):
        if not (1 <= self.min_blocks <= self.max_blocks <= U64_MAX) or self.rent_atoms_per_block < 1:
            raise ValueError("lifespan parameters")

    @property
    def flat_rent(self) -> int:
        """The rent rate at launch conditions, and of a network without an
        index: `rent_atoms_per_block` atoms per block, times 2^32."""
        return self.rent_atoms_per_block << INDEXED_RENT_SHIFT


# Mainnet and testnet, whose blocks are 120 seconds apart: at least 262,980
# blocks (365.25 days), at most 21,024,000 blocks (29,200 days, about 80
# years), and at launch conditions one more block for each atom of fee share.
MAIN_UTXO_LIFESPAN = LifespanParams(262_980, 21_024_000, 1)
# Regtest: short enough for a test to mine past a coin's expiry.
REGTEST_UTXO_LIFESPAN = LifespanParams(1_000, 21_024_000, 1)
# The minimum the shared coin and block vectors were worked with (the node's
# tests pin the same vectors under the same parameters). No network uses it;
# it is the default below only so that those vectors keep their bytes.
WORKED_UTXO_LIFESPAN = LifespanParams(131_400, 21_024_000, 1)
UTXO_MIN_LIFESPAN_BLOCKS = WORKED_UTXO_LIFESPAN.min_blocks
UTXO_MAX_LIFESPAN_BLOCKS = WORKED_UTXO_LIFESPAN.max_blocks
UTXO_RENT_ATOMS_PER_BLOCK = WORKED_UTXO_LIFESPAN.rent_atoms_per_block
OUTPUT_PROFILE = Profile(16, 16, 844, 8192)
# 868 bytes without the 17-byte version and provenance suffix; 900 with HAS_STATE.
MAX_COIN_BYTES = 885
MAX_COIN_BYTES_WITH_STATE = 917
# 36 + 3 + (1 + 8 + 3 + 10,000) + 34: a legacy coin of the largest script.
MAX_LEGACY_COIN_BYTES = 36 + 3 + 1 + 8 + 3 + MAX_LEGACY_COIN_SCRIPT_BYTES + 34
_MAX_COIN_OUTPUT_BYTES = 1 + 8 + 3 + MAX_LEGACY_COIN_SCRIPT_BYTES


def fee_per_output(fee: int, spendable_outputs: int) -> int:
    """A transaction's fee divided evenly among its spendable outputs."""
    return 0 if spendable_outputs == 0 else fee // spendable_outputs


def lifespan_blocks(params: LifespanParams, coinbase: bool, fee_share: int,
                    rent_per_block: int | None = None) -> int:
    """Blocks a coin lives (the node's `ComputeUtxoLifespanBlocks`).

    `rent_per_block` is the rent rate of the block that creates the coin, in
    atoms times 2^32 (`monetary.indexed_rent_per_block` of that block's parent
    state); None is the network's flat rate. A coinbase coin lives
    `max_blocks`. Any other coin lives `min_blocks` plus
    floor(fee_share * 2^32 / rent_per_block) blocks, at most `max_blocks`."""
    if coinbase:
        return params.max_blocks
    rate = params.flat_rent if rent_per_block is None else rent_per_block
    extension = min(U64_MAX, indexed_rent_lifetime(fee_share, rate))
    if extension >= params.max_blocks - params.min_blocks:
        return params.max_blocks
    return params.min_blocks + extension


def expiration_height(creation_height: int, coinbase: bool, fee_share: int,
                      params: LifespanParams = WORKED_UTXO_LIFESPAN,
                      rent_per_block: int | None = None) -> int:
    """The first height at which anyone may spend the coin as expired."""
    return min(U64_MAX, creation_height + lifespan_blocks(params, coinbase, fee_share,
                                                           rent_per_block))


def coin_terms(creation_height: int, coinbase: bool, fee: int, coin_count: int,
               params: LifespanParams, rent_per_block: int | None = None) -> tuple[int, int]:
    """`(fee_per_output, expiration_height)` of every coin one transaction
    creates (the node's `ComputeCoinTerms`, the one place both are computed).

    `fee` is the creating transaction's fee: its native inputs less all of its
    native outputs, burn outputs included among the outputs, so burned value
    buys no lifespan. `coin_count` is the number of coins it creates (its
    outputs that are not burns). A coinbase pays no fee. The expiry is fixed
    here; later rent rates do not move it."""
    share = 0 if coinbase else fee_per_output(fee, coin_count)
    return share, expiration_height(creation_height, coinbase, share, params, rent_per_block)


def is_expired(expiration: int, block_height: int) -> bool:
    """Whether an expired-spend input may spend the coin in a block of this height."""
    return block_height >= expiration


@dataclass(frozen=True)
class CoinRecord:
    txid: bytes
    output_index: int
    output: Output | LegacyOutput
    creation_height: int
    creation_parent_mtp: int
    coinbase: bool
    fee_per_output: int
    expiration: int = 0  # 0: the lifespan rule's value for these fields.

    @property
    def outpoint(self) -> bytes:
        return self.txid + self.output_index.to_bytes(4, "little")

    @property
    def expiration_height(self) -> int:
        if self.expiration:
            return self.expiration
        return expiration_height(self.creation_height, self.coinbase, self.fee_per_output)

    def encode(self) -> bytes:
        if len(self.txid) != 32 or not 0 <= self.output_index <= 0xFFFFFFFF:
            raise ValueError("coin outpoint")
        for value in (self.creation_height, self.creation_parent_mtp, self.fee_per_output):
            if not 0 <= value <= U64_MAX:
                raise ValueError("coin field width")
        legacy = isinstance(self.output, LegacyOutput)
        if not legacy and self.output.flags & 2:
            raise ValueError("burn outputs never enter the UTXO map")
        output = encode_coin_output(self.output)
        record = (
            self.outpoint
            + encode_compact_size(len(output)) + output
            + self.creation_height.to_bytes(8, "little")
            + self.creation_parent_mtp.to_bytes(8, "little")
            + bytes([1 if self.coinbase else 0])
            + bytes([COIN_ENCODING_VERSION])
            + self.fee_per_output.to_bytes(8, "little")
            + self.expiration_height.to_bytes(8, "little")
        )
        if legacy:
            limit = MAX_LEGACY_COIN_BYTES
        else:
            limit = MAX_COIN_BYTES_WITH_STATE if self.output.flags & 4 else MAX_COIN_BYTES
        if len(record) > limit:
            raise ValueError("coin encoding exceeds MAX_COIN_BYTES")
        return record


def decode_coin(raw: bytes) -> CoinRecord:
    """Parse one canonical Coin record; anything else raises DecodeError."""
    r = Reader(raw)
    txid = r.take(32)
    index = r.integer(4)
    output = decode_coin_output(r.bytes_field(max_length=_MAX_COIN_OUTPUT_BYTES))
    height, mtp = r.integer(8), r.integer(8)
    coinbase = r.integer(1)
    if coinbase > 1:
        raise DecodeError("coinbase flag")
    if r.integer(1) != COIN_ENCODING_VERSION:
        raise DecodeError("coin encoding version")
    fee = r.integer(8)
    expiry = r.integer(8)
    r.finish()
    if isinstance(output, Output) and output.flags & 2:
        raise DecodeError("burn coin")
    if expiry == 0:
        raise DecodeError("zero expiration height")
    coin = CoinRecord(txid, index, output, height, mtp, coinbase == 1, fee, expiry)
    if coin.encode() != raw:
        raise DecodeError("noncanonical coin")
    return coin
