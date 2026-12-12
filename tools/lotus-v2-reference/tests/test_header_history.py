"""The header history tree against the node's vectors, byte for byte.

vectors/header_history_vectors.json is the node's file
src/test/data/header_history_vectors.json; the two copies must stay identical.
"""

import json
import unittest
from pathlib import Path

import blake3

from lotus_v2_reference import header_history as hh
from lotus_v2_reference.block import state_core, state_root, state_root_from_core

VECTORS = json.loads(
    (Path(__file__).resolve().parents[1] / "vectors" / "header_history_vectors.json").read_text())
CHAIN = bytes.fromhex(VECTORS["chain_id"])


def node_of(row):
    return hh.Node(bytes.fromhex(row["hash"]), int.from_bytes(bytes.fromhex(row["w"]), "little"),
                   row["mtp"])


def leaves_and_ids():
    leaves, ids = [], []
    for row in VECTORS["leaves"]:
        block_id = bytes.fromhex(row["block_id"])
        leaves.append(hh.leaf_node(CHAIN, row["height"], block_id,
                                   hh.work_of_bits(row["bits"]), row["mtp"]))
        ids.append(block_id)
    return leaves, ids


class HeaderHistoryVectors(unittest.TestCase):
    def test_leaves(self):
        leaves, _ = leaves_and_ids()
        for row, leaf in zip(VECTORS["leaves"], leaves):
            preimage = CHAIN + b"\x00" + row["height"].to_bytes(8, "little") + bytes.fromhex(row["block_id"])
            self.assertEqual(preimage.hex(), row["preimage"])
            self.assertEqual(leaf, node_of(row))
            self.assertEqual(leaf.encode().hex(), row["hash"] + row["w"] + row["mtp"].to_bytes(8, "little").hex())

    def test_every_node_preimage_and_root(self):
        leaves, _ = leaves_and_ids()
        self.assertEqual([t["count"] for t in VECTORS["trees"]], [0, 1, 2, 3, 4, 5, 8])
        for tree in VECTORS["trees"]:
            count = tree["count"]
            levels = hh.build_levels(CHAIN, leaves[:count])
            self.assertEqual([[n for n in level] for level in levels],
                             [[node_of(n) for n in level] for level in tree["levels"]])
            for k, level in enumerate(tree["internal_preimages"]):
                for i, expected in enumerate(level):
                    left = levels[k][2 * i]
                    right = levels[k][2 * i + 1] if 2 * i + 1 < len(levels[k]) else None
                    self.assertEqual(hh.internal_preimage(CHAIN, k, left, right).hex(), expected)
            if count:
                self.assertEqual(hh.root_preimage(CHAIN, count, levels[-1][0]).hex(),
                                 tree["root_preimage"])
                self.assertEqual(len(levels) - 1, hh.depth(count))
            else:
                self.assertEqual(tree["root_preimage"], "")
            self.assertEqual(hh.tree_root(CHAIN, leaves[:count]).hex(), tree["root"])
            self.assertEqual(sum(n.w for n in leaves[:count]).to_bytes(32, "little").hex(),
                             tree["total_work"])

    def test_frontier_reaches_the_same_roots(self):
        leaves, ids = leaves_and_ids()
        roots = {t["count"]: t["root"] for t in VECTORS["trees"]}
        frontier = hh.Frontier()
        self.assertEqual(frontier.root(CHAIN), bytes(32))
        for height, (leaf, block_id) in enumerate(zip(leaves, ids)):
            frontier = frontier.append(CHAIN, block_id, leaf.w, leaf.mtp)
            self.assertEqual(frontier.count, height + 1)
            self.assertEqual(frontier.root(CHAIN), hh.tree_root(CHAIN, leaves[:height + 1]))
            if frontier.count in roots:
                self.assertEqual(frontier.root(CHAIN).hex(), roots[frontier.count])
            self.assertEqual(frontier.total_work(), sum(n.w for n in leaves[:height + 1]))
            self.assertEqual(hh.Frontier.decode(frontier.encode()), frontier)
            self.assertEqual(len(frontier.encode()), 8 + 72 * bin(frontier.count).count("1"))

    def test_state_root_in_two_steps(self):
        state = VECTORS["state"]
        utxo, record = bytes.fromhex(state["utxo_root"]), bytes.fromhex(state["record"])
        preimage = b"\x01" + utxo + bytes([len(record)]) + record
        self.assertEqual(preimage.hex(), state["core_preimage"])
        core = blake3.blake3(b"Lotus/v2/state\x00" + preimage).digest()
        self.assertEqual(core.hex(), state["core"])
        for row in state["roots"]:
            history = bytes.fromhex(row["history_root"])
            self.assertEqual((b"\x00" + CHAIN + row["height"].to_bytes(8, "little") + core + history).hex(),
                             row["preimage"])
            self.assertEqual(state_root_from_core(CHAIN, row["height"], core, history).hex(),
                             row["state_root"])
        self.assertEqual(state["roots"][0]["history_root"],
                         next(t["root"] for t in VECTORS["trees"] if t["count"] == 5))
        self.assertEqual(state["roots"][1]["history_root"], "00" * 32)


