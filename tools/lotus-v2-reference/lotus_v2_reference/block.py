"""Ordinary-block connect and disconnect for the Python reference.

Ordered transactions, one invocation-cost sum, rollback when that sum exceeds
the block cap, and an undo object that restores the UTXO root and the 92-byte
monetary record. It does not mine, run ASERT, or claim that lotusd accepted a
block.

The transactions of a block other than its coinbase are in strict ascending
order of their ids, compared as unsigned little-endian 256-bit integers
(`check_transaction_order`, C07). Their spends are resolved in two phases
(C12): every spendable output the block's ordinary transactions create is
registered first, then every input is resolved against the parent's coin set
and those outputs, so a child may come before its parent. A coin created and
spent in the same block never enters the coin tree.

A transaction's read inputs are resolved before any spend of the block, each
against the coin set of the block's parent (`resolve_reads`): a coin created
in the same block cannot be read, and a coin another transaction of the block
spends still can. A read consumes nothing and adds no value, tokens, fee or
burn; the coin it names stays in the coin set unchanged, so reads change
neither the coin tree nor the state root.

A block's own coinbase coins do not enter its coin tree. They are held
(`Connected.pending_coinbase`) and the child block inserts them
(`Parent.pending_coinbase`), carrying the height of the block that created
them (C17). The genesis block creates no coins, so block 1 inserts none.

A block at height h commits the root of the header history tree over blocks
0 to h - 1: the parent's frontier (`Parent.history`) extended by the parent's
leaf. A parent given without a header has no block id and so no leaf; such a
parent is the small payment model with no chain behind it, and its blocks
commit the zero history root.

There is one rule set. Every transaction is priced at L(tx), 2 cost units per
wire byte plus the static charge of its scripts under the approved opcode
charges (`approved_cost`), and owes the fee floor of its block on that cost
(`monetary.advance`). A first payment with kind ``coinbase`` is the block's
coinbase when the parent carries a header: it names the parent's block id and
the block's height, and it may claim at most the entitlement `advance` gives
it.

A CHECKSIG witness is retried with the mode-0 sighash from
``lotus_v2_reference.signing``. This is the reference connector, not lotusd
ConnectTip.
"""

from __future__ import annotations

from dataclasses import dataclass, field, replace

import blake3

from . import coin as coin_record, utxo_tree
from .header_history import Frontier, work_of_bits
from .legacy import LegacyOutput
from .encoding import LAUNCH_PROFILE, Output, Profile, decode_output, encode_compact_size, encode_output
from . import approved_cost
from .monetary import (
    STANDALONE_BLOCK_SIZE_LIMIT,
    MonetaryState, OrdinaryTx, Profile as MonetaryProfile, advance, indexed_dust_limit,
    indexed_rent_per_block,
)
from .signing import (
    Input, Transaction, TxProfile, Witness, encode_transaction, identity_digests,
    signing_message,
)
from .vm import SigningContext, UnsupportedFeature, VMError, branch_leaf_hash, evaluate

OUTPUT_PROFILE = LAUNCH_PROFILE
OP_TRUE = b"\x4e"
# The limits of the small payment model, with the approved opcode charges.
PAYMENT_VM = approved_cost.approved_vm_profile(
    max_script_bytes=512,
    max_arguments=8,
    max_element_bytes=8192,
    max_stack_items=32,
    max_altstack_items=32,
    max_vm_bytes=65536,
    max_ast_depth=16,
    max_invocation_cost=1_000_000,
)
# What one OP_TRUE witness with no arguments is charged when it runs.
OP_TRUE_COST = evaluate(OP_TRUE, (), PAYMENT_VM, input_count=1, output_count=1).charged_cost


def tagged(tag: str, payload: bytes) -> bytes:
    hasher = blake3.blake3()
    hasher.update(tag.encode("ascii"))
    hasher.update(b"\x00")
    hasher.update(payload)
    return hasher.digest()


def chain_id_from_name(name: str) -> bytes:
    """The chain id of the network called `name`: H("Lotus/chain", ASCII(name)).

    The names are "Lotus mainnet", "Lotus testnet" and "Lotus regtest". A
    chain id follows from the name alone, so nothing a genesis block commits
    to can depend on it."""
    return tagged("Lotus/chain", name.encode("ascii"))


def branch_leaf(script: bytes) -> bytes:
    return tagged("Lotus/branch", bytes([0]) + encode_compact_size(len(script)) + script)


def outpoint_key(tx_id: bytes, index: int) -> bytes:
    tail = int.from_bytes(tx_id[28:32], "little") ^ (index & 0xFFFFFFFF)
    return tx_id[:28] + tail.to_bytes(4, "little")


def encode_spend_core(tx_id: bytes, index: int, script: bytes = OP_TRUE) -> bytes:
    return (
        tx_id
        + index.to_bytes(4, "little")
        + b"\xff\xff\xff\xff"
        + b"\x01\x00\x01"
        + encode_compact_size(len(script))
        + script
        + b"\x00"
    )


def encode_native_output(value: int, branch: bytes) -> bytes:
    return encode_output(Output(0, value, None, (branch,), ((0,),)), OUTPUT_PROFILE)


def transaction_id(chain_id: bytes, spend_core: bytes, output: bytes) -> bytes:
    header = (7).to_bytes(4, "little") + (0).to_bytes(8, "little")
    header += (1).to_bytes(2, "little") + (1).to_bytes(2, "little")
    inputs_root = tagged("Lotus/inputcore", spend_core)
    outputs_root = tagged("Lotus/output", encode_compact_size(len(output)) + output)
    payload = chain_id + header + inputs_root + outputs_root
    if len(payload) != 112:
        raise ValueError("txid preimage width")
    return tagged("Lotus/txid", payload)


def encode_witness_arguments(arguments: tuple[bytes, ...]) -> bytes:
    encoded = encode_compact_size(len(arguments))
    for argument in arguments:
        encoded += encode_compact_size(len(argument)) + argument
    return encoded


