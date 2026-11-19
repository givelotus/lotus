"""UtxoRoot proofs: the wire frame and every verifier rule.

Each rejection is checked against the root the malformed proof itself folds
to (``implied_root``), not only against the true root: a check that is only
ever reached through a root mismatch is not tested by a mismatch.
"""

import random
import unittest

import blake3

from lotus_v2_reference import utxo_tree as t
from lotus_v2_reference.encoding import DecodeError
from lotus_v2_reference.utxo_tree import EMPTY_ROOT, Proof, bit, prefix

from _coins import coin
from test_utxo_tree import TXID, random_records


def H(payload: bytes) -> bytes:
    return blake3.blake3(b"Lotus/v2/utxo\0" + payload).digest()


def implied_root(query: bytes, p: Proof) -> bytes:
    """The root a proof folds to, with none of the verifier's rules applied."""
    key = t.outpoint_key(query)
    if p.presence in (1, 2):
        acc = H(b"\x00" + t.outpoint_key(p.coin[:36]) + bytes([len(p.coin)]) + p.coin)
    elif p.presence == 3:
        d, pp, l, r = p.node
        acc = H(b"\x03" + d.to_bytes(2, "little") + pp + l + r)
    else:
        acc = EMPTY_ROOT
    depths = [d for d in range(255, -1, -1) if p.bitmap >> d & 1]
    for d, sib in zip(depths, p.siblings):
        pair = sib + acc if bit(key, d) else acc + sib
        acc = H(b"\x03" + d.to_bytes(2, "little") + prefix(key, d) + pair)
    return acc


def k_of(p: Proof) -> int:
    return p.bitmap.bit_length()


# Shared with src/lotus_v2/test_sparse_state.cpp: forty coins with txid
# i || 5a || 00.. (i = 0 .. 39), output 0, value 1000 + i, the MakeCoin shape.
def forty() -> list[bytes]:
    return [coin(bytes([i, 0x5A]) + bytes(30), 0, 1000 + i) for i in range(40)]


FORTY_ROOT = "ae0b64b01c51be326ab018f8f8c86d7713c6e4b554a4917d3b13ef1e88354f22"
# Coin 0's proof cut after the top split (bit 0), ending at the real node of
# the twenty even coins (d = 1, P = 0) as a presence-3 terminal. It folds to
# FORTY_ROOT; a verifier must still reject it.
FORTY_FORGED = (
    "03" "0100" + "00" * 32
    + "eb744290b6e453c36c518e3810612b6cbbcbdde014663a3f7ebdcd07e78db6b1"
    "6b95a2196abd2f69fd90e35615201d38529777f19fa0e4e3705ee567dc68d7a2"
    "01" + "00" * 31
    + "33f8742dfff8c703cc99f46688849edc2838e07c0e64b77525a22f0db15dc4ae")


class RoundTrips(unittest.TestCase):
    def queries(self, rng, records):
        yield from (r[:36] for r in records)
        for r in records[:10]:
            yield r[:32] + (int.from_bytes(r[32:36], "little") + 1).to_bytes(4, "little")
            yield bytes([r[0] ^ 1]) + r[1:36]
        for _ in range(10):
            yield rng.randbytes(36)

    def test_every_presence_verifies_and_survives_the_wire(self):
        rng = random.Random(7)
        seen = {0}
        empty = t.prove([], b"\x00" * 36)
        self.assertTrue(t.verify(b"\x00" * 36, empty, EMPTY_ROOT))
        self.assertEqual(t.encode_proof(empty), bytes(33))
        for _ in range(30):
            records = random_records(rng, rng.randrange(1, 40))
            root = t.root(records)
            live = {x[:36] for x in records}
            for q in self.queries(rng, records):
                p = t.prove(records, q)
                self.assertEqual(p.presence == 1, q in live)
                self.assertTrue(t.verify(q, p, root))
                self.assertEqual(t.decode_proof(t.encode_proof(p)), p)
                self.assertEqual(implied_root(q, p), root)
                seen.add(p.presence)
        self.assertEqual(seen, {0, 1, 2, 3})


