"""Legacy coins and the v7 legacy bridge (P01, P02).

The transactions, coins and messages below are lotusd's
src/test/data/v2_legacy_bridge.json (signing_message_vectors in
src/test/v2_legacy_bridge_tests.cpp, lotusd 38cfb7d273), chain ID zero.
"""

import hashlib
import unittest
from dataclasses import replace

import blake3
from coincurve import PrivateKey

from lotus_v2_reference.coin import MAX_LEGACY_COIN_BYTES, CoinRecord, decode_coin
from lotus_v2_reference.encoding import DecodeError, Output, Profile, decode_output, encode_output
from lotus_v2_reference.legacy import (
    MAX_LEGACY_COIN_SCRIPT_BYTES, BridgeError, LegacyOutput, check_bridge_input,
    decode_coin_output, encode_coin_output, legacy_bridge_leaf,
)
from lotus_v2_reference.signing import (
    SigningError, TxProfile, Witness, coins_root, decode_transaction, own_input_hash,
    signing_message,
)
from lotus_v2_reference.vm import branch_leaf_hash

PROFILE = TxProfile(256, 256, 256, 8192, 64, 8192, 64)
OUTPUTS = Profile(16, 16, 844, 8192)
CHAIN = bytes(32)

P2PKH = bytes.fromhex("76a914751e76e8199196d454941c45d1b3a323f1433bd688ac")
P2SH = bytes.fromhex("a9149af9b52da033d663b8eef59d586c7a4e01cf021687")
KEY1 = bytes.fromhex("0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798")
OP_TRUE_COIN = bytes.fromhex(
    "00c0c62d000000000001469dd82cc01ad4caaecfdcd5e079d365862f1c2f94052b7729cc36a59f53863e010100")

TX_P2PKH = bytes.fromhex(
    "0700000000000000000000000100010000000000000000000000000000000000000000000000000000000000"
    "0000000100000000ffffffff0100010000024000000000000000000000000000000000000000000000000000"
    "000000000000000000000000000000000000000000000000000000000000000000000000000000210279be66"
    "7ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f8179800405489000000000001469dd82cc0"
    "1ad4caaecfdcd5e079d365862f1c2f94052b7729cc36a59f53863e010100"
)
TX_P2SH = bytes.fromhex(
    "0700000001d20400000000000100020000000000000000000000000000000000000000000000000000000000"
    "00000002030000000500000001000147522102c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7ab"
    "ac09b95c709ee52102f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f952ae00"
    "0300480000000000000000000000000000000000000000000000000000000000000000000000000000000000"
    "0000000000000000000000000000000000000000000000000000000000000048000000000000000000000000"
    "0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000"
    "000000000000000000000000000000000000093d000000000001469dd82cc01ad4caaecfdcd5e079d365862f"
    "1c2f94052b7729cc36a59f53863e0101000040420f000000000001469dd82cc01ad4caaecfdcd5e079d36586"
    "2f1c2f94052b7729cc36a59f53863e010100"
)
TX_MIXED = bytes.fromhex(
    "0700000000000000000000000200010000000000000000000000000000000000000000000000000000000000"
    "0000000100000000ffffffff0100010000024000000000000000000000000000000000000000000000000000"
    "000000000000000000000000000000000000000000000000000000000000000000000000000000210279be66"
    "7ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798000000000000000000000000000000"
    "000000000000000000000000000000000203000000ffffffff010001014e000000001bb7000000000001469d"
    "d82cc01ad4caaecfdcd5e079d365862f1c2f94052b7729cc36a59f53863e010100"
)