class HeaderHistoryRules(unittest.TestCase):
    def test_times_must_not_decrease(self):
        a = hh.leaf_node(CHAIN, 0, b"\x01" * 32, 5, 100)
        b = hh.leaf_node(CHAIN, 1, b"\x02" * 32, 5, 99)
        with self.assertRaisesRegex(hh.HistoryError, "times out of order"):
            hh.internal_node(CHAIN, 0, a, b)
        hh.internal_node(CHAIN, 0, a, hh.leaf_node(CHAIN, 1, b"\x02" * 32, 5, 100))
        frontier = hh.Frontier().append(CHAIN, b"\x01" * 32, 5, 100)
        with self.assertRaises(hh.HistoryError):
            frontier.append(CHAIN, b"\x02" * 32, 5, 99)
        # Peaks that are never merged by the append must still join.
        two = frontier.append(CHAIN, b"\x02" * 32, 5, 100)
        with self.assertRaises(hh.HistoryError):
            two.append(CHAIN, b"\x03" * 32, 5, 99)

    def test_work_must_stay_below_2_256(self):
        half = 1 << 255
        a = hh.leaf_node(CHAIN, 0, b"\x01" * 32, half, 1)
        with self.assertRaisesRegex(hh.HistoryError, "work overflow"):
            hh.internal_node(CHAIN, 0, a, hh.leaf_node(CHAIN, 1, b"\x02" * 32, half, 1))
        joined = hh.internal_node(CHAIN, 0, a, hh.leaf_node(CHAIN, 1, b"\x02" * 32, half - 1, 1))
        self.assertEqual(joined.w, (1 << 256) - 1)

    def test_padding(self):
        a = hh.leaf_node(CHAIN, 0, b"\x01" * 32, 7, 9)
        padded = hh.internal_node(CHAIN, 0, a, None)
        self.assertEqual((padded.w, padded.mtp), (7, 9))
        self.assertEqual(hh.internal_preimage(CHAIN, 0, a, None)[-72:], bytes(72))
        self.assertEqual(len(hh.internal_preimage(CHAIN, 0, a, None)), 32 + 2 + 144)

    def test_work_of_bits(self):
        self.assertEqual(hh.work_of_bits(0x207FFFFF), 2)
        self.assertEqual(hh.work_of_bits(0x1D00FFFF), 4295032833)
        for bad in (0x1D800000, 0x1D000000):
            with self.assertRaises(hh.HistoryError):
                hh.work_of_bits(bad)


