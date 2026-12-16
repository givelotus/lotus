"""Replay a regtest node's blocks through the reference.

`replay` is given what a node serves for each block of a chain, from the
genesis block on: the block's bytes and the three values the node publishes
about the state the block commits (the header's state root, the 92-byte
monetary record and the header history root). It connects every block with
`connect_complete_block` and returns, block by block, what the reference
computed beside what the node said.

A state root is H(00 || chain_id || height || core || history_root) with
core = H(01 || utxo_root || len || record). The node publishes the record and
the history root, and no coin tree root. So when the two state roots differ
while the record and the history root agree, the coin tree roots differ: the
comparison reports that by elimination (`Block.differs`).

The reference stops at the first block it rejects; that block's entry carries
the reason and the replay ends there.
"""

from __future__ import annotations

from dataclasses import dataclass, replace

from lotus_v2_reference import approved_cost
from lotus_v2_reference.block import (
    Parent, complete_block_state, connect_complete_block, empty_utxo_root, state_core,
    state_root_from_core, utxo_root,
)
from lotus_v2_reference.block_wire import decode_block_wire
from lotus_v2_reference.coin import REGTEST_UTXO_LIFESPAN
from lotus_v2_reference.header_context import HeaderChainProfile
from lotus_v2_reference.header_history import Frontier
from lotus_v2_reference.regtest_genesis import (
    HEADER_VERSION, REGTEST_BITS, REGTEST_CHAIN_ID, REGTEST_GENESIS_TIME, REGTEST_POW_LIMIT,
    REGTEST_PROFILE, REGTEST_TX_PROFILE, regtest_genesis,
)
from lotus_v2_reference.signing import identity_digests

# Regtest as the node runs it.
COINBASE_MATURITY = 100
BLOCK_SIZE_LIMIT = 32_000_000
REGTEST_HEADERS = HeaderChainProfile(
    REGTEST_CHAIN_ID, HEADER_VERSION, REGTEST_GENESIS_TIME, REGTEST_BITS, REGTEST_POW_LIMIT,
    172_800, 120, retarget=False)
# The node's VM limits, with the approved opcode charges.
NODE_VM = approved_cost.approved_vm_profile(
    max_script_bytes=10000, max_arguments=65535, max_element_bytes=8192,
    max_stack_items=1000, max_altstack_items=1000, max_vm_bytes=65536,
    max_ast_depth=64, max_invocation_cost=1_000_000,
)


@dataclass(frozen=True)
class NodeBlock:
    """What the node serves for one block. The roots are raw digest bytes
    (the hex `getblockheader` and `getblockmonetarystate` print is reversed on
    `reverse-native` nodes and raw on `native` nodes)."""
    wire: bytes
    state_root: bytes
    monetary_record: bytes
    history_root: bytes


@dataclass(frozen=True)
class Block:
    height: int
    node: NodeBlock
    # The reference's values; None when it rejected the block.
    state_root: bytes | None = None
    utxo_root: bytes | None = None
    monetary_record: bytes | None = None
    history_root: bytes | None = None
    transactions: int = 0
    in_block_spends: int = 0
    coinbase_spends: int = 0
    rejected: str = ""
    # Set when the coin tree differs and the node's state root is the one
    # over the reference's coin tree with the block's own coinbase coins.
    own_coinbase_in_tree: bool = False

    @property
    def agrees(self) -> bool:
        return not self.differs

    @property
    def differs(self) -> tuple[str, ...]:
        """What the node and the reference disagree on, empty when nothing."""
        if self.rejected:
            return (f"the reference rejects the block: {self.rejected}",)
        found = []
        if self.monetary_record != self.node.monetary_record:
            found.append("monetary record")
        if self.history_root != self.node.history_root:
            found.append("history root")
        if self.state_root != self.node.state_root:
            if not found:
                # The node's own record and history root give its state root
                # only with the node's coin tree root.
                found.append("coin tree root")
            found.append("state root")
        return tuple(found)

    def describe(self) -> str:
        if self.rejected:
            return f"height {self.height}: the reference rejects the block: {self.rejected}"
        lines = [f"height {self.height}: {', '.join(self.differs) or 'agrees'}",
                 f"  state root      node {self.node.state_root.hex()}",
                 f"             reference {self.state_root.hex()}",
                 f"  coin tree root  node (not published)",
                 f"             reference {self.utxo_root.hex()}",
                 f"  monetary record node {self.node.monetary_record.hex()}",
                 f"             reference {self.monetary_record.hex()}",
                 f"  history root    node {self.node.history_root.hex()}",
                 f"             reference {self.history_root.hex()}"]
        if self.own_coinbase_in_tree:
            lines.append(
                "  the node's state root is the root over the reference's coin tree with\n"
                "  this block's own coinbase coins added: the node puts a block's coinbase\n"
                "  coins in that block's coin tree, where C17 has them enter in the next")
        return "\n".join(lines)