class WireFrame(unittest.TestCase):
    """presence:u8 || [Bytes(Coin)] || [u16 d_t || P_t || l_t || r_t] || bitmap:32 || siblings."""

    def setUp(self):
        self.c0, self.c48, self.c1 = coin(TXID, 0), coin(TXID, 48), coin(TXID, 1)
        self.records = [self.c0, self.c48, self.c1]
        self.query = coin(TXID, 2)[:36]  # Leaves the pair's prefix at bit 225.
        self.proof = t.prove(self.records, self.query)

    def test_divergent_frame_bytes(self):
        p = self.proof
        self.assertEqual(p.presence, 3)
        self.assertEqual(p.node[0], 228)
        self.assertEqual(p.bitmap, 1 << 224)
        wire = t.encode_proof(p)
        expected = (b"\x03" + (228).to_bytes(2, "little") + p.node[1] + p.node[2] + p.node[3]
                    + (1 << 224).to_bytes(32, "little") + p.siblings[0])
        self.assertEqual(wire, expected)
        self.assertEqual(len(wire), 1 + 2 + 96 + 32 + 32)
        self.assertEqual(wire[3 + 28], 0x1C & 0x0F)  # P_t: txid bits 224..227 of 0x1c, rest zero.

    def test_member_frame_carries_a_length_prefixed_coin(self):
        p = t.prove(self.records, self.c0[:36])
        wire = t.encode_proof(p)
        self.assertEqual(wire[:2], bytes([1, len(self.c0)]))
        self.assertEqual(wire[2:2 + len(self.c0)], self.c0)

    def rejects(self, wire: bytes, why: str):
        with self.assertRaises((DecodeError, ValueError), msg=why):
            t.decode_proof(wire)

    def test_malformed_frames(self):
        wire = t.encode_proof(self.proof)
        self.rejects(wire[:-1], "truncated sibling")
        self.rejects(wire + b"\x00", "trailing byte")
        for cut in (0, 1, 2, 3, 35, 99, 130):
            self.rejects(wire[:cut], "truncated at %d" % cut)
        self.rejects(b"\x04" + wire[1:], "presence 4")
        self.rejects(b"\x03" + (256).to_bytes(2, "little") + wire[3:], "terminal depth 256")
        self.rejects(b"\x03" + (0xFFFF).to_bytes(2, "little") + wire[3:], "terminal depth 65535")
        member = t.encode_proof(t.prove(self.records, self.c0[:36]))
        n = len(self.c0)
        self.rejects(member[:1] + b"\xfd" + n.to_bytes(2, "little") + member[2:], "nonminimal coin length")
        self.rejects(member[:1] + bytes([n - 1]) + member[2:], "coin length one short")
        self.rejects(member[:1] + bytes([n + 1]) + member[2:], "coin length one long")
        bad_coin = bytearray(member)
        bad_coin[2 + n - 17] = 1  # Coin encoding version 1.
        self.rejects(bytes(bad_coin), "noncanonical coin")
        self.rejects(bytes(33)[:-1], "empty-map frame truncated")
        self.rejects(bytes(33) + bytes(32), "empty-map frame with a sibling for no bitmap bit")


