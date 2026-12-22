"""Canonical Coin records for the UTXO tree tests."""

from lotus_v2_reference.coin import CoinRecord
from lotus_v2_reference.encoding import Output

BRANCH = b"\x11" * 32


def coin(txid: bytes, index: int, value: int = 1000, *, height: int = 7, mtp: int = 1234,
         coinbase: bool = True, fee: int = 0) -> bytes:
    """The C++ unit tests' MakeCoin shape: one native branch, one path."""
    output = Output(0, value, None, (BRANCH,), ((0,),))
    return CoinRecord(txid, index, output, height, mtp, coinbase, fee).encode()