def node_state_root_with(block: Block, utxo_root: bytes) -> bytes:
    """The state root the node's record and history root give over a coin
    tree root: which coin tree the node committed can be tested with it."""
    return state_root_from_core(
        REGTEST_CHAIN_ID, block.height,
        state_core(utxo_root, block.node.monetary_record), block.node.history_root)


def replay(blocks: list[NodeBlock]) -> list[Block]:
    genesis = regtest_genesis()
    first = blocks[0]
    if first.wire != genesis.wire:
        return [Block(0, first, rejected="not the regtest genesis block")]
    results = [Block(0, first, genesis.header.state_root, empty_utxo_root(),
                     genesis.state.to_bytes(), bytes(32), 1)]
    header, state, coins = genesis.header, genesis.state, {}
    history, pending, headers = Frontier(), (), [genesis.header]
    rules = dict(tx_profile=REGTEST_TX_PROFILE, vm_profile=NODE_VM, block_cap=(1 << 64) - 1,
                 coinbase_maturity=COINBASE_MATURITY, block_size_limit=BLOCK_SIZE_LIMIT,
                 lifespan=REGTEST_UTXO_LIFESPAN)
    for height, served in enumerate(blocks[1:], start=1):
        parent = Parent(REGTEST_CHAIN_ID, height - 1, header.time, header.state_root, state,
                        header, history, pending)
        args = (served.wire, parent, headers, REGTEST_HEADERS, coins, state, REGTEST_PROFILE)
        try:
            # First what the reference computes for the block, its header's
            # state root left aside, so that a differing root is reported
            # beside the reference's own instead of as a bare rejection.
            computed = complete_block_state(*args, **rules)
            block = decode_block_wire(served.wire, REGTEST_TX_PROFILE, REGTEST_CHAIN_ID)
            entry = _entry(height, served, computed, parent, coins, block)
            if entry.differs == ("coin tree root", "state root"):
                entry = replace(entry, own_coinbase_in_tree=_own_coinbase_in_tree(
                    entry, computed, coins))
            results.append(entry)
            if computed.state_root != block.header.state_root:
                return results
            connected = connect_complete_block(*args, **rules)
        except ValueError as reason:
            if len(results) > height:
                results.pop()
            results.append(Block(height, served, rejected=str(reason)))
            return results
        header, state = block.header, connected.transition.state
        history, pending = connected.history, connected.pending_coinbase
        headers = [header, *headers][:11]
    return results


def _own_coinbase_in_tree(entry: Block, computed, coins) -> bool:
    """Whether the node's state root is the root over the reference's coin
    tree after the block with the block's own coinbase coins added to it."""
    after = dict(coins)
    for step in computed.undo.steps:
        if step.created:
            after[step.coin.key()] = step.coin
        else:
            del after[step.coin.key()]
    for coin in computed.pending_coinbase:
        after[coin.key()] = coin
    return node_state_root_with(entry, utxo_root(after)) == entry.node.state_root


def _entry(height, served, computed, parent, coins, block) -> Block:
    created = {identity_digests(tx, REGTEST_TX_PROFILE, REGTEST_CHAIN_ID).txid
               for tx in block.transactions[1:]}
    spends = [(inp.prev_txid, inp.prev_index) for tx in block.transactions[1:]
              for inp in tx.inputs if inp.flags in (1, 4)]
    held = dict(coins)
    held.update({coin.key(): coin for coin in parent.pending_coinbase})
    return Block(
        height, served, computed.state_root, computed.utxo_root, computed.monetary_bytes,
        computed.history_root, len(block.transactions),
        in_block_spends=sum(1 for txid, _ in spends if txid in created),
        coinbase_spends=sum(1 for key in spends if key in held and held[key].coinbase))


def child_before_parent(wire: bytes) -> int:
    """How many transactions of the block spend an output of a transaction
    that comes after them in the block."""
    block = decode_block_wire(wire, REGTEST_TX_PROFILE, REGTEST_CHAIN_ID)
    position = {identity_digests(tx, REGTEST_TX_PROFILE, REGTEST_CHAIN_ID).txid: n
                for n, tx in enumerate(block.transactions)}
    return sum(1 for n, tx in enumerate(block.transactions[1:], start=1)
               if any(position.get(inp.prev_txid, -1) > n for inp in tx.inputs
                      if inp.flags in (1, 4)))


def ordinary_txids(wire: bytes) -> list[bytes]:
    """The ids of the block's transactions other than the coinbase, in the
    order the block holds them."""
    block = decode_block_wire(wire, REGTEST_TX_PROFILE, REGTEST_CHAIN_ID)
    return [identity_digests(tx, REGTEST_TX_PROFILE, REGTEST_CHAIN_ID).txid
            for tx in block.transactions[1:]]