class Boundaries(unittest.TestCase):
    def test_split_at_bit_255_gives_k_256(self):
        # Indices 0 and 2^31 differ only in key bit 255.
        a, b = coin(TXID, 0), coin(TXID, 1 << 31)
        records = [a, b]
        root = t.root(records)
        p = t.prove(records, a[:36])
        self.assertEqual((p.presence, p.bitmap, k_of(p)), (1, 1 << 255, 256))
        self.assertTrue(t.verify(a[:36], p, root))

    def test_absence_of_an_outpoint_whose_key_is_occupied(self):
        # (T', i') with T' = T with its last word XORed with 1 and i' = i ^ 1
        # has the key of (T, i): the proof ends at (T, i)'s leaf, and k = 256.
        a, b = coin(TXID, 0), coin(TXID, 1 << 31)
        records = [a, b]
        twin_txid = TXID[:28] + (int.from_bytes(TXID[28:], "little") ^ 1).to_bytes(4, "little")
        twin = twin_txid + (1).to_bytes(4, "little")
        self.assertEqual(t.outpoint_key(twin), t.outpoint_key(a[:36]))
        p = t.prove(records, twin)
        self.assertEqual((p.presence, p.coin, k_of(p)), (2, a, 256))
        self.assertTrue(t.verify(twin, p, t.root(records)))

    def test_divergent_node_at_depth_255(self):
        # A pair split at 255 under a key that a query leaves at bit 100.
        a, b = coin(TXID, 0), coin(TXID, 1 << 31)
        far = bytes([TXID[0] ^ 1]) + TXID[1:]
        records = [a, b, coin(far, 0)]
        root = t.root(records)
        q = bytearray(TXID + bytes(4))
        q[100 // 8] ^= 1 << (100 % 8)
        p = t.prove(records, bytes(q))
        self.assertEqual((p.presence, p.node[0], k_of(p)), (3, 255, 1))
        self.assertTrue(t.verify(bytes(q), p, root))

    def test_out_of_range_bitmaps_and_widths(self):
        a, b = coin(TXID, 0), coin(TXID, 1 << 31)
        root = t.root([a, b])
        p = t.prove([a, b], a[:36])
        for bitmap in (-1, 1 << 256, (1 << 256) | p.bitmap):
            self.assertFalse(t.verify(a[:36], Proof(1, a, None, bitmap, p.siblings), root))
        self.assertFalse(t.verify(a[:36], p, root[:31]), "31-byte expected root")
        self.assertFalse(t.verify(a[:36], p, root + b"\x00"), "33-byte expected root")
        short = Proof(1, a, None, p.bitmap, [p.siblings[0][:31]])
        self.assertFalse(t.verify(a[:36], short, root))
        self.assertFalse(t.verify(a[:36], short, implied_root(a[:36], short)), "31-byte sibling")
        self.assertFalse(t.verify(a[:36] + b"\x00", p, root), "37-byte query")


class Rejections(unittest.TestCase):
    """Each malformed proof is rejected against the root it implies."""

    def setUp(self):
        self.rng = random.Random(11)

    def find(self, presence):
        for _ in range(200):
            records = random_records(self.rng, self.rng.randrange(3, 30))
            for q in [r[:36] for r in records] + [self.rng.randbytes(36) for _ in range(10)]:
                p = t.prove(records, q)
                if p.presence == presence and p.bitmap:
                    return records, q, p
        self.fail("no proof with presence %d" % presence)

    def reject_both(self, q, bad, root, why):
        self.assertFalse(t.verify(q, bad, root), why + " (true root)")
        self.assertFalse(t.verify(q, bad, implied_root(q, bad)), why + " (implied root)")

    def test_member_proof_rules(self):
        records, q, p = self.find(1)
        r = t.root(records)
        self.assertFalse(t.verify(q, Proof(1, p.coin, None, p.bitmap, p.siblings[:-1]), r), "truncated")
        self.assertFalse(t.verify(q, Proof(1, p.coin, None, p.bitmap, p.siblings + [p.siblings[0]]), r), "trailing")
        self.reject_both(q, Proof(1, p.coin, None, p.bitmap, [EMPTY_ROOT] + p.siblings[1:]), r, "empty sibling")
        self.reject_both(q, Proof(2, p.coin, None, p.bitmap, p.siblings), r, "presence 2 for the query itself")
        low = (p.bitmap & -p.bitmap).bit_length() - 1
        moved = (p.bitmap ^ (1 << low)) | (1 << (low + 1)) if not p.bitmap >> (low + 1) & 1 else p.bitmap
        if moved != p.bitmap:
            # Moving a split depth leaves a well-formed proof of another tree:
            # the hash binding, not a separate rule, rejects it.
            self.assertFalse(t.verify(q, Proof(1, p.coin, None, moved, p.siblings), r), "split depth moved")
            self.assertTrue(t.verify(q, Proof(1, p.coin, None, moved, p.siblings),
                                     implied_root(q, Proof(1, p.coin, None, moved, p.siblings))))

    def test_other_leaf_rules(self):
        records, q, p = self.find(2)
        r = t.root(records)
        self.reject_both(q, Proof(1, p.coin, None, p.bitmap, p.siblings), r, "presence 1 for another coin")
        far = bytearray(q)
        far[0] ^= 1  # Disagrees with the leaf below k when bit 0 is a split on the walk.
        if p.bitmap & 1:
            self.reject_both(bytes(far), p, r, "leaf disagreeing with the query below k")

    def test_presence_zero_only_for_the_empty_map(self):
        records = random_records(self.rng, 5)
        q = self.rng.randbytes(36)
        sib = t.root(records)
        bad = Proof(0, bitmap=1, siblings=[sib])
        self.reject_both(q, bad, sib, "presence 0 with a nonzero bitmap")
        self.assertFalse(t.verify(q, Proof(0), sib))
        self.assertFalse(t.verify(q, Proof(4), EMPTY_ROOT))

    def test_divergent_node_rules(self):
        records, q, p = self.find(3)
        r = t.root(records)
        d, pp, left, right = p.node
        k = k_of(p)
        key = t.outpoint_key(q)

        def node(n):
            return Proof(3, None, n, p.bitmap, p.siblings)

        self.reject_both(q, node((d, pp, EMPTY_ROOT, right)), r, "empty child")
        dirty = bytearray(pp)
        if d + 1 < 256:
            dirty[(d + 1) // 8] |= 1 << ((d + 1) % 8)
            self.reject_both(q, node((d, bytes(dirty), left, right)), r, "prefix bit at or above d_t")
        # d_t below k also agrees with the query below d_t, so the divergence
        # rule rejects it too; k <= d_t is implied by that rule.
        self.reject_both(q, node((k - 1, prefix(pp, k - 1), left, right)), r, "d_t below k")
        self.reject_both(q, node((256, pp, left, right)), r, "terminal depth 256")
        self.reject_both(q, Proof(3, records[0], p.node, p.bitmap, p.siblings), r, "coin with node")
        below = bytearray(prefix(key, d))
        below[0] ^= 1  # Disagrees with the query at bit 0 < k.
        if k > 0:
            self.reject_both(q, node((d, bytes(below), left, right)), r, "prefix disagreeing below k")
        la = left
        self.reject_both(q, node((d, pp, la[:31], la[31:] + right)), r, "repartitioned children")

    def test_a_member_is_not_absent_below_its_top_split(self):
        """Truncate a member's proof after the top split and present the real
        node below it, with its true (d, P, l, r), as a presence-3 terminal.
        Only the rule that the query leaves the node's prefix rejects it: the
        proof folds to the true root."""
        records = forty()
        root = t.root(records)
        q = records[0][:36]
        full = t.prove(records, q)
        top = min(dd for dd in range(256) if full.bitmap >> dd & 1)  # The top split.
        near = [x for x in records if bit(t.outpoint_key(x[:36]), top) == bit(t.outpoint_key(q), top)]
        d = t._split([(t.outpoint_key(x[:36]), x) for x in near])
        side_left = [x for x in near if not bit(t.outpoint_key(x[:36]), d)]
        side_right = [x for x in near if bit(t.outpoint_key(x[:36]), d)]
        terminal = (d, prefix(t.outpoint_key(q), d), t.root(side_left), t.root(side_right))
        self.assertEqual(t.root(near), H(b"\x03" + d.to_bytes(2, "little") + terminal[1]
                                         + terminal[2] + terminal[3]))
        forged = Proof(3, None, terminal, 1 << top, [full.siblings[-1]])
        self.assertEqual(implied_root(q, forged), root, "the forgery folds to the true root")
        self.assertFalse(t.verify(q, forged, root))
        self.assertEqual(root.hex(), FORTY_ROOT)
        self.assertEqual(t.encode_proof(forged).hex(), FORTY_FORGED)


if __name__ == "__main__":
    unittest.main()
