"""Ordinary-block connect and disconnect for the Python reference.

This mirrors the standalone C++ model: ordered ordinary transactions, one
invocation-cost sum, rollback when that sum exceeds the block cap, and an undo
object that restores the UTXO root and 56-byte monetary record. It does not
parse a block wire, mine, run ASERT, or claim that lotusd accepted a block.

A first payment with kind ``coinbase`` is a development-profile coinbase when
the parent carries a header. Its wire is the flags-2 transaction codec, and
``advance`` receives that output value and encoded length. Ordinary blocks
still pass a zero coinbase payout. The parent work integer is not a new work
rule.

A CHECKSIG witness is retried with the mode-0 sighash from
``lotus_v2_reference.signing``. This is the reference connector, not lotusd
ConnectTip.
"""

from __future__ import annotations

from dataclasses import dataclass, field, replace

import blake3

from . import coin as coin_record, utxo_tree
from .encoding import Output, Profile, decode_output, encode_compact_size, encode_output
from .monetary import (
    STANDALONE_BLOCK_SIZE_LIMIT,
    MonetaryState, OrdinaryTx, Profile as MonetaryProfile, advance,
    fee_index_ancestor_height, indexed_dust_limit, subsidy_index,
)


def _byte_fee_index(fee_index_state, parent_height, monetary, monetary_profile,
                    height, coinbase_maturity):
    """Development-profile byte-fee index: the state committed
    COINBASE_MATURITY + 1 blocks back.

    A profile with an index tail has no byte-fee floor in a block (the indexed
    byte fee is relay policy there), so block validation reads no ancestor
    state: `fee_index_state` is accepted and ignored, and None is returned.
    On the development profile the caller supplies that ancestor state, as it
    supplies header history; it may be omitted only when the ancestor is the
    parent itself."""
    if monetary_profile.index_tail:
        return None
    if fee_index_state is None:
        if fee_index_ancestor_height(height, coinbase_maturity) != parent_height:
            raise ValueError('fee index ancestor state required')
        fee_index_state = monetary
    return subsidy_index(fee_index_state, monetary_profile)
from .signing import (
    Input, Transaction, TxProfile, Witness, encode_transaction, identity_digests,
    signing_message,
)
from .vm import (
    ASSIGNED, SigningContext, UnsupportedFeature, VMError, VMProfile,
    branch_leaf_hash, evaluate,
)

OUTPUT_PROFILE = Profile(16, 16, 844, 8192)
OP_TRUE = b"\x4e"
# OP_1 pushes a numeric result bounded at 16 bytes. With base = per-result = 1
# and one structural unit per script byte, one empty-argument witness costs 18.
OP_TRUE_COST = 1 + 16 + 1


def _unit_witness_price(operands: tuple[int, ...], results: tuple[int, ...]) -> int:
    return 1 + sum(operands) + sum(results)


# Native ordinary schedule: base 1, per operand byte 1, per result byte 1.
PAYMENT_VM = VMProfile(
    max_script_bytes=512,
    max_arguments=8,
    max_element_bytes=8192,
    max_stack_items=32,
    max_altstack_items=32,
    max_vm_bytes=65536,
    max_ast_depth=16,
    max_invocation_cost=1_000_000,
    structural_byte_cost=1,
    opcode_costs={op: _unit_witness_price for op in ASSIGNED},
)


def tagged(tag: str, payload: bytes) -> bytes:
    hasher = blake3.blake3()
    hasher.update(tag.encode("ascii"))
    hasher.update(b"\x00")
    hasher.update(payload)
    return hasher.digest()