class HeaderHistoryProofs(unittest.TestCase):
    def test_inclusion_prefix_and_window(self):
        leaves, ids = leaves_and_ids()
        for count in range(1, 9):
            root = hh.tree_root(CHAIN, leaves[:count])
            for height in range(count):
                proof = hh.build_inclusion_proof(CHAIN, leaves[:count], ids[:count], height)
                self.assertEqual(len(proof.siblings), hh.depth(count))
                prefix, total = hh.verify_inclusion_proof(CHAIN, proof, root)
                self.assertEqual(prefix, sum(n.w for n in leaves[:height]))
                self.assertEqual(total, sum(n.w for n in leaves[:count]))
                wire = proof.encode()
                self.assertEqual(len(wire), 89 + 72 * len(proof.siblings))
                self.assertEqual(hh.InclusionProof.decode(wire), proof)
                # The tree block `height` itself committed is the left part.
                hh.verify_prefix(CHAIN, proof, hh.tree_root(CHAIN, leaves[:height]))
                if height:
                    with self.assertRaises(hh.HistoryError):
                        hh.verify_prefix(CHAIN, proof, hh.tree_root(CHAIN, leaves[:height - 1]))
                for level in range(4):
                    if (height >> level) == 0:
                        continue
                    index = (height >> level) - 1
                    neighbour = hh.build_node_proof(CHAIN, leaves[:count], level, index)
                    hh.verify_node_proof(CHAIN, neighbour, root)
                    begin, work = hh.verify_window(CHAIN, proof, neighbour, level, root)
                    self.assertEqual(begin, index << level)
                    self.assertEqual(work, sum(n.w for n in leaves[begin:height]))

    def test_a_changed_proof_fails(self):
        leaves, ids = leaves_and_ids()
        root = hh.tree_root(CHAIN, leaves[:5])
        proof = hh.build_inclusion_proof(CHAIN, leaves[:5], ids[:5], 4)
        hh.verify_inclusion_proof(CHAIN, proof, root)
        # Leaf 4 of 5 sits on the padded edge: its siblings there are empty.
        self.assertTrue(proof.siblings[0].is_empty and proof.siblings[1].is_empty)
        import dataclasses
        for changed in (
            dataclasses.replace(proof, w=proof.w + 1),
            dataclasses.replace(proof, mtp=proof.mtp + 1),
            dataclasses.replace(proof, total_count=6),
            dataclasses.replace(proof, leaf_height=3),
            dataclasses.replace(proof, siblings=(leaves[0],) + proof.siblings[1:]),
            dataclasses.replace(proof, siblings=proof.siblings[:-1]),
        ):
            with self.assertRaises(hh.HistoryError):
                hh.verify_inclusion_proof(CHAIN, changed, root)
        inner = hh.build_inclusion_proof(CHAIN, leaves[:5], ids[:5], 1)
        swapped = dataclasses.replace(inner, siblings=(hh.EMPTY,) + inner.siblings[1:])
        with self.assertRaises(hh.HistoryError):
            hh.verify_inclusion_proof(CHAIN, swapped, root)


