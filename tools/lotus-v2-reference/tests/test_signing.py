"""Native payment-fixture sighash digests. Not a guessed preimage."""

import unittest
from dataclasses import replace

from coincurve import PublicKeyXOnly

from lotus_v2_reference.encoding import Output, Profile, decode_output
from lotus_v2_reference.signing import (
    Input, SigningError, Transaction, TxProfile, Witness, coins_root, decode_transaction,
    encode_transaction, identity_digests, own_input_hash, signing_message,
)
from lotus_v2_reference.vm import branch_leaf_hash

# test_signing.cpp PaymentFixture wire, profile, and chain.
WIRE = bytes.fromhex(
    "07000000000000000000000001000100"
    "1111111111111111111111111111111111111111111111111111111111111111"
    "00000000ffffffff0100012220f9308a019258c31049344f85f89d5229b531c845"
    "836f99b08601f113bce036f9bb000140"
    "09e6e53f26ae3e88e7285ccd2b575765701337b6768ba6d3101ccd313160d97850"
    "36a837fcf9870de0bf5f32bdd94a016518ada0623ccfd164ef9a0f85f63ae0"
    "00e803000000000000015a4ea0e3643f8db37b6c44cf8b43426a4b54cabaa6e460"
    "bd25f2dc9e454facd3010100")
COIN_WIRE = bytes.fromhex(
    "00d007000000000000015a4ea0e3643f8db37b6c44cf8b43426a4b54cabaa6e460"
    "bd25f2dc9e454facd3010100")
PROFILE = TxProfile(32, 32, 8, 8192, 16, 8192, 64)
OUTPUTS = Profile(16, 16, 812, 8192)
CHAIN = bytes(range(32))
PUBKEY = bytes.fromhex("f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9")
EXPECTED = (
    "551c4c733bda31a7e540bda0f31461371fa904806781bc580916c0f56099fb23",
    "826bd8a58b98bf02c9d6af113a348712ca8089faa0df79aec7b86c8856668e25",
    "9cd2a435cde30597191fc4cb8193a648bcdf4fb930fd7020876777aee122e522",
)


class SighashFixtureTests(unittest.TestCase):
    def test_payment_fixture_modes_and_bip340(self):
        tx = decode_transaction(WIRE, PROFILE)
        coin = decode_output(COIN_WIRE, OUTPUTS)
        resolved = (coin,)
        identities = identity_digests(tx, PROFILE, CHAIN)
        self.assertEqual(identities.txid.hex(),
                         "4c97b3ece1a442e294da590832a2802ee650cbf79f0126d468f13def15e9fa47")
        self.assertEqual(identities.txhash.hex(),
                         "0a0dfbd034cdce04156c16f0d75a9b3485f2e85c7bf2cdb8b0f4127784d1b8c9")
        self.assertEqual(coins_root(tx, resolved).hex(),
                         "a01a3f6c65b0c888f20a6937d954085273d1c64e0a241416d2203675fde34103")
        self.assertEqual(own_input_hash(tx, PROFILE, resolved, 0).hex(),
                         "94da656a06fcb3f17afc2a942fdaf427e54fe123fbb64342c3ba05e4a36ece0a")
        messages = tuple(
            signing_message(tx, PROFILE, CHAIN, resolved, 0, 0, mode).hex() for mode in range(3))
        self.assertEqual(messages, EXPECTED)
        signature = tx.inputs[0].witnesses[0].arguments[0]
        self.assertEqual(len(signature), 64)
        self.assertTrue(PublicKeyXOnly(PUBKEY).verify(signature, bytes.fromhex(messages[0])))
        other = bytearray(CHAIN)
        other[0] ^= 1
        cross = signing_message(tx, PROFILE, bytes(other), resolved, 0, 0, 0)
        self.assertNotEqual(cross, bytes.fromhex(messages[0]))
        self.assertFalse(PublicKeyXOnly(PUBKEY).verify(signature, cross))
        witness = replace(tx.inputs[0].witnesses[0], arguments=(b"x",))
        mutated = replace(tx, inputs=(replace(tx.inputs[0], witnesses=(witness,)),))
        mutated_ids = identity_digests(mutated, PROFILE, CHAIN)
        self.assertEqual(mutated_ids.txid, identities.txid)
        self.assertNotEqual(mutated_ids.txhash, identities.txhash)
        self.assertEqual(signing_message(mutated, PROFILE, CHAIN, resolved, 0, 0, 0),
                         bytes.fromhex(messages[0]))
        with self.assertRaises(SigningError):
            signing_message(tx, PROFILE, CHAIN, resolved, 0, 0, 3)

    def test_mint_mode0_width_and_rejected_partial_modes(self):
        tx = decode_transaction(WIRE, PROFILE)
        coin = decode_output(COIN_WIRE, OUTPUTS)
        mint_root = branch_leaf_hash(b"\x4e")
        mint = Input(mint_root, 0, 0xFFFFFFFF, 3, 0, (Witness(b"\x4e", (), (b"x",)),))
        minted = replace(tx, inputs=tx.inputs + (mint,))
        delta = bytes([1]) + bytes(15)
        resolved = (coin, None)
        message = signing_message(minted, PROFILE, CHAIN, resolved, 1, 0, 0, delta)
        self.assertEqual(message.hex(),
                         "5ebacf5faed79ca071c80ce035ce42cd4bd6e1cda622473bb36df0fb46bc6fa1")
        for mode in (1, 2):
            with self.assertRaises(SigningError):
                signing_message(minted, PROFILE, CHAIN, resolved, 1, 0, mode, delta)
        with self.assertRaises(SigningError):
            signing_message(minted, PROFILE, CHAIN, resolved, 1, 0, 0, None)
        with self.assertRaises(SigningError):
            signing_message(minted, PROFILE, CHAIN, resolved, 1, 0, 0, bytes(16))