def full_payment_bytes(core: bytes, output: bytes, arguments: tuple[bytes, ...] = ()) -> bytes:
    # Core omits the argument vector. Empty arguments are one zero byte.
    header = (7).to_bytes(4, "little") + (0).to_bytes(8, "little")
    header += (1).to_bytes(2, "little") + (1).to_bytes(2, "little")
    return header + core + encode_witness_arguments(arguments) + output


@dataclass(frozen=True)
class Coin:
    tx_id: bytes
    index: int
    value: int
    branch: bytes
    creation_height: int
    creation_parent_mtp: int
    coinbase: bool = False
    output: Output | None = None
    # Lifespan provenance (C03): the creating transaction's fee divided
    # evenly among its spendable outputs; zero for a coinbase coin.
    fee_per_output: int = 0
    # The expiry fixed when the coin was created; 0 is the value the worked
    # vector parameters give for the fields above (coin.py).
    expiration: int = 0

    def key(self) -> tuple[bytes, int]:
        return (self.tx_id, self.index)

    def record(self) -> coin_record.CoinRecord:
        output = (self.output if self.output is not None
                  else Output(0, self.value, None, (self.branch,), ((0,),)))
        return coin_record.CoinRecord(self.tx_id, self.index, output, self.creation_height,
                                      self.creation_parent_mtp, self.coinbase, self.fee_per_output,
                                      self.expiration)

    @property
    def expiration_height(self) -> int:
        """The first height at which anyone may spend the coin with an
        expired-spend input. Its owner's script spends it at any height."""
        return self.record().expiration_height

    def encode(self) -> bytes:
        """The canonical P02 Coin record (see ``coin.py``)."""
        return self.record().encode()


def empty_utxo_root() -> bytes:
    return utxo_tree.EMPTY_ROOT


def utxo_root(coins: dict[tuple[bytes, int], Coin]) -> bytes:
    return utxo_tree.root(coin.encode() for coin in coins.values())


def state_core(root: bytes, record: bytes) -> bytes:
    """core = H(01 || utxo_root || len:u8 || record): the coin tree's root and
    the 92-byte monetary record."""
    if len(root) != 32:
        raise ValueError("utxo root")
    if len(record) != 92:
        raise ValueError("monetary record width")
    return tagged("Lotus/state", bytes([1]) + root + bytes([len(record)]) + record)


def state_root_from_core(chain_id: bytes, height: int, core: bytes, history_root: bytes) -> bytes:
    """state_root = H(00 || chain_id || height:u64 || core || history_root).
    A history proof opens this hash with `core` alone, 32 bytes."""
    if len(chain_id) != 32 or len(core) != 32 or len(history_root) != 32:
        raise ValueError("state root preimage width")
    return tagged("Lotus/state",
                  bytes([0]) + chain_id + height.to_bytes(8, "little") + core + history_root)


def state_root(chain_id: bytes, height: int, root: bytes, monetary: MonetaryState,
               history_root: bytes = bytes(32)) -> bytes:
    """The state root a header commits, in two steps (P02). `history_root` is
    the root of the header history tree over the block's ancestors
    (header_history): 32 zero bytes for the genesis block, which has none.
    The rule is the same at every height. That a
    zero root is valid at height 0 alone belongs to header-history
    validation, not to this hash."""
    return state_root_from_core(chain_id, height, state_core(root, monetary.to_bytes()),
                                history_root)


