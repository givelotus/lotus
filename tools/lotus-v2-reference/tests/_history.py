"""Synthetic committed history for test parents above genesis.

A parent at height ``h >= 1`` commits a frontier over ``h`` block IDs (C26).
These IDs are labelled test values, not mined blocks.
"""

from lotus_v2_reference.header_history import frontier_from_ids


def synthetic_history(chain_id: bytes, height: int):
    """Return the parent's frontier (count == height) and a parent block id."""
    ids = [bytes([0xA5, i & 0xFF, i >> 8]) + bytes(29) for i in range(height)]
    return frontier_from_ids(chain_id, ids), bytes([0x5A]) * 32
