"""Block order for tests that build blocks by hand: the transactions other
than the coinbase in ascending order of their ids, the ids compared as
little-endian integers (C07)."""

from lotus_v2_reference.block import (
    encode_native_output, encode_spend_core, transaction_id, txid_order_key,
)
from lotus_v2_reference.signing import identity_digests


def payment_txid(chain_id: bytes, payment, branch: bytes) -> bytes:
    """The id of a `Payment` that spends a coin of `branch`."""
    return transaction_id(
        chain_id, encode_spend_core(payment.spent_tx, payment.spent_index, payment.script),
        encode_native_output(payment.value, branch))


def ordered_payments(chain_id: bytes, branch: bytes, *payments) -> tuple:
    return tuple(sorted(
        payments, key=lambda p: txid_order_key(payment_txid(chain_id, p, branch))))


def ordered_block(chain_id: bytes, profile, coinbase, *transactions) -> tuple:
    """The coinbase, then the other transactions in block order."""
    return (coinbase, *sorted(
        transactions,
        key=lambda tx: txid_order_key(identity_digests(tx, profile, chain_id).txid)))