def _bit(key: bytes, depth: int) -> int:
    return (key[depth // 8] >> (depth % 8)) & 1


def _transaction_leaf(tx_id: bytes, tx_hash: bytes) -> bytes:
    return tagged("Lotus/txroot", bytes([0]) + tx_id + tx_hash)


def _transaction_subtree(rows: list[tuple[bytes, bytes]], depth: int) -> bytes:
    if not rows:
        return tagged("Lotus/txroot", bytes([2]))
    if len(rows) == 1:
        tx_hash, tx_id = rows[0]
        return _transaction_leaf(tx_id, tx_hash)
    left: list[tuple[bytes, bytes]] = []
    right: list[tuple[bytes, bytes]] = []
    for row in rows:
        (right if _bit(row[1], depth) else left).append(row)
    payload = bytes([1, depth & 0xFF, (depth >> 8) & 0xFF])
    payload += _transaction_subtree(left, depth + 1) + _transaction_subtree(right, depth + 1)
    return tagged("Lotus/txroot", payload)


def transaction_root(identities: tuple[tuple[bytes, bytes], ...]) -> bytes:
    """Prefix-sharded Merklix root of ``(tx_hash, tx_id)`` pairs with top-level coinbase leaf.

    Empty is defined for tools. This does not require a coinbase or accept a block.
    """
    if isinstance(identities, (bytes, bytearray)) or not isinstance(identities, (list, tuple)):
        raise ValueError("transaction identities")
    count = len(identities)
    if count > 0xFFFFFFFF:
        raise ValueError("transaction count")
    leaves: list[tuple[bytes, bytes]] = []
    seen_ids: set[bytes] = set()
    for item in identities:
        if (isinstance(item, (bytes, bytearray)) or not isinstance(item, (list, tuple))
                or len(item) != 2):
            raise ValueError("transaction identity")
        tx_hash, tx_id = item
        if (not isinstance(tx_hash, bytes) or len(tx_hash) != 32
                or not isinstance(tx_id, bytes) or len(tx_id) != 32):
            raise ValueError("transaction identity")
        if tx_id in seen_ids:
            raise ValueError("duplicate transaction id")
        seen_ids.add(tx_id)
        leaves.append((tx_hash, tx_id))
    if count == 0:
        return tagged("Lotus/txroot", bytes([2]))
    coinbase_hash, coinbase_id = leaves[0]
    coinbase_leaf = _transaction_leaf(coinbase_id, coinbase_hash)
    subtree_a = _transaction_subtree(leaves[1:], 0)
    payload = bytes([3]) + coinbase_leaf + subtree_a
    if len(payload) != 65:
        raise ValueError("transaction root preimage width")
    return tagged("Lotus/txroot", payload)


@dataclass(frozen=True)
class Parent:
    chain_id: bytes
    height: int
    time: int
    state_root: bytes
    monetary: MonetaryState
    # The parent's header. A block with a coinbase needs it: the coinbase
    # names the parent's block id.
    header: object | None = None
    # The header history frontier the parent committed: the tree over blocks
    # 0 to height - 1. Read only when the parent has a header.
    history: Frontier = Frontier()
    # The coins of the parent's own coinbase. They are not in the parent's
    # coin tree; the child inserts them (C17). Empty for the genesis block.
    pending_coinbase: tuple = ()


@dataclass(frozen=True)
class UndoStep:
    created: bool
    coin: Coin


@dataclass
class Undo:
    steps: list[UndoStep] = field(default_factory=list)
    prior_monetary: MonetaryState | None = None
    prior_utxo_root: bytes = b""
    prior_monetary_bytes: bytes = b""
    # The parent's coinbase coins, which the block inserted. After a
    # disconnect they are pending again and in no coin tree.
    prior_pending_coinbase: tuple = ()


@dataclass
class Connected:
    utxo_root: bytes
    state_root: bytes
    monetary_bytes: bytes
    transition: object
    undo: Undo
    invocation_cost: int
    # The header history frontier the block committed (blocks 0 to height - 1)
    # and its root; None and zero for a parent given without a header.
    history: Frontier | None = None
    history_root: bytes = bytes(32)
    # The coins of the block's own coinbase, for its child to insert.
    pending_coinbase: tuple = ()


def txid_order_key(tx_id: bytes) -> int:
    """A transaction id as the integer blocks are ordered by: its 32 bytes
    read little-endian. The bytes are the hash output in order, which is how
    the node stores a txid (the hex it prints is these bytes reversed), so
    this is the node's `uint256` comparison."""
    if not isinstance(tx_id, bytes) or len(tx_id) != 32:
        raise ValueError("transaction identity")
    return int.from_bytes(tx_id, "little")


def check_transaction_order(tx_ids) -> None:
    """C07: the ids of a block's transactions other than the coinbase, in
    block order, strictly ascend as unsigned little-endian 256-bit integers.
    The coinbase is first whatever its id and is not passed here."""
    previous = None
    for tx_id in tx_ids:
        key = txid_order_key(tx_id)
        if previous is not None and key <= previous:
            raise ValueError("duplicate transaction id" if key == previous
                             else "transaction order")
        previous = key


def _seal_header(raw):
    from .block_seal import Header
    return raw if isinstance(raw, Header) else Header(
        getattr(raw, "prev_id"), getattr(raw, "bits"), getattr(raw, "time"),
        getattr(raw, "nonce"), getattr(raw, "version"), getattr(raw, "size"),
        getattr(raw, "height"), getattr(raw, "tx_root"), getattr(raw, "state_root"),
    )


def _parent_history_root(parent: Parent) -> bytes:
    """The history root the parent's state root commits."""
    if parent.header is None:
        return bytes(32)
    if not isinstance(parent.history, Frontier) or parent.history.count != parent.height:
        raise ValueError("parent history")
    return parent.history.root(parent.chain_id)


def _child_history(parent: Parent, parent_mtp: int) -> Frontier | None:
    """The frontier the child commits: the parent's, extended by the parent's
    leaf (its block id, the work of its bits, its median time past)."""
    if parent.header is None:
        return None
    from .block_seal import block_id
    header = _seal_header(parent.header)
    return parent.history.append(parent.chain_id, block_id(parent.chain_id, header),
                                 work_of_bits(header.bits), parent_mtp)


def _insert_parent_coinbase(parent: Parent, coins: dict, undo: Undo) -> None:
    """C12 phase 1, C17: the parent's coinbase coins enter the coin tree in
    the child. They carry the parent's height and the coinbase flag, and
    there are none on the genesis block."""
    pending = tuple(parent.pending_coinbase)
    if pending and parent.height == 0:
        raise ValueError("genesis creates no coins")
    for coin in pending:
        if (not isinstance(coin, Coin) or not coin.coinbase
                or coin.creation_height != parent.height
                or coin.tx_id != pending[0].tx_id):
            raise ValueError("parent coinbase coin")
        if coin.key() in coins:
            raise ValueError("created outpoint already occupied")
        coins[coin.key()] = coin
        undo.steps.append(UndoStep(True, coin))
    undo.prior_pending_coinbase = pending

# Ordinary payment bounds. The sighash profile does not select a fee or locktime rule.
PAYMENT_TX_PROFILE = TxProfile(32, 32, 8, 512, 8, 8192, 64)
_CHECKSIG_CONTEXT = "CHECKSIG requires an authenticated signing context"


@dataclass(frozen=True)
class Payment:
    spent_tx: bytes
    spent_index: int
    value: int
    kind: str = "spend"  # spend, coinbase, or mint
    script: bytes = OP_TRUE
    arguments: tuple[bytes, ...] = ()

    def __post_init__(self) -> None:
        if not isinstance(self.arguments, tuple) or any(
            not isinstance(item, bytes) for item in self.arguments
        ):
            raise ValueError("witness arguments")


def disconnect(undo: Undo, coins: dict[tuple[bytes, int], Coin]) -> MonetaryState:
    """Reverse ``undo.steps`` and return the prior monetary record. The
    parent's coinbase coins leave the tree with the rest; they are pending
    again, and ``undo.prior_pending_coinbase`` holds them."""
    for step in reversed(undo.steps):
        key = step.coin.key()
        if step.created:
            if coins.pop(key, None) is None:
                raise ValueError("undo missing created coin")
        elif key in coins:
            raise ValueError("undo cannot restore spent coin")
        else:
            coins[key] = step.coin
    if undo.prior_monetary is None:
        raise ValueError("undo monetary missing")
    if utxo_root(coins) != undo.prior_utxo_root:
        raise ValueError("undo did not restore utxo root")
    if undo.prior_monetary.to_bytes() != undo.prior_monetary_bytes:
        raise ValueError("undo did not restore monetary root")
    return undo.prior_monetary


def _payment_output(value: int, branch: bytes) -> Output:
    return Output(0, value, None, (branch,), ((0,),))


def _mode0_context(tx: Payment, parent: Parent, spent: Coin) -> SigningContext:
    transaction = _payment_transaction(tx, spent)
    message = signing_message(
        transaction, PAYMENT_TX_PROFILE, parent.chain_id,
        (_payment_output(spent.value, spent.branch),), 0, 0, 0,
    )
    return SigningContext(branch_leaf_hash(tx.script), {0: message}, "spend", 0, 1)


def _payment_transaction(tx: Payment, spent: Coin) -> Transaction:
    return Transaction(
        0,
        (Input(
            spent.tx_id, spent.index, 0xFFFFFFFF, 1, 0,
            (Witness(tx.script, (), tx.arguments),),
        ),),
        (_payment_output(tx.value, spent.branch),),
    )


def _payment_linear_cost(tx: Payment, spent: Coin) -> int:
    """L(tx) of a payment: 2 cu per wire byte plus the static charge of its
    script, read from the transaction alone."""
    transaction = _payment_transaction(tx, spent)
    charges = approved_cost.static_invocation_charges(transaction, PAYMENT_VM, OUTPUT_PROFILE)
    return approved_cost.transaction_linear_cost(transaction, PAYMENT_TX_PROFILE, charges)


def _witness_charge(tx: Payment, parent: Parent, spent: Coin) -> int:
    # One spend input and one output, matching this payment model.
    # Scripts that do not execute CHECKSIG keep the no-context evaluation.
    try:
        result = evaluate(tx.script, tx.arguments, PAYMENT_VM, input_count=1, output_count=1)
    except UnsupportedFeature as exc:
        if str(exc) != _CHECKSIG_CONTEXT:
            raise ValueError(str(exc)) from exc
        try:
            result = evaluate(
                tx.script, tx.arguments, PAYMENT_VM, input_count=1, output_count=1,
                signing=_mode0_context(tx, parent, spent),
            )
        except VMError as inner:
            raise ValueError(str(inner)) from inner
    except VMError as exc:
        raise ValueError(str(exc)) from exc
    if not result.success:
        raise ValueError("witness VM invalid/unsupported")
    return result.charged_cost


def _resolve_payments(payments, parent: Parent, coins: dict, *,
                      candidate_height: int, parent_mtp: int):
    """C12 for the payment model: `(payment, spent coin, created coin)` for
    each payment, in block order.

    A payment's output takes the branch of the coin it spends, so its id is
    known only once that coin is. Every payment whose coin is in the parent's
    set or among the block's outputs is resolved, whatever the order; what is
    left names a coin that does not exist. One outpoint is spent once."""
    resolved: dict[int, tuple[Payment, Coin, Coin]] = {}
    created: dict[tuple[bytes, int], Coin] = {}
    claimed: set[tuple[bytes, int]] = set()
    remaining = list(range(len(payments)))
    while remaining:
        left = []
        for n in remaining:
            tx = payments[n]
            key = (tx.spent_tx, tx.spent_index)
            spent = coins.get(key) or created.get(key)
            if spent is None:
                left.append(n)
                continue
            if key in claimed:
                # The node names a missing coin and a coin already spent in
                # the block alike: bad-txns-inputs-missingorspent.
                raise ValueError("unresolved spend")
            claimed.add(key)
            output = encode_native_output(tx.value, spent.branch)
            core = encode_spend_core(tx.spent_tx, tx.spent_index, tx.script)
            txid = transaction_id(parent.chain_id, core, output)
            coin = Coin(txid, 0, tx.value, spent.branch, candidate_height, parent_mtp, False,
                        fee_per_output=max(0, spent.value - tx.value))
            if coin.key() in coins or coin.key() in created:
                raise ValueError("created outpoint already occupied")
            created[coin.key()] = coin
            resolved[n] = (tx, spent, coin)
        if len(left) == len(remaining):
            raise ValueError("unresolved spend")
        remaining = left
    return [resolved[n] for n in range(len(payments))], claimed


def _check_payment(
    tx: Payment,
    parent: Parent,
    spent: Coin,
    accounted: list[OrdinaryTx],
    *,
    candidate_height: int,
    coinbase_maturity: int,
) -> int:
    delay = coinbase_maturity if spent.coinbase else 0
    if spent.creation_height > candidate_height or candidate_height < spent.creation_height + delay:
        raise ValueError("coinbase maturity or future coin")
    # Fee, locktime, and field-size checks are still the existing block.py rules.
    witness_cost = _witness_charge(tx, parent, spent)
    output = encode_native_output(tx.value, spent.branch)
    core = encode_spend_core(tx.spent_tx, tx.spent_index, tx.script)
    wire = full_payment_bytes(core, output, tx.arguments)
    # What the transaction owes for its cost is the fee floor of the block,
    # which `advance` checks once the whole block is known.
    if tx.value > spent.value:
        raise ValueError("native inflation")
    accounted.append(OrdinaryTx(spent.value, tx.value, len(wire), 0, 0,
                                _payment_linear_cost(tx, spent)))
    return witness_cost


def _coinbase_coin(
    tx: Payment,
    parent: Parent,
    coins: dict[tuple[bytes, int], Coin],
    *,
    candidate_height: int,
    parent_mtp: int,
) -> tuple[Coin, int]:
    """The coinbase's one coin and the encoded transaction length.

    No witness VM and no spent coin. The coinbase names the parent's block
    id, so a parent without a header cannot carry one. What it may claim is
    checked by `advance`. The coin is not inserted here: it enters the coin
    tree in the child block (C17).
    """
    if parent.header is None:
        raise ValueError("coinbase is not an ordinary transaction")
    from .block_seal import block_id
    if type(candidate_height) is not int or not 0 <= candidate_height <= 0xFFFFFFFF:
        raise ValueError("coinbase parent/height")
    prev_txid = block_id(parent.chain_id, _seal_header(parent.header))
    transaction = Transaction(
        0,
        (Input(prev_txid, candidate_height, 0xFFFFFFFF, 2, 0, (), None),),
        (_payment_output(tx.value, tx.script),),
    )
    wire = encode_transaction(transaction, PAYMENT_TX_PROFILE)
    txid = identity_digests(transaction, PAYMENT_TX_PROFILE, parent.chain_id).txid
    if (txid, 0) in coins:
        raise ValueError("created outpoint already occupied")
    return Coin(txid, 0, tx.value, tx.script, candidate_height, parent_mtp, True), len(wire)


def connect_ordinary_block(
    transactions: tuple[Payment, ...],
    parent: Parent,
    coins: dict[tuple[bytes, int], Coin],
    monetary: MonetaryState,
    monetary_profile: MonetaryProfile,
    *,
    candidate_height: int,
    parent_mtp: int,
    block_cap: int,
    coinbase_maturity: int = 2,
) -> Connected:
    """Apply ``transactions`` or leave ``coins`` unchanged.

    The payments other than the coinbase are in ascending order of their ids
    and are resolved in two phases (see the module text). The returned undo
    restores both roots. A cost-cap failure is raised only after the payments
    have been validated, then the undo is applied.
    """
    if (parent.height == 2**64 - 1 or candidate_height != parent.height + 1
            or parent_mtp != parent.time or parent.time > (1 << 48) - 1):
        raise ValueError("parent header context")
    if monetary != parent.monetary:
        raise ValueError("parent monetary context")
    root = utxo_root(coins)
    if state_root(parent.chain_id, parent.height, root, monetary,
                  _parent_history_root(parent)) != parent.state_root:
        raise ValueError("parent state root")
    history = _child_history(parent, parent_mtp)
    history_root = bytes(32) if history is None else history.root(parent.chain_id)
    undo = Undo(prior_monetary=monetary, prior_utxo_root=root,
                prior_monetary_bytes=monetary.to_bytes())
    accounted: list[OrdinaryTx] = []
    total_cost = 0
    coinbase_outputs = 0
    coinbase_bytes = 0
    pending: tuple[Coin, ...] = ()
    try:
        for index, tx in enumerate(transactions):
            if (tx.kind == "coinbase") and index != 0:
                raise ValueError("coinbase is not an ordinary transaction")
        payments = tuple(transactions)
        coinbase = None
        if payments and payments[0].kind == "coinbase":
            coinbase, payments = payments[0], payments[1:]
            if parent.header is None:
                raise ValueError("coinbase is not an ordinary transaction")
        # Phase 1: the parent's coinbase coins, then the block's outputs.
        _insert_parent_coinbase(parent, coins, undo)
        if coinbase is not None:
            coin, coinbase_bytes = _coinbase_coin(
                coinbase, parent, coins,
                candidate_height=candidate_height, parent_mtp=parent_mtp,
            )
            coinbase_outputs = coinbase.value
            pending = (coin,)
        resolved, claimed = _resolve_payments(
            payments, parent, coins,
            candidate_height=candidate_height, parent_mtp=parent_mtp)
        if pending and any(pending[0].key() == created.key() for _, _, created in resolved):
            raise ValueError("created outpoint already occupied")
        check_transaction_order(created.tx_id for _, _, created in resolved)
        # Phase 2: each payment against the coin it resolved to.
        for tx, spent, _ in resolved:
            cost = _check_payment(
                tx, parent, spent, accounted,
                candidate_height=candidate_height, coinbase_maturity=coinbase_maturity,
            )
            if tx.kind == "mint":
                raise ValueError("mint without matching positive token delta")
            if tx.kind != "spend":
                raise ValueError("unsupported ordinary transaction")
            if total_cost > (1 << 128) - 1 - cost:
                raise ValueError("block invocation cost overflow")
            total_cost += cost
            if total_cost > block_cap:
                raise ValueError("block invocation cost over cap")
        # A coin created and spent in the block never enters the tree.
        in_block = {created.key() for _, _, created in resolved}
        for _, spent, _ in resolved:
            if spent.key() not in in_block:
                del coins[spent.key()]
                undo.steps.append(UndoStep(False, spent))
        for _, _, created in resolved:
            if created.key() not in claimed:
                coins[created.key()] = created
                undo.steps.append(UndoStep(True, created))
        transition = advance(
            monetary_profile, monetary, work=monetary.prev_work,
            transactions=tuple(accounted),
            coinbase_native_outputs=coinbase_outputs,
            coinbase_native_burn=0, coinbase_bytes=coinbase_bytes,
            tx_frame_prefix_bytes=0,
            account_block_cost=sum(tx.cost for tx in accounted),
            enforce_block_cost=sum(tx.cost for tx in accounted),
            block_size_limit=STANDALONE_BLOCK_SIZE_LIMIT,
        )
    except ValueError:
        disconnect(undo, coins)
        raise
    new_root = utxo_root(coins)
    return Connected(
        new_root,
        state_root(parent.chain_id, candidate_height, new_root, transition.state, history_root),
        transition.state.to_bytes(), transition, undo, total_cost,
        history, history_root, pending,
    )


def write_snapshot(coins: dict[tuple[bytes, int], Coin], monetary: MonetaryState) -> bytes:
    ordered = [coins[key] for key in sorted(coins)]
    if len(ordered) > 65535:
        raise ValueError("snapshot coin cap")
    body = bytearray(b"LV2S")
    body += len(ordered).to_bytes(4, "little")
    for coin in ordered:
        raw = coin.encode()
        body += len(raw).to_bytes(4, "little")
        body += raw
    body += monetary.to_bytes()
    return bytes(body)


def _decode_coin(raw: bytes) -> Coin:
    if len(raw) < 36 + 34:
        raise ValueError("snapshot coin rejected")
    tx_id = raw[:32]
    index = int.from_bytes(raw[32:36], "little")
    output_len = raw[36]
    if output_len >= 253 or 37 + output_len + 34 != len(raw):
        raise ValueError("snapshot coin rejected")
    decoded = decode_output(raw[37:37 + output_len], OUTPUT_PROFILE)
    tail = raw[37 + output_len:]
    if decoded.flags != 0 or decoded.token_id is not None or len(decoded.branches) != 1:
        raise ValueError("snapshot coin rejected")
    if tail[16] > 1 or tail[17] != coin_record.COIN_ENCODING_VERSION:
        raise ValueError("snapshot coin rejected")
    coin = Coin(
        tx_id, index, decoded.value, decoded.branches[0],
        int.from_bytes(tail[:8], "little"), int.from_bytes(tail[8:16], "little"),
        tail[16] == 1, fee_per_output=int.from_bytes(tail[18:26], "little"),
    )
    if coin.encode() != raw:  # The expiry must be the one the coin's fields give.
        raise ValueError("snapshot coin rejected")
    return coin


def load_snapshot(blob: bytes) -> tuple[dict[tuple[bytes, int], Coin], MonetaryState]:
    if len(blob) < 8 + 92 or blob[:4] != b"LV2S":
        raise ValueError("snapshot header")
    count = int.from_bytes(blob[4:8], "little")
    if count > 65535:
        raise ValueError("snapshot coin count")
    offset = 8
    coins: dict[tuple[bytes, int], Coin] = {}
    for _ in range(count):
        if offset + 4 > len(blob):
            raise ValueError("snapshot coin frame")
        length = int.from_bytes(blob[offset:offset + 4], "little")
        offset += 4
        raw = blob[offset:offset + length]
        offset += length
        if len(raw) != length or not raw:
            raise ValueError("snapshot coin frame")
        coin = _decode_coin(raw)
        if coin.key() in coins:
            raise ValueError("snapshot coin rejected")
        coins[coin.key()] = coin
    record = blob[offset:]
    if len(record) != 92:
        raise ValueError("snapshot monetary frame")
    return coins, MonetaryState.from_bytes(record)


def _coin_output(coin: Coin) -> Output:
    return coin.output or _payment_output(coin.value, coin.branch)


def block_dust_limit(profile: MonetaryProfile, parent_monetary: MonetaryState) -> int:
    """The dust limit of the block built on the state `parent_monetary`:
    `indexed_dust_limit` of that state, the profile's constant at launch
    conditions, following the chain's index from there."""
    return indexed_dust_limit(profile, parent_monetary)


def _check_native_minimum(outputs, dust_limit: int) -> None:
    # C14c: a spendable native output (no HAS_TOKEN, no IS_BURN) of a block
    # holds at least that block's dust limit (`block_dust_limit`), read from
    # the state its parent committed. The coinbase's outputs are held to it
    # too. A burn output may hold less; a token output pays the token burn.
    if any(not output.flags & 3 and output.value < dust_limit for output in outputs):
        raise ValueError('native output below dust limit')


def asset_totals(spent_outputs, outputs):
    """C14 and C16a: one transaction's per-asset input and output totals.

    `spent_outputs` are the outputs its consuming inputs spend and `outputs` the
    outputs it creates. Returns `(native_inputs, native_outputs, token_inputs,
    token_outputs)`, the last two keyed by token ID. Each total is at most
    `MAX_MONEY` (see `monetary.asset_total`); a transaction that would pass it,
    for native XPI or for any one token, on either side, is invalid. The output
    total of a token includes burn outputs and any amount a mint creates."""
    from .monetary import asset_total
    native_inputs = native_outputs = 0
    token_inputs, token_outputs = {}, {}
    for output in spent_outputs:
        if output.flags & 1:
            token_inputs[output.token_id] = asset_total(
                token_inputs.get(output.token_id, 0), output.value, 'token inputs')
        else:
            native_inputs = asset_total(native_inputs, output.value, 'native inputs')
    for output in outputs:
        if output.flags & 1:
            token_outputs[output.token_id] = asset_total(
                token_outputs.get(output.token_id, 0), output.value, 'token outputs')
        else:
            native_outputs = asset_total(native_outputs, output.value, 'native outputs')
    return native_inputs, native_outputs, token_inputs, token_outputs


def resolve_reads(tx, parent_coins: dict, *, height: int, maturity: int) -> tuple[Output, ...]:
    """The coins of `tx`'s read inputs, in order, from `parent_coins`, the
    coin set of the parent of the block at `height` (before any of the
    block's spends).

    A read coin was created in an earlier block and not spent before this
    one; a coinbase coin is mature. A legacy coin cannot be read. An expired
    coin can: validity does not depend on its expiry."""
    coins = []
    for read in tx.reads:
        coin = parent_coins.get((read.prev_txid, read.prev_index))
        if coin is None or coin.creation_height >= height:
            raise ValueError('bad-txns-read-missing')
        if isinstance(coin.output, LegacyOutput):
            raise ValueError('bad-txns-read-legacy-coin')
        if coin.coinbase and height - coin.creation_height < maturity:
            raise ValueError('bad-txns-premature-read-of-coinbase')
        coins.append(_coin_output(coin))
    return tuple(coins)


def _complete_ordinary(tx, parent, coins, profile, *, height, mtp,
                       maturity, vm_profile, tx_profile, block_cap, claimed=None,
                       read_coins=None):
    """Authenticate full transaction effects; return monetary record and VM sum.

    `coins` is everything a spend may name: the parent's set and the outputs
    of the block. `claimed` holds the outpoints the block has spent so far;
    an outpoint is spent once, within a transaction and across them.
    `read_coins` are the coins of the transaction's reads (`resolve_reads`);
    the scripts run with the inputs' coins followed by them."""
    if not tx.outputs:
        raise ValueError('bad-txns-vout-empty')
    if claimed is None:
        claimed = set()
    read_coins = () if read_coins is None else tuple(read_coins)
    if len(read_coins) != len(tx.reads):
        raise ValueError('read coins unresolved')
    from .vm_context import authenticated_context
    from .signing import _prepare
    from .monetary import U128, uint
    raw = encode_transaction(tx, tx_profile)
    spent, resolved = [], []
    for inp in tx.inputs:
        if inp.flags in (1, 4):
            coin = coins.get((inp.prev_txid, inp.prev_index))
            # The node names a missing coin and a coin already spent in the
            # block alike: bad-txns-inputs-missingorspent.
            if coin is None or coin.key() in claimed:
                raise ValueError('unresolved spend')
            claimed.add(coin.key())
            coin.encode()
            if height < coin.creation_height + (maturity if coin.coinbase else 0):
                raise ValueError('coinbase maturity or future coin')
            # Anyone may spend a coin once its expiry height has passed, and
            # nobody before. Its owner's script spends it at any height.
            if inp.flags == 4 and height < coin.expiration_height:
                raise ValueError('bad-txns-input-not-expired')
            if inp.sequence != 0xffffffff:
                delay = inp.sequence & 65535
                if inp.sequence & 0x400000:
                    if mtp < coin.creation_parent_mtp + delay*512:
                        raise ValueError('relative time lock')
                elif height < coin.creation_height + delay:
                    raise ValueError('relative height lock')
            output = _coin_output(coin)
            spent.append(coin)
            resolved.append(output)
        else:
            resolved.append(None)
    kind, value = tx.lock & 255, tx.lock >> 8
    if (kind == 1 and height < value) or (kind == 2 and mtp < value):
        raise ValueError('absolute lock')
    # C16a: every per-asset total of the transaction is at most MAX_MONEY, so
    # the conservation checks below cannot overflow.
    native_inputs, native_outputs, inputs, outputs = asset_totals(
        [output for output in resolved if output is not None], tx.outputs)
    token_count = sum(1 for output in tx.outputs if output.flags & 1)
    explicit_burn = sum(output.value for output in tx.outputs
                        if not output.flags & 1 and output.flags & 2)
    dust_limit = block_dust_limit(profile, parent.monetary)
    _check_native_minimum(tx.outputs, dust_limit)
    if native_inputs < native_outputs:
        raise ValueError('native inflation')
    fee = native_inputs-native_outputs
    # C14a: the token burn, twice the block's dust limit for each token
    # output. The fee floor on the transaction's cost is checked by `advance`.
    if fee < 2*dust_limit*token_count:
        raise ValueError('native fee below the token burn')
    deltas = {key: amount-inputs.get(key, 0) for key, amount in outputs.items()
              if amount > inputs.get(key, 0)}
    mints = {inp.prev_txid for inp in tx.inputs if inp.flags == 3}
    if mints != set(deltas):
        raise ValueError('positive token delta/mint mismatch')
    # Always authenticate every selected membership, including success-scan
    # invocations. No digest supplied by a caller is used as authorization.
    _prepare(tx, tx_profile, parent.chain_id, tuple(resolved))
    from .deferred import check_deferred
    cost = 0
    records = []
    for i, inp in enumerate(tx.inputs):
        for j, witness in enumerate(inp.witnesses):
            context, signing = authenticated_context(tx, tx_profile,
                parent.chain_id, tuple(resolved) + read_coins, i, j)
            result = evaluate(witness.script, witness.arguments, vm_profile,
                              invocation=context, signing=signing)
            if not result.success:
                raise ValueError('witness VM invalid/unsupported')
            cost = uint(cost+result.charged_cost, U128, 'invocation cost')
            if cost > block_cap:
                raise ValueError('block invocation cost over cap')
            records.extend(result.records)
    # C12a: after every invocation succeeds, in input/witness/staging order.
    check_deferred(records, tx.outputs)
    return OrdinaryTx(native_inputs, native_outputs, len(raw), token_count, explicit_burn), cost, spent


def connect_complete_block(wire: bytes, parent: Parent, history, header_profile,
                           coins: dict, monetary: MonetaryState,
                           monetary_profile: MonetaryProfile, **rules) -> Connected:
    """Atomic validation of a whole framed block: `complete_block_state`, the
    header's state root against the one computed, and only then the change
    to `coins`. The keyword arguments are those of `complete_block_state`."""
    from .header_context import validate_child_header
    connected, staged, block = _complete_block(
        wire, parent, history, header_profile, coins, monetary, monetary_profile, **rules)
    validate_child_header(header_profile, parent.header, history, block.header,
        expected_tx_root=block.header.tx_root, expected_state_root=connected.state_root,
        expected_size=len(wire))
    coins.clear()
    coins.update(staged)
    return connected


def complete_block_state(wire: bytes, parent: Parent, history, header_profile,
                         coins: dict, monetary: MonetaryState,
                         monetary_profile: MonetaryProfile, **rules) -> Connected:
    """What a whole framed block commits, with every rule checked but one: the
    state root in its header is not compared with the one computed here, which
    is returned. `coins` is not changed. This is what a miner runs before it
    can write the header, and what a comparison with another implementation
    reads the reference's own root from."""
    connected, _, _ = _complete_block(
        wire, parent, history, header_profile, coins, monetary, monetary_profile, **rules)
    return connected


def _complete_block(wire: bytes, parent: Parent, history, header_profile,
                    coins: dict, monetary: MonetaryState,
                    monetary_profile: MonetaryProfile, *,
                    tx_profile=PAYMENT_TX_PROFILE, vm_profile=PAYMENT_VM,
                    block_cap: int, coinbase_maturity: int = 2,
                    block_size_limit: int = STANDALONE_BLOCK_SIZE_LIMIT,
                    lifespan: coin_record.LifespanParams | None = None):
    """Validation of a whole framed block up to its state root.

    Each transaction is priced at L(tx): 2 cu per wire byte plus the static
    charge of its scripts under `vm_profile`
    (`approved_cost.transaction_linear_cost`). The block's cost is the sum
    over its transactions other than the coinbase, and each of them owes the
    fee floor at that cost and `block_size_limit`.

    The transactions other than the coinbase are in ascending order of their
    ids (`decode_block_wire` rejects any other block) and their spends are
    resolved in two phases; the parent's coinbase coins enter the coin tree
    here and the block's own are returned as `pending_coinbase`; the state
    root commits the header history root over the block's ancestors. See the
    module text.

    `lifespan` is the network's coin lifespan. With it every coin created
    carries the expiry the node gives it: the lifespan rule at the rent rate
    of this block, which the parent's state fixes. Without it a coin carries
    the expiry of the worked vectors' parameters (`coin.py`).

    Authenticated oldest history is the caller's responsibility. No
    persistent state is touched and this is not lotusd acceptance.
    """
    from .block_wire import decode_block_wire
    from .header_context import parent_median_time, validate_child_header
    from .asert import compact_decode
    from .monetary import U128, block_cost, uint
    from .block_seal import block_id
    if parent.header is None:
        raise ValueError('parent header required')
    from .block_seal import parse_header
    claimed = parse_header(wire[:134])
    header = parent.header
    if (header_profile.chain_id != parent.chain_id or header.height != parent.height
            or parent.state_root != header.state_root or monetary != parent.monetary):
        raise ValueError('complete parent context')
    mtp = parent_median_time(header_profile, header, history)
    # Claimed roots pass the cheap header gate; their correctness follows from
    # full frame decoding and the final state transition before committing.
    validate_child_header(header_profile, header, history, claimed,
        expected_tx_root=claimed.tx_root, expected_state_root=claimed.state_root,
        expected_size=len(wire))
    block = decode_block_wire(wire, tx_profile, parent.chain_id)
    parent_work = (1 << 256)//(compact_decode(header.bits, header_profile.pow_limit)+1)
    if monetary.prev_work != parent_work:
        raise ValueError('parent monetary work does not match target')
    height = header.height+1
    if height > 0xffffffff:
        raise ValueError('coinbase parent/height')
    child_work = (1 << 256)//(compact_decode(block.header.bits, header_profile.pow_limit)+1)
    before = utxo_root(coins)
    if state_root(parent.chain_id, parent.height, before, monetary,
                  _parent_history_root(parent)) != parent.state_root:
        raise ValueError('parent state root')
    undo = Undo(prior_monetary=monetary, prior_utxo_root=before,
                prior_monetary_bytes=monetary.to_bytes())
    staged = dict(coins)
    frontier = _child_history(parent, mtp)
    history_root = frontier.root(parent.chain_id)
    rent = (None if lifespan is None
            else indexed_rent_per_block(monetary_profile, monetary))

    def terms(coinbase: bool, fee: int, spendable: int) -> tuple[int, int]:
        """(fee_per_output, expiration) of the coins one transaction creates."""
        if lifespan is None:
            return (0 if coinbase else coin_record.fee_per_output(fee, spendable)), 0
        return coin_record.coin_terms(height, coinbase, fee, spendable, lifespan, rent)

    def coins_of(n: int, txid: bytes, tx, fee: int) -> list[Coin]:
        spendable = sum(1 for output in tx.outputs if not output.flags & 2)
        share, expiry = terms(n == 0, fee, spendable)
        return [Coin(txid, j, output.value, output.branches[0], height, mtp, n == 0,
                     output, share, expiry)
                for j, output in enumerate(tx.outputs) if not output.flags & 2]

    # Phase 1 (C12): the parent's coinbase coins enter the tree, and every
    # spendable output of the block's ordinary transactions is registered. A
    # coin registered here stands in for the one committed below: its fee
    # share is not known until its transaction's inputs are resolved, and
    # nothing a spend checks in the same block reads it.
    _insert_parent_coinbase(parent, staged, undo)
    identities = [identity_digests(tx, tx_profile, parent.chain_id).txid
                  for tx in block.transactions]
    view = dict(staged)
    registered: set[tuple[bytes, int]] = set()
    for n, tx in enumerate(block.transactions):
        for coin in coins_of(n, identities[n], tx, 0):
            if coin.key() in view:
                raise ValueError('created outpoint already occupied')
            if n:
                view[coin.key()] = coin
                registered.add(coin.key())
    # Reads, before any spend: each against the parent's coin set.
    reads = {n: resolve_reads(tx, staged, height=height, maturity=coinbase_maturity)
             for n, tx in enumerate(block.transactions) if n and tx.reads}
    # Phase 2: every input against the parent's set and the block's outputs.
    accounted, linear, created, removed = [], [], [], []
    claimed: set[tuple[bytes, int]] = set()
    pending: tuple[Coin, ...] = ()
    total_vm = coinbase_outputs = coinbase_burn = coinbase_bytes = 0
    for n, tx in enumerate(block.transactions):
        if n == 0:
            inp = tx.inputs[0]
            if inp.prev_txid != block_id(parent.chain_id, header) or inp.prev_index != height:
                raise ValueError('coinbase parent/height')
            _check_native_minimum(tx.outputs, block_dust_limit(monetary_profile, monetary))
            coinbase_bytes = len(encode_transaction(tx, tx_profile))
            coinbase_outputs = sum(out.value for out in tx.outputs)
            coinbase_burn = sum(out.value for out in tx.outputs if out.flags & 2)
            # The coinbase's coins wait for the child block (C17).
            pending = tuple(coins_of(0, identities[0], tx, 0))
            continue
        record, invocation, spent = _complete_ordinary(tx, parent, view,
            monetary_profile, height=height, mtp=mtp, maturity=coinbase_maturity,
            vm_profile=vm_profile, tx_profile=tx_profile, block_cap=block_cap,
            claimed=claimed, read_coins=reads.get(n))
        # L(tx), the cost the fee floor prices the transaction at. The
        # coinbase pays no fee and its bytes are not part of the block's cost.
        cost = approved_cost.transaction_linear_cost(
            tx, tx_profile,
            approved_cost.static_invocation_charges(tx, vm_profile, OUTPUT_PROFILE))
        accounted.append(replace(record, cost=cost))
        linear.append(cost)
        total_vm = uint(total_vm+invocation, U128, 'invocation cost')
        if total_vm > block_cap:
            raise ValueError('block invocation cost over cap')
        removed.extend(spent)
        created.extend(coins_of(n, identities[n], tx,
                                record.native_inputs - record.native_outputs))
    # The parent's coins the block spends leave the tree; the coins it creates
    # and does not itself spend enter it. A coin created and spent in the
    # block does neither.
    for coin in removed:
        if coin.key() not in registered:
            del staged[coin.key()]
            undo.steps.append(UndoStep(False, coin))
    for coin in created:
        if coin.key() not in claimed:
            staged[coin.key()] = coin
            undo.steps.append(UndoStep(True, coin))
    frames = sum(block.frame_prefix_bytes)
    cost = block_cost(0, tuple(linear), monetary_profile)
    transition = advance(monetary_profile, monetary, work=child_work,
        transactions=tuple(accounted), coinbase_native_outputs=coinbase_outputs,
        coinbase_native_burn=coinbase_burn, coinbase_bytes=coinbase_bytes,
        tx_frame_prefix_bytes=frames, account_block_cost=cost, enforce_block_cost=cost,
        block_size_limit=block_size_limit)
    root = utxo_root(staged)
    state = state_root(parent.chain_id, height, root, transition.state, history_root)
    return Connected(root, state, transition.state.to_bytes(), transition, undo, total_vm,
                     frontier, history_root, pending), staged, block