def branch_leaf(script: bytes) -> bytes:
    return tagged("Lotus/v2/branch", bytes([0]) + encode_compact_size(len(script)) + script)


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
    inputs_root = tagged("Lotus/v2/inputcore", spend_core)
    outputs_root = tagged("Lotus/v2/output", encode_compact_size(len(output)) + output)
    payload = chain_id + header + inputs_root + outputs_root
    if len(payload) != 112:
        raise ValueError("txid preimage width")
    return tagged("Lotus/v2/txid", payload)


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
    the monetary record (56 or 100 bytes)."""
    if len(root) != 32:
        raise ValueError("utxo root")
    if len(record) not in (56, 100):
        raise ValueError("monetary record width")
    return tagged("Lotus/v2/state", bytes([1]) + root + bytes([len(record)]) + record)


def state_root_from_core(chain_id: bytes, height: int, core: bytes, history_root: bytes) -> bytes:
    """state_root = H(00 || chain_id || height:u64 || core || history_root).
    A history proof opens this hash with `core` alone, 32 bytes."""
    if len(chain_id) != 32 or len(core) != 32 or len(history_root) != 32:
        raise ValueError("state root preimage width")
    return tagged("Lotus/v2/state",
                  bytes([0]) + chain_id + height.to_bytes(8, "little") + core + history_root)


def state_root(chain_id: bytes, height: int, root: bytes, monetary: MonetaryState,
               history_root: bytes = bytes(32)) -> bytes:
    """The state root a header commits, in two steps (P02). `history_root` is
    the root of the header history tree over the block's ancestors
    (header_history): 32 zero bytes for the genesis block, which has none.
    The rule is the same at every height and for both record widths. That a
    zero root is valid at height 0 alone belongs to header-history
    validation, not to this hash."""
    return state_root_from_core(chain_id, height, state_core(root, monetary.to_bytes()),
                                history_root)


def _bit(key: bytes, depth: int) -> int:
    return (key[depth // 8] >> (depth % 8)) & 1


def _transaction_leaf(tx_id: bytes, tx_hash: bytes) -> bytes:
    return tagged("Lotus/v2/txroot", bytes([0]) + tx_id + tx_hash)


def _transaction_subtree(rows: list[tuple[bytes, bytes]], depth: int) -> bytes:
    if not rows:
        return tagged("Lotus/v2/txroot", bytes([2]))
    if len(rows) == 1:
        tx_hash, tx_id = rows[0]
        return _transaction_leaf(tx_id, tx_hash)
    left: list[tuple[bytes, bytes]] = []
    right: list[tuple[bytes, bytes]] = []
    for row in rows:
        (right if _bit(row[1], depth) else left).append(row)
    payload = bytes([1, depth & 0xFF, (depth >> 8) & 0xFF])
    payload += _transaction_subtree(left, depth + 1) + _transaction_subtree(right, depth + 1)
    return tagged("Lotus/v2/txroot", payload)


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
        return tagged("Lotus/v2/txroot", bytes([2]))
    coinbase_hash, coinbase_id = leaves[0]
    coinbase_leaf = _transaction_leaf(coinbase_id, coinbase_hash)
    subtree_a = _transaction_subtree(leaves[1:], 0)
    payload = bytes([3]) + coinbase_leaf + subtree_a
    if len(payload) != 65:
        raise ValueError("transaction root preimage width")
    return tagged("Lotus/v2/txroot", payload)


@dataclass(frozen=True)
class Parent:
    chain_id: bytes
    height: int
    time: int
    state_root: bytes
    monetary: MonetaryState
    # Sealer header. Required only for a development coinbase block id.
    header: object | None = None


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


@dataclass
class Connected:
    utxo_root: bytes
    state_root: bytes
    monetary_bytes: bytes
    transition: object
    undo: Undo
    invocation_cost: int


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
    """Reverse ``undo.steps`` and return the prior monetary record."""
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
    transaction = Transaction(
        0,
        (Input(
            spent.tx_id, spent.index, 0xFFFFFFFF, 1, 0,
            (Witness(tx.script, (), tx.arguments),),
        ),),
        (_payment_output(tx.value, spent.branch),),
    )
    message = signing_message(
        transaction, PAYMENT_TX_PROFILE, parent.chain_id,
        (_payment_output(spent.value, spent.branch),), 0, 0, 0,
    )
    return SigningContext(branch_leaf_hash(tx.script), {0: message}, "spend", 0, 1)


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


def _apply_one(
    tx: Payment,
    parent: Parent,
    coins: dict[tuple[bytes, int], Coin],
    undo: Undo,
    accounted: list[OrdinaryTx],
    *,
    candidate_height: int,
    parent_mtp: int,
    coinbase_maturity: int,
    byte_floor: bool = True,
) -> int:
    if tx.kind == "coinbase":
        raise ValueError("coinbase is not an ordinary transaction")
    spent = coins.get((tx.spent_tx, tx.spent_index))
    if spent is None:
        raise ValueError("unresolved spend")
    delay = coinbase_maturity if spent.coinbase else 0
    if spent.creation_height > candidate_height or candidate_height < spent.creation_height + delay:
        raise ValueError("coinbase maturity or future coin")
    # Fee, locktime, and field-size checks are still the existing block.py rules.
    witness_cost = _witness_charge(tx, parent, spent)
    output = encode_native_output(tx.value, spent.branch)
    core = encode_spend_core(tx.spent_tx, tx.spent_index, tx.script)
    wire = full_payment_bytes(core, output, tx.arguments)
    # The byte fee is a block rule on the development profile only; a profile
    # with an index tail asks no fee of a transaction in a block.
    if tx.value > spent.value or (byte_floor and spent.value - tx.value < len(wire)):
        raise ValueError("native fee below byte or token-output floor" if tx.value <= spent.value
                         else "native inflation")
    if tx.kind == "mint":
        raise ValueError("mint without matching positive token delta")
    if tx.kind != "spend":
        raise ValueError("unsupported ordinary transaction")
    txid = transaction_id(parent.chain_id, core, output)
    if (txid, 0) in coins:
        raise ValueError("created outpoint already occupied")
    created = Coin(txid, 0, tx.value, spent.branch, candidate_height, parent_mtp, False,
                   fee_per_output=spent.value - tx.value)
    del coins[spent.key()]
    coins[created.key()] = created
    undo.steps.append(UndoStep(False, spent))
    undo.steps.append(UndoStep(True, created))
    accounted.append(OrdinaryTx(spent.value, tx.value, len(wire), 0, 0))
    return witness_cost


def _apply_coinbase(
    tx: Payment,
    parent: Parent,
    coins: dict[tuple[bytes, int], Coin],
    undo: Undo,
    *,
    candidate_height: int,
    parent_mtp: int,
) -> int:
    """Create one coinbase coin. Returns the encoded transaction length.

    No witness VM and no spent coin. Callers without a parent header keep the
    ordinary-transaction rejection; the block id is not invented.
    """
    if parent.header is None:
        raise ValueError("coinbase is not an ordinary transaction")
    from .block_seal import Header, block_id
    if type(candidate_height) is not int or not 0 <= candidate_height <= 0xFFFFFFFF:
        raise ValueError("coinbase parent/height")
    raw = parent.header
    seal_header = raw if isinstance(raw, Header) else Header(
        getattr(raw, "prev_id"), getattr(raw, "bits"), getattr(raw, "time"),
        getattr(raw, "nonce"), getattr(raw, "version"), getattr(raw, "size"),
        getattr(raw, "height"), getattr(raw, "tx_root"), getattr(raw, "state_root"),
    )
    prev_txid = block_id(parent.chain_id, seal_header)
    transaction = Transaction(
        0,
        (Input(prev_txid, candidate_height, 0xFFFFFFFF, 2, 0, (), None),),
        (_payment_output(tx.value, tx.script),),
    )
    wire = encode_transaction(transaction, PAYMENT_TX_PROFILE)
    txid = identity_digests(transaction, PAYMENT_TX_PROFILE, parent.chain_id).txid
    if (txid, 0) in coins:
        raise ValueError("created outpoint already occupied")
    created = Coin(txid, 0, tx.value, tx.script, candidate_height, parent_mtp, True)
    coins[created.key()] = created
    undo.steps.append(UndoStep(True, created))
    return len(wire)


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
    fee_index_state: MonetaryState | None = None,
) -> Connected:
    """Apply ``transactions`` or leave ``coins`` unchanged.

    The returned undo restores both roots. A cost-cap failure is raised only
    after the ordered payments have been validated, then the undo is applied.
    """
    if (parent.height == 2**64 - 1 or candidate_height != parent.height + 1
            or parent_mtp != parent.time or parent.time > (1 << 48) - 1):
        raise ValueError("parent header context")
    if monetary != parent.monetary:
        raise ValueError("parent monetary context")
    root = utxo_root(coins)
    if state_root(parent.chain_id, parent.height, root, monetary) != parent.state_root:
        raise ValueError("parent state root")
    undo = Undo(prior_monetary=monetary, prior_utxo_root=root,
                prior_monetary_bytes=monetary.to_bytes())
    accounted: list[OrdinaryTx] = []
    total_cost = 0
    coinbase_outputs = 0
    coinbase_bytes = 0
    try:
        for index, tx in enumerate(transactions):
            if tx.kind == "coinbase":
                if index != 0:
                    raise ValueError("coinbase is not an ordinary transaction")
                coinbase_bytes = _apply_coinbase(
                    tx, parent, coins, undo,
                    candidate_height=candidate_height, parent_mtp=parent_mtp,
                )
                coinbase_outputs = tx.value
                cost = 0
            else:
                cost = _apply_one(
                    tx, parent, coins, undo, accounted,
                    candidate_height=candidate_height, parent_mtp=parent_mtp,
                    coinbase_maturity=coinbase_maturity,
                    byte_floor=not monetary_profile.index_tail,
                )
            if total_cost > (1 << 128) - 1 - cost:
                raise ValueError("block invocation cost overflow")
            total_cost += cost
            if total_cost > block_cap:
                raise ValueError("block invocation cost over cap")
        transition = advance(
            monetary_profile, monetary, work=monetary.prev_work,
            transactions=tuple(accounted),
            coinbase_native_outputs=coinbase_outputs,
            coinbase_native_burn=0, coinbase_bytes=coinbase_bytes,
            tx_frame_prefix_bytes=0,
            account_block_cost=total_cost, enforce_block_cost=total_cost,
            block_size_limit=STANDALONE_BLOCK_SIZE_LIMIT,
            # No envelope or coinbase cost is charged here, so nothing is own cost.
            enforce_own_cost=0,
            fee_index=_byte_fee_index(fee_index_state, parent.height, monetary,
                                      monetary_profile, candidate_height,
                                      coinbase_maturity),
        )
    except ValueError:
        disconnect(undo, coins)
        raise
    new_root = utxo_root(coins)
    return Connected(
        new_root,
        state_root(parent.chain_id, candidate_height, new_root, transition.state),
        transition.state.to_bytes(), transition, undo, total_cost,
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
    if len(blob) < 8 + 56 or blob[:4] != b"LV2S":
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
    if len(record) != 56:
        raise ValueError("snapshot monetary frame")
    return coins, MonetaryState.from_bytes(record)


def _coin_output(coin: Coin) -> Output:
    return coin.output or _payment_output(coin.value, coin.branch)


def block_dust_limit(profile: MonetaryProfile, parent_monetary: MonetaryState) -> int:
    """The dust limit of the block built on the state `parent_monetary`.

    On a launch profile (an index tail and a moving reference) it is
    `indexed_dust_limit` of that state: the profile's constant at launch
    conditions, following the chain's index from there. Any other profile has
    no index to follow and keeps its constant. (A profile with an index tail
    and a fixed reference is a test construction; no network has one.)"""
    if profile.index_tail and profile.ref_shift:
        return indexed_dust_limit(profile, parent_monetary)
    return profile.dust_limit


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


def _complete_ordinary(tx, parent, coins, profile, *, height, mtp,
                       maturity, vm_profile, tx_profile, block_cap):
    """Authenticate full transaction effects; return monetary record and VM sum."""
    from .vm_context import authenticated_context
    from .signing import _prepare
    from .monetary import U128, uint
    raw = encode_transaction(tx, tx_profile)
    spent, resolved = [], []
    for inp in tx.inputs:
        if inp.flags in (1, 4):
            coin = coins.get((inp.prev_txid, inp.prev_index))
            if coin is None:
                raise ValueError('unresolved spend')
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
    _check_native_minimum(tx.outputs, block_dust_limit(profile, parent.monetary))
    if native_inputs < native_outputs:
        raise ValueError('native inflation')
    fee = native_inputs-native_outputs
    # C14a's token burn is consensus on every profile. The byte fee is a block
    # rule on the development profile only (C14b: relay policy elsewhere).
    if (not profile.index_tail and fee < len(raw)) or fee < 2*profile.dust_limit*token_count:
        raise ValueError('native fee below byte or token-output floor')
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
                parent.chain_id, tuple(resolved), i, j)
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
                           monetary_profile: MonetaryProfile, cost_profile, *,
                           tx_profile=PAYMENT_TX_PROFILE, vm_profile=PAYMENT_VM,
                           block_cap: int, coinbase_maturity: int = 2,
                           fee_index_state: MonetaryState | None = None) -> Connected:
    """Atomic full framed-block candidate validation, genesis opcode allocation.

    Authenticated oldest history is the caller's responsibility. Development
    copying is an oracle implementation, not a storage-I/O resource proof.
    No persistent state is touched and this is not lotusd acceptance.
    """
    from .block_wire import decode_block_wire
    from .block_cost import authenticated_transaction_costs, authenticated_envelope_cost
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
    if state_root(parent.chain_id, parent.height, before, monetary) != parent.state_root:
        raise ValueError('parent state root')
    undo = Undo(prior_monetary=monetary, prior_utxo_root=before,
                prior_monetary_bytes=monetary.to_bytes())
    staged = dict(coins)
    accounted, account_linear, enforce_linear = [], [], []
    total_vm = coinbase_outputs = coinbase_burn = coinbase_bytes = 0
    for n, tx in enumerate(block.transactions):
        spent, invocation = [], 0
        if n == 0:
            inp = tx.inputs[0]
            if inp.prev_txid != block_id(parent.chain_id, header) or inp.prev_index != height:
                raise ValueError('coinbase parent/height')
            _check_native_minimum(tx.outputs, block_dust_limit(monetary_profile, monetary))
            coinbase_bytes = len(encode_transaction(tx, tx_profile))
            coinbase_outputs = sum(out.value for out in tx.outputs)
            coinbase_burn = sum(out.value for out in tx.outputs if out.flags & 2)
        else:
            record, invocation, spent = _complete_ordinary(tx, parent, staged,
                monetary_profile, height=height, mtp=mtp, maturity=coinbase_maturity,
                vm_profile=vm_profile, tx_profile=tx_profile, block_cap=block_cap)
        charges = authenticated_transaction_costs(tx, tx_profile, staged, height,
                                                  mtp, invocation, cost_profile)
        if n:
            # The cost the fee floor prices the transaction at.
            accounted.append(replace(record, cost=charges.enforce_linear))
        account_linear.append(charges.account_linear)
        enforce_linear.append(charges.enforce_linear)
        total_vm = uint(total_vm+invocation, U128, 'invocation cost')
        if total_vm > block_cap:
            raise ValueError('block invocation cost over cap')
        identity = identity_digests(tx, tx_profile, parent.chain_id)
        created = []
        spendable = sum(1 for output in tx.outputs if not output.flags & 2)
        fee_share = 0 if n == 0 else coin_record.fee_per_output(
            record.native_inputs - record.native_outputs, spendable)
        for j, output in enumerate(tx.outputs):
            if output.flags & 2:
                continue
            coin = Coin(identity.txid, j, output.value, output.branches[0], height,
                        mtp, n == 0, output, fee_share)
            if coin.key() in staged:
                raise ValueError('created outpoint already occupied')
            created.append(coin)
        for coin in spent:
            del staged[coin.key()]
            undo.steps.append(UndoStep(False, coin))
        for coin in created:
            staged[coin.key()] = coin
            undo.steps.append(UndoStep(True, coin))
    frames = sum(block.frame_prefix_bytes)
    envelope = authenticated_envelope_cost(frames, len(block.transactions), cost_profile)
    # Development profile only: the coinbase-only envelope plus the coinbase
    # is the unindexed part of its burn floor. Ignored on an indexed profile.
    own = block_cost(authenticated_envelope_cost(block.frame_prefix_bytes[0], 1, cost_profile),
                     (enforce_linear[0],), monetary_profile)
    transition = advance(monetary_profile, monetary, work=child_work,
        transactions=tuple(accounted), coinbase_native_outputs=coinbase_outputs,
        coinbase_native_burn=coinbase_burn, coinbase_bytes=coinbase_bytes,
        tx_frame_prefix_bytes=frames,
        account_block_cost=block_cost(envelope, tuple(account_linear), monetary_profile),
        enforce_block_cost=block_cost(envelope, tuple(enforce_linear), monetary_profile),
        block_size_limit=STANDALONE_BLOCK_SIZE_LIMIT,
        enforce_own_cost=own,
        fee_index=_byte_fee_index(fee_index_state, parent.height, monetary,
                                  monetary_profile, height, coinbase_maturity))
    root = utxo_root(staged)
    state = state_root(parent.chain_id, height, root, transition.state)
    validate_child_header(header_profile, header, history, block.header,
        expected_tx_root=block.header.tx_root, expected_state_root=state,
        expected_size=len(wire))
    coins.clear()
    coins.update(staged)
    return Connected(root, state, transition.state.to_bytes(), transition, undo, total_vm)
