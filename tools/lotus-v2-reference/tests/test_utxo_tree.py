"""UtxoRoot tree structure: which nodes exist and what they hash.

Proof encoding and verification are in test_utxo_proof.py.
"""

import random
import unittest

import blake3

from lotus_v2_reference import utxo_tree as t
from lotus_v2_reference.utxo_tree import EMPTY_ROOT, bit, leaf_hash, node_hash, prefix

from _coins import coin


def record(txid: bytes, index: int, value: int = 1000) -> bytes:
    return coin(txid, index, value)


def key_of(r: bytes) -> bytes:
    return t.outpoint_key(r[:36])


class Trie:
    """Incremental Patricia trie, independent of the scalar recursion."""

    def __init__(self):
        self.top = None  # ("leaf", key, record) or ("node", d, p, left, right)

    @staticmethod
    def first_diff(a: bytes, b: bytes) -> int:
        x = int.from_bytes(a, "little") ^ int.from_bytes(b, "little")
        return (x & -x).bit_length() - 1

    @staticmethod
    def any_key(n):
        while n[0] == "node":
            n = n[3]
        return n[1]

    def insert(self, r: bytes):
        k = key_of(r)
        new = ("leaf", k, r)

        def go(n):
            if n is None:
                return new
            other = self.any_key(n)
            if n[0] == "node":
                d, p = n[1], n[2]
                if prefix(k, d) == p:
                    if bit(k, d):
                        return ("node", d, p, n[3], go(n[4]))
                    return ("node", d, p, go(n[3]), n[4])
            elif n[1] == k:
                raise ValueError("occupied")
            s = self.first_diff(k, other)
            pair = (n, new) if bit(k, s) else (new, n)
            return ("node", s, prefix(k, s), *pair)

        self.top = go(self.top)

    def erase(self, r: bytes):
        k = key_of(r)

        def go(n):
            if n[0] == "leaf":
                if n[1] != k:
                    raise KeyError
                return None
            d, p, left, right = n[1:]
            if bit(k, d):
                right = go(right)
            else:
                left = go(left)
            if left is None:
                return right
            if right is None:
                return left
            return ("node", d, p, left, right)

        self.top = go(self.top)

    def root(self):
        def h(n):
            if n[0] == "leaf":
                return leaf_hash(n[2])
            return node_hash(n[1], n[2], h(n[3]), h(n[4]))

        return EMPTY_ROOT if self.top is None else h(self.top)


def random_records(rng: random.Random, count: int, share: float = 0.5) -> list[bytes]:
    out, txids = [], []
    while len(out) < count:
        if txids and rng.random() < share:
            txid = rng.choice(txids)
        else:
            txid = rng.randbytes(32)
            if rng.random() < 0.2 and txids:  # Long shared prefix with another tx.
                cut = rng.randrange(1, 28)
                txid = rng.choice(txids)[:cut] + txid[cut:]
            txids.append(txid)
        r = record(txid, rng.randrange(0, 1 << rng.choice((1, 4, 8, 32))), rng.randrange(3, 1 << 40))
        if all(key_of(r) != key_of(o) for o in out):
            out.append(r)
    return out


TXID = bytes(range(32))


def H(payload: bytes) -> bytes:
    """H_utxo, written out here rather than taken from the module under test."""
    return blake3.blake3(b"Lotus/v2/utxo\0" + payload).digest()


class FixedVectors(unittest.TestCase):
    """Shared with src/lotus_v2/test_sparse_state.cpp (MakeCoin(0), (48), (1))."""

    COIN_0 = bytes.fromhex(
        "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f00000000"
        "2d00e803000000000000011111111111111111111111111111111111111111111111111111111111111111010100"
        "0700000000000000d204000000000000010200000000000000000"
        "7cd400100000000")

    def test_empty_leaf_and_nodes(self):
        self.assertEqual(EMPTY_ROOT.hex(), "8006a077938a575c157a0d537fea697a65538c100ce5c6a8ad750e7226418e7c")
        self.assertEqual(H(b"\x02"), EMPTY_ROOT)
        c0, c48, c1 = record(TXID, 0), record(TXID, 48), record(TXID, 1)
        self.assertEqual(c0, self.COIN_0)
        leaf = lambda r: H(b"\x00" + t.outpoint_key(r[:36]) + bytes([len(r)]) + r)
        self.assertEqual(leaf(c0).hex(), "927c546dbc432596769cd2ff7261757a5536c17560c60f5ba4dd9ac5bb5d1ab6")
        # Indices 0 and 48 first differ at key bit 228 (byte 28 bit 4); 48's bit is 0.
        p228 = bytes(range(28)) + bytes([0x1c & 0x0f, 0, 0, 0])
        pair = H(b"\x03" + (228).to_bytes(2, "little") + p228 + leaf(c48) + leaf(c0))
        self.assertEqual(pair.hex(), "76355be594a6e23bc54c209092d9c0cad35e7f2d60dc9c8721500e4488cc9538")
        self.assertEqual(t.root([c0, c48]), pair)
        # Index 1 leaves them at bit 224 (byte 28 bit 0: 0x1c has 0, 0x1d has 1).
        p224 = bytes(range(28)) + bytes(4)
        top = H(b"\x03" + (224).to_bytes(2, "little") + p224 + pair + leaf(c1))
        self.assertEqual(top.hex(), "10cacfc00bcc3e3e3fce5f6cfac823b2a2aac5c5100907fd10d050ae49038fe2")
        self.assertEqual(t.root([c1, c48, c0]), top)


