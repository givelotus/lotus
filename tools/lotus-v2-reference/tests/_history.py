"""The header history frontier a block's parent committed, for tests that
build a short chain by hand."""

from lotus_v2_reference.block_seal import block_id
from lotus_v2_reference.header_history import Frontier, work_of_bits


def frontier_of(chain_id: bytes, ancestors) -> Frontier:
    """The frontier over `ancestors`: `(header, median time past)` for each
    block from the genesis block on, oldest first. The block at height
    `len(ancestors)` commits its root."""
    frontier = Frontier()
    for header, mtp in ancestors:
        frontier = frontier.append(chain_id, block_id(chain_id, header),
                                   work_of_bits(header.bits), mtp)
    return frontier
