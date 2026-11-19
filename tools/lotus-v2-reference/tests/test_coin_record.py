import unittest

import blake3

from lotus_v2_reference.coin import CoinRecord, decode_coin
from lotus_v2_reference.encoding import DecodeError, Output
from lotus_v2_reference.utxo_tree import leaf_hash

from _coins import BRANCH

# Shared with src/lotus_v2/test_sparse_state.cpp: both must reproduce these
# bytes exactly. Outpoint 00..1f:5, native value 1000 on one branch of 0x11
# bytes, created at height 7 under parent MTP 1234, not a coinbase, carrying
# a fee share of 250,000 atoms (expiry 7 + 131,400 + 250,000 = 381,407).
PAID_COIN = bytes.fromhex(
    "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f"  # txid
    "05000000"                                                          # output_index
    "2d"                                                                # Bytes(Output): 45
    "00" "e803000000000000" "01" + "11" * 32 + "01" "01" "00"           # flags, value, branches, paths
    + "0700000000000000"                                                # creation_height
    "d204000000000000"                                                  # creation_parent_mtp
    "00"                                                                # coinbase
    "02"                                                                # encoding_version
    "90d0030000000000"                                                  # fee_per_output
    "dfd1050000000000"                                                  # expiration_height
)
PAID_LEAF = "2fd68aeaeea74d4a0be91d2efc702dcf69e0a008e358c04a635ca19115f144b3"


def paid() -> CoinRecord:
    return CoinRecord(bytes(range(32)), 5, Output(0, 1000, None, (BRANCH,), ((0,),)), 7, 1234,
                      False, 250000)


class CoinRecordVectors(unittest.TestCase):
    def test_fixed_coin_bytes(self):
        self.assertEqual(len(PAID_COIN), 116)
        self.assertEqual(paid().encode(), PAID_COIN)
        self.assertEqual(decode_coin(PAID_COIN).encode(), PAID_COIN)
        self.assertEqual(decode_coin(PAID_COIN).expiration_height, 381407)

    def test_leaf_hashes_the_length_prefixed_record(self):
        # UtxoLeaf = H("Lotus/v2/utxo\0" || 00 || key || CompactSize(116) || Coin),
        # key = txid with its last word XORed with the index (1c ^ 5 = 19 ... 1f).
        key = bytes(range(28)) + bytes([0x1c ^ 5, 0x1d, 0x1e, 0x1f])
        preimage = b"Lotus/v2/utxo\0" + b"\x00" + key + bytes([116]) + PAID_COIN
        self.assertEqual(blake3.blake3(preimage).hexdigest(), PAID_LEAF)
        self.assertEqual(leaf_hash(PAID_COIN).hex(), PAID_LEAF)

    def test_coinbase_lifespan_and_saturation(self):
        record = CoinRecord(bytes(32), 0, paid().output, 7, 1234, True, 0)
        self.assertEqual(record.encode()[-17:], bytes([2]) + bytes(8) + (7 + 21024000).to_bytes(8, "little"))
        late = CoinRecord(bytes(32), 0, paid().output, (1 << 64) - 5, 0, False, 0)
        self.assertEqual(late.expiration_height, (1 << 64) - 1)


class CoinRecordRejections(unittest.TestCase):
    def rejects(self, raw: bytes, why: str):
        with self.assertRaises(DecodeError, msg=why):
            decode_coin(raw)

    def test_each_field_is_checked(self):
        raw = bytearray(PAID_COIN)
        self.rejects(bytes(raw[:-1]), "truncated expiry")
        self.rejects(bytes(raw) + b"\x00", "trailing byte")
        self.rejects(bytes(raw[:-17]), "no version or provenance")
        bad = bytearray(raw); bad[-17] = 1
        self.rejects(bytes(bad), "encoding version 1")
        bad = bytearray(raw); bad[-18] = 2
        self.rejects(bytes(bad), "coinbase flag 2")
        self.rejects(bytes(raw[:-8]) + bytes(8), "zero expiration height")
        # The decoder keeps a stored expiry; only the leaf authenticates it.
        other = bytearray(raw); other[-1] ^= 1
        self.assertEqual(decode_coin(bytes(other)).expiration_height, 381407 ^ (1 << 56))
        long_len = raw[:36] + b"\xfd\x2d\x00" + raw[37:]
        self.rejects(bytes(long_len), "nonminimal output length")

    def test_burn_coins_never_encode(self):
        burn = Output(2, 1000, None, (BRANCH,), ())
        with self.assertRaises(ValueError):
            CoinRecord(bytes(32), 0, burn, 7, 1234, False, 0).encode()


if __name__ == "__main__":
    unittest.main()