# (transaction, coins, input, mode, message) as in v2_legacy_bridge.json.
NODE_VECTORS = (
    (TX_P2PKH, ("p2pkh",), 0, 0, "6944a252b8941638f6ea283056bc6feab423f293e803891958c6efd5c1345d95"),
    (TX_P2PKH, ("p2pkh",), 0, 1, "d0c3f557f52a4ecb47de996a596802f677448e1595056266734fd323477ad2af"),
    (TX_P2PKH, ("p2pkh",), 0, 2, "0cb2bfd8287e9794fe3df571ac80fe6b8e0e841dc9017aed519754fc6857619f"),
    (TX_P2SH, ("p2sh",), 0, 0, "d71557caffee5b1c015f74bb472807cc43e1ce0ab09c461ac5348b6b7b29207c"),
    (TX_P2SH, ("p2sh",), 0, 1, "b7fe870c6cd2ffb60b8f92fcbb6bec54ddb4968d5f39b93729c49420e955d763"),
    (TX_P2SH, ("p2sh",), 0, 2, "a441ccc8b9c3a555a325975042f3f646ced1b80b904c892982726b8c9630d291"),
    (TX_MIXED, ("p2pkh", "native"), 0, 0, "f8ee03695742c76c3f090d2c15f95a491a93f3b7069bab3bcbe49d5996ae9c8c"),
    (TX_MIXED, ("p2pkh", "native"), 0, 1, "8fae9aeebb50dba1b312b3997ffeef5ad765104e56034d84d2ca1edcf910f3b7"),
    (TX_MIXED, ("p2pkh", "native"), 1, 1, "27fdcdab5d3e6d00f2333fd210746c2eefd992de255efb2a2b3f0077a0ac43dc"),
)


def _coin(name):
    if name == "p2pkh":
        return LegacyOutput(10_000_000, P2PKH)
    if name == "p2sh":
        return LegacyOutput(5_000_000, P2SH)
    return decode_output(OP_TRUE_COIN, OUTPUTS)


def _blake3(data: bytes) -> bytes:
    return blake3.blake3(data).digest()


# Published in P01; pinned after the node message vectors above agreed.
PUBLISHED = {
    "bridge_leaf": "f0ae8a72b988791ff47d001ef977dd115241496c21bf9d0f9740c221bc22dbfa",
    "coin_leaf": "47ca48f488a36059886ecd5863a05a7e6539e7555fe1382ef3dfba397b5b017d",
    "own_input": "4f801d144487b8000e1cd64ccd5677702eec5bf0142a79c1e4549a4782b3ff9b",
}


def _hash160(data: bytes) -> bytes:
    return hashlib.new("ripemd160", hashlib.sha256(data).digest()).digest()


class LegacyCoinOutputTests(unittest.TestCase):
    def test_wire_round_trip(self):
        coin = LegacyOutput(10_000_000, P2PKH)
        wire = encode_coin_output(coin)
        self.assertEqual(wire.hex(), "80" + "8096980000000000" + "19" + P2PKH.hex())
        self.assertEqual(decode_coin_output(wire), coin)
        native = decode_output(OP_TRUE_COIN, OUTPUTS)
        self.assertEqual(encode_coin_output(native), OP_TRUE_COIN)
        self.assertEqual(decode_coin_output(OP_TRUE_COIN), native)
        empty = LegacyOutput(0, b"")
        self.assertEqual(encode_coin_output(empty).hex(), "80" + "00" * 8 + "00")
        self.assertEqual(decode_coin_output(encode_coin_output(empty)), empty)

    def test_largest_script_and_rejections(self):
        largest = LegacyOutput(1, bytes(MAX_LEGACY_COIN_SCRIPT_BYTES))
        wire = encode_coin_output(largest)
        self.assertEqual(len(wire), 10_012)
        self.assertEqual(wire[9:12].hex(), "fd1027")
        self.assertEqual(decode_coin_output(wire), largest)
        with self.assertRaises(ValueError):
            encode_coin_output(LegacyOutput(1, bytes(MAX_LEGACY_COIN_SCRIPT_BYTES + 1)))
        with self.assertRaises(ValueError):
            encode_coin_output(LegacyOutput(2**64, b""))
        good = encode_coin_output(LegacyOutput(7, b"\x51"))
        for bad in (
            good[:-1],                          # truncated script
            good + b"\x00",                     # trailing byte
            good[:9] + b"\xfd\x01\x00\x51",     # non-shortest length
            good[:9] + b"\xfe\x01\x00\x00\x00\x51",
            good[:5],                           # truncated value
            b"\x80" + bytes(8) + b"\xfd\x11\x27" + bytes(10_001),  # script over the cap
        ):
            with self.assertRaises(DecodeError):
                decode_coin_output(bad)
        # 0x80 is not a native flags byte, so the discriminator cannot collide.
        with self.assertRaises(DecodeError):
            decode_output(good, OUTPUTS)

    def test_coin_record_holds_the_legacy_wire(self):
        coin = CoinRecord(bytes(range(32)), 5, LegacyOutput(10_000_000, P2PKH), 7, 1234, False, 0)
        raw = coin.encode()
        self.assertEqual(raw[36], 35)               # Bytes(LegacyCoinOutput)
        self.assertEqual(raw[37:37 + 35], encode_coin_output(coin.output))
        self.assertEqual(len(raw), 36 + 1 + 35 + 34)
        self.assertEqual(decode_coin(raw), replace(coin, expiration=7 + 131_400))
        self.assertEqual(decode_coin(raw).encode(), raw)
        largest = replace(coin, output=LegacyOutput(1, bytes(MAX_LEGACY_COIN_SCRIPT_BYTES)))
        self.assertEqual(len(largest.encode()), MAX_LEGACY_COIN_BYTES)
        self.assertEqual(MAX_LEGACY_COIN_BYTES, 10_085)
        self.assertEqual(decode_coin(largest.encode()).encode(), largest.encode())


