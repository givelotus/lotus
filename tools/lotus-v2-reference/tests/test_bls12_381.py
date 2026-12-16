"""BLS_G1_MSM (0xf7) and BLS_PAIRING_CHECK (0xf8): the point rules against
the shared vectors, the opcodes in scripts, and their charge."""

from __future__ import annotations

import json
import unittest
from pathlib import Path

from lotus_v2_reference import bls12_381 as bls
from lotus_v2_reference import resources as r
from lotus_v2_reference.approved_cost import approved_vm_profile
from lotus_v2_reference.vm import ASSIGNED, VMError, decode, evaluate, success_scan
from lotus_v2_reference.vm_cost import static_size_cost

VECTORS = Path(__file__).resolve().parents[1] / "vectors"
POINTS = json.loads((VECTORS / "bls12_381_vectors.json").read_text(encoding="utf-8"))
SCRIPTS = json.loads((VECTORS / "bls_opcode_vectors.json").read_text(encoding="utf-8"))


def h(value):
    return bytes.fromhex(value) if value else b""


class PointRuleTests(unittest.TestCase):
    def test_decode(self):
        for group, decode_point in (("decode_g1", bls.decode_g1), ("decode_g2", bls.decode_g2)):
            for case in POINTS[group]:
                with self.subTest(case["name"]):
                    try:
                        decode_point(h(case["point"]))
                        valid = True
                    except bls.BlsError:
                        valid = False
                    self.assertEqual(valid, case["valid"])

    def test_msm(self):
        for case in POINTS["msm"]:
            with self.subTest(case["name"]):
                terms = [(h(p), h(s)) for p, s in case["terms"]]
                if "result" in case:
                    self.assertEqual(bls.g1_msm(terms).hex(), case["result"])
                else:
                    self.assertRaises(bls.BlsError, bls.g1_msm, terms)

    def test_pairing(self):
        for case in POINTS["pairing"]:
            with self.subTest(case["name"]):
                pairs = [(h(p), h(q)) for p, q in case["pairs"]]
                if "result" in case:
                    self.assertEqual(bls.pairing_check(pairs), case["result"])
                else:
                    self.assertRaises(bls.BlsError, bls.pairing_check, pairs)

    def test_negation_is_the_sign_flag(self):
        g = bytes.fromhex("97f1d3a73197d7942695638c4fa9ac0fc3688c4f9774b905a14e3a3f171bac58"
                          "6c55e83ff97a1aeffb3af00adb22c6bb")  # the generator
        neg = bytes([g[0] ^ 0x20]) + g[1:]
        self.assertEqual(bls.g1_msm([(g, (1).to_bytes(32, "little")),
                                     (neg, (1).to_bytes(32, "little"))]), bls.INFINITY_G1)


class OpcodeTests(unittest.TestCase):
    def test_assigned(self):
        self.assertIn(0xf7, ASSIGNED)
        self.assertIn(0xf8, ASSIGNED)
        profile = approved_vm_profile()
        self.assertFalse(success_scan(bytes.fromhex("f7"), profile))
        self.assertFalse(success_scan(bytes.fromhex("f8"), profile))
        self.assertTrue(success_scan(bytes.fromhex("87"), profile))

    def test_script_vectors(self):
        profile = approved_vm_profile()
        for row in SCRIPTS["valid"]:
            with self.subTest(row["name"]):
                script = h(row["script_hex"])
                args = tuple(h(a) for a in row["args_hex"])
                result = evaluate(script, args, profile)
                self.assertTrue(result.success and not result.automatic)
                self.assertEqual(result.charged_cost, row["static_cost"])
        for row in SCRIPTS["errors"]:
            with self.subTest(row["name"]), self.assertRaises(VMError):
                evaluate(h(row["script_hex"]), tuple(h(a) for a in row["args_hex"]), profile)

    def charge(self, script: bytes, sizes=()) -> int:
        profile = approved_vm_profile()
        return static_size_cost(decode(script, profile), profile, initial_sizes=sizes,
                                script_length=len(script), input_count=1,
                                output_count=1).cost

    def test_charge_by_count(self):
        # k items of 48 and 32 bytes then N(k): base + per-term charge times k,
        # plus the pushes and the result's sizes.
        for k in (1, 2, 16):
            msm = bytes([0x4d + k, 0xf7])
            pairing = bytes([0x4d + k, 0xf8])
            msm_cost = self.charge(msm, (48, 32) * k) - self.charge(bytes([0x4d + k]), (48, 32) * k)
            pair_cost = self.charge(pairing, (48, 96) * k) - self.charge(bytes([0x4d + k]), (48, 96) * k)
            self.assertEqual(msm_cost, r.BLS_MSM_BASE + r.BLS_MSM_TERM * k)
            self.assertEqual(pair_cost, r.BLS_PAIRING_BASE + r.BLS_PAIRING_PAIR * k)

    def test_count_not_constant_pays_the_most(self):
        msm = self.charge(bytes([0x4e, 0x60, 0xf7]), (48, 32))
        pairing = self.charge(bytes([0x4e, 0x60, 0xf8]), (48, 96))
        self.assertGreaterEqual(msm, r.BLS_MSM_BASE + r.BLS_MSM_TERM * 64)
        self.assertGreaterEqual(pairing, r.BLS_PAIRING_BASE + r.BLS_PAIRING_PAIR * 16)
        # A count out of range is priced at the cap too (the script fails).
        self.assertGreaterEqual(self.charge(bytes([0x00, 0xf7]), ()),
                                r.BLS_MSM_BASE + r.BLS_MSM_TERM * 64)

    def test_size_pass_continues_after_constant_count(self):
        # After a constant count the result size is known, so a later SHA256
        # is charged for 48 bytes, not the element limit.
        known = self.charge(bytes([0x4e, 0xf7, 0xb8]), (48, 32))
        unknown = self.charge(bytes([0x4e, 0x60, 0xf7, 0xb8]), (48, 32))
        self.assertLess(known + r.BLS_MSM_TERM * 63, unknown)

    def test_one_invocation_holds_the_largest(self):
        self.assertLess(r.bls_charge(0xf7, None), r.INVOCATION_CAP)
        self.assertLess(r.bls_charge(0xf8, None), r.INVOCATION_CAP)


if __name__ == "__main__":
    unittest.main()
