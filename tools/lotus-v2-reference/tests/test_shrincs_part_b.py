"""Tests for Part B soft-fork opcodes CHECKSHRINCS (0xfb) / CHECKSHRINCSVERIFY (0xfc)."""
from __future__ import annotations

import json
import unittest
from pathlib import Path

from lotus_v2_reference.approved_cost import approved_vm_profile
from lotus_v2_reference.shrincs import checkshrincs_static_cost, verify_shrincs_signature
from lotus_v2_reference.vm import VMError, evaluate, number

VECTORS_PATH = Path(__file__).resolve().parent.parent / "vectors" / "shrincs_part_b_vectors.json"
VECTORS = json.loads(VECTORS_PATH.read_text())


def _mode_op(mode: int) -> int:
    return {0: 0x00, 1: 0x4e, 2: 0x4f}[mode]


class ShrincsPartBTest(unittest.TestCase):
    def test_pre_activation_op_success(self) -> None:
        genesis_vm = approved_vm_profile(shrincs_active=False)
        for op in (0xfb, 0xfc):
            script = bytes([op, 0x6c])  # EMITLOG after OP_SUCCESS is ignored
            res = evaluate(script, (), genesis_vm)
            self.assertTrue(res.success)
            self.assertTrue(res.automatic)
            self.assertEqual(res.charged_cost, len(script))

    def test_valid_shrincs_vectors(self) -> None:
        vm = approved_vm_profile(shrincs_active=True)
        for vec in VECTORS["valid"]:
            with self.subTest(vec["name"]):
                mode = vec["mode"]
                pk = bytes.fromhex(vec["pubkey"])
                msg = bytes.fromhex(vec["msg"])
                ctx = bytes.fromhex(vec["ctx"])
                sig = bytes.fromhex(vec["sig"])

                self.assertTrue(verify_shrincs_signature(msg, sig, ctx, pk, mode))

                args = (sig, msg, ctx, pk)
                # CHECKSHRINCS (0xfb)
                script_plain = bytes([_mode_op(mode), 0xfb])
                res_plain = evaluate(script_plain, args, vm)
                self.assertTrue(res_plain.success)
                self.assertFalse(res_plain.automatic)
                self.assertEqual(res_plain.stack, (number(1),))

                # CHECKSHRINCSVERIFY (0xfc)
                script_verify = bytes([_mode_op(mode), 0xfc, 0x4e])
                res_verify = evaluate(script_verify, args, vm)
                self.assertTrue(res_verify.success)
                self.assertFalse(res_verify.automatic)

                # Verify C_enforce >= C_account (structural = len(script))
                self.assertGreaterEqual(res_plain.charged_cost, len(script_plain))
                self.assertGreaterEqual(res_verify.charged_cost, len(script_verify))

                # Exact formula check
                expected_op_cost = checkshrincs_static_cost(mode, len(sig), len(msg), len(ctx))
                self.assertEqual(res_plain.charged_cost, len(script_plain) + 2 + expected_op_cost)

    def test_invalid_shrincs_vectors(self) -> None:
        vm = approved_vm_profile(shrincs_active=True)
        for vec in VECTORS["invalid"]:
            with self.subTest(vec["name"]):
                mode = vec["mode"]
                pk = bytes.fromhex(vec["pubkey"])
                msg = bytes.fromhex(vec["msg"])
                ctx = bytes.fromhex(vec["ctx"])
                sig = bytes.fromhex(vec["sig"])

                self.assertFalse(verify_shrincs_signature(msg, sig, ctx, pk, mode))

                args = (sig, msg, ctx, pk)
                # 0xfb pushes N(0) -> NOT (0x9c) succeeds
                res_not = evaluate(bytes([_mode_op(mode), 0xfb, 0x9c]), args, vm)
                self.assertTrue(res_not.success)
                self.assertFalse(res_not.automatic)

                # 0xfc fails script
                with self.assertRaises(VMError):
                    evaluate(bytes([_mode_op(mode), 0xfc, 0x4e]), args, vm)

    def test_malformed_non_sig_operands_fail_both(self) -> None:
        vm = approved_vm_profile(shrincs_active=True)
        bad_cases = [
            (bytes(48), b"", -1),
            (bytes(48), b"", 3),
            (bytes(47), b"", 0),
            (bytes(49), b"", 0),
            (bytes(48), bytes(256), 0),
        ]
        for pk, ctx, mode in bad_cases:
            args = (bytes(548), bytes(32), ctx, pk, number(mode))
            with self.assertRaises(VMError):
                evaluate(bytes([0xfb, 0x79, 0x4e]), args, vm)
            with self.assertRaises(VMError):
                evaluate(bytes([0xfc, 0x4e]), args, vm)


if __name__ == "__main__":
    unittest.main()