# Native Coinbase() vector. Profile matches test_transaction.cpp.
COINBASE_PROFILE = TxProfile(32, 32, 8, 8192, 16, 8192, 64)
COINBASE_WIRE = bytes.fromhex(
    "07000000000000000000000001000100"
    "0707070707070707070707070707070707070707070707070707070707070707"
    "0c000000ffffffff0201035e4c00"
    "00e80300000000000001469dd82cc01ad4caaecfdcd5e079d365862f1c2f9405"
    "2b7729cc36a59f53863e010100")


class CoinbaseWireTests(unittest.TestCase):
    def test_native_frame_round_trip_and_absent_data(self):
        tx = decode_transaction(COINBASE_WIRE, COINBASE_PROFILE)
        self.assertEqual(encode_transaction(tx, COINBASE_PROFILE), COINBASE_WIRE)
        self.assertEqual(tx.lock, 0)
        self.assertEqual(len(tx.inputs), 1)
        self.assertEqual(tx.inputs[0].flags, 2)
        self.assertEqual(tx.inputs[0].prev_index, 12)
        self.assertEqual(tx.inputs[0].sequence, 0xFFFFFFFF)
        self.assertEqual(tx.inputs[0].coinbase_data, bytes.fromhex("5e4c00"))
        self.assertFalse(tx.inputs[0].witnesses)
        self.assertEqual(tx.outputs[0].flags & 1, 0)
        absent_input = replace(tx.inputs[0], coinbase_data=None)
        absent_tx = replace(tx, inputs=(absent_input,))
        absent = encode_transaction(absent_tx, COINBASE_PROFILE)
        self.assertEqual(absent[57], 0)
        self.assertNotEqual(absent, COINBASE_WIRE)
        self.assertEqual(encode_transaction(
            decode_transaction(absent, COINBASE_PROFILE), COINBASE_PROFILE), absent)
        full = encode_transaction(absent_tx, COINBASE_PROFILE)
        core_id = identity_digests(absent_tx, COINBASE_PROFILE, bytes(32))
        self.assertEqual(len(core_id.txid), 32)
        self.assertNotEqual(core_id.txid, core_id.txhash)
        self.assertEqual(full, absent)
        maximum = replace(absent_input, coinbase_data=bytes([0x5e]) * 8192)
        maximum_tx = replace(tx, inputs=(maximum,))
        maximum_wire = encode_transaction(maximum_tx, COINBASE_PROFILE)
        self.assertEqual(encode_transaction(
            decode_transaction(maximum_wire, COINBASE_PROFILE), COINBASE_PROFILE),
            maximum_wire)

    def test_has_state_outputs_round_trip_except_in_a_coinbase(self):
        # The fixture's only output is its last 45 bytes: flags 00, value, one
        # branch, [[0]]. HAS_STATE inserts the 32-byte root after the value.
        output = WIRE[-45:]
        stateful = b"\x04" + output[1:9] + b"\x55" * 32 + output[9:]
        self.assertEqual(len(stateful), 77)
        wire = WIRE[:-45] + stateful
        tx = decode_transaction(wire, PROFILE)
        self.assertEqual((tx.outputs[0].flags, tx.outputs[0].state_root), (4, b"\x55" * 32))
        self.assertEqual(encode_transaction(tx, PROFILE), wire)
        # A coinbase runs no script that could authorize state (C12a).
        coinbase = decode_transaction(COINBASE_WIRE, COINBASE_PROFILE)
        state_output = replace(coinbase.outputs[0], flags=4, state_root=b"\x55" * 32)
        with self.assertRaisesRegex(SigningError, "coinbase shape"):
            encode_transaction(replace(coinbase, outputs=(state_output,)), COINBASE_PROFILE)

    def test_empty_overlong_nonminimal_and_token_reject(self):
        tx = decode_transaction(COINBASE_WIRE, COINBASE_PROFILE)
        empty = replace(tx, inputs=(replace(tx.inputs[0], coinbase_data=b""),))
        with self.assertRaises(SigningError) as caught:
            encode_transaction(empty, COINBASE_PROFILE)
        self.assertEqual(str(caught.exception), "coinbase data")
        overlong = replace(tx, inputs=(replace(tx.inputs[0], coinbase_data=bytes(8193)),))
        with self.assertRaises(SigningError) as caught:
            encode_transaction(overlong, COINBASE_PROFILE)
        self.assertEqual(str(caught.exception), "coinbase data")
        absent = encode_transaction(
            replace(tx, inputs=(replace(tx.inputs[0], coinbase_data=None),)),
            COINBASE_PROFILE)
        present_empty = bytearray(absent)
        present_empty[57] = 1
        present_empty.insert(58, 0)
        with self.assertRaises(SigningError):
            decode_transaction(bytes(present_empty), COINBASE_PROFILE)
        nonminimal = bytearray(COINBASE_WIRE)
        nonminimal[58] = 253
        nonminimal[59:59] = bytes((3, 0))
        with self.assertRaises(SigningError):
            decode_transaction(bytes(nonminimal), COINBASE_PROFILE)
        token = Output(1, tx.outputs[0].value, bytes([1]) + bytes(31),
                       tx.outputs[0].branches, tx.outputs[0].paths)
        with self.assertRaises(SigningError) as caught:
            encode_transaction(replace(tx, outputs=(token,)), COINBASE_PROFILE)
        self.assertEqual(str(caught.exception), "coinbase shape")
        with self.assertRaises(SigningError) as caught:
            signing_message(tx, COINBASE_PROFILE, bytes(32), (None,), 0, 0, 0)
        self.assertEqual(str(caught.exception), "coinbase is not signed")


if __name__ == "__main__":
    unittest.main()