class HeaderHistoryProofVectors(unittest.TestCase):
    """The node's proof vectors, over a chain of 37 blocks: this model builds
    the same proofs and must produce the same bytes, and rejects every proof
    marked to be rejected."""

    P = VECTORS["proofs"]

    def chain(self):
        leaves, ids = [], []
        for row in self.P["leaves"]:
            block_id = bytes.fromhex(row["block_id"])
            leaf = hh.leaf_node(CHAIN, row["height"], block_id,
                                int.from_bytes(bytes.fromhex(row["w"]), "little"), row["mtp"])
            self.assertEqual(leaf.hash.hex(), row["hash"])
            leaves.append(leaf)
            ids.append(block_id)
        self.assertEqual(len(leaves), self.P["count"])
        return leaves, ids

    @staticmethod
    def work(hexed):
        return int.from_bytes(bytes.fromhex(hexed), "little")

    def built(self, leaves, ids, row):
        count = row["total_count"]
        proof = hh.build_inclusion_proof(CHAIN, leaves[:count], ids[:count], row["leaf_height"])
        self.assertEqual(proof.encode().hex(), row["proof"])
        self.assertEqual(hh.InclusionProof.decode(bytes.fromhex(row["proof"])), proof)
        return proof

    def test_root(self):
        leaves, _ = self.chain()
        self.assertEqual(hh.tree_root(CHAIN, leaves).hex(), self.P["root"])

    def test_inclusion(self):
        leaves, ids = self.chain()
        self.assertTrue(self.P["inclusion"])
        for row in self.P["inclusion"]:
            proof = self.built(leaves, ids, row)
            root = bytes.fromhex(row["root"])
            self.assertEqual(hh.tree_root(CHAIN, leaves[:row["total_count"]]), root)
            prefix, total = hh.verify_inclusion_proof(CHAIN, proof, root)
            self.assertEqual(prefix, self.work(row["prefix_work"]))
            self.assertEqual(total, self.work(row["total_work"]))

    def test_opening(self):
        row = self.P["opening"]
        core = state_core(bytes.fromhex(row["utxo_root"]), bytes.fromhex(row["record"]))
        self.assertEqual(core.hex(), row["core"])
        self.assertEqual(
            state_root_from_core(CHAIN, row["height"], core,
                                 bytes.fromhex(row["history_root"])).hex(),
            row["state_root"])

    def test_prefix(self):
        leaves, ids = self.chain()
        self.assertTrue(self.P["prefix"])
        for row in self.P["prefix"]:
            proof = self.built(leaves, ids, row)
            hh.verify_inclusion_proof(CHAIN, proof, bytes.fromhex(row["root"]))
            committed = bytes.fromhex(row["committed_root"])
            self.assertEqual(hh.tree_root(CHAIN, leaves[:row["leaf_height"]]), committed)
            hh.verify_prefix(CHAIN, proof, committed)
            self.assertTrue(row["other_roots"])
            for other in row["other_roots"]:
                with self.assertRaises(hh.HistoryError):
                    hh.verify_prefix(CHAIN, proof, bytes.fromhex(other))

    def test_windows(self):
        leaves, ids = self.chain()
        self.assertTrue(self.P["windows"])
        for row in self.P["windows"]:
            proof = self.built(leaves, ids, row)
            root = bytes.fromhex(row["root"])
            count, h = row["total_count"], row["leaf_height"]
            self.assertEqual([lv["level"] for lv in row["levels"]],
                             [i for i in range(4, 64) if (h >> i) >= 1])
            for lv in row["levels"]:
                expected = lv["left_neighbour"]
                neighbour = hh.build_node_proof(CHAIN, leaves[:count], lv["level"], (h >> lv["level"]) - 1)
                self.assertEqual((neighbour.level, neighbour.index, neighbour.total_count),
                                 (expected["level"], expected["index"], expected["total_count"]))
                self.assertEqual(neighbour.node, node_of(expected["node"]))
                self.assertEqual(list(neighbour.siblings), [node_of(n) for n in expected["siblings"]])
                hh.verify_node_proof(CHAIN, neighbour, root)
                begin, work = hh.verify_window(CHAIN, proof, neighbour, lv["level"], root)
                self.assertEqual(begin, lv["begin"])
                self.assertEqual(work, self.work(lv["work"]))
                self.assertEqual(work, sum(n.w for n in leaves[begin:h]))

    def test_must_reject(self):
        self.assertEqual(len(self.P["must_reject"]), 14)
        for row in self.P["must_reject"]:
            with self.subTest(why=row["why"]):
                with self.assertRaises(hh.HistoryError):
                    proof = hh.InclusionProof.decode(bytes.fromhex(row["proof"]))
                    hh.verify_inclusion_proof(CHAIN, proof, bytes.fromhex(row["root"]))


if __name__ == "__main__":
    unittest.main()