class LegacyBridgeLeafTests(unittest.TestCase):
    def test_leaf_preimage(self):
        expected = _blake3(b"Lotus/branch\x00" + b"\x03" + b"\x19" + P2PKH + b"\x00")
        self.assertEqual(legacy_bridge_leaf(P2PKH, b""), expected)
        self.assertNotEqual(legacy_bridge_leaf(P2PKH, b""), branch_leaf_hash(b""))
        self.assertNotEqual(legacy_bridge_leaf(P2PKH, b""), branch_leaf_hash(P2PKH))
        redeem = decode_transaction(TX_P2SH, PROFILE).inputs[0].witnesses[0].script
        self.assertEqual((len(redeem), redeem[0], redeem[-1]), (71, 0x52, 0xae))
        self.assertEqual(_hash160(redeem), P2SH[2:22])
        self.assertEqual(
            legacy_bridge_leaf(P2SH, redeem),
            _blake3(b"Lotus/branch\x00\x03\x17" + P2SH + b"\x47" + redeem))

    def test_published_p2pkh_vector(self):
        # The spec's worked example (P01 "Spending a legacy coin").
        tx = decode_transaction(TX_P2PKH, PROFILE)
        resolved = (_coin("p2pkh"),)
        wire = encode_coin_output(resolved[0])
        coin_leaf = _blake3(b"Lotus/coinentry\x00" + bytes([len(wire)]) + wire)
        self.assertEqual(coins_root(tx, resolved), coin_leaf)   # one input: the leaf
        core = TX_P2PKH[16:16 + 32 + 4 + 4 + 1 + 1 + 1 + 1 + 1]  # no arguments
        self.assertEqual(core[-3:], b"\x01\x00\x00")
        self.assertEqual(own_input_hash(tx, PROFILE, resolved, 0),
                         _blake3(b"Lotus/owninput\x00" + core + bytes([len(wire)]) + wire))
        self.assertEqual(legacy_bridge_leaf(P2PKH, b"").hex(), PUBLISHED["bridge_leaf"])
        self.assertEqual(coin_leaf.hex(), PUBLISHED["coin_leaf"])
        self.assertEqual(own_input_hash(tx, PROFILE, resolved, 0).hex(), PUBLISHED["own_input"])


class NodeBridgeVectorTests(unittest.TestCase):
    def test_signing_messages_match_lotusd(self):
        for wire, names, index, mode, expected in NODE_VECTORS:
            with self.subTest(names=names, input=index, mode=mode):
                tx = decode_transaction(wire, PROFILE)
                resolved = tuple(_coin(name) for name in names)
                self.assertEqual(
                    signing_message(tx, PROFILE, CHAIN, resolved, index, 0, mode).hex(), expected)

    def test_bip340_signature_by_the_x_only_key(self):
        tx = decode_transaction(TX_P2PKH, PROFILE)
        resolved = (_coin("p2pkh"),)
        message = signing_message(tx, PROFILE, CHAIN, resolved, 0, 0, 0)
        key = PrivateKey((1).to_bytes(32, "big"))
        self.assertEqual(key.public_key.format(), KEY1)
        signature = key.sign_schnorr(message, bytes(32))
        witness = replace(tx.inputs[0].witnesses[0], arguments=(signature, KEY1))
        signed = replace(tx, inputs=(replace(tx.inputs[0], witnesses=(witness,)),))
        check_bridge_input(signed, 0, resolved[0])
        # Arguments are outside TxID and the message.
        self.assertEqual(signing_message(signed, PROFILE, CHAIN, resolved, 0, 0, 0), message)