class StructureTests(unittest.TestCase):
    def test_empty_and_single(self):
        self.assertEqual(t.root([]), EMPTY_ROOT)
        r = record(TXID, 0)
        self.assertEqual(t.root([r]), leaf_hash(r))

    def test_outputs_of_one_transaction_split_once(self):
        a, b = record(TXID, 0), record(TXID, 48)  # Keys first differ at bit 228.
        ka = key_of(a)
        self.assertEqual(Trie.first_diff(ka, key_of(b)), 228)
        self.assertEqual(bit(ka, 228), 1)  # txid[28] = 28 has bit 4 set; 28 ^ 48 does not.
        expected = node_hash(228, prefix(ka, 228), leaf_hash(b), leaf_hash(a))
        self.assertEqual(t.root([b, a]), expected)

    def test_top_node_records_its_depth_and_prefix(self):
        lo = bytes([0b0100]) + bytes(31)  # Bit 0 equal, bit 1 equal, split at 2.
        hi = bytes([0b0000]) + bytes(31)
        a, b = record(lo, 0), record(hi, 0)
        self.assertEqual(t.root([a, b]), node_hash(2, prefix(lo, 2), leaf_hash(b), leaf_hash(a)))
        self.assertNotEqual(prefix(lo, 2), lo)

    def test_prefix_and_depth_are_bound(self):
        a, b = record(TXID, 0), record(TXID, 48)
        good = t.root([a, b])
        ka = key_of(a)
        self.assertNotEqual(good, node_hash(227, prefix(ka, 227), leaf_hash(a), leaf_hash(b)))
        with self.assertRaises(ValueError):
            node_hash(227, prefix(ka, 228), leaf_hash(a), leaf_hash(b))  # P bit at d.
        la, lb = leaf_hash(a), leaf_hash(b)
        with self.assertRaises(ValueError):
            node_hash(228, prefix(ka, 228), la[:31], la[31:] + lb)  # Same preimage, other widths.
        self.assertNotEqual(good, node_hash(228, bytes(32), leaf_hash(a), leaf_hash(b)))

    def test_deletion_promotes_the_remaining_child_unchanged(self):
        a, b, c = record(TXID, 0), record(TXID, 48), record(TXID, 1)
        trie = Trie()
        for r in (a, b, c):
            trie.insert(r)
        sub = t.root([a, b])
        trie.erase(c)
        self.assertEqual(trie.root(), sub)
        self.assertEqual(t.root([a, b]), sub)

    def test_duplicate_key_rejects(self):
        a = record(TXID, 0)
        twin_txid = TXID[:28] + (int.from_bytes(TXID[28:], "little") ^ 5).to_bytes(4, "little")
        with self.assertRaises(ValueError):
            t.root([a, record(twin_txid, 5)])


class RandomizedEquivalence(unittest.TestCase):
    def test_scalar_matches_incremental_under_insert_and_erase(self):
        rng = random.Random(20261116)
        for trial in range(40):
            records = random_records(rng, rng.randrange(1, 60))
            trie, live = Trie(), []
            order = records[:]
            rng.shuffle(order)
            for r in order:
                trie.insert(r)
                live.append(r)
                if rng.random() < 0.3:
                    gone = live.pop(rng.randrange(len(live)))
                    trie.erase(gone)
                self.assertEqual(trie.root(), t.root(live), trial)
            shuffled = live[:]
            rng.shuffle(shuffled)
            self.assertEqual(t.root(shuffled), t.root(live))


if __name__ == "__main__":
    unittest.main()
