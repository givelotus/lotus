"""CHECKSHRINCS (0xfb) and CHECKSHRINCSVERIFY (0xfc) against the shared
vectors (vectors/shrincs_vectors.json, from the BIP 363 reference code) and
the BIP's own verifier."""

from __future__ import annotations

import hashlib
import json
import sys
import unittest
from pathlib import Path

from lotus_v2_reference import resources as r
from lotus_v2_reference.approved_cost import approved_vm_profile
from lotus_v2_reference.shrincs import verify
from lotus_v2_reference.vm import ASSIGNED, VMError, decode, evaluate, success_scan
from lotus_v2_reference.vm_cost import static_size_cost

VECTORS_DIR = Path(__file__).resolve().parents[1] / "vectors"
VECTORS = json.loads((VECTORS_DIR / "shrincs_vectors.json").read_text(encoding="utf-8"))
sys.path.insert(0, str(VECTORS_DIR))
import _bip363_shrincs as bip  # noqa: E402

BIP_COMMIT = "0e04c857ad30c1fd26f7875e1981f64cf35f0c91"
BIP_SHA256 = "c52077fb67f1df92efee6bdbacecb6b286caf2c7f777543a455d9efe2d5010f4"
DROP, NOT, ONE = 0x79, 0x9c, 0x4e


def num(v: int, width: int = 16) -> bytes:
    return v.to_bytes(width, "little", signed=True)


def operands(row: dict) -> tuple[bytes, ...]:
    """Witness order: sig msg ctx key N(mode), the mode on top."""
    h = lambda k: bytes.fromhex(row[k])
    return h("sig"), h("msg"), h("ctx"), h("pubkey"), num(row["mode"])


def bip_verdict(row: dict) -> bool:
    sig, msg, ctx, key, _ = operands(row)
    if row["mode"] == 1 and sig[:1] == b"\xff" or row["mode"] == 2 and sig[:1] != b"\xff":
        return False
    return bip.shrincs_verify(msg, sig, ctx, key)


class ShrincsTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.profile = approved_vm_profile()

    def run_script(self, script: bytes, args: tuple[bytes, ...]):
        result = evaluate(script, args, self.profile)
        self.assertFalse(result.automatic)
        return result

    def verdicts(self, args: tuple[bytes, ...]) -> tuple[bool, bool]:
        """(plain, verify): what CHECKSHRINCS pushes, whether VERIFY passes.
        Raises VMError when the opcode is a script error."""
        self.assertTrue(self.run_script(bytes([0xfb, DROP, ONE]), args).success)
        try:
            plain = self.run_script(bytes([0xfb]), args).success
        except VMError:
            plain = False
        # The Boolean is canonical: NOT of it succeeds exactly when it is false.
        try:
            self.assertEqual(self.run_script(bytes([0xfb, NOT]), args).success, not plain)
        except VMError:
            self.assertTrue(plain)
        try:
            passed = self.run_script(bytes([0xfc, ONE]), args).success
        except VMError as exc:
            self.assertEqual(str(exc), "CHECKSHRINCSVERIFY false")
            passed = False
        return plain, passed

    def test_assigned(self):
        self.assertIn(0xfb, ASSIGNED)
        self.assertIn(0xfc, ASSIGNED)
        self.assertFalse(success_scan(bytes([0xfb]), self.profile))
        self.assertFalse(success_scan(bytes([0xfc]), self.profile))

    def test_pinned_reference(self):
        self.assertEqual(VECTORS["bip_commit"], BIP_COMMIT)
        self.assertEqual(VECTORS["reference_sha256"], BIP_SHA256)
        self.assertEqual(hashlib.sha256((VECTORS_DIR / "_bip363_shrincs.py").read_bytes()).hexdigest(), BIP_SHA256)

    def test_vectors(self):
        kinds = set()
        for group, expected in (("valid", True), ("invalid", False)):
            for row in VECTORS[group]:
                with self.subTest(row["name"]):
                    sig, msg, ctx, key, _ = operands(row)
                    self.assertEqual(verify(msg, sig, ctx, key, row["mode"]), expected)
                    self.assertEqual(bip_verdict(row), expected)
                    self.assertEqual(self.verdicts(operands(row)), (expected, expected))
                    if expected:
                        kinds.add(row["kind"])
        self.assertEqual(kinds, {"stateful", "stateless"})

    def test_mode_restricts_the_path(self):
        for row in VECTORS["valid"]:
            sig, msg, ctx, key, _ = operands(row)
            stateless = sig[0] == 0xff
            with self.subTest(row["name"]):
                self.assertTrue(verify(msg, sig, ctx, key, 0))
                self.assertEqual(verify(msg, sig, ctx, key, 1), not stateless)
                self.assertEqual(verify(msg, sig, ctx, key, 2), stateless)

    def test_malformed_operands_are_script_errors(self):
        row = VECTORS["valid"][0]
        sig, msg, ctx, key, mode = operands(row)
        bad = {
            "mode -1": (sig, msg, ctx, key, num(-1)),
            "mode 3": (sig, msg, ctx, key, num(3)),
            "mode one byte": (sig, msg, ctx, key, b"\x00"),
            "key 47": (sig, msg, ctx, key[:47], mode),
            "key 49": (sig, msg, ctx, key + b"\x00", mode),
            "ctx 256": (sig, msg, bytes(256), key, mode),
        }
        for name, args in bad.items():
            for script in (bytes([0xfb]), bytes([0xfc, ONE])):
                with self.subTest(name, script=script.hex()), self.assertRaises(VMError) as caught:
                    self.run_script(script, args)
                self.assertNotEqual(str(caught.exception), "CHECKSHRINCSVERIFY false")
        # A 255-byte context and an empty message are operands, not errors.
        self.assertEqual(self.verdicts((sig, msg, bytes(255), key, mode)), (False, False))
        self.assertEqual(self.verdicts((sig, b"", ctx, key, mode)), (False, False))

    def test_bad_signatures_are_false(self):
        row = VECTORS["valid"][0]
        sig, msg, ctx, key, mode = operands(row)
        for name, s in {"empty": b"", "one byte": b"\x00", "indicator ff short": b"\xff" * 548,
                        "8192 bytes": bytes(8192), "truncated": sig[:-1]}.items():
            with self.subTest(name):
                self.assertEqual(self.verdicts((s, msg, ctx, key, mode)), (False, False))

    def test_static_charge(self):
        cases = []
        for row in VECTORS["valid"] + VECTORS["invalid"]:
            sig, msg, ctx, key, mode = operands(row)
            cases.append((len(sig), len(msg), len(ctx), row["mode"]))
        cases += [(5777, 32, 0, 1), (8192, 8192, 8192, 0), (0, 0, 0, 0), (531, 0, 0, 0), (532, 0, 0, 0),
                  (548, 1024, 0, 0), (4615, 32, 255, 2), (8192, 32, 0, 1)]
        for L, m, c, mode in cases:
            args = (bytes(L), bytes(m), bytes(c), bytes(48), num(mode))
            # A witness mode: the pass cannot read it.
            witness = r.shrincs_charge(None, L, m, c)
            self.assertEqual(self.charge(bytes([0xfb]), args), 1 + witness)
            self.assertEqual(self.charge(bytes([0xfc, ONE]), args), 2 + witness + 2)
            # A constant mode just before the opcode prices it.
            constant = r.shrincs_charge(mode, L, m, c)
            literal = bytes([0x00 if mode == 0 else 0x4d + mode])
            self.assertEqual(self.charge(literal + bytes([0xfb]), args[:4]), 2 + 2 + constant)
            self.assertEqual(self.charge(literal + bytes([0xfc, ONE]), args[:4]), 3 + 2 + constant + 2)

    def test_formula(self):
        self.assertEqual(r.shrincs_charge(None, 5777, 0, 0), r.SHRINCS_STATELESS)
        self.assertEqual(r.shrincs_charge(1, 5777, 0, 0), r.SHRINCS_STATEFUL + 255 * r.SHRINCS_LEVEL)
        self.assertEqual(r.shrincs_charge(0, 4615, 0, 0), r.SHRINCS_STATEFUL + 255 * r.SHRINCS_LEVEL)
        self.assertEqual(r.shrincs_charge(2, 548, 0, 0), r.SHRINCS_STATEFUL + r.SHRINCS_LEVEL)
        self.assertEqual(r.shrincs_charge(None, 0, 1, 0), r.SHRINCS_STATEFUL + 1)
        self.assertEqual(r.shrincs_charge(None, 0, 0, 8192), r.SHRINCS_STATEFUL + 2)
        # Unknown operands: every bound at MAX_ELEMENT_BYTES.
        self.assertEqual(r.shrincs_charge(None, 8192, 8192, 8192),
                         r.SHRINCS_STATELESS + -(-5 * (8192 + 255) // 1024))

    def charge(self, script: bytes, args: tuple[bytes, ...]) -> int:
        """The invocation's static charge: script bytes and the size pass."""
        sc = static_size_cost(decode(script, self.profile), self.profile,
                              initial_sizes=tuple(map(len, args)), script_length=len(script),
                              input_count=0, output_count=0)
        total = len(script) * self.profile.structural_byte_cost + sc.cost
        try:
            self.assertEqual(evaluate(script, args, self.profile).charged_cost, total)
        except VMError:
            pass  # a failing check still had this charge
        return total


if __name__ == "__main__":
    unittest.main()