class BridgeRuleTests(unittest.TestCase):
    def setUp(self):
        self.tx = decode_transaction(TX_P2PKH, PROFILE)
        self.coin = _coin("p2pkh")

    def _with_input(self, **changes):
        return replace(self.tx, inputs=(replace(self.tx.inputs[0], **changes),))

    def _with_witness(self, **changes):
        witness = replace(self.tx.inputs[0].witnesses[0], **changes)
        return self._with_input(witnesses=(witness,))

    def _reason(self, tx, coin=None):
        with self.assertRaises(BridgeError) as caught:
            check_bridge_input(tx, 0, self.coin if coin is None else coin)
        return str(caught.exception)

    def test_p2pkh_rules(self):
        check_bridge_input(self.tx, 0, self.coin)
        self.assertEqual(_hash160(KEY1), P2PKH[3:23])
        self.assertEqual(self._reason(self._with_input(path_index=1)), "bad-txns-native-legacy-coin-witness")
        two = self.tx.inputs[0].witnesses * 2
        self.assertEqual(self._reason(self._with_input(witnesses=two)), "bad-txns-native-legacy-coin-witness")
        self.assertEqual(self._reason(self._with_witness(siblings=(bytes(32),))),
                         "bad-txns-native-legacy-coin-witness")
        self.assertEqual(self._reason(self._with_witness(script=b"\x51")),
                         "bad-txns-native-legacy-coin-witness")
        self.assertEqual(self._reason(self._with_witness(arguments=(bytes(64),))),
                         "bad-txns-native-legacy-coin-witness")
        uncompressed = b"\x04" + bytes(64)
        self.assertEqual(self._reason(self._with_witness(arguments=(bytes(64), uncompressed))),
                         "bad-txns-native-legacy-coin-witness")
        self.assertEqual(self._reason(self._with_witness(arguments=(bytes(64), b"\x05" + KEY1[1:]))),
                         "bad-txns-native-legacy-coin-witness")
        other = b"\x03" + KEY1[1:]
        self.assertEqual(self._reason(self._with_witness(arguments=(bytes(64), other))),
                         "bad-txns-native-legacy-p2pkh")

    def test_p2sh_rules_and_templates(self):
        tx = decode_transaction(TX_P2SH, PROFILE)
        coin = _coin("p2sh")
        check_bridge_input(tx, 0, coin)
        witness = replace(tx.inputs[0].witnesses[0], script=tx.inputs[0].witnesses[0].script + b"\x75")
        bad = replace(tx, inputs=(replace(tx.inputs[0], witnesses=(witness,)),))
        self.assertEqual(self._reason(bad, coin), "bad-txns-native-legacy-p2sh-hash")
        for script in (b"\x51", P2PKH[:-1], P2PKH + b"\x87", b"\x00\x14" + bytes(20),
                       bytes([0x21]) + KEY1 + b"\xac"):
            with self.subTest(script=script.hex()):
                self.assertEqual(self._reason(self.tx, LegacyOutput(1, script)),
                                 "bad-txns-native-legacy-coin-template")

    def test_preparation_rejects_a_misshapen_bridge_witness(self):
        resolved = (self.coin,)
        for tx, reason in (
            (self._with_input(path_index=1), "positional witness count/index"),
            (self._with_input(witnesses=self.tx.inputs[0].witnesses * 2), "positional witness count/index"),
            (self._with_witness(siblings=(bytes(32),)), "legacy coin witness"),
        ):
            with self.subTest(reason=reason):
                with self.assertRaisesRegex(SigningError, reason):
                    signing_message(tx, PROFILE, CHAIN, resolved, 0, 0, 0)


class OutputFlagRuleTests(unittest.TestCase):
    def test_burn_with_state_and_zero_state_root_reject(self):
        branch = branch_leaf_hash(b"\x4e")
        with self.assertRaises(DecodeError):
            decode_output(b"\x06" + bytes(8) + b"\x55" * 32 + b"\x01" + branch + b"\x00", OUTPUTS)
        with self.assertRaises(DecodeError):
            decode_output(b"\x04" + bytes(8) + bytes(32) + b"\x01" + branch + b"\x01\x01\x00", OUTPUTS)
        self.assertEqual(
            decode_output(b"\x02" + bytes(8) + b"\x01" + branch + b"\x00", OUTPUTS).flags, 2)
        with self.assertRaises(ValueError):
            encode_output(Output(6, 0, None, (branch,), (), b"\x55" * 32), OUTPUTS)


if __name__ == "__main__":
    unittest.main()
