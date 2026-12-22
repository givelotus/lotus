"""Legacy coins and the v7 legacy bridge (P01 "Spending a legacy coin", P02).

A legacy coin is a coin carried over from a legacy (version 1 or 2) output.
Wherever a V2 coin contributes its `Output` wire (`CoinEntry`,
`OwnInputHash`, the `Coin` record), a legacy coin contributes

    LegacyCoinOutput = 80 || value:u64 || Bytes(scriptPubKey)

with a script of at most 10,000 bytes. `0x80` is not a valid V2 output
flags byte, so the two encodings cannot collide. A v7 input spends a
legacy coin only if its script is the P2PKH or P2SH template, through
path 0 with one witness and no siblings; its selector leaf is

    LegacyBridgeLeaf = H_branch(03 || Bytes(scriptPubKey) || Bytes(witness_script)).

Follows lotusd output.cpp EncodeCoinOutput/DecodeCoinOutput, commitment.cpp
LegacyBridgeLeaf and consensus/tx_verify.cpp CheckSpentCoin. The P2SH
redeem-script execution (the legacy interpreter) is not modelled here.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass

from .encoding import LAUNCH_PROFILE, DecodeError, Output, Profile, Reader, decode_output, encode_bytes, encode_output

LEGACY_COIN_PREFIX = 0x80
MAX_LEGACY_COIN_SCRIPT_BYTES = 10_000
_OUTPUT_PROFILE = LAUNCH_PROFILE


class BridgeError(ValueError):
    """A v7 input does not meet the legacy-bridge spend rules."""


@dataclass(frozen=True)
class LegacyOutput:
    value: int
    script: bytes


def encode_coin_output(coin: Output | LegacyOutput) -> bytes:
    """The coin wire: a V2 output's own wire, or LegacyCoinOutput."""
    if isinstance(coin, Output):
        return encode_output(coin, _OUTPUT_PROFILE)
    if not isinstance(coin, LegacyOutput) or not isinstance(coin.script, bytes):
        raise ValueError("expected coin output")
    if type(coin.value) is not int or not 0 <= coin.value <= 2**64 - 1:
        raise ValueError("legacy coin value")
    if len(coin.script) > MAX_LEGACY_COIN_SCRIPT_BYTES:
        raise ValueError("legacy coin script")
    return (bytes([LEGACY_COIN_PREFIX]) + coin.value.to_bytes(8, "little")
            + encode_bytes(coin.script, max_length=MAX_LEGACY_COIN_SCRIPT_BYTES))


def decode_coin_output(frame: bytes) -> Output | LegacyOutput:
    """Inverse of encode_coin_output: a leading 0x80 selects LegacyCoinOutput."""
    if not frame or frame[0] != LEGACY_COIN_PREFIX:
        return decode_output(frame, _OUTPUT_PROFILE)
    reader = Reader(frame)
    reader.integer(1)
    value = reader.integer(8)
    script = reader.bytes_field(max_length=MAX_LEGACY_COIN_SCRIPT_BYTES)
    reader.finish()
    return LegacyOutput(value, script)


def _tagged(tag: str, payload: bytes) -> bytes:
    import blake3
    return blake3.blake3(tag.encode("ascii") + b"\x00" + payload).digest()


def legacy_bridge_leaf(coin_script: bytes, witness_script: bytes) -> bytes:
    """H_branch(03 || Bytes(coin_script) || Bytes(witness_script))."""
    return _tagged("Lotus/branch", b"\x03"
                   + encode_bytes(coin_script, max_length=MAX_LEGACY_COIN_SCRIPT_BYTES)
                   + encode_bytes(witness_script, max_length=2**64 - 1))


def is_p2pkh(script: bytes) -> bool:
    return (len(script) == 25 and script[:3] == b"\x76\xa9\x14"
            and script[23:] == b"\x88\xac")


def is_p2sh(script: bytes) -> bool:
    return len(script) == 23 and script[:2] == b"\xa9\x14" and script[22] == 0x87


def _hash160(data: bytes) -> bytes:
    return hashlib.new("ripemd160", hashlib.sha256(data).digest()).digest()


def check_bridge_input(tx, input_index: int, coin: LegacyOutput) -> None:
    """The structural bridge rules (CheckSpentCoin), with its reject reasons.

    Signatures are not checked here: P2PKH takes a BIP340 signature by the
    key's x-only coordinate over the input's V2 message (witness 0); P2SH runs
    the redeem script in the legacy interpreter with V2 messages.
    """
    inp = tx.inputs[input_index]
    if not (is_p2pkh(coin.script) or is_p2sh(coin.script)):
        raise BridgeError("bad-txns-native-legacy-coin-template")
    if inp.path_index != 0 or len(inp.witnesses) != 1 or inp.witnesses[0].siblings:
        raise BridgeError("bad-txns-native-legacy-coin-witness")
    witness = inp.witnesses[0]
    if is_p2sh(coin.script):
        if _hash160(witness.script) != coin.script[2:22]:
            raise BridgeError("bad-txns-native-legacy-p2sh-hash")
        return
    if (witness.script or len(witness.arguments) != 2 or len(witness.arguments[1]) != 33
            or witness.arguments[1][0] not in (2, 3)):
        raise BridgeError("bad-txns-native-legacy-coin-witness")
    if _hash160(witness.arguments[1]) != coin.script[3:23]:
        raise BridgeError("bad-txns-native-legacy-p2pkh")


__all__ = [
    "BridgeError", "DecodeError", "LEGACY_COIN_PREFIX", "LegacyOutput",
    "MAX_LEGACY_COIN_SCRIPT_BYTES", "check_bridge_input", "decode_coin_output",
    "encode_coin_output", "is_p2pkh", "is_p2sh", "legacy_bridge_leaf",
]
