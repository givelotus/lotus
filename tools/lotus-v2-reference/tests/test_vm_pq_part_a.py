"""Unit and shared-vector tests for Part A PQ opcodes: WOTS_PK (0xb5) and
TWEAK_MERKLE (0xb6).
"""

from __future__ import annotations

import hashlib
import json
import sys
import unittest
from pathlib import Path

from lotus_v2_reference.approved_cost import approved_vm_profile
from lotus_v2_reference.vm import (
    ASSIGNED, VMError, VMProfile, decode, evaluate, number,
    parse_tweak_merkle_params, parse_wots_params,
)
from lotus_v2_reference.vm_cost import UNKNOWN, static_size_cost
from lotus_v2_reference.vm_runner import run_invocation

VECTORS_DIR = Path(__file__).resolve().parent.parent / "vectors"
VECTORS_FILE = VECTORS_DIR / "pq_part_a_vectors.json"
if str(VECTORS_DIR) not in sys.path:
    sys.path.insert(0, str(VECTORS_DIR))


def _push_literal(value: int) -> bytes:
    if value == 0:
        return b"\x00"
    if value == -1:
        return b"\x4d"
    if 1 <= value <= 16:
        return bytes([0x4D + value])
    return b"\x10" + number(value)


class PqPartATests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.data = json.loads(VECTORS_FILE.read_text(encoding="utf-8"))
        cls.vm = approved_vm_profile()

    def test_opcodes_assignment_and_part_b_reserved_unassigned(self) -> None:
        self.assertIn(0xB5, ASSIGNED)
        self.assertIn(0xB6, ASSIGNED)
        # Part B opcodes MUST remain unassigned at genesis.
        self.assertNotIn(0xFB, ASSIGNED)
        self.assertNotIn(0xFC, ASSIGNED)

    def test_pinned_shrincs_py_sha256(self) -> None:
        actual = hashlib.sha256((VECTORS_DIR / "_bip363_shrincs.py").read_bytes()).hexdigest()
        self.assertEqual(actual, self.data["metadata"]["shrincs_py_sha256"])

    def test_wots_pk_vectors(self) -> None:
        for vec in self.data["wots_pk_vectors"]:
            with self.subTest(name=vec["name"]):
                script = bytes.fromhex(vec["script"])
                args = tuple(bytes.fromhex(a) for a in vec["args"])
                ast = decode(script, self.vm)
                sc = static_size_cost(ast, self.vm, initial_sizes=tuple(map(len, args)),
                                      script_length=len(script), input_count=0, output_count=0)
                total = len(script) * self.vm.structural_byte_cost + sc.cost
                self.assertEqual(total, vec["expected_approved_cost"])
                if vec["expected_valid"]:
                    res = evaluate(script, args, self.vm)
                    self.assertTrue(res.success)
                    self.assertEqual(res.charged_cost, vec["expected_approved_cost"])
                else:
                    with self.assertRaises(VMError):
                        evaluate(script, args, self.vm)

    def test_tweak_merkle_vectors(self) -> None:
        for vec in self.data["tweak_merkle_vectors"]:
            with self.subTest(name=vec["name"]):
                script = bytes.fromhex(vec["script"])
                args = tuple(bytes.fromhex(a) for a in vec["args"])
                ast = decode(script, self.vm)
                sc = static_size_cost(ast, self.vm, initial_sizes=tuple(map(len, args)),
                                      script_length=len(script), input_count=0, output_count=0)
                total = len(script) * self.vm.structural_byte_cost + sc.cost
                self.assertEqual(total, vec["expected_approved_cost"])
                if vec["expected_valid"]:
                    res = evaluate(script, args, self.vm)
                    self.assertTrue(res.success)
                    self.assertEqual(res.charged_cost, vec["expected_approved_cost"])
                else:
                    with self.assertRaises(VMError):
                        evaluate(script, args, self.vm)

    def test_cost_size_pass_vectors(self) -> None:
        for vec in self.data["cost_size_pass_vectors"]:
            with self.subTest(name=vec["name"]):
                script = bytes.fromhex(vec["script"])
                args = tuple(bytes.fromhex(a) for a in vec["args"])
                ast = decode(script, self.vm)
                sc = static_size_cost(ast, self.vm, initial_sizes=tuple(map(len, args)),
                                      script_length=len(script), input_count=0, output_count=0)
                self.assertEqual(sc.cost, vec["expected_static_cost"])
                res = evaluate(script, args, self.vm)
                self.assertTrue(res.success)
                self.assertEqual(res.charged_cost, vec["expected_total_cost"])

    def test_shrincs_e2e_vectors_verify_with_bip363_reference(self) -> None:
        import _bip363_shrincs as shrincs
        for vec in self.data["shrincs_e2e_vectors"]:
            with self.subTest(name=vec["name"]):
                pk = bytes.fromhex(vec["pk"])
                msg = bytes.fromhex(vec["msg"])
                ctx = bytes.fromhex(vec["ctx"])
                sig = bytes.fromhex(vec["sig"])
                self.assertTrue(shrincs.shrincs_verify(msg, sig, ctx, pk))

    def test_key_static_cost_numbers_and_global_upper_bound(self) -> None:
        def op_cost_wots(params_val: int) -> tuple[int, int]:
            lit = _push_literal(params_val)
            lit_cost = static_size_cost(decode(lit, self.vm), self.vm,
                                        initial_sizes=(), script_length=len(lit),
                                        input_count=0, output_count=0).cost
            script = lit + b"\xb5"
            sc = static_size_cost(decode(script, self.vm), self.vm,
                                  initial_sizes=(514, 32, 16, 22),
                                  script_length=len(script), input_count=0, output_count=0)
            return sc.cost - lit_cost, sc.state.main[-1]

        # BIP 363 WOTS+C = 504 cu, pushes 16 B
        self.assertEqual(op_cost_wots(123048), (504, 16))
        # BIP 363 WOTS-TW = 1074 cu, pushes 16 B
        self.assertEqual(op_cost_wots(136), (1074, 16))
        # 67-chain plain WOTS (n=32, b=4, mode=2, adrs_mode=0) = 2082 cu, pushes 32 B
        plain_n32_b4 = 0 | (1 << 2) | (1 << 3) | (2 << 5) | (0 << 7)
        self.assertEqual(op_cost_wots(plain_n32_b4), (2082, 32))
        # Invalid constant falls back to 17,380 cu and pushes 32 B
        self.assertEqual(op_cost_wots(0xFFFF << 9), (17380, 32))

        # Exhaustive check that 17,380 cu upper-bounds EVERY valid WOTS_PK parameter set
        # and max sig length <= 8,192 B.
        max_cost = 0
        max_sig = 0
        for halg in (0, 1):
            for n_code in (0, 1):
                for w_code in (0, 1, 2):
                    for mode in (0, 1, 2):
                        adrs_mode = 0 if mode == 2 else 1
                        if mode == 2 and n_code == 0:
                            continue
                        tsum = 1 if mode == 1 else 0
                        val = halg | (n_code << 2) | (w_code << 3) | (mode << 5) | (adrs_mode << 7) | (tsum << 9)
                        p = parse_wots_params(val)
                        self.assertIsNotNone(p)
                        cost = 4 + 2 * p.total_steps
                        sig_len = (2 if mode == 1 else 0) + p.chains * p.n
                        max_cost = max(max_cost, cost)
                        max_sig = max(max_sig, sig_len)
        self.assertEqual(max_cost, 17380)
        self.assertEqual(max_sig, 4256)
        self.assertLessEqual(max_sig, 8192)

        def op_cost_tm(params_val: int, auth_bytes: int) -> tuple[int, int]:
            lit = _push_literal(params_val)
            lit_cost = static_size_cost(decode(lit, self.vm), self.vm,
                                        initial_sizes=(), script_length=len(lit),
                                        input_count=0, output_count=0).cost
            script = lit + b"\xb6"
            sc = static_size_cost(decode(script, self.vm), self.vm,
                                  initial_sizes=(16, auth_bytes, 16, 22),
                                  script_length=len(script), input_count=0, output_count=0)
            return sc.cost - lit_cost, sc.state.main[-1]

        # UXMSS 1-step = 5 cu, 255-step = 513 cu
        self.assertEqual(op_cost_tm(0, 16), (5, 16))
        self.assertEqual(op_cost_tm(0, 255 * 16), (513, 16))
        # XMSS 9-step = 21 cu
        self.assertEqual(op_cost_tm(8, 9 * 16), (21, 16))
        # FORS 13-step (hash_leaf=1) = 31 cu
        self.assertEqual(op_cost_tm(24, 13 * 16), (31, 16))
        # n=32 uses step_cost=4 and pushes 32 B
        self.assertEqual(op_cost_tm(4, 32), (7, 32))
        # Invalid constant falls back to 3 + 4*(min(255, bound//16) + 1) and pushes 32 B
        self.assertEqual(op_cost_tm(32, 8192), (1027, 32))

    def test_unapproved_custom_profile_unknown_bounds_known(self) -> None:
        def price(operands, results):
            return 1 + sum(operands) + sum(results)

        custom = VMProfile(512, 8, 256, 16, 8, 4096, 8, 100_000_000, 1,
                           {op: price for op in ASSIGNED})
        for op_hex in ("b5", "b6"):
            known = static_size_cost(decode(bytes.fromhex(op_hex), custom), custom,
                                     initial_sizes=(256,) * 5, script_length=1,
                                     input_count=0, output_count=0)
            unknown = static_size_cost(decode(bytes.fromhex(op_hex), custom), custom,
                                       initial_sizes=(), script_length=1,
                                       input_count=0, output_count=0)
            self.assertEqual(unknown.state, UNKNOWN)
            self.assertGreaterEqual(unknown.cost, known.cost)

    def test_json_runner_executes_wots_and_tweak_merkle(self) -> None:
        vec = self.data["wots_pk_vectors"][0]
        case = {
            "script": vec["script"],
            "args": vec["args"],
            "input_count": 0,
            "output_count": 0,
            "profile": {
                "max_script_bytes": 8192, "max_arguments": 64, "max_element_bytes": 8192,
                "max_stack_items": 1000, "max_altstack_items": 1000, "max_vm_bytes": 1 << 20,
                "max_ast_depth": 64, "max_invocation_cost": 1_000_000, "structural_byte_cost": 1,
                "opcode_costs": {f"{op:02x}": 1 for op in ASSIGNED},
            },
        }
        res = run_invocation(case)
        self.assertTrue(res["accepted_invocation"], res)
        self.assertEqual(res["final_stack"], [number(1).hex()])


if __name__ == "__main__":
    unittest.main()
