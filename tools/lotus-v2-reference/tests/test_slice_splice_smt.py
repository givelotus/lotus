"""Tests for SLICE (0x95), SPLICE (0x96), SMT_ROOT (0xc7), and shared vectors."""

from __future__ import annotations

import json
import unittest
from pathlib import Path

from lotus_v2_reference import resources as r
from lotus_v2_reference.approved_cost import approved_vm_profile
from lotus_v2_reference.vm import (
    ASSIGNED,
    SMT_KEY_TAG,
    SMT_LEAF_TAG,
    SMT_NODE_TAG,
    VMError,
    decode,
    empty_smt_nodes,
    evaluate,
    number,
    smt_key_hash,
    smt_leaf_hash,
    smt_node_hash,
)
from lotus_v2_reference.vm_cost import static_size_cost

REPO_ROOT = Path(__file__).resolve().parents[3]
VECTORS_FILE = Path(__file__).resolve().parents[1] / "vectors" / "slice_splice_smt_vectors.json"


class SliceSpliceSmtTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.vectors = json.loads(VECTORS_FILE.read_text(encoding="utf-8"))
        cls.profile = approved_vm_profile()

    def test_opcodes_json_matches_assigned(self) -> None:
        opcodes_path = REPO_ROOT / "docs" / "lotus" / "tools" / "opcodes.json"
        data = json.loads(opcodes_path.read_text(encoding="utf-8"))
        by_byte = {int(entry["byte"], 16): entry["name"] for entry in data["opcodes"]}
        self.assertEqual(set(by_byte), ASSIGNED)
        self.assertEqual(len(by_byte), 246)
        self.assertEqual(by_byte[0x84], "SHA3_256")
        self.assertNotIn(0xFB, by_byte)
        self.assertNotIn(0xFC, by_byte)
        self.assertEqual(by_byte[0x95], "SLICE")
        self.assertEqual(by_byte[0x96], "SPLICE")
        self.assertEqual(by_byte[0xC7], "SMT_ROOT")

    def test_approved_opcode_schedule(self) -> None:
        ops = r.recommended_opcodes()
        self.assertEqual(ops[0x95], r.OpCharge(1, 0, 1))
        self.assertEqual(ops[0x96], r.OpCharge(1, 0, 1))
        self.assertEqual(r.SMT_ROOT_COST, 515)
        self.assertEqual(r.SMT_ROOT_COST, r.MERKLE_BASE + 256 * r.MERKLE_STEP[0])
        self.assertEqual(ops[0xC7], r.OpCharge(515, 0, 0))

    def test_smt_constants_and_tagged_helpers(self) -> None:
        nodes = empty_smt_nodes()
        self.assertEqual(len(nodes), 256)
        self.assertEqual(nodes[0], b"\x00" * 32)
        consts = self.vectors["smt_constants"]
        self.assertEqual(consts["tags"]["node"], SMT_NODE_TAG)
        self.assertEqual(consts["tags"]["key"], SMT_KEY_TAG)
        self.assertEqual(consts["tags"]["leaf"], SMT_LEAF_TAG)
        for i in range(4):
            self.assertEqual(nodes[i].hex(), consts["empty_smt_node_0_to_3"][i])
        self.assertEqual(nodes[255].hex(), consts["empty_smt_node_255"])
        self.assertEqual(
            smt_node_hash(255, nodes[255], nodes[255]).hex(),
            consts["empty_smt_root"],
        )
        samples = consts["tagged_hash_samples"]
        self.assertEqual(smt_key_hash(b"alice").hex(), samples["smt_key_alice"])
        self.assertEqual(smt_leaf_hash(b"balance:100").hex(), samples["smt_leaf_balance_100"])
        self.assertEqual(smt_node_hash(0, nodes[0], nodes[0]).hex(), samples["smt_node_level_0_zeros"])

    def _check_execution_group(self, group_name: str) -> None:
        for row in self.vectors[group_name]:
            with self.subTest(group=group_name, case=row["name"]):
                script = bytes.fromhex(row["script_hex"])
                args = tuple(bytes.fromhex(h) for h in row["args_hex"])
                ast = decode(script, self.profile)
                sc = static_size_cost(
                    ast, self.profile,
                    initial_sizes=tuple(len(a) for a in args),
                    script_length=len(script), input_count=1, output_count=1,
                )
                self.assertEqual(len(script) + sc.cost, row["static_cost"])
                exit_bounds = list(sc.state.main) if (sc.state and sc.state.main is not None) else None
                self.assertEqual(exit_bounds, row["exit_bounds"])

                if row["valid"]:
                    res = evaluate(script, args, self.profile)
                    self.assertTrue(res.success)
                    self.assertFalse(res.automatic)
                    self.assertEqual(res.charged_cost, row["static_cost"])
                    if "expected_result_hex" in row:
                        self.assertEqual(res.stack[-1].hex(), row["expected_result_hex"])
                else:
                    with self.assertRaises(VMError) as ctx:
                        evaluate(script, args, self.profile)
                    if "error_reason" in row:
                        self.assertIn(row["error_reason"], str(ctx.exception))

    def test_slice_vectors(self) -> None:
        self._check_execution_group("slice")

    def test_splice_vectors(self) -> None:
        self._check_execution_group("splice")

    def test_smt_root_vectors(self) -> None:
        self._check_execution_group("smt_root")

    def test_static_cost_vectors(self) -> None:
        for row in self.vectors["static_cost"]:
            with self.subTest(case=row["name"]):
                script = bytes.fromhex(row["script_hex"])
                ast = decode(script, self.profile)
                sc = static_size_cost(
                    ast, self.profile,
                    initial_sizes=tuple(row["initial_sizes"]),
                    script_length=len(script), input_count=1, output_count=1,
                )
                self.assertEqual(sc.cost, row["vm_cost"])
                self.assertEqual(len(script) + sc.cost, row["static_cost"])
                exit_bounds = list(sc.state.main) if (sc.state and sc.state.main is not None) else None
                self.assertEqual(exit_bounds, row["exit_bounds"])

    def test_committed_vectors_match_generator(self) -> None:
        from vectors.gen_slice_splice_smt_vectors import generate
        self.assertEqual(generate(), self.vectors)

    def test_splice_loop_fixed_width_cheaper_than_widened(self) -> None:
        by_name = {row["name"]: row for row in self.vectors["static_cost"]}
        fixed = by_name["splice_loop_fixed_width_no_widening"]
        dyn = by_name["splice_loop_dynamic_len_widens_to_8192"]
        grow = by_name["splice_loop_growing_const_len_widens_to_8192"]
        self.assertEqual(fixed["exit_bounds"], [256])
        self.assertEqual(dyn["exit_bounds"], [8192])
        self.assertEqual(grow["exit_bounds"], [8192])
        self.assertLess(fixed["static_cost"], dyn["static_cost"])
        self.assertLess(fixed["static_cost"], grow["static_cost"])

    def test_slice_and_splice_negative_constant_len_in_cost_pass(self) -> None:
        # Negative literal (-1 = 0x4d) before SLICE or SPLICE stays conservative.
        for op, init, expected in (
            (0x95, (256,), [256]),
            (0x96, (256, 32), [288]),
        ):
            script = bytes([0x00, 0x4D, op])
            sc = static_size_cost(
                decode(script, self.profile), self.profile,
                initial_sizes=init, script_length=len(script),
                input_count=1, output_count=1,
            )
            self.assertEqual(list(sc.state.main), expected)
            with self.assertRaises(VMError):
                evaluate(script, tuple(b"\x00" * s for s in init), self.profile)


if __name__ == "__main__":
    unittest.main()
